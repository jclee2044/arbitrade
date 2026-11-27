"""Receipt eligibility, atomic stop activation and durable replay boundaries."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
import sqlite3
import tempfile
import unittest

from backend.observations import ObservationStore
from backend.paper import PaperBroker


class ConditionalReceiptTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / 'state.sqlite3'
        self.market = Path(directory.name) / 'market.sqlite3'
        self.now = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.store = ObservationStore(self.market)
        self.addCleanup(self.store.close)
        self.broker = self.restart()
        self.broker.create_account()

    def restart(self):
        return PaperBroker(self.database, self.market, clock=lambda: self.now)

    def buy_stop(self, account='live', **kwargs):
        return self.broker.execute(account, request_id='breakout', action='buy', quantity=2,
                                   order_type='stop', stop_price='100', submitted_at=self.now,
                                   after_receipt_id=0, **kwargs)

    def record(self, source, received=None, *, provider='yahoo', supersedes=None, **fields):
        received = received or source
        self.now = received
        payload = dict(id='AAPL', price=101, time=int(source.timestamp() * 1000), test_data=True)
        payload.update(fields)
        result = self.store.record(payload, received, source_time_utc=source.isoformat(),
                                   provider=provider, supersedes_id=supersedes)
        return dict(receipt_id=result['receipt_id'], observation_id=result['observation_id'],
                    received_at_utc=received.isoformat(timespec='microseconds'), source_time_utc=source.isoformat(),
                    payload=payload, repeat=result['exact_repeat'], supersedes=supersedes)

    def assert_untriggered(self, account='live'):
        state = self.broker.snapshot(account)
        order, = state['orders']
        self.assertEqual(order['status'], 'pending')
        self.assertIsNone(order['trigger_receipt_id'])
        self.assertEqual(state['fills'], [])
        self.assertEqual(state['account']['cash'], '1000')

    def test_eligible_provider_symbol_currency_asset_time_and_first_receipt(self):
        start = self.now
        def t(seconds):
            return start + timedelta(seconds=seconds)

        # At tied timestamps, receipt ID distinguishes the pre-request observation.
        # Repeating that exact payload later must also keep the order pending.
        prior = self.record(start)
        self.now = start
        self.broker.execute('live', request_id='breakout', action='buy', quantity=2,
                            order_type='stop', stop_price='100', submitted_at=start,
                            after_receipt_id=prior['receipt_id'])
        self.broker.catch_up_live()
        self.assert_untriggered()
        # Receipt ids after submission still require valid source, receipt and quote context.
        cases = [
            ('archived provider', t(1), t(1), {'provider': 'downloaded_bar'}),
            ('other ticker', t(2), t(2), {'id': 'MSFT'}),
            ('foreign currency', t(3), t(3), {'currency': 'CAD'}),
            ('index', t(4), t(4), {'quote_type': 9}),
            ('bad last price', t(5), t(5), {'price': 0}),
            ('future source', t(8), t(7), {}),
            ('late pre-submission source', t(-0.5), t(9), {}),
            ('repeat of earlier valid payload', start, t(10), {}),
            ('correction', t(11), t(11), {'supersedes': prior['observation_id']}),
            ('too old by one microsecond', t(12), t(42.000001), {}),
        ]
        for name, source, received, fields in cases:
            with self.subTest(name=name):
                event = self.record(source, received, **fields)
                if name.startswith('repeat'):
                    self.assertTrue(event['repeat'])
                self.broker.catch_up_live()
                self.assert_untriggered()
        event = self.record(t(20), t(50))  # age 30 seconds is inclusive
        self.broker.catch_up_live()
        state = self.broker.snapshot()
        order, = state['orders']
        fill, = state['fills']
        self.assertEqual((order['trigger_receipt_id'], fill['receipt_id']), (event['receipt_id'], event['receipt_id']))
        self.assertEqual((fill['price_source'], fill['executed_at'], fill['source_time_utc']),
                         ('last', event['received_at_utc'], event['source_time_utc']))

    def test_half_day_close_excludes_delayed_print_and_order_survives_until_open(self):
        # On Black Friday 2026, NASDAQ closed at 18:00 UTC. A 2-second-old
        # regular-session print reaching the broker after that close cannot trigger.
        closed = datetime(2026, 11, 27, 18, tzinfo=UTC)
        self.now = closed - timedelta(seconds=15)
        self.buy_stop()
        self.record(closed - timedelta(seconds=2), closed)
        self.broker.catch_up_live()
        self.assert_untriggered()
        self.record(closed)
        self.broker.catch_up_live()
        self.assert_untriggered()
        next_open = datetime(2026, 11, 30, 14, 30, tzinfo=UTC)
        self.record(next_open - timedelta(seconds=1))
        self.broker.catch_up_live()
        self.assert_untriggered()
        opened = self.record(next_open)
        self.broker.catch_up_live()
        self.assertEqual(self.broker.snapshot()['fills'][0]['receipt_id'], opened['receipt_id'])

    def test_trigger_fill_and_cursor_rollback_retry_and_duplicate_delivery(self):
        order = self.buy_stop()
        before = self.broker.snapshot()
        received = self.now + timedelta(seconds=1)
        event = self.record(received, bid=100, ask=103)
        with closing(sqlite3.connect(self.database)) as c, c:
            c.execute("""CREATE TRIGGER fail_accounting BEFORE INSERT ON paper_pnl_history
                         BEGIN SELECT RAISE(ABORT,'fixture after fill'); END""")
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'fixture after fill'):
            self.broker.catch_up_live()
        self.assertEqual(self.broker.snapshot(), before)
        with closing(sqlite3.connect(self.database)) as c, c:
            self.assertEqual(c.execute('SELECT count(*) FROM paper_order_events WHERE receipt_id=?',
                                       (event['receipt_id'],)).fetchone()[0], 0)
            c.execute('DROP TRIGGER fail_accounting')
        self.broker = self.restart()
        self.broker.catch_up_live()
        self.broker.observe('live', event)
        self.broker.catch_up_live()
        after = self.broker.snapshot()
        self.assertEqual((after['account']['cash'], after['account']['last_receipt_id']), ('794', event['receipt_id']))
        fill, = after['fills']
        trigger = after['orders'][0]
        self.assertEqual((trigger['trigger_receipt_id'], trigger['trigger_observation_id']),
                         (event['receipt_id'], event['observation_id']))
        self.assertEqual((fill['order_id'], fill['price'], fill['price_source']), (order['id'], '103', 'ask'))
        self.assertEqual(len(after['pnl_history']), 1)
        with closing(sqlite3.connect(self.database)) as c:
            self.assertEqual(c.execute("""SELECT count(*) FROM paper_order_events WHERE order_id=?
                AND event_type='triggered' AND receipt_id=?""", (order['id'], event['receipt_id'])).fetchone()[0], 1)

    def test_saved_future_cannot_trigger_replay_until_revealed(self):
        start = self.now
        lower = self.record(start + timedelta(seconds=1), price=99)
        breakout = self.record(start + timedelta(seconds=2), price=104)
        self.now = start
        replay = self.broker.create_account('replay', now=start)
        self.buy_stop(replay, replay_symbol='AAPL')
        self.assert_untriggered(replay)
        with self.assertRaisesRegex(ValueError, 'Replay accounts advance only through revealed receipts'):
            self.broker.catch_up_live(replay)
        self.broker.observe(replay, lower)
        self.assert_untriggered(replay)
        self.broker.observe(replay, breakout)
        self.broker.observe(replay, breakout)
        fills = self.broker.snapshot(replay)['fills']
        self.assertEqual([(f['receipt_id'], f['quantity'], f['price']) for f in fills],
                         [(breakout['receipt_id'], 2, '104')])
        self.assertEqual(self.broker.snapshot('live')['fills'], [])
