"""Deterministic order-price and lifecycle checks through the stored receipt reader."""
from datetime import UTC, datetime, timedelta
from pathlib import Path
import tempfile
import unittest

from backend.observations import ObservationStore
from backend.paper import PaperBroker


class ConditionalOrders(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.market = Path(directory) / 'market'
        self.ledger = Path(directory) / 'ledger'
        self.now = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.store = self.enterContext(ObservationStore(self.market))
        self.restart()

    def restart(self):
        self.broker = PaperBroker(self.ledger, self.market, clock=lambda: self.now)
        self.broker.create_account()
        self.broker.catch_up_live()

    def order(self, key, side='buy', quantity=1, order_type='market', **terms):
        order = self.broker.execute('live', request_id=key, action=side, quantity=quantity,
                                    order_type=order_type, after_receipt_id=self.broker.market_cursor(), **terms)
        self.assertEqual(order['status'], 'pending', order.get('rejection_reason'))
        return order['id']

    def quote(self, price, **sides):
        self.now += timedelta(seconds=1)
        receipt = self.store.record(dict(id='AAPL', time=int(self.now.timestamp()*1000), price=price,
                                         test_data=True, **sides), self.now, source_time_utc=self.now.isoformat())
        self.broker.catch_up_live()
        return receipt['receipt_id']

    def fills(self):
        return [(row['order_id'], row['price'], row['price_source']) for row in self.broker.snapshot()['fills']]

    def test_limits_require_executable_side_and_improve_price(self):
        buy = self.order('enter', order_type='limit', limit_price=100)
        self.quote(99, bid=98, ask=101)
        self.assertEqual(self.fills(), [])
        self.quote(102, bid=94, ask=96)
        self.assertEqual(self.fills(), [(buy, '96', 'ask')])
        sell = self.order('exit', 'sell', order_type='limit', limit_price=105)
        self.quote(111, bid=102, ask=111)
        self.assertEqual(len(self.fills()), 1)
        self.quote(104, bid=108, ask=110)
        self.assertEqual(self.fills(), [(buy, '96', 'ask'), (sell, '108', 'bid')])

    def test_breakout_and_sell_stop_fill_at_gapped_executable_quotes(self):
        buy = self.order('breakout', order_type='stop', stop_price=100)
        self.quote(120, bid=94, ask=98)
        self.assertEqual(self.fills(), [])
        entry_receipt = self.quote(99, bid=105, ask=107)
        sell = self.order('stop-loss', 'sell', order_type='stop', stop_price=95)
        self.quote(80, bid=96, ask=98)
        self.assertEqual(len(self.fills()), 1)
        exit_receipt = self.quote(99, bid=84, ask=88)
        state = self.broker.snapshot()
        self.assertEqual(self.fills(), [(buy, '107', 'ask'), (sell, '84', 'bid')])
        for order, fill, receipt in zip(state['orders'], state['fills'], (entry_receipt, exit_receipt)):
            self.assertEqual(order['triggered_at'], fill['executed_at'])
            self.assertEqual(order['trigger_receipt_id'], receipt)
            self.assertEqual(fill['receipt_id'], receipt)
            self.assertEqual(order['trigger_observation_id'], fill['observation_id'])

    def test_buy_stop_limit_latches_on_gap_and_fills_below_stop_after_restart(self):
        buy = self.order('breakout', order_type='stop_limit', stop_price=100, limit_price=102)
        self.quote(99)
        self.assertIsNone(self.broker.snapshot()['orders'][0]['triggered_at'])
        trigger_receipt = self.quote(105)
        pending = self.broker.snapshot()['orders'][0]
        self.assertEqual((pending['status'], pending['trigger_receipt_id']), ('pending', trigger_receipt))
        self.assertEqual(self.fills(), [])
        self.restart()
        self.quote(104)
        self.assertEqual(self.broker.snapshot()['orders'][0], pending)
        fill_receipt = self.quote(95)
        self.assertEqual(self.fills(), [(buy, '95', 'last')])
        state = self.broker.snapshot()
        self.assertEqual(state['fills'][0]['receipt_id'], fill_receipt)
        self.assertEqual(state['orders'][0]['trigger_receipt_id'], trigger_receipt)

    def test_sell_stop_limit_cannot_fill_below_floor_and_latched_order_can_cancel(self):
        buy = self.order('enter', quantity=2)
        self.quote(100)
        sell = self.order('exit', 'sell', order_type='stop_limit', stop_price=95, limit_price=90)
        cancel_id = self.order('reconsider', 'sell', order_type='stop_limit', stop_price=95, limit_price=92)
        self.quote(96)
        self.assertIsNone(self.broker.snapshot()['orders'][-1]['triggered_at'])
        trigger_receipt = self.quote(85)
        self.assertEqual(self.fills(), [(buy, '100', 'last')])
        cancelled = self.broker.cancel('live', request_id='cancel-exit', order_id=cancel_id)
        self.assertEqual((cancelled['status'], cancelled['trigger_receipt_id']), ('cancelled', trigger_receipt))
        self.quote(102)
        self.assertEqual(self.fills(), [(buy, '100', 'last'), (sell, '102', 'last')])
        self.assertEqual(self.broker.snapshot()['positions'][0]['shares'], 1)

    def test_equal_threshold_can_activate_and_fill_stop_limit_on_one_receipt(self):
        buy = self.order('entry', order_type='stop_limit', stop_price=101, limit_price=101)
        self.quote(100, bid=99, ask=101)
        sell = self.order('exit', 'sell', order_type='stop_limit', stop_price=95, limit_price=95)
        self.quote(96, bid=95, ask=97)
        self.assertEqual(self.fills(), [(buy, '101', 'ask'), (sell, '95', 'bid')])
        state = self.broker.snapshot()
        for order, fill in zip(state['orders'], state['fills']):
            self.assertEqual(order['trigger_receipt_id'], fill['receipt_id'])

    def test_competing_cash_and_shares_are_rechecked_in_creation_order(self):
        first = self.order('buy-first', quantity=7, order_type='stop', stop_price=100)
        self.order('buy-second', quantity=4, order_type='limit', limit_price=100)
        self.quote(100)
        self.assertEqual(self.broker.snapshot()['orders'][1]['rejection_reason'], 'Insufficient cash at fill')
        sell = self.order('sell-first', 'sell', quantity=5, order_type='limit', limit_price=100)
        self.order('sell-second', 'sell', quantity=4, order_type='stop', stop_price=100)
        self.quote(100)
        state = self.broker.snapshot()
        self.assertEqual(self.fills(), [(first, '100', 'last'), (sell, '100', 'last')])
        self.assertEqual(state['orders'][3]['rejection_reason'], 'Insufficient shares at fill')
        self.assertEqual((state['account']['cash'], state['positions'][0]['shares']), ('800', 2))

    def test_absent_partial_invalid_and_crossed_pairs_use_disclosed_last_trade(self):
        for index, sides in enumerate(({}, {'bid': 30}, {'ask': 32}, {'bid': True, 'ask': 40},
                                       {'bid': 40, 'ask': 35}, {'bid': 31, 'ask': 'bad'},
                                       {'bid': -1, 'ask': 40})):
            with self.subTest(sides=sides):
                order_id = self.order(f'fallback-{index}', order_type='limit', limit_price=25)
                self.quote(20, **sides)
                self.assertIn((order_id, '20', 'last'), self.fills())
