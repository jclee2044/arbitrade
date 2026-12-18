import unittest
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

if __package__:
    from .opening_hour import opening_hour
else:
    from opening_hour import opening_hour


class OpeningHourTests(unittest.TestCase):
    def setUp(self):
        start = datetime(2026, 7, 6, 9, 30, tzinfo=ZoneInfo('America/New_York'))
        self.session = ('2026-07-06', start.astimezone(UTC), start.astimezone(UTC) + timedelta(hours=6, minutes=30))
        self.cutoff = start + timedelta(hours=1)
        self.bars = [dict(timestamp=(start + timedelta(minutes=5 * n)).astimezone(UTC).isoformat(),
                          open=99., close=100. if n == 11 else 80., volume=None) for n in range(13)]

    def read(self, *, pivot=99, cutoff=None, bars=None):
        return opening_hour(self.bars if bars is None else bars, self.session, cutoff or self.cutoff, pivot)

    def test_completed_hour_only(self):
        self.assertIsNone(self.read(cutoff=self.cutoff - timedelta(microseconds=1)))
        self.assertIsNone(self.read(cutoff=self.session[2]))
        self.assertIsNone(opening_hour(self.bars, None, self.cutoff, 100))
        result = self.read()
        self.assertEqual(result['through'], '2026-07-06T14:30:00+00:00')
        self.assertTrue(result['timing_only'])
        self.assertEqual(result['close'], 100.)
        self.assertEqual(result['relation'], 'above')
        self.assertEqual(self.read(pivot=100.)['relation'], 'at')
        self.assertEqual(self.read(pivot=101.)['relation'], 'below')
        self.assertEqual(result, self.read(bars=list(reversed(self.bars[:12]))))
        self.assertEqual(result, self.read(cutoff=self.cutoff + timedelta(hours=4)))

    def test_no_stale_incomplete_duplicate_or_invalid_readings(self):
        for bars in ([], self.bars[:11], self.bars[1:], self.bars + self.bars[:1]):
            self.assertIsNone(self.read(bars=bars))
        stale = dict(self.bars[0], timestamp='2026-07-02T13:30:00+00:00')
        self.assertIsNone(self.read(bars=[stale] + self.bars[1:]))
        self.assertEqual(self.read(), self.read(bars=[stale] + self.bars))
        for bad in (None, False, 0, -1, float('nan'), float('inf'), 'bad'):
            self.assertIsNone(self.read(pivot=bad))
            for key in ('open', 'close', 'timestamp'):
                self.assertIsNone(self.read(bars=[{**self.bars[0], key: bad}] + self.bars[1:]))


if __name__ == '__main__':
    unittest.main()
