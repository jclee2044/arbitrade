"""Position-owned protective exits. All writes join the caller's broker transaction."""

from decimal import Decimal, localcontext
import json
from uuid import uuid4

from backend.paper_orders import cancel_order, price_text, record_event


def migrate(c):
    columns = {row['name'] for row in c.execute('PRAGMA table_info(paper_orders)')}
    additions = {
        'protection_json': 'TEXT',
        'parent_order_id': 'INTEGER REFERENCES paper_orders(id)',
        'protection_group_id': 'INTEGER REFERENCES paper_orders(id)',
        'protection_role': 'TEXT',
        'trailing_mode': 'TEXT',
        'trailing_distance': 'TEXT',
        'high_water_mark': 'TEXT',
    }
    for name, definition in additions.items():
        if name not in columns:
            c.execute(f'ALTER TABLE paper_orders ADD COLUMN {name} {definition}')
    c.execute("""CREATE INDEX IF NOT EXISTS paper_active_protection
                 ON paper_orders(account_id,symbol,protection_group_id)
                 WHERE status='pending' AND protection_group_id IS NOT NULL""")


def normalize(config):
    if config is None:
        return None
    if not isinstance(config, dict) or not config:
        raise ValueError('Supply a stop-loss, a trailing stop, or a take-profit')
    if set(config) - {'stop_loss', 'take_profit', 'trailing_mode', 'trailing_distance'}:
        raise ValueError('Unknown protection setting')
    result = {}
    for key, label in [('stop_loss', 'Stop-loss'), ('take_profit', 'Take-profit')]:
        if key in config:
            result[key] = price_text(config[key], label)
    if 'trailing_mode' in config or 'trailing_distance' in config:
        if 'stop_loss' in result:
            raise ValueError('Choose a fixed stop-loss or a trailing stop')
        mode = config.get('trailing_mode')
        if mode not in ('dollars', 'percent'):
            raise ValueError('Choose dollars or percent for the trailing distance')
        distance = price_text(config.get('trailing_distance'), 'Trailing distance')
        if mode == 'percent' and Decimal(distance) >= 100:
            raise ValueError('Trailing percentage must be greater than zero and below 100')
        result.update(trailing_mode=mode, trailing_distance=distance)
    if 'stop_loss' in result and 'take_profit' in result:
        if Decimal(result['stop_loss']) >= Decimal(result['take_profit']):
            raise ValueError('Fixed stop-loss must be below the paired take-profit')
    return result


def active_groups(c, account_id, symbol):
    # Siblings share the same shares. Count those shares only once per group.
    return c.execute("""SELECT protection_group_id,MAX(quantity) AS quantity FROM paper_orders
        WHERE account_id=? AND symbol=? AND status='pending' AND protection_group_id IS NOT NULL
        GROUP BY protection_group_id ORDER BY protection_group_id DESC""", (account_id, symbol)).fetchall()


def unprotected(c, account_id, symbol):
    position = c.execute('SELECT shares FROM paper_positions WHERE account_id=? AND symbol=?',
                         (account_id, symbol)).fetchone()
    shares = position['shares'] if position else 0
    return shares - sum(row['quantity'] for row in active_groups(c, account_id, symbol))


def trailing_trigger(reference, mode, distance):
    # Retain market precision when applying an eight-decimal percentage to a quote.
    with localcontext() as context:
        context.prec = 50
        distance = Decimal(distance)
        stop = reference * (1 - distance / 100) if mode == 'percent' else max(Decimal(0), reference - distance)
        return format(stop.normalize(), 'f')


