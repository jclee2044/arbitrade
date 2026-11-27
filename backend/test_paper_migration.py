"""Upgrade a populated, pre-conditional-order SQLite ledger without rewriting history."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from backend.paper import PaperBroker, RequestConflict


# Frozen from the original broker, P&L and automation schema. Building the fixture
# must never invoke the broker under test or inherit its new schema defaults.
LEGACY_SCHEMA = """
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
CREATE TABLE IF NOT EXISTS paper_pnl_state (
    account_id TEXT NOT NULL REFERENCES paper_accounts(id), symbol TEXT NOT NULL,
    shares INTEGER NOT NULL, basis_exact TEXT NOT NULL, realized_exact TEXT NOT NULL,
    last_fill_at TEXT NOT NULL, last_candle_time TEXT, last_candle_price TEXT,
    candle_version INTEGER NOT NULL DEFAULT 0, last_mark_receipt INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(account_id,symbol)
);
CREATE TABLE IF NOT EXISTS paper_pnl_history (
    id INTEGER PRIMARY KEY, account_id TEXT NOT NULL REFERENCES paper_accounts(id),
    symbol TEXT NOT NULL, event_key TEXT NOT NULL, event_type TEXT NOT NULL,
    event_time TEXT NOT NULL, price_time TEXT, price_source TEXT NOT NULL, price TEXT,
    cash TEXT NOT NULL, shares INTEGER NOT NULL, average_cost TEXT,
    realized TEXT NOT NULL, unrealized TEXT, total TEXT,
    basis_exact TEXT NOT NULL, realized_exact TEXT NOT NULL, unrealized_exact TEXT,
    fill_id INTEGER UNIQUE REFERENCES paper_fills(id), candle_time TEXT, receipt_id INTEGER,
    UNIQUE(account_id,symbol,event_key)
);
CREATE TABLE IF NOT EXISTS automation_accounts (source_database TEXT PRIMARY KEY,account_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,requested_account TEXT NOT NULL,account_id TEXT NOT NULL,strategy TEXT NOT NULL,
  symbol TEXT NOT NULL,interval TEXT NOT NULL,short_window INTEGER NOT NULL,long_window INTEGER NOT NULL,
  started_at TEXT NOT NULL,enabled INTEGER NOT NULL,max_age INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS automation_attempts (
  id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES automation_runs(id),account_id TEXT NOT NULL,
  strategy TEXT NOT NULL,symbol TEXT NOT NULL,interval TEXT NOT NULL,candle_timestamp TEXT NOT NULL,
  cutoff TEXT NOT NULL,snapshot_id TEXT,decision_id TEXT UNIQUE,status TEXT NOT NULL,reason TEXT,
  order_id INTEGER UNIQUE,fill_id INTEGER,capture_error TEXT,created_at TEXT NOT NULL,
  UNIQUE(account_id,strategy,symbol,interval,candle_timestamp));
"""

SUBMITTED = '2026-11-10T15:01:00+00:00'
SOURCE = '2026-11-10T15:01:02+00:00'
EXECUTED = '2026-11-10T15:01:03+00:00'


def seed_legacy(c, market):
    c.execute('PRAGMA foreign_keys=ON')
    c.executescript(LEGACY_SCHEMA)
    for account, mode, quantity, order, fill, observation, receipt in [
        ('live', 'live', 2, 19, 41, 62, 83),
        ('replay-historical', 'replay', 3, 23, 47, 62, 83),
    ]:
        cash = str(1000 - 100 * quantity)
        basis = str(100 * quantity)
        c.execute('INSERT INTO paper_accounts VALUES (?,?,?,?,?,?)',
                  (account, mode, str(market), cash, SUBMITTED, receipt))
        c.execute('INSERT INTO paper_positions VALUES (?,?,?)', (account, 'AAPL', quantity))
        c.execute('INSERT INTO paper_orders VALUES (?,?,?,?,?,?,?,?,?,?)',
                  (order, account, 'buy-1', 'AAPL', 'buy', quantity, SUBMITTED, receipt - 1, 'filled', None))
        intent = json.dumps(dict(action='buy', quantity=quantity, symbol='AAPL'), sort_keys=True)
        c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,NULL)', (account, 'buy-1', intent, order))
        c.execute('INSERT INTO paper_fills VALUES (?,?,?,?,?,?,?,?,?,?)',
                  (fill, order, quantity, '100', '0', observation, receipt, SOURCE, EXECUTED,
                   '{"id":"AAPL","price":100}'))
        c.execute('INSERT INTO paper_pnl_state VALUES (?,?,?,?,?,?,NULL,NULL,0,0)',
                  (account, 'AAPL', quantity, basis, '0', EXECUTED))
        c.execute('INSERT INTO paper_pnl_history VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)',
                  (fill + 5, account, 'AAPL', f'fill:{fill}', 'fill', EXECUTED, SOURCE,
                   f'Fill · order {order} · observation {observation}', '100', cash, quantity, '100',
                   '0', '0', '0', basis, '0', '0', fill, receipt))
    candle = '2026-11-10T15:02:00+00:00'
    end = '2026-11-10T15:03:00+00:00'
    c.execute('INSERT INTO paper_pnl_history VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
              (59, 'live', 'AAPL', f'candle:1m:{candle}:receipt:84:price:105', 'valuation', end, end,
               'Completed 1m candle close', '105', '800', 2, '100', '0', '10', '10',
               '200', '0', '10', None, candle, 84))
    c.execute("""UPDATE paper_pnl_state SET last_candle_time=?,last_candle_price='105',
                 candle_version=1,last_mark_receipt=84 WHERE account_id='live'""", (candle,))
    c.execute("UPDATE paper_accounts SET last_receipt_id=84 WHERE id='live'")
    for order_id, request_id, status, reason in [(61, 'next-sell', 'pending', None),
                                                 (65, 'stopped-sell', 'cancelled', 'automation_stopped')]:
        c.execute('INSERT INTO paper_orders VALUES (?,?,?,?,?,?,?,?,?,?)',
                  (order_id, 'live', request_id, 'AAPL', 'sell', 1, end, 84, status, reason))
        intent = json.dumps(dict(action='sell', quantity=1, symbol='AAPL'), sort_keys=True)
        c.execute('INSERT INTO paper_requests VALUES (?,?,?,?,NULL)', ('live', request_id, intent, order_id))
    wait_intent = json.dumps(dict(action='wait', symbol='AAPL', quantity=None), sort_keys=True)
    wait_result = json.dumps(dict(status='no_order', action='wait', rejection_reason=None, order_id=None))
    c.execute('INSERT INTO paper_requests VALUES (?,?,?,NULL,?)', ('live', 'prior-wait', wait_intent, wait_result))
    c.execute("INSERT INTO automation_runs VALUES ('r','live','live','sma-v1:20:50','AAPL','1m',20,50,?,0,30)",
              (SUBMITTED,))
    c.execute("""INSERT INTO automation_attempts VALUES
        ('a','r','live','sma-v1:20:50','AAPL','1m',?,?,'snapshot','decision','filled',NULL,19,41,NULL,?)""",
        (SUBMITTED, SUBMITTED, SUBMITTED))
    c.execute("""INSERT INTO automation_attempts VALUES
        ('b','r','live','sma-v1:20:50','AAPL','1m',?,?,'snapshot-b','decision-b','skipped',
         'automation_stopped',65,NULL,NULL,?)""", (candle, end, end))


def history_in(c, columns):
    return {table: c.execute(f'SELECT {fields} FROM {table} ORDER BY rowid').fetchall()
            for table, fields in columns.items()}


class PaperMigrationTests(unittest.TestCase):
    def test_two_upgrades_preserve_history_and_original_request_contract(self):
        with tempfile.TemporaryDirectory() as root:
            database, market = Path(root) / 'paper.db', Path(root) / 'quotes.db'
            with closing(sqlite3.connect(database)) as c, c:
                seed_legacy(c, market)
                tables = [row[0] for row in c.execute("SELECT name FROM sqlite_schema WHERE type='table'")]
                columns = {table: ','.join(row[1] for row in c.execute(f'PRAGMA table_info({table})'))
                           for table in tables}
                original = history_in(c, columns)
            for boot in (1, 2):
                with self.subTest(boot=boot):
                    broker = PaperBroker(database, market)
                    for account, quantity, order, fill, origin in [
                        ('live', 2, 19, 41, 'automated'),
                        ('replay-historical', 3, 23, 47, 'manual'),
                    ]:
                        state = broker.snapshot(account)
                        expected_ids = [19, 61, 65] if account == 'live' else [23]
                        self.assertEqual([row['id'] for row in state['orders']], expected_ids)
                        self.assertEqual([row['id'] for row in state['fills']], [fill])
                        # A closed replay still permits a retry of the original intent.
                        result = broker.execute(account, request_id='buy-1', action='buy',
                                                quantity=quantity, accept_new=False)
                        self.assertEqual((result['id'], result['status'], result['order_type'], result['origin']),
                                         (order, 'filled', 'market', origin))
                        self.assertEqual(state['fills'][0]['price_source'], 'last')
                        with self.assertRaises(RequestConflict):
                            broker.execute(account, request_id='buy-1', action='buy', quantity=quantity + 1)
                    self.assertEqual(broker.execute('live', request_id='prior-wait', action='wait')['status'], 'no_order')
                    pending, cancelled = broker.snapshot('live')['orders'][1:]
                    self.assertEqual((pending['status'], pending['order_type'], pending['origin']),
                                     ('pending', 'market', 'manual'))
                    self.assertEqual((cancelled['status'], cancelled['cancellation_reason'], cancelled['origin']),
                                     ('cancelled', 'automation_stopped', 'automated'))
                    with closing(sqlite3.connect(database)) as c:
                        self.assertEqual(c.execute('PRAGMA foreign_key_check').fetchall(), [])
                        self.assertEqual(history_in(c, columns), original)
