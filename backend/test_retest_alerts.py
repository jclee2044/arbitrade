from datetime import UTC, datetime, timedelta
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import ValidationError

from backend.chart_alerts import ArmRetest, ChartAlerts, SaveAlerts
from backend.retest_alerts import Retest, advance
from backend.web_push import encode_key, public_bytes


class RetestAlertsTest(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'state.sqlite3'
        self.alerts = ChartAlerts(self.path)
        self.now = datetime(2026, 12, 15, 16, tzinfo=UTC)
        self.rule = Retest(lower='3', upper='3.10', floor='3.00')
        public = public_bytes(ec.generate_private_key(ec.SECP256R1()).public_key())
        self.subscription = dict(endpoint='https://web.push.apple.com/fixture', keys=dict(
            p256dh=encode_key(public), auth=encode_key(bytes(16))))
        self.options = ArmRetest(rule=self.rule, subscription=self.subscription)
        self.arm()

    def arm(self):
        return self.alerts.arm_retest('a', 'LAES', '1m', self.options, self.now)

    def market(self, index=2, *, volume=1100, close=3.21, continuous=True, low=3.04,
               basis='yahoo_intraday', complete=True):
        candles = [dict(close=3.4, low=3.3, high=3.5, volume=1000),
                   dict(close=3.12, low=low, high=3.20, volume=650),
                   dict(close=close, low=3.1, high=3.26, volume=volume)]
        coverage = []
        for i, bar in enumerate(candles):
            start = self.now + timedelta(minutes=i - 1 + (i == 2 and not continuous))
            bar['timestamp'] = start.isoformat()
            coverage.append(dict(timestamp=bar['timestamp'], interval_end=(start + timedelta(minutes=1)).isoformat(),
                                 volume_known=True, ended=True, complete=i < 2 or complete,
                                 provenance='yahoo_intraday' if i < 2 else basis))
        return SimpleNamespace(snapshot=lambda *_args, **_kwargs: dict(candles=candles[:index+1], coverage=coverage[:index+1]))

    def evaluate(self, feed):
        self.alerts.evaluate(feed, self.alerts.armed(), self.now + timedelta(minutes=4))
        return self.alerts.read('a', 'LAES', '1m')['custom_rules'][0]['phase']

    def test_two_closes_restart_one_shot_and_removal(self):
        setup = self.arm()['custom_rules'][0]
        self.assertEqual(self.evaluate(self.market(1)), 'reclaim')
        self.alerts = ChartAlerts(self.path)
        self.assertEqual(self.arm()['custom_rules'][0]['id'], setup['id'])
        self.assertEqual(self.evaluate(self.market()), 'confirmed')
        self.assertEqual(self.evaluate(self.market()), 'confirmed')
        with patch.object(self.alerts.push, 'send', return_value=201) as send:
            self.alerts.deliver(self.now + timedelta(minutes=4))
            self.alerts.deliver(self.now + timedelta(minutes=5))
        send.assert_called_once()
        self.assertEqual(send.call_args.args[1]['url'], '/?chart-alert=LAES&interval=1m')
        self.assertIn('$3.20', send.call_args.args[1]['body'])
        self.assertEqual(self.alerts.read('b', 'LAES', '1m')['custom_rules'], [])
        self.alerts.remove_retest('b', 'LAES', '1m', setup['id'])
        self.assertEqual(self.alerts.read('a', 'LAES', '1m')['custom_rules'][0]['phase'], 'confirmed')
        self.assertEqual(self.alerts.remove_retest('a', 'LAES', '1m', setup['id'])['custom_rules'], [])

    def test_no_reclaim_without_strict_price_and_comparable_volume(self):
        for case in [dict(volume=650), dict(volume=None), dict(volume=0), dict(close=3.20),
                     dict(basis='yahoo_quote_counter'), dict(complete=False)]:
            with self.subTest(case=case):
                self.assertEqual(self.evaluate(self.market(**case)), 'reclaim')
                setup = self.alerts.read('a', 'LAES', '1m')['custom_rules'][0]
                self.alerts.remove_retest('a', 'LAES', '1m', setup['id'])
                self.arm()

    def test_gap_and_higher_support_cannot_confirm(self):
        self.assertEqual(self.evaluate(self.market(1, low=3.15)), 'watching')
        self.assertEqual(self.evaluate(self.market(continuous=False)), 'watching')

    def test_missing_bar_breaks_persisted_reclaim(self):
        self.assertEqual(self.evaluate(self.market(1)), 'reclaim')
        self.assertEqual(self.evaluate(self.market(continuous=False)), 'watching')

    def test_close_below_floor_stops_even_without_volume(self):
        self.assertEqual(self.evaluate(self.market(close=2.98, volume=None)), 'invalidated')
        with patch.object(self.alerts.push, 'send') as send:
            self.alerts.deliver(self.now + timedelta(minutes=4))
            send.assert_not_called()
        self.assertEqual(self.alerts.armed(), [])

    def test_interleaved_saves_and_validation(self):
        expected = self.arm()['custom_rules'][0]
        self.assertEqual(self.alerts.save('a', 'LAES', '1m', SaveAlerts(rules=[dict(kind='above', price=5)]),
                                          self.now)['custom_rules'][0], expected)
        two = self.alerts.arm_retest('a', 'LAES', '1m', ArmRetest(rule=Retest(lower=4, upper=5, floor=3)), self.now)
        self.assertEqual(len(two['custom_rules']), 2)
        self.assertEqual(two['custom_rules'][0], expected)
        same = self.alerts.arm_retest('a', 'LAES', '1m', ArmRetest(rule=Retest(lower=3.00, upper=3.1, floor=3)), self.now)
        self.assertEqual(same['custom_rules'], two['custom_rules'])
        self.assertEqual(self.alerts.remove_retest('a', 'LAES', '1m', expected['id'])['custom_rules'], two['custom_rules'][1:])
        self.assertEqual(len(self.arm()['rules']), 1)
        with self.assertRaises(ValidationError):
            Retest(lower=3.5, upper=3, floor=3)
        with self.assertRaisesRegex(ValueError, 'Enable notifications'):
            self.alerts.arm_retest('b', 'LAES', '1m', ArmRetest(rule=self.rule), self.now)

    def test_migration_preserves_existing_simple_settings(self):
        with sqlite3.connect(self.alerts.path) as db:
            db.execute("DELETE FROM chart_alerts WHERE progress IS NOT NULL")
            db.execute('ALTER TABLE chart_alerts DROP COLUMN progress')
            db.execute("""INSERT INTO chart_alerts(device, symbol, frame, kind, settings, armed)
                VALUES ('a', 'LAES','1m','above','{"kind":"above","price":"4"}',0)""")
        self.assertEqual(ChartAlerts(self.path).read('a', 'LAES', '1m')['rules'][0]['price'], '4')

    def test_hold_reports_breakout_volume_independently_of_trigger(self):
        # The middle candle has less volume than the touch, the breakout has more.
        prices = [3.02, 3.41, 3.39, 3.00]
        bars = []
        for i, (close, volume) in enumerate(zip(prices, [800, 1200, 400, 700])):
            end = self.now + timedelta(minutes=i)
            bars.append((dict(low=close, high=close, close=close, volume=volume),
                         dict(complete=True, interval_end=end.isoformat(), volume_known=True, provenance='yahoo_intraday')))
        armed = (self.now + timedelta(minutes=2)).timestamp()
        def check(policy='record_breakout'):
            rule = Retest(lower=3, upper=3.10, floor=3, trigger='zone_hold', volume_policy=policy)
            return advance(rule, dict(phase='watching'), bars, '1m', armed, lambda *_: True)
        for volume, comparison in [(700, 'lighter'), (1200, 'equal'), (1250, 'heavier'), (None, 'unavailable')]:
            bars[-1][0]['volume'] = volume
            state = check()
            self.assertEqual((state['phase'], state['comparison'], state['breakout_volume']), ('confirmed', comparison, 1200))
            self.assertEqual(check('lighter_breakout')['phase'], 'confirmed' if comparison == 'lighter' else 'watching')
        bars[-1][0]['volume'] = 700
        bars[1][1]['volume_provenance'] = 'yahoo_quote_counter'
        self.assertEqual(check()['comparison'], 'unavailable')
        bars[-1][1]['complete'] = False
        self.assertEqual(check()['phase'], 'watching')
        bars[-1][1]['complete'] = True
        bars[-1][0].update(low=2.99, close=2.99)
        self.assertEqual(check()['phase'], 'invalidated')

    def test_next_bar_reclaim_does_not_fire_two_bars_later(self):
        rule = Retest(lower=3, upper=3.1, floor=3, trigger='next_reclaim')
        snapshot = self.market(volume=500).snapshot()
        snapshot['candles'][-1]['low'] = 3.14  # This bar does not start another pullback.
        bars = list(zip(snapshot['candles'], snapshot['coverage']))
        next_status = dict(bars[-1][1], interval_end=(self.now + timedelta(minutes=3)).isoformat())
        bars.append((dict(close=3.30, low=3.16, high=3.34, volume=1300), next_status))
        state = advance(rule, dict(phase='watching'), bars, '1m', self.now.timestamp(), lambda *_: True)
        self.assertEqual(state['phase'], 'watching')
        self.assertEqual(advance(self.rule, dict(phase='watching'), bars, '1m', self.now.timestamp(),
                                 lambda *_: True)['phase'], 'confirmed')
