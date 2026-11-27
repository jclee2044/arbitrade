"""Durable order terms, request retries and order lifecycle audit."""

from decimal import Decimal, InvalidOperation
from dataclasses import dataclass
from datetime import datetime, timedelta
import json


class RequestConflict(ValueError):
    pass


def migrate(c):
    """Add order semantics without rewriting orders, fills, or canonical requests."""
    order_columns = {row['name'] for row in c.execute('PRAGMA table_info(paper_orders)')}
    additions = {
        'order_type': "TEXT NOT NULL DEFAULT 'market'",
        'limit_price': 'TEXT',
        'stop_price': 'TEXT',
        'triggered_at': 'TEXT',
        'trigger_receipt_id': 'INTEGER',
        'trigger_observation_id': 'INTEGER',
        'origin': "TEXT NOT NULL DEFAULT 'manual'",
        'cancellation_reason': 'TEXT',
    }
    for name, definition in additions.items():
        if name not in order_columns:
            c.execute(f'ALTER TABLE paper_orders ADD COLUMN {name} {definition}')
    if 'origin' not in order_columns:
        c.execute("""UPDATE paper_orders SET origin='automated' WHERE id IN
                     (SELECT order_id FROM automation_attempts WHERE order_id IS NOT NULL)""")
    if 'cancellation_reason' not in order_columns:
        c.execute("""UPDATE paper_orders SET cancellation_reason=rejection_reason
                     WHERE status='cancelled'""")
    if 'price_source' not in {row['name'] for row in c.execute('PRAGMA table_info(paper_fills)')}:
        c.execute("ALTER TABLE paper_fills ADD COLUMN price_source TEXT NOT NULL DEFAULT 'last'")
    c.execute('''CREATE TABLE IF NOT EXISTS paper_order_events (
        id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES paper_orders(id),
        event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, observation_id INTEGER,
        receipt_id INTEGER, details_json TEXT NOT NULL
    )''')
    c.execute('CREATE INDEX IF NOT EXISTS paper_order_events_order ON paper_order_events(order_id)')


def record_event(c, order_id, kind, at, event=None, **details):
    c.execute('''INSERT INTO paper_order_events
                 (order_id,event_type,occurred_at,observation_id,receipt_id,details_json)
                 VALUES (?,?,?,?,?,?)''',
              (order_id, kind, at, event['observation_id'] if event else None,
               event['receipt_id'] if event else None, json.dumps(details, sort_keys=True)))


def validate_request_id(request_id):
    if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128:
        raise ValueError('A stable request ID of 1 to 128 characters is required')


def prior_result(c, account_id, request_id, payload):
    row = c.execute('SELECT * FROM paper_requests WHERE account_id=? AND request_id=?',
                    (account_id, request_id)).fetchone()
    if row is None:
        return None
    if row['payload_json'] != payload:
        raise RequestConflict('Request ID was already used with different order details')
    if row['order_id'] is None:
        return json.loads(row['result_json'])
    return dict(c.execute('SELECT * FROM paper_orders WHERE id=?', (row['order_id'],)).fetchone())


def price_text(value, label):
    """Bound magnitude and fractional precision before expanding any exponent."""
    message = f'{label} must be positive, below one billion, with at most eight decimal places'
    if type(value) not in (str, float, int, Decimal) or len(str(value)) > 80:
        raise ValueError(message)
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not Decimal('0.00000001') <= number < 1_000_000_000:
            raise ValueError(message)
        if number != number.quantize(Decimal('0.00000001')):
            raise ValueError(message)
    except InvalidOperation:
        raise ValueError(message) from None
    return format(number.normalize(), 'f')


def order_terms(action, order_type, limit_price, stop_price):
    if order_type not in ('market', 'limit', 'stop', 'stop_limit'):
        raise ValueError('Choose market, limit, stop or stop_limit')
    if action not in ('buy', 'sell') and order_type != 'market':
        raise ValueError('Conditional orders require buy or sell')
    terms = {}
    for name, value, required in (
        ('limit_price', limit_price, order_type in ('limit', 'stop_limit')),
        ('stop_price', stop_price, order_type in ('stop', 'stop_limit')),
    ):
        if required:
            terms[name] = price_text(value, name.replace('_', ' ').capitalize())
        elif value is not None:
            raise ValueError(f'{order_type} does not accept {name}')
    return terms


def observed_price(value):
    """Accept the precision of Yahoo's decoded numbers, excluding pathological exponents."""
    if type(value) not in (int, float, str) or len(str(value)) > 64:
        return None
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return None
    if (not number.is_finite() or not Decimal('1E-18') <= number <= Decimal('1E12')
            or len(number.as_tuple().digits) > 18):
        return None
    return number


@dataclass(frozen=True)
class ReceiptQuote:
    last: Decimal
    bid: Decimal | None
    ask: Decimal | None
    source: datetime
    received: datetime
    session_close: datetime

    def executable(self, side):
        if self.bid is not None and self.ask is not None and self.bid <= self.ask:
            return (self.ask, 'ask') if side == 'buy' else (self.bid, 'bid')
        return self.last, 'last'

    def fresh_for(self, submitted_at):
        return (submitted_at <= self.source and self.received < self.session_close
                and self.received - self.source <= timedelta(seconds=30))


def matches(c, order, event, price, price_source):
    """Latch the stop, then enforce the independent limit bound on every evaluation."""
    buying = order['side'] == 'buy'
    if order['stop_price'] is not None and order['triggered_at'] is None:
        stop = Decimal(order['stop_price'])
        if (buying and price < stop) or (not buying and price > stop):
            return False
        at = event['received_at_utc']
        c.execute('''UPDATE paper_orders SET triggered_at=?,trigger_observation_id=?,trigger_receipt_id=?
                     WHERE id=?''', (at, event['observation_id'], event['receipt_id'], order['id']))
        record_event(c, order['id'], 'triggered', at, event, price=str(price), price_source=price_source,
                     stop_price=str(stop))
    if order['limit_price'] is None:
        return True
    limit = Decimal(order['limit_price'])
    return price <= limit if buying else price >= limit


def cancel_order(c, order_id, reason, timestamp, event=None):
    """Caller owns the same transaction as any related fill or request record."""
    from backend.automation import finish
    changed = c.execute("""UPDATE paper_orders SET status='cancelled',cancellation_reason=?,rejection_reason=?
                           WHERE id=? AND status='pending'""", (reason, reason, order_id))
    if changed.rowcount:
        record_event(c, order_id, 'cancelled', timestamp, event, reason=reason)
        finish(c, order_id, 'skipped', reason)