def activate(c, *, account_id, symbol, quantity, config, timestamp, after_receipt_id,
             parent_order_id=None, attach_request_id=None, event=None, reference=None, price_source=None):
    """Create exits for a filled entry or explicit position attachment, initially behind the receipt boundary."""
    if type(quantity) is not int or quantity <= 0 or quantity > unprotected(c, account_id, symbol):
        raise ValueError('Protection quantity exceeds unprotected whole shares in this position')
    legs = []
    if 'stop_loss' in config:
        legs.append(('stop_loss', 'stop', config['stop_loss'], None, None, None))
    if 'trailing_mode' in config:
        mode, distance = config['trailing_mode'], config['trailing_distance']
        stop = trailing_trigger(reference, mode, distance) if reference is not None else None
        legs.append(('trailing_stop', 'stop', stop, None, mode, distance))
    if 'take_profit' in config:
        legs.append(('take_profit', 'limit', None, config['take_profit'], None, None))
    if not legs:
        raise ValueError('Supply at least one protective exit')

    ids = []
    for role, order_type, stop, limit, mode, distance in legs:
        request = 'paper-exit:' + str(uuid4())
        watermark = str(reference) if mode and reference is not None else None
        child_id = c.execute("""INSERT INTO paper_orders
            (account_id,request_id,symbol,side,quantity,submitted_at,after_receipt_id,status,origin,
             order_type,stop_price,limit_price,parent_order_id,protection_role,trailing_mode,
             trailing_distance,high_water_mark) VALUES (?,?,?,'sell',?,?,?,'pending','protective',?,?,?,?,?,?,?,?)""",
            (account_id, request, symbol, quantity, timestamp, after_receipt_id, order_type, stop, limit,
             parent_order_id, role, mode, distance, watermark)).lastrowid
        ids.append(child_id)
        group = ids[0]
        c.execute('UPDATE paper_orders SET protection_group_id=? WHERE id=?', (group, child_id))
        intent = dict(action='protective_exit', symbol=symbol, quantity=quantity, protection=config,
                      parent_order_id=parent_order_id, attach_request_id=attach_request_id,
                      protection_group_id=group, protection_role=role)
        c.execute('INSERT INTO paper_requests(account_id,request_id,payload_json,order_id) VALUES (?,?,?,?)',
                  (account_id, request, json.dumps(intent, sort_keys=True), child_id))
        record_event(c, child_id, 'activated', timestamp, event, **intent, after_receipt_id=after_receipt_id,
                     limit_price=limit, stop_price=stop, high_water_mark=watermark,
                     price_source=price_source if watermark is not None else None)
    return ids


def adjust_trail(c, order, reference, event, price_source=None):
    """Advance or initialize a trailing stop before matching a fresh eligible receipt."""
    if not order['trailing_mode']:
        return order
    previous = order['high_water_mark']
    if previous is not None and reference <= Decimal(previous):
        return order
    trigger = trailing_trigger(reference, order['trailing_mode'], order['trailing_distance'])
    c.execute('UPDATE paper_orders SET high_water_mark=?,stop_price=? WHERE id=?',
              (str(reference), trigger, order['id']))
    record_event(c, order['id'], 'trail_adjusted', event['received_at_utc'], event,
                 previous_high=previous, high_water_mark=str(reference),
                 previous_trigger=order['stop_price'], stop_price=trigger, price_source=price_source)
    return c.execute('SELECT * FROM paper_orders WHERE id=?', (order['id'],)).fetchone()


def pending_legs(c, group):
    return c.execute("""SELECT id FROM paper_orders WHERE protection_group_id=? AND status='pending'
                        ORDER BY id""", (group,)).fetchall()


def cancel_group(c, order, reason, timestamp, event=None):
    for leg in pending_legs(c, order['protection_group_id']):
        cancel_order(c, leg['id'], reason, timestamp, event)


def cancel_siblings(c, order, event):
    if order['protection_group_id'] is not None:
        # The filled leg is terminal when called. Only its live sibling remains.
        cancel_group(c, order, f"OCO sibling {order['id']} filled", event['received_at_utc'], event)


def reconcile(c, account_id, symbol, shares, event):
    """Spend unprotected shares first, then shrink the newest group down to available holdings."""
    groups = active_groups(c, account_id, symbol)
    excess = sum(group['quantity'] for group in groups) - shares
    for group in groups:
        if excess <= 0:
            break
        old = group['quantity']
        retained = max(0, old - excess)
        for leg in pending_legs(c, group['protection_group_id']):
            if retained:
                c.execute('UPDATE paper_orders SET quantity=? WHERE id=?', (retained, leg['id']))
                record_event(c, leg['id'], 'resized', event['received_at_utc'], event,
                             previous_quantity=old, quantity=retained, reason='Position reduced')
            else:
                reason = 'Position closed' if shares == 0 else 'Protected shares sold'
                cancel_order(c, leg['id'], reason, event['received_at_utc'], event)
        excess -= old - retained
