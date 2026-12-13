from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec
import jwt

from backend.chart_alerts import AlertMarket, ChartAlerts, Rule, SaveAlerts, SaveMarketAlerts
from backend.market_analysis import strong_long_candidates
from backend.market_analysis_guidance import POLICY
from backend.web_push import decode_key, encode_key, encrypt, public_bytes, validate_subscription, WebPush
from backend.weinstein import VERSION


def snapshot(stamp, prices, *, complete=True, extended=False):
    times = [stamp + timedelta(minutes=i) for i in range(len(prices))]
    coverage = [dict(timestamp=time.isoformat(), interval_end=(time + timedelta(minutes=1)).isoformat(),
                     complete=complete or index < len(times) - 1, ended=True,
                     session_phase='premarket' if extended and index == len(times) - 1 else 'regular')
                for index, time in enumerate(times)]
    return dict(candles=[dict(close=price, timestamp=time.isoformat()) for time, price in zip(times, prices)], coverage=coverage)


class ChartAlertTest(TestCase):
    def setUp(self):
        self.start = datetime(2026, 12, 3, 15, tzinfo=UTC)
        self.now = self.start + timedelta(minutes=1, seconds=15)
        client = ec.generate_private_key(ec.SECP256R1())
        self.subscription = dict(endpoint='https://web.push.apple.com/fixture',
            keys=dict(p256dh=encode_key(public_bytes(client.public_key())), auth=encode_key(bytes(16))))

    def trigger(self, prices, rule, **kwargs):
        feed = SimpleNamespace(snapshot=lambda *_args, **_kwargs: snapshot(self.start, prices, **kwargs))
        return AlertMarket(feed, self.now).trigger('1m', rule, self.now.timestamp())

    def test_strict_threshold_after_arming_and_regular_close(self):
        above = Rule(kind='above', price='245.00')
        below = Rule(kind='below', price='215')
        self.assertEqual(self.trigger([245, 246], above)[1], 'above')
        self.assertEqual(self.trigger([215, 214], below)[1], 'below')
        self.assertIsNone(self.trigger([244, 245], above))
        self.assertIsNone(self.trigger([246, 247], above))
        self.assertIsNone(self.trigger([240, 246], above, complete=False))
        self.assertIsNone(self.trigger([240, 246], above, extended=True))

    def test_cross_warmed_moving_average_and_direction(self):
        rule = Rule(kind='cross', average='sma', window=2, average_frame='1m', direction='above')
        self.assertEqual(self.trigger([240, 230, 250], rule)[1], 'above')
        self.assertIsNone(self.trigger([240, 250], rule))
        self.assertIsNone(self.trigger([240, 250, 230], rule))
        rule.direction = 'either'
        self.assertEqual(self.trigger([240, 250, 230], rule)[1], 'below')

    def test_gap_does_not_produce_crossing(self):
        chart = snapshot(self.start, [240, 244, 246])
        del chart['candles'][1]
        del chart['coverage'][1]
        market = AlertMarket(SimpleNamespace(snapshot=lambda *_args, **_kwargs: chart), self.now)
        self.assertIsNone(market.trigger('1m', Rule(kind='above', price='245'), self.now.timestamp()))

    def test_market_delivery_survives_restart_and_only_uses_scheduled_checked_setups(self):
        later = self.now + timedelta(minutes=1)
        leader = dict(ticker='MSFT', week='2026-11-27', status='candidate', entry_in_range=True, relative_to_sector_pct=3,
                      chart_decision=dict(policy=POLICY, status='valid', choice='long'))
        report = dict(slot=later.isoformat(), session=later.date().isoformat(), market=True, rule_version=VERSION,
                      analysis=dict(status='partial'), entries=[leader])
        self.assertEqual(strong_long_candidates(report), [leader])
        self.assertEqual(strong_long_candidates(dict(report, trigger='manual')), [])
        self.assertEqual(strong_long_candidates(dict(report, analysis=dict(status='pending'))), [])
        self.assertEqual(strong_long_candidates(dict(report, session='2026-12-02')), [])
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'state.sqlite3'
            alerts = ChartAlerts(path)
            alerts.save('device', 'MSFT', '1m', SaveAlerts(rules=[Rule(kind='above', price='245')],
                                                         subscription=self.subscription), self.now)
            alerts.save_market_preference('device', SaveMarketAlerts(enabled=True), self.now)
            alerts.queue_market_alerts(1, report, [leader], later)
            reopened = ChartAlerts(path)
            self.assertTrue(reopened.market_preference('device')['enabled'])
            with patch.object(reopened.push, 'send', side_effect=[503, 201]) as delivery:
                reopened.deliver_market(later)
                reopened.deliver_market(later + timedelta(seconds=30))
                reopened.deliver_market(later + timedelta(seconds=61))
                reopened.queue_market_alerts(1, report, [leader], later + timedelta(minutes=2))
                reopened.deliver_market(later + timedelta(minutes=2))
            self.assertEqual(delivery.call_count, 2)
            self.assertEqual(delivery.call_args.args[1]['title'], 'MSFT · Strong long setup')
            reopened.save_market_preference('device', SaveMarketAlerts(enabled=False), later)
            self.assertFalse(reopened.market_preference('device')['enabled'])
            self.assertEqual(len(reopened.armed()), 1)

    def test_market_summary_is_per_device_and_delivered_once_per_report(self):
        cutoff = self.now + timedelta(minutes=5)
        report = dict(slot=cutoff.isoformat(), trigger='manual', quote={'change_pct': -0.4},
                      entries=[{'quote': {'change_pct': 0.3}}, {'quote': {'change_pct': -1}}, {'quote': None}])
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'state.sqlite3'
            alerts = ChartAlerts(path)
            alerts.save_market_preference('device', SaveMarketAlerts(enabled=True, subscription=self.subscription),
                                          self.now, summary=True)
            reopened = ChartAlerts(path)
            self.assertTrue(reopened.market_preference('device', summary=True)['enabled'])
            self.assertFalse(reopened.market_preference('device')['enabled'])
            self.assertFalse(reopened.market_preference('other', summary=True)['enabled'])
            historical = dict(report, slot=self.start.isoformat())
            reopened.queue_market_summary(1, historical, cutoff)
            reopened.queue_market_summary(1, dict(report, analysis={'status': 'pending'}), cutoff)
            with patch.object(reopened.push, 'send', return_value=201) as delivery:
                reopened.deliver_market(cutoff)
                delivery.assert_not_called()
                reopened.queue_market_summary(1, report, cutoff)
                reopened.deliver_market(cutoff)
                reopened.queue_market_summary(1, report, cutoff)
                reopened.deliver_market(cutoff)
                delivery.assert_called_once()
                payload = delivery.call_args.args[1]
                self.assertEqual(payload['body'], 'SPY fell 0.40%. 1 rose and 1 fell on the watchlist.')
                self.assertIn('market-alert=summary&revision=1&slot=', payload['url'])
                next_report = dict(report, slot=(cutoff + timedelta(minutes=1)).isoformat())
                reopened.queue_market_summary(1, next_report, cutoff + timedelta(minutes=1))
                reopened.save_market_preference('device', SaveMarketAlerts(enabled=False), cutoff, summary=True)
                reopened.deliver_market(cutoff + timedelta(minutes=1))
                delivery.assert_called_once()

    def test_persistence_scoping_delivery_retry_and_rearm(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'state.sqlite3'
            alerts = ChartAlerts(path)
            settings = SaveAlerts(rules=[Rule(kind='above', price='245.00')], subscription=self.subscription)
            saved = alerts.save('device-a', 'TTWO', '1m', settings, self.now)
            reopened = ChartAlerts(path)
            self.assertEqual(reopened.read('device-a', 'TTWO', '1m'), saved)
            self.assertEqual(reopened.read('device-b', 'TTWO', '1m')['rules'], [])
            self.assertEqual(reopened.read('device-a', 'TTWO', '1d')['rules'], [])
            self.assertEqual(alerts.path.stat().st_mode & 0o777, 0o600)
            feed = SimpleNamespace(snapshot=lambda *_args, **_kwargs: snapshot(self.start, [240, 249]))
            evaluation = self.now + timedelta(minutes=2)
            pending = reopened.armed()
            reopened.evaluate(feed, pending, evaluation)
            reopened.evaluate(feed, pending, evaluation)
            self.assertEqual(reopened.armed(), [])
            with patch.object(reopened.push, 'send', side_effect=[503, 201]) as delivery:
                reopened.deliver(evaluation)
                reopened.deliver(evaluation + timedelta(seconds=30))
                reopened.deliver(evaluation + timedelta(seconds=61))
                reopened.deliver(evaluation + timedelta(seconds=122))
            expected = dict(title='TTWO', body='Closed above $245.00',
                tag=f"chart-alert-{saved['rules'][0]['id']}", url='/?chart-alert=TTWO&interval=1m')
            self.assertEqual([call.args[1] for call in delivery.call_args_list], [expected, expected])
            self.assertTrue(reopened.read('device-a', 'TTWO', '1m')['rules'][0]['fired'])
            rearmed = reopened.save('device-a', 'TTWO', '1m', settings, evaluation)
            self.assertFalse(rearmed['rules'][0]['fired'])
            self.assertNotEqual(rearmed['rules'][0]['id'], saved['rules'][0]['id'])

    def test_retired_chart_and_average_intervals_are_inactive(self):
        with TemporaryDirectory() as directory:
            alerts = ChartAlerts(Path(directory) / 'state.sqlite3')
            alerts.save('device', 'TTWO', '1d', SaveAlerts(rules=[Rule(kind='above', price=20)],
                        subscription=self.subscription), self.now)
            with alerts.connection() as db, db:
                db.executemany('INSERT INTO chart_alerts(device,symbol,frame,kind,settings,armed,retry) '
                               "VALUES ('device','TTWO',?,?,?,0,0)", [
                    ('1mo', 'below', '{"kind":"below","price":10}'),
                    ('1d', 'cross', '{"kind":"cross","average_frame":"1mo"}')])
            active = alerts.read('device', 'TTWO', '1d')
            self.assertEqual(active['active_frames'], ['1d'])
            self.assertEqual([r['kind'] for r in active['rules']], ['above'])
            self.assertEqual([r['kind'] for r in alerts.armed()], ['above'])
            with patch.object(alerts.push, 'send') as send:
                alerts.deliver(self.now)
                send.assert_not_called()

    def test_endpoint_and_vapid_binding(self):
        for endpoint in ('http://web.push.apple.com/fixture', 'https://web.push.apple.com.evil.test/',
                         'https://web.push.apple.com:8080/', 'https://user@web.push.apple.com/fixture',
                         'https://127.0.0.1/fixture'):
            with self.assertRaises(ValueError):
                validate_subscription(dict(self.subscription, endpoint=endpoint))
        private = ec.generate_private_key(ec.SECP256R1())
        sender = WebPush(private, 'https://arbitrade.example')
        with patch('backend.web_push.build_opener') as opener:
            opener.return_value.open.return_value.__enter__.return_value.status = 201
            self.assertEqual(sender.send(self.subscription, {'title': 'TTWO'}), 201)
        request = opener.return_value.open.call_args.args[0]
        authorization = request.get_header('Authorization')
        token, key = authorization.removeprefix('vapid t=').split(', k=')
        self.assertEqual(key, sender.public_key)
        claims = jwt.decode(token, private.public_key(), algorithms=['ES256'], audience='https://web.push.apple.com')
        self.assertEqual(claims['sub'], 'https://arbitrade.example')
        self.assertEqual(request.get_header('Content-encoding'), 'aes128gcm')

    def test_enabled_timeframes_are_scoped_to_device_and_ticker(self):
        with TemporaryDirectory() as directory:
            alerts = ChartAlerts(Path(directory) / 'state.sqlite3')
            rule = Rule(kind='above', price='245')
            settings = SaveAlerts(rules=[rule], subscription=self.subscription)
            alerts.save('device-a', 'TTWO', '1m', settings, self.now)
            alerts.save('device-a', 'TTWO', '1d', SaveAlerts(rules=[rule, Rule(kind='below', price='215')]), self.now)
            alerts.save('device-a', 'AAPL', '1w', SaveAlerts(rules=[rule]), self.now)
            result = alerts.read('device-a', 'TTWO', '1h')
            self.assertEqual(result['active_frames'], ['1m', '1d'])
            self.assertEqual(result['rules'], [])
            self.assertEqual(alerts.read('device-b', 'TTWO', '1m')['active_frames'], [])

            pending = [row for row in alerts.armed() if row['symbol'] == 'TTWO' and row['frame'] == '1m']
            feed = SimpleNamespace(snapshot=lambda *_args, **_kwargs: snapshot(self.start, [240, 249]))
            alerts.evaluate(feed, pending, self.now + timedelta(minutes=2))
            self.assertEqual(alerts.read('device-a', 'TTWO', '1m')['active_frames'], ['1d'])
            self.assertEqual(alerts.save('device-a', 'TTWO', '1d', SaveAlerts(rules=[]), self.now)['active_frames'], [])

    def test_rfc8291_encryption_vector(self):
        # Published, non-secret test values from RFC 8291 Section 5 and Appendix A.
        sender = ec.derive_private_key(int.from_bytes(decode_key('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw')), ec.SECP256R1())
        receiver = decode_key('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4')
        result = encrypt(b'When I grow up, I want to be a watermelon', receiver, decode_key('BTBZMqHH6r4Tts7J_aSIgg'),
                         sender, decode_key('DGv6ra1nlYgDCS1FRnbzlw'))
        self.assertEqual(encode_key(result),
            'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml'
            'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT'
            'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
