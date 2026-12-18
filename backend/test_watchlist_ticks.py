"""Market-time and field provenance for streaming updates to the watchlist."""
from dataclasses import replace
from datetime import UTC, datetime, timedelta
import unittest

from backend.timeframes import Session
from backend.watchlist_ticks import accept_tick, overlay_tick


class WatchlistTickTests(unittest.TestCase):
    def setUp(self):
        opened = datetime(2026, 11, 16, 14, 30, tzinfo=UTC)
        self.session = Session('2026-11-16', opened, opened + timedelta(hours=6, minutes=30), ())
        self.now = opened + timedelta(hours=1)
        # The first recorded regular-session AAPL receipt in the repository’s
        # Nov 16 volume capture uses protobuf strings for both int64 fields.
        self.message = dict(id='AAPL', time='1794842159000', price=353.9878,
                            day_volume='8439333', change=-2.282196, change_percent=-0.6405805,
                            last_size='120', market_hours=1, quote_type=8, exchange='NMS')

    def tick(self, last=None, **changes):
        return accept_tick(last, self.message | changes, self.session, self.now)

    def test_provider_tick_and_historical_fields(self):
        base = dict(session=self.session.label, price=350, sessionOpen=352, previousClose=356,
                    volume=8200000, rvol=1.4, asOf='2026-11-16T15:15:00Z')
        tick = self.tick()
        q = overlay_tick(base, tick, self.session)
        self.assertEqual(q['asOf'], '2026-11-16T15:15:59Z')
        self.assertEqual((q['volume'], q['volumeAsOf']), (8439333, q['asOf']))
        self.assertEqual((q['rvol'], q['rvolAsOf']), (1.4, base['asOf']))
        self.assertAlmostEqual(q['openChange'], (q['price'] / 352 - 1) * 100)
        self.assertAlmostEqual(q['previousChange'], (q['price'] / 356 - 1) * 100)
        self.assertEqual(self.tick(time=1794842159), tick)
        index = overlay_tick(base, self.tick(id='^GSPC'), self.session)
        self.assertIsNone(index['volume'])
        self.assertIsNone(index['rvol'])

    def test_same_time_volume_and_price_precedence(self):
        first = self.tick(day_volume='900')
        second = self.tick(first, price=999, day_volume='940')
        self.assertEqual((second['price'], second['volume']), (first['price'], 940))
        for raw in ('800', None, '-2', '4.1', '1e5', True):
            second = self.tick(second, day_volume=raw)
            self.assertIsNone(second['volume'])
        self.assertEqual(self.tick(second, day_volume=950)['volume'], 950)
        self.assertIsNone(self.tick(second, time=1794842158))

    def test_invalid_frames_and_session_bounds(self):
        for changes in (dict(time=int(self.session.opened.timestamp())-1),
                        dict(time=int(self.now.timestamp())+1), dict(market_hours=2),
                        dict(price=0), dict(price=True), dict(price=float('nan')),
                        dict(time='invalid'), dict(id=None), dict(market_hours=True)):
            self.assertIsNone(self.tick(**changes))
        after = self.session.closed + timedelta(seconds=1)
        self.assertIsNone(accept_tick(None, self.message | {'time': int(after.timestamp())},
                                      self.session, after))

    def test_session_reset_and_price_baselines(self):
        yesterday = dict(session='2026-11-13', sessionOpen=1, previousClose=1, volume=100, rvol=1,
                         asOf='2026-11-13T21:00:00Z')
        tick = self.tick()
        q = overlay_tick(yesterday, tick, self.session)
        self.assertIsNone(q['openChange'])
        self.assertAlmostEqual(q['previousChange'], (353.9878 / (353.9878 + 2.282196) - 1) * 100)
        self.assertIsNone(q['rvol'])
        fields = self.tick(open_price=350, previous_close=340)
        q = overlay_tick(None, fields, self.session)
        self.assertAlmostEqual(q['openChange'], (353.9878 / 350 - 1) * 100)
        self.assertAlmostEqual(q['previousChange'], (353.9878 / 340 - 1) * 100)
        next_session = replace(self.session, label='2026-11-17', opened=self.session.opened+timedelta(days=1),
                               closed=self.session.closed+timedelta(days=1))
        next_message = dict(id='AAPL', time=int(next_session.opened.timestamp()), price=360, day_volume='30')
        new = accept_tick(fields, next_message, next_session, next_session.opened)
        self.assertEqual(new['volume'], 30)
        self.assertIsNone(new['sessionOpen'])
        self.assertIsNone(new['previousClose'])
        self.assertIs(overlay_tick(yesterday, fields, next_session), yesterday)

    def test_newer_bar_retains_precedence_and_explicit_reference_only_row(self):
        tick = self.tick()
        base = dict(session=self.session.label, asOf='2026-11-16T15:20:00Z', price=355)
        self.assertIs(overlay_tick(base, tick, self.session), base)
        for bad_as_of in ('broken', '2026-11-16T00:00:00', 1794842000, {}, '2026-11-13T20:00:00Z'):
            old = base | dict(asOf=bad_as_of, rvol=2)
            merged = overlay_tick(old, tick, self.session)
            self.assertEqual(merged['price'], tick['price'])
            self.assertIsNone(merged['rvol'])
        refs = dict(session=self.session.label, previousClose=356, sessionOpen=350)
        q = overlay_tick(refs, tick, self.session)
        self.assertAlmostEqual(q['openChange'], (353.9878 / 350 - 1) * 100)
        self.assertIsNone(q['rvol'])
