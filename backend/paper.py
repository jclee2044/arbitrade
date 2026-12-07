"""Local long-only simulation. No broker connection; fees are always zero."""

from contextlib import contextmanager, closing
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import re
import sqlite3
from threading import Lock
import uuid

from backend.candles import indexed_source_time, utc_datetime
from backend.timeframes import exchange_sessions
from backend.history import history_response
from backend import paper_orders, paper_protection, pnl
from backend.paper_orders import RequestConflict


US_STOCK_SYMBOL = re.compile(r'[A-Z][A-Z0-9-]{0,15}')


def stock_quote(payload):
    symbol = payload.get('id')
    # Yahoo uses quote type 8 for stocks. Older stock observations can omit
    # type or currency, so only explicit non-stock or non-USD data is excluded.
    return (isinstance(symbol, str) and US_STOCK_SYMBOL.fullmatch(symbol) is not None
            and payload.get('currency', 'USD') == 'USD' and payload.get('quote_type', 8) == 8)


class PaperBroker:
    def __init__(self, state_database, observation_database, *, clock=None, order_size=1):
        if type(order_size) is not int or not 0 < order_size <= 2147483647:
            raise ValueError('Configured paper order size must be a positive whole number')
        self.order_size = order_size
        self.clock = clock or (lambda: datetime.now(UTC))
        self.receipt_lock = Lock()
        self.last_valuation = {}
        self.checked_receipt = 0
        self.full_history_symbols = set()
        self.path = Path(state_database).resolve()
        self.market = Path(observation_database).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=10)) as c:
            # The dashboard reads committed chart and paper state while the broker writes.
            c.execute('PRAGMA journal_mode=WAL')
        with self.transaction() as c:
            c.executescript('''
                CREATE TABLE IF NOT EXISTS paper_accounts (
                    id TEXT PRIMARY KEY, mode TEXT NOT NULL, source_database TEXT NOT NULL,
                    cash TEXT NOT NULL, created_at TEXT NOT NULL, last_receipt_id INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS paper_positions (
                    account_id TEXT REFERENCES paper_accounts(id), symbol TEXT NOT NULL,
                    shares INTEGER NOT NULL CHECK(shares >= 0), PRIMARY KEY(account_id,symbol)
                );
                CREATE TABLE IF NOT EXISTS paper_orders (
                    id INTEGER PRIMARY KEY, account_id TEXT NOT NULL REFERENCES paper_accounts(id),
                    request_id TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL,
                    quantity INTEGER, submitted_at TEXT NOT NULL, after_receipt_id INTEGER NOT NULL,
                    status TEXT NOT NULL, rejection_reason TEXT,
                    UNIQUE(account_id,request_id)
                );
                CREATE TABLE IF NOT EXISTS paper_fills (
                    id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL UNIQUE REFERENCES paper_orders(id),
                    quantity INTEGER NOT NULL, price TEXT NOT NULL, fees TEXT NOT NULL,
                    observation_id INTEGER NOT NULL, receipt_id INTEGER NOT NULL,
                    source_time_utc TEXT NOT NULL, executed_at TEXT NOT NULL,
                    market_observation_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS paper_requests (
                    account_id TEXT NOT NULL REFERENCES paper_accounts(id), request_id TEXT NOT NULL,
                    payload_json TEXT NOT NULL, order_id INTEGER REFERENCES paper_orders(id),
                    result_json TEXT, PRIMARY KEY(account_id,request_id)
                );
            ''')
            c.executescript(pnl.SCHEMA)
            from backend.automation import setup_schema
            setup_schema(c)
            c.execute('BEGIN IMMEDIATE')
            paper_orders.migrate(c)
            paper_protection.migrate(c)
            pnl.backfill_fills(c)

    @contextmanager
    def transaction(self):
        with closing(sqlite3.connect(self.path, timeout=10)) as c:
            c.row_factory = sqlite3.Row
            c.execute('PRAGMA foreign_keys=ON')
            c.execute('BEGIN IMMEDIATE')
            try:
                yield c
                c.commit()
            except BaseException:
                c.rollback()
                raise

    def market_cursor(self):
        if not self.market.exists():
            return 0
        with closing(sqlite3.connect(self.market.as_uri()+'?mode=ro', uri=True)) as c:
            return c.execute('SELECT COALESCE(MAX(id),0) FROM receipts').fetchone()[0]

    def create_account(self, mode='live', *, now=None):
        identifier = 'live' if mode == 'live' else 'replay-' + str(uuid.uuid4())
        timestamp = utc_datetime(now or self.clock()).isoformat()
        cursor = self.market_cursor() if mode == 'live' else 0
        with self.transaction() as c:
            c.execute('INSERT OR IGNORE INTO paper_accounts VALUES (?,?,?,?,?,?)',
                      (identifier, mode, str(self.market), '1000', timestamp, cursor))
            account = self._account(c, identifier)
            if account['source_database'] != str(self.market):
                raise ValueError('Paper account belongs to a different observation database')
        return identifier

    @staticmethod
    def _account(c, identifier):
        row = c.execute('SELECT * FROM paper_accounts WHERE id=?', (identifier,)).fetchone()
        if row is None:
            raise ValueError('Paper account does not exist')
        return row

    @staticmethod
    def _shares(c, account_id, symbol):
        row = c.execute('SELECT shares FROM paper_positions WHERE account_id=? AND symbol=?',
                        (account_id, symbol)).fetchone()
        return row[0] if row else 0

    def snapshot(self, account_id='live', *, include_events=True, include_pnl_history=True, include_fill_pnl=False):
        with closing(sqlite3.connect(self.path)) as c:
            c.row_factory = sqlite3.Row
            c.execute('BEGIN')
            account = dict(self._account(c, account_id))
            positions = [dict(row) for row in c.execute('SELECT symbol,shares FROM paper_positions WHERE account_id=? ORDER BY symbol', (account_id,))]
            orders = [dict(row) for row in c.execute('SELECT * FROM paper_orders WHERE account_id=? ORDER BY id', (account_id,))]
            fills = [dict(row) for row in c.execute('''
                SELECT f.* FROM paper_fills f JOIN paper_orders o ON o.id=f.order_id
                WHERE o.account_id=? ORDER BY f.id
            ''', (account_id,))]
            audit = {}
            if include_events:
                audit['order_events'] = [dict(row) for row in c.execute('''
                SELECT e.* FROM paper_order_events e JOIN paper_orders o ON o.id=e.order_id
                WHERE o.account_id=? ORDER BY e.id
                ''', (account_id,))]
            pnl_history, pnl_summary = pnl.read(c, account_id, positions, include_history=include_pnl_history)
            if include_fill_pnl and not include_pnl_history:
                pnl_history = [dict(row) for row in c.execute('''SELECT * FROM paper_pnl_history
                    WHERE account_id=? AND fill_id IS NOT NULL ORDER BY id''', (account_id,))]
        return dict(account=account, positions=positions, orders=orders, fills=fills,
                    order_protocol_version=2, **audit,
                    **({'pnl_history': pnl_history} if include_pnl_history or include_fill_pnl else {}), pnl_summary=pnl_summary,
                    simulated=True, currency='USD', starting_cash='1000', fees='0', configured_order_size=self.order_size)

    def pnl_page(self, account_id, symbol, before=None):
        with closing(sqlite3.connect(self.path)) as c:
            c.row_factory = sqlite3.Row
            self._account(c, account_id)
            sql = 'SELECT * FROM paper_pnl_history WHERE account_id=? AND symbol=?'
            params = [account_id, symbol]
            if before is not None:
                sql += ' AND id < ?'
                params.append(before)
            rows = [dict(row) for row in c.execute(sql + ' ORDER BY id DESC LIMIT 51', params)]
        return dict(rows=rows[:50], next_before=rows[49]['id'] if len(rows) > 50 else None)

    def tracked_symbols(self):
        with closing(sqlite3.connect(self.path)) as c:
            return {row[0] for row in c.execute("""
                SELECT symbol FROM paper_positions WHERE account_id='live' AND shares > 0
                UNION
                SELECT symbol FROM paper_orders WHERE account_id='live' AND status='pending'
            """)}

    def execute(self, account_id, *, request_id, action, symbol='AAPL', quantity=None,
                submitted_at=None, after_receipt_id=None, accept_new=True, automation_attempt_id=None,
                replay_symbol=None, order_type='market', limit_price=None, stop_price=None, protection=None):
        """Shared execution entry point for HTTP or a future decision agent.

        Market context is supplied by the server/runner, never by a browser price.
        Invalid trade requests become audited rejected orders. Hold/wait never
        create orders. Same request id + intent returns the original result.
        """
        paper_orders.validate_request_id(request_id)
        symbol = symbol.strip().upper()
        if action not in {'buy', 'sell', 'close', 'hold', 'wait', 'protect'}:
            raise ValueError('Choose buy, sell, close, hold, wait or protect')
        if not US_STOCK_SYMBOL.fullmatch(symbol):
            raise ValueError('Enter a U.S. stock ticker in Yahoo format, such as MSFT or BRK-B')
        if not isinstance(order_type, str):
            raise ValueError('Order type must be a string')
        details = dict(action=action, symbol=symbol, quantity=quantity)
        if order_type != 'market':
            details['order_type'] = order_type
        validation_reason = None
        try:
            terms = paper_orders.order_terms(action, order_type, limit_price, stop_price)
            details.update(terms)
        except ValueError as error:
            terms = {}
            validation_reason = str(error)
            details.update({k: v for k, v in (('limit_price', limit_price), ('stop_price', stop_price))
                            if v is not None})
        config = None
        if protection is not None or action == 'protect':
            try:
                if action not in ('buy', 'protect'):
                    raise ValueError('Attach protection to a buy or to an existing long position')
                config = paper_protection.normalize(protection)
                if not config:
                    raise ValueError('Choose a stop-loss, take-profit or trailing stop')
                details['protection'] = config
            except ValueError as error:
                validation_reason = str(error)
                details['protection'] = protection
        payload = json.dumps(details, sort_keys=True, allow_nan=False)
        timestamp = utc_datetime(submitted_at or self.clock()).isoformat()
        with self.transaction() as c:
            account = self._account(c, account_id)
            previous = paper_orders.prior_result(c, account_id, request_id, payload)
            if previous is not None:
                return previous
            if request_id.startswith('paper-exit:') or (request_id.startswith('automation:') and not automation_attempt_id):
                raise ValueError('This request ID is reserved for broker-generated orders')
            if not accept_new:
                raise ValueError('Replay session is closed; reopen replay to submit a new action')
            if replay_symbol is not None and symbol != replay_symbol:
                raise ValueError('Order ticker must match the replay ticker')
            if automation_attempt_id:
                from backend.automation import authorize_submission
                if (order_type != 'market' or limit_price is not None or stop_price is not None
                        or protection is not None or action == 'protect'):
                    raise ValueError('Reviewed automation authorizes market orders only')
                reason=authorize_submission(c,self,automation_attempt_id,account_id,action,symbol,quantity)
                if reason:
                    c.execute("UPDATE automation_attempts SET status='skipped',reason=? WHERE id=? AND status='reviewed'",(reason,automation_attempt_id))
                    return dict(status='skipped',rejection_reason=reason)
            shares = self._shares(c, account_id, symbol)
            if action in {'hold', 'wait'}:
                reason = validation_reason or ('Hold requires an existing position' if action == 'hold' and shares == 0 else
                          'Wait requires an empty position; use hold to keep shares' if action == 'wait' and shares else None)
                result = dict(status='rejected' if reason else 'no_order', action=action, rejection_reason=reason, order_id=None)
                c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,?)',
                          (account_id, request_id, payload, None, json.dumps(result)))
                if automation_attempt_id:
                    c.execute('UPDATE automation_attempts SET status=?,reason=? WHERE id=?',('skipped' if reason else 'no_order',reason,automation_attempt_id))
                return result
            reason = validation_reason
            valid = type(quantity) is int and 0 < quantity <= 2147483647
            if action in {'buy', 'sell', 'protect'} and not valid:
                reason = 'Quantity must be a positive whole number, at most 2147483647'
            elif action == 'close' and quantity is not None:
                reason = 'Close uses the entire position; omit quantity'
            elif action in {'sell', 'close'} and (shares == 0 or (action == 'sell' and quantity > shares)):
                reason = 'Cannot sell more shares than held'
            elif action == 'buy' and Decimal(account['cash']) <= 0:
                reason = 'Insufficient cash'
            order_quantity = shares if action == 'close' else quantity if valid else None
            cursor = after_receipt_id
            if cursor is None:
                # Live submissions may arrive before the worker has drained the
                # recorder. Replay may see only its own revealed receipt cursor.
                cursor = account['last_receipt_id'] if account['mode'] == 'replay' else self.market_cursor()
            if action == 'protect':
                if not reason and quantity > paper_protection.unprotected(c, account_id, symbol):
                    reason = 'Protection quantity exceeds the unprotected shares held'
                if reason:
                    result = dict(action=action, status='rejected', order_id=None, rejection_reason=reason)
                    c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,?)',
                              (account_id, request_id, payload, None, json.dumps(result)))
                    return result
                children = paper_protection.activate(c, account_id=account_id, symbol=symbol, quantity=quantity,
                    config=config, timestamp=timestamp, after_receipt_id=cursor, attach_request_id=request_id)
                c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,NULL)', (account_id, request_id, payload, children[0]))
                return dict(c.execute('SELECT * FROM paper_orders WHERE id=?', (children[0],)).fetchone())
            order = c.execute('''
                INSERT INTO paper_orders (account_id,request_id,symbol,side,quantity,submitted_at,
                                          after_receipt_id,status,rejection_reason,order_type,
                                          limit_price,stop_price,origin,protection_json)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ''', (account_id, request_id, symbol, action, order_quantity, timestamp, cursor,
                  'rejected' if reason else 'pending', reason, order_type,
                  terms.get('limit_price'), terms.get('stop_price'), 'automated' if automation_attempt_id else 'manual',
                  json.dumps(config, sort_keys=True) if config else None))
            c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,NULL)',
                      (account_id, request_id, payload, order.lastrowid))
            if automation_attempt_id:
                c.execute('UPDATE automation_attempts SET order_id=?,status=?,reason=? WHERE id=?',
                    (order.lastrowid,'skipped' if reason else 'pending',reason,automation_attempt_id))
            return dict(c.execute('SELECT * FROM paper_orders WHERE id=?', (order.lastrowid,)).fetchone())

    def cancel(self, account_id, *, request_id, order_id, submitted_at=None,
               accept_new=True, replay_symbol=None):
        paper_orders.validate_request_id(request_id)
        if type(order_id) is not int or not 0 < order_id <= 9223372036854775807:
            raise ValueError('Order ID must be a positive integer')
        payload = json.dumps(dict(action='cancel', order_id=order_id), sort_keys=True)
        timestamp = utc_datetime(submitted_at or self.clock()).isoformat()
        with self.transaction() as c:
            self._account(c, account_id)
            previous = paper_orders.prior_result(c, account_id, request_id, payload)
            if previous is not None:
                return previous
            if request_id.startswith(('paper-exit:', 'automation:')):
                raise ValueError('This request ID is reserved for broker-generated orders')
            if not accept_new:
                raise ValueError('Replay session is closed; reopen replay to cancel an order')
            order = c.execute('SELECT * FROM paper_orders WHERE account_id=? AND id=?',
                              (account_id, order_id)).fetchone()
            if not order or (replay_symbol is not None and replay_symbol != order['symbol']):
                raise ValueError('Order does not belong to the selected account and ticker')
            if order['status'] != 'pending':
                raise ValueError('Only pending orders can be cancelled')
            if order['protection_group_id'] is not None:
                paper_protection.cancel_group(c, order, 'Protection group cancelled by user', timestamp)
            else:
                paper_orders.cancel_order(c, order_id, 'Cancelled by user', timestamp)
            c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,NULL)', (account_id, request_id, payload, order_id))
            return dict(c.execute('SELECT * FROM paper_orders WHERE id=?', (order_id,)).fetchone())

    @staticmethod
    def receipt_quote(event):
        try:
            payload = event['payload']
            if not isinstance(payload, dict):
                return None
            price = paper_orders.observed_price(payload.get('price'))
            if (price is None or not stock_quote(payload) or event.get('repeat')
                    or event.get('supersedes') is not None):
                return None
            if not isinstance(event.get('source_time_utc'), str) or not isinstance(event.get('received_at_utc'), str):
                return None
            source, received = utc_datetime(event['source_time_utc']), utc_datetime(event['received_at_utc'])
            if source > received:
                return None
            sessions = exchange_sessions('NASDAQ', (source-timedelta(days=1)).date().isoformat(),
                                         (source+timedelta(days=1)).date().isoformat())
            for session in sessions:
                if session.opened <= source < session.closed:
                    return paper_orders.ReceiptQuote(price, paper_orders.observed_price(payload.get('bid')),
                        paper_orders.observed_price(payload.get('ask')), source, received, session.closed)
            return None
        except (ValueError, TypeError, InvalidOperation, OverflowError, KeyError):
            return None

    @staticmethod
    def eligible(event):
        quote = PaperBroker.receipt_quote(event)
        return quote.last if quote else None

    def observe(self, account_id, event):
        """FIFO fills on a newly delivered receipt; all state changes atomic."""
        quote = self.receipt_quote(event)
        with self.transaction() as c:
            account = self._account(c, account_id)
            if event['receipt_id'] <= account['last_receipt_id']:
                return
            c.execute('UPDATE paper_accounts SET last_receipt_id=? WHERE id=?', (event['receipt_id'], account_id))
            if quote is None:
                return
            cash = Decimal(account['cash'])
            candidates = c.execute('''SELECT id FROM paper_orders WHERE account_id=? AND status='pending'
                                       AND symbol=? AND after_receipt_id < ? ORDER BY id''',
                                   (account_id, event['payload']['id'], event['receipt_id'])).fetchall()
            for candidate in candidates:
                order = c.execute("SELECT * FROM paper_orders WHERE id=? AND status='pending'",
                                  (candidate['id'],)).fetchone()
                if order is None:
                    continue
                submitted = utc_datetime(order['submitted_at'])
                if quote.received < submitted or (order['order_type'] != 'market' and not quote.fresh_for(submitted)):
                    continue
                from backend.automation import before_fill,finish
                guard=before_fill(c,self,order,event)
                if guard:
                    paper_orders.cancel_order(c, order['id'], guard, event['received_at_utc'], event)
                    continue
                price, price_source = quote.executable(order['side'])
                if order['trailing_mode'] is not None:
                    order = paper_protection.adjust_trail(c, order, price, event, price_source=price_source)
                    if order['stop_price'] is None:
                        continue
                if not paper_orders.matches(c, order, event, price, price_source):
                    continue
                shares = self._shares(c, account_id, order['symbol'])
                quantity = shares if order['side'] == 'close' else order['quantity']
                cost = price * quantity
                reason = ('Insufficient cash at fill' if order['side'] == 'buy' and cash < cost else
                          'Insufficient shares at fill' if order['side'] != 'buy' and (quantity <= 0 or quantity > shares) else None)
                if reason:
                    c.execute("UPDATE paper_orders SET status='rejected',rejection_reason=? WHERE id=?", (reason, order['id']))
                    finish(c,order['id'],'skipped',reason)
                    continue
                buying = order['side'] == 'buy'
                cash = cash - cost if buying else cash + cost
                shares = shares + quantity if buying else shares - quantity
                c.execute('INSERT INTO paper_positions VALUES (?,?,?) ON CONFLICT(account_id,symbol) DO UPDATE SET shares=excluded.shares',
                          (account_id, order['symbol'], shares))
                c.execute('UPDATE paper_accounts SET cash=? WHERE id=?', (str(cash), account_id))
                c.execute("UPDATE paper_orders SET status='filled',quantity=? WHERE id=?", (quantity, order['id']))
                c.execute('''INSERT INTO paper_fills (order_id,quantity,price,fees,observation_id,receipt_id,
                             source_time_utc,executed_at,market_observation_json,price_source) VALUES (?,?,?,'0',?,?,?,?,?,?)''',
                          (order['id'], quantity, str(price), event['observation_id'], event['receipt_id'],
                           event['source_time_utc'], event['received_at_utc'], json.dumps(event['payload'], sort_keys=True),
                           price_source))
                fill = c.execute('SELECT * FROM paper_fills WHERE order_id=?', (order['id'],)).fetchone()
                pnl.record_fill(c, fill, order, str(cash))
                finish(c,order['id'],'filled',fill_id=fill['id'])
                if buying and order['protection_json']:
                    reference, reference_source = quote.executable('sell') if quote.fresh_for(submitted) else (None, None)
                    paper_protection.activate(c, account_id=account_id, symbol=order['symbol'], quantity=quantity,
                        config=json.loads(order['protection_json']), timestamp=event['received_at_utc'],
                        after_receipt_id=event['receipt_id'], parent_order_id=order['id'], event=event,
                        reference=reference, price_source=reference_source)
                if not buying:
                    if order['protection_group_id'] is not None:
                        paper_protection.cancel_siblings(c, order, event)
                    paper_protection.reconcile(c, account_id, order['symbol'], shares, event)

    def catch_up_live(self,account_id='live'):
        if not self.market.exists():
            return
        # Recorder callbacks, dashboard polling and the background broker may
        # all see the same receipts. Replay the live ledger in one serial pass.
        with self.receipt_lock:
            self._catch_up_receipts(account_id)

    def _catch_up_receipts(self, account_id):
        with closing(sqlite3.connect(self.path)) as c:
            c.row_factory = sqlite3.Row
            account = self._account(c, account_id)
            if account['mode'] == 'replay':
                raise ValueError('Replay accounts advance only through revealed receipts')
            cursor = account['last_receipt_id']
        with closing(sqlite3.connect(self.market.as_uri()+'?mode=ro', uri=True)) as c:
            rows = c.execute('''SELECT r.id,r.observation_id,r.received_at_utc,o.source_time_utc,o.payload_json,
                              o.supersedes_observation_id,(SELECT MIN(id) FROM receipts WHERE observation_id=o.id)
                              FROM receipts r CROSS JOIN observations o ON o.id=r.observation_id
                              WHERE r.id>? AND o.provider='yahoo' ORDER BY r.id''',
                             (cursor,)).fetchall()
        for row in rows:
            if utc_datetime(row[2]) > utc_datetime(self.clock()):
                break
            self.mark_live(as_of=row[2], receipt_limit=row[0],account_id=account_id)
            self.observe(account_id, dict(receipt_id=row[0], observation_id=row[1], received_at_utc=row[2],
                                     source_time_utc=row[3], payload=json.loads(row[4]), supersedes=row[5], repeat=row[0] != row[6]))
            cursor = row[0]

        now = utc_datetime(self.clock())
        key = cursor, now.replace(second=0, microsecond=0)
        if key != self.last_valuation.get(account_id):
            self.mark_live(as_of=now, receipt_limit=cursor, account_id=account_id)
            self.last_valuation[account_id] = key

    def mark_completed(self, account_id, snapshot, *, event_time, receipt_id):
        with self.transaction() as c:
            self._account(c, account_id)
            pnl.mark_completed(c, account_id, snapshot, event_time=utc_datetime(event_time).isoformat(), receipt_id=receipt_id)

    def mark_live(self, *, as_of, receipt_limit,account_id='live'):
        with closing(sqlite3.connect(self.path)) as c:
            positions = c.execute("""
                SELECT p.symbol, s.last_candle_time, s.last_fill_at FROM paper_positions p
                LEFT JOIN paper_pnl_state s USING (account_id,symbol)
                WHERE p.account_id=? AND p.shares>0 ORDER BY p.symbol
            """, (account_id,)).fetchall()
        if not positions:
            return
        # Immutable receipts let us check index safety once per newly visible row.
        # A cross-minute correction or non-UTC spelling requires full derivation.
        if receipt_limit > self.checked_receipt:
            with closing(sqlite3.connect(self.market.as_uri()+'?mode=ro', uri=True)) as market:
                rows = market.execute("""
                    SELECT o.ticker,o.source_time_utc,o.supersedes_observation_id
                    FROM receipts r CROSS JOIN observations o ON o.id=r.observation_id
                    WHERE r.id>? AND r.id<=? AND o.provider='yahoo'
                """, (self.checked_receipt, receipt_limit))
                for ticker, stamp, supersedes in rows:
                    if supersedes is not None or not indexed_source_time(stamp):
                        self.full_history_symbols.add(ticker)
            self.checked_receipt = receipt_limit
        for symbol, last_candle, last_fill in positions:
            boundary = None
            if last_fill and symbol not in self.full_history_symbols:
                # P&L consumes only completed closes, including revisions to the latest mark.
                boundary = max(utc_datetime(last_fill), utc_datetime(last_candle or last_fill))
                boundary = boundary.replace(second=0, microsecond=0)
            snapshot = history_response(symbol, source='observations', calendar='NASDAQ',
                                        database=self.market, as_of=as_of, receipt_limit=receipt_limit,
                                        quote_filter=stock_quote, source_minute_from=boundary)
            self.mark_completed(account_id, snapshot, event_time=as_of, receipt_id=receipt_limit)
