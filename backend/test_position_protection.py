"""Position protection on deterministic receipts in isolated live/replay ledgers."""
from contextlib import closing
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
import sqlite3
import tempfile
import unittest

from backend.observations import ObservationStore
from backend.paper import PaperBroker


class PositionProtectionTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.ledger = Path(directory) / 'ledger'
        self.market = Path(directory) / 'observations'
        self.store = self.enterContext(ObservationStore(self.market))
        self.now = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.account = 'live'
        self.restart()

    def restart(self):
        self.broker = PaperBroker(self.ledger, self.market, clock=lambda: self.now)
        self.broker.create_account()

    def submit(self, key, action='buy', quantity=1, **terms):
        return self.broker.execute(self.account, request_id=key, action=action,
                                   quantity=quantity, **terms)

    def record(self, price, *, age_seconds=0, **sides):
        self.now += timedelta(seconds=1)
        source = self.now - timedelta(seconds=age_seconds)
        payload = dict(id='AAPL', time=int(source.timestamp()*1000), test_data=True, price=price, **sides)
        ids = self.store.record(payload, self.now, source_time_utc=source.isoformat())
        return dict(receipt_id=ids['receipt_id'], observation_id=ids['observation_id'], payload=payload,
                    received_at_utc=self.now.isoformat(timespec='microseconds'), source_time_utc=source.isoformat())

    def quote(self, price, **sides):
        event = self.record(price, **sides)
        self.broker.catch_up_live()
        return event

    def state(self):
        return self.broker.snapshot(self.account)

    def exits(self):
        return [row for row in self.state()['orders'] if row['origin'] == 'protective']

    def fills(self):
        return [(row['quantity'], row['price'], row['price_source']) for row in self.state()['fills']]

    def test_bracket_waits_for_entry_and_for_a_later_exit_receipt(self):
        terms = dict(order_type='limit', limit_price=100, protection={'stop_loss': 95, 'take_profit': 120})
        parent = self.submit('entry', quantity=3, **terms)
        self.quote(115)
        self.assertEqual(self.exits(), [])
        event = self.quote(90, bid=89, ask=91)
        self.assertEqual(self.fills(), [(3, '91', 'ask')])
        legs = self.exits()
        self.assertEqual(len(legs), 2)
        self.assertEqual({o['protection_role'] for o in legs}, {'stop_loss', 'take_profit'})
        self.assertEqual({o['parent_order_id'] for o in legs}, {parent['id']})
        self.assertEqual({o['quantity'] for o in legs}, {3})
        self.assertEqual({o['status'] for o in legs}, {'pending'})
        self.assertEqual({o['after_receipt_id'] for o in legs}, {event['receipt_id']})
        self.assertEqual(len({o['protection_group_id'] for o in legs}), 1)
        self.broker.observe('live', event)
        self.submit('entry', quantity=3, **terms)
        self.assertEqual(legs, self.exits())
        self.quote(85, bid=84, ask=87)
        self.assertEqual(self.fills(), [(3, '91', 'ask'), (3, '84', 'bid')])
        self.assertEqual({o['protection_role']: o['status'] for o in self.exits()},
                         {'stop_loss': 'filled', 'take_profit': 'cancelled'})
        self.assertEqual(self.state()['positions'][0]['shares'], 0)

    def test_take_profit_cancels_trailing_sibling(self):
        self.submit('entry', quantity=2, protection=dict(take_profit='110', trailing_mode='percent', trailing_distance=5))
        self.quote(100)
        self.quote(115)
        self.assertEqual(self.fills(), [(2, '100', 'last'), (2, '115', 'last')])
        self.assertEqual({o['protection_role']: o['status'] for o in self.exits()},
                         {'trailing_stop': 'cancelled', 'take_profit': 'filled'})
        self.quote(70)
        self.assertEqual(len(self.fills()), 2)

    def test_cancelled_parent_never_activates_its_bracket(self):
        config = dict(order_type='stop', stop_price='110', protection=dict(stop_loss=95, take_profit=125))
        parent = self.submit('breakout', **config)
        self.quote(105)
        self.assertEqual(self.exits(), [])
        cancelled = self.broker.cancel('live', request_id='cancel-breakout', order_id=parent['id'])
        self.restart()
        self.quote(112)
        self.quote(130)
        self.assertEqual(self.submit('breakout', **config), cancelled)
        self.assertEqual(self.state()['orders'], [cancelled])
        self.assertEqual(self.fills(), [])
        self.assertEqual(self.state()['account']['cash'], '1000')

    def test_delayed_market_fill_defers_trailing_reference_until_a_fresh_receipt(self):
        self.submit('entry', protection=dict(trailing_mode='dollars', trailing_distance=5))
        self.now += timedelta(seconds=40)
        self.quote(100, age_seconds=35)
        self.assertEqual(self.fills(), [(1, '100', 'last')])
        self.restart()
        self.now += timedelta(seconds=40)
        self.quote(150, age_seconds=35)
        leg, = self.exits()
        self.assertEqual((leg['status'], leg['high_water_mark'], leg['stop_price']), ('pending', None, None))
        first_fresh = self.quote(80)
        self.quote(160, age_seconds=35)
        self.quote(60, age_seconds=35)
        leg, = self.exits()
        self.assertEqual((leg['status'], leg['high_water_mark'], leg['stop_price']), ('pending', '80', '75'))
        adjustments = [e for e in self.state()['order_events'] if e['event_type'] == 'trail_adjusted']
        self.assertEqual([e['receipt_id'] for e in adjustments], [first_fresh['receipt_id']])
        self.quote(74)
        self.assertEqual(self.fills(), [(1, '100', 'last'), (1, '74', 'last')])

    def test_dollar_distance_larger_than_reference_starts_at_zero_then_ratchets(self):
        self.submit('entry', protection=dict(trailing_mode='dollars', trailing_distance=10))
        self.quote(6)
        self.assertEqual(self.exits()[0]['stop_price'], '0')
        self.quote(2)
        self.assertEqual(self.fills(), [(1, '6', 'last')])
        self.quote(14)
        leg, = self.exits()
        self.assertEqual((leg['high_water_mark'], leg['stop_price']), ('14', '4'))
        self.quote(3)
        self.assertEqual(self.fills(), [(1, '6', 'last'), (1, '3', 'last')])

    def test_dollar_trail_uses_bid_and_persists_watermark_across_restart(self):
        self.submit('entry', protection=dict(trailing_mode='dollars', trailing_distance='5', take_profit=180))
        self.quote(105, bid=100, ask=106)

        def trail():
            return next(o for o in self.exits() if o['protection_role'] == 'trailing_stop')

        def values():
            return tuple(Decimal(trail()[field]) for field in ('high_water_mark', 'stop_price'))

        self.assertEqual(values(), (100, 95))
        self.quote(120, bid=115, ask=119)
        self.assertEqual(values(), (115, 110))
        self.restart()
        self.assertEqual(values(), (115, 110))
        self.assertEqual(self.broker.tracked_symbols(), {'AAPL'})
        self.quote(112, bid=111, ask=114)
        self.assertEqual(values(), (115, 110))
        self.quote(112, bid=104, ask=113)
        self.assertEqual(self.fills(), [(1, '106', 'ask'), (1, '104', 'bid')])
        self.assertEqual(trail()['status'], 'filled')
        self.assertEqual(next(o for o in self.exits() if o['protection_role'] == 'take_profit')['status'], 'cancelled')
        adjustments = [e for e in self.state()['order_events']
                       if e['event_type'] == 'trail_adjusted' and e['order_id'] == trail()['id']]
        self.assertEqual(len(adjustments), 1)
        self.assertEqual((adjustments[0]['receipt_id'], adjustments[0]['observation_id']), (2, 2))

    def test_existing_position_percent_trail_arms_on_next_reference_and_ratchets(self):
        self.submit('entry', quantity=4)
        self.quote(100)
        params = dict(protection={'trailing_mode': 'percent', 'trailing_distance': '10'})
        self.submit('protect', 'protect', quantity=3, **params)
        self.submit('protect', 'protect', quantity=3, **params)
        leg, = self.exits()
        self.assertIsNone(leg['high_water_mark'])
        self.quote(80)
        self.assertEqual(Decimal(self.exits()[0]['stop_price']), 72)
        self.quote(120)
        self.assertEqual(Decimal(self.exits()[0]['stop_price']), 108)
        self.quote(112)
        self.assertEqual(Decimal(self.exits()[0]['stop_price']), 108)
        self.quote(108)
        self.assertEqual(self.fills(), [(4, '100', 'last'), (3, '108', 'last')])
        self.assertEqual(self.state()['positions'][0]['shares'], 1)

    def test_manual_reduction_resizes_newest_group_and_close_cancels_remainder(self):
        self.submit('ten', quantity=10)
        self.quote(50)
        config = dict(protection={'stop_loss': 40, 'take_profit': 70})
        self.submit('oldest', 'protect', quantity=4, **config)
        self.submit('newest', 'protect', quantity=4, **config)
        old_stop, old_target, new_stop, new_target = self.exits()
        self.assertEqual(old_stop['protection_group_id'], old_target['protection_group_id'])
        self.assertEqual(new_stop['protection_group_id'], new_target['protection_group_id'])
        self.assertNotEqual(old_stop['protection_group_id'], new_stop['protection_group_id'])
        self.submit('sell-four', 'sell', quantity=4)
        self.quote(50)
        self.assertEqual([o['quantity'] for o in self.exits()], [4, 4, 2, 2])
        self.submit('close', 'close', quantity=None)
        self.quote(55)
        self.assertEqual({o['status'] for o in self.exits()}, {'cancelled'})
        self.quote(80)
        self.assertEqual(self.fills(), [(10, '50', 'last'), (4, '50', 'last'), (6, '55', 'last')])
        self.assertEqual(self.broker.tracked_symbols(), set())

    def test_manual_cancel_of_one_exit_ends_only_its_group(self):
        self.submit('five', quantity=5)
        self.quote(100)
        config = dict(protection={'stop_loss': 90, 'take_profit': 110})
        self.submit('first', 'protect', quantity=2, **config)
        self.submit('second', 'protect', quantity=3, **config)
        self.broker.cancel('live', request_id='remove-first', order_id=self.exits()[0]['id'])
        self.assertEqual([o['status'] for o in self.exits()], ['cancelled', 'cancelled', 'pending', 'pending'])
        self.quote(80)
        self.assertEqual(self.fills(), [(5, '100', 'last'), (3, '80', 'last')])
        self.assertEqual(self.state()['positions'][0]['shares'], 2)

    def test_an_earlier_manual_sell_shrinks_protective_fill_on_the_same_receipt(self):
        self.submit('entry', quantity=5)
        self.quote(100)
        self.submit('independent-limit', 'sell', quantity=3, order_type='limit', limit_price=80)
        self.submit('bracket', 'protect', quantity=5, protection={'stop_loss': 90, 'take_profit': 110})
        event = self.quote(85)
        exits = self.exits()
        self.assertEqual([(o['status'], o['quantity']) for o in exits], [('filled', 2), ('cancelled', 2)])
        self.assertEqual(self.fills(), [(5, '100', 'last'), (3, '85', 'last'), (2, '85', 'last')])
        self.assertEqual({f['receipt_id'] for f in self.state()['fills'][1:]}, {event['receipt_id']})
        self.assertEqual(self.state()['account']['cash'], '925')

    def test_overlapping_excess_or_incompatible_protection_is_rejected_without_child_orders(self):
        self.submit('four', quantity=4)
        self.quote(100)
        self.submit('three', 'protect', quantity=3, protection={'stop_loss': 90})
        for key, quantity, config in (
            ('overlap', 2, {'take_profit': 120}),
            ('mutually-exclusive', 1, {'stop_loss': 90, 'trailing_mode': 'dollars', 'trailing_distance': 5}),
            ('zero-percent', 1, {'trailing_mode': 'percent', 'trailing_distance': 0}),
            ('missing-distance', 1, {'trailing_mode': 'percent'}),
        ):
            with self.subTest(key=key):
                rejected = self.submit(key, 'protect', quantity=quantity, protection=config)
                self.assertEqual(rejected['status'], 'rejected')
                self.assertTrue(rejected['rejection_reason'])
                self.assertEqual(rejected, self.submit(key, 'protect', quantity=quantity, protection=config))
                self.assertEqual(len(self.exits()), 1)
        rejected_buy = self.submit('invalid-bracket', protection={'trailing_mode': 'dollars'})
        self.assertEqual(rejected_buy['status'], 'rejected')
        self.quote(110)
        self.assertEqual(self.fills(), [(4, '100', 'last')])

    def test_sibling_cancellation_failure_rolls_back_exit_then_duplicate_delivery_is_safe(self):
        self.submit('entry', quantity=5, protection={'stop_loss': 90, 'take_profit': 110})
        self.quote(100)
        before = self.state()
        event = self.record(85)
        with closing(sqlite3.connect(self.ledger)) as c, c:
            c.execute("""CREATE TRIGGER break_oco BEFORE UPDATE OF status ON paper_orders
                         WHEN NEW.status='cancelled' AND NEW.origin='protective'
                         BEGIN SELECT RAISE(ABORT, 'fixture cancellation failure'); END""")
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'fixture cancellation failure'):
            self.broker.catch_up_live()
        self.assertEqual(self.state(), before)
        with closing(sqlite3.connect(self.ledger)) as c, c:
            c.execute('DROP TRIGGER break_oco')
        self.restart()
        self.broker.catch_up_live()
        self.broker.observe('live', event)
        self.broker.catch_up_live()
        self.assertEqual(self.fills(), [(5, '100', 'last'), (5, '85', 'last')])
        self.assertEqual(self.state()['account']['cash'], '925')
        self.assertEqual(self.state()['account']['last_receipt_id'], event['receipt_id'])

    def test_replay_protects_only_revealed_receipts_and_live_ledger_stays_separate(self):
        initial = self.now
        entry, exit_event = self.record(100), self.record(120)
        self.now = initial
        self.account = self.broker.create_account('replay', now=initial)
        self.submit('order', quantity=3, protection={'take_profit': 110, 'stop_loss': 92})
        self.assertEqual(self.exits(), [])
        self.broker.observe(self.account, entry)
        self.assertEqual(self.fills(), [(3, '100', 'last')])
        self.assertEqual({o['status'] for o in self.exits()}, {'pending'})
        self.broker.observe(self.account, exit_event)
        self.assertEqual(self.fills(), [(3, '100', 'last'), (3, '120', 'last')])
        self.assertEqual(self.broker.snapshot('live')['orders'], [])
