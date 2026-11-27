"""Durable conditional intent and account-scoped cancellation."""
from datetime import UTC, datetime, timedelta
from pathlib import Path
import tempfile
import unittest

from backend.paper import PaperBroker, RequestConflict


class OrderIntentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.broker = PaperBroker(Path(tmp.name) / 'state', Path(tmp.name) / 'market', clock=lambda: self.now)
        self.broker.create_account()

    def buy(self, key='buy', **options):
        return self.broker.execute('live', request_id=key, action='buy', quantity=1, **options)

    def test_valid_terms_retry_and_different_intent(self):
        for kind, terms in [('market', {}), ('limit', {'limit_price': 10}),
                            ('stop', {'stop_price': '10.0'}),
                            ('stop_limit', {'stop_price': 10, 'limit_price': '1.25e1'})]:
            with self.subTest(kind=kind):
                order = self.buy(kind, order_type=kind, **terms)
                self.assertEqual((order['status'], order['order_type'], order['origin']), ('pending', kind, 'manual'))
                self.assertEqual(order, self.buy(kind, order_type=kind, **terms))
                self.assertIsNone(order['triggered_at'])
        self.assertEqual(self.buy('limit', order_type='limit', limit_price='10.000')['limit_price'], '10')
        with self.assertRaises(RequestConflict):
            self.buy('limit', order_type='limit', limit_price=11)
        self.assertEqual(len(self.broker.snapshot()['orders']), 4)

    def test_invalid_terms_are_audited(self):
        cases = [('market', {'limit_price': 1}), ('limit', {}), ('stop_limit', {'limit_price': 2}),
                 ('stop', {'stop_price': True}), ('limit', {'limit_price': 'NaN'}),
                 ('stop', {'stop_price': 0}), ('stop', {'stop_price': '1E999999999'}),
                 ('limit', {'limit_price': '0.000000001'}), ('unknown', {})]
        for i, (kind, terms) in enumerate(cases):
            with self.subTest(kind=kind, terms=terms):
                order = self.buy(str(i), order_type=kind, **terms)
                self.assertEqual(order['status'], 'rejected')
                self.assertTrue(order['rejection_reason'])
                self.assertEqual(order, self.buy(str(i), order_type=kind, **terms))
        decision = self.broker.execute('live', request_id='wait', action='wait', order_type='limit', limit_price=3)
        self.assertEqual(decision['status'], 'rejected')
        self.assertIsNone(decision['order_id'])
        self.assertEqual(len(self.broker.snapshot()['orders']), len(cases))
        with self.assertRaisesRegex(ValueError, 'market orders only'):
            self.buy('ai', order_type='stop', stop_price=100, automation_attempt_id='not-authorized')

    def test_cancel_deduplicates_and_isolates_accounts(self):
        order_id = self.buy(order_type='stop_limit', stop_price=110, limit_price=100)['id']
        replay = self.broker.create_account('replay')
        with self.assertRaisesRegex(ValueError, 'belong'):
            self.broker.cancel(replay, request_id='cancel', order_id=order_id)
        with self.assertRaisesRegex(ValueError, 'closed'):
            self.broker.cancel('live', request_id='cancel', order_id=order_id, accept_new=False)
        with self.assertRaisesRegex(ValueError, 'belong'):
            self.broker.cancel('live', request_id='cancel', order_id=order_id, replay_symbol='MSFT')
        canceled = self.broker.cancel('live', request_id='cancel', order_id=order_id)
        self.assertEqual(canceled['status'], 'cancelled')
        self.assertTrue(canceled['cancellation_reason'])
        self.assertEqual(canceled, self.broker.cancel('live', request_id='cancel', order_id=order_id, accept_new=False))
        with self.assertRaises(RequestConflict):
            self.buy('cancel')
        self.assertEqual([e['event_type'] for e in self.broker.snapshot()['order_events']], ['cancelled'])

    def test_unmet_condition_cannot_execute_as_market(self):
        self.buy(order_type='limit', limit_price=50)
        stamp = (self.now + timedelta(seconds=1)).isoformat()
        self.broker.observe('live', dict(receipt_id=1, observation_id=1, received_at_utc=stamp,
             source_time_utc=stamp, payload={'id': 'AAPL', 'price': 100}))
        self.assertEqual(self.broker.snapshot()['fills'], [])
        self.assertEqual(self.broker.snapshot()['orders'][0]['status'], 'pending')
