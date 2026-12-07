from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec
import jwt

from backend.chart_alerts import AlertMarket, ChartAlerts, Rule, SaveAlerts
from backend.web_push import decode_key, encode_key, encrypt, public_bytes, validate_subscription, WebPush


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
