"""Candle and confirmed-swing cautions for the grade of an existing Long."""
from datetime import date, timedelta
import unittest

from backend.stage2_entry import entry_candle_caution, swing_structure


def candles(prices):
    return [dict(date=(date(2024, 1, 2) + timedelta(days=i)).isoformat(),
                 open=p, high=p+.10, low=p-.10, close=p) for i,p in enumerate(prices)]


class EntryCandleTests(unittest.TestCase):
    def test_close_must_be_below_both_open_and_midpoint(self):
        bar = candles([100])[0]
        bar.update(open=101., low=98., high=104.)
        self.assertIn('midpoint', entry_candle_caution([bar]))
        bar['open'] = 100.
        self.assertEqual(entry_candle_caution([bar]), '')
        bar.update(open=101., high=102.)
        self.assertEqual(entry_candle_caution([bar]), '')

    def test_two_successive_lower_highs_and_lower_lows(self):
        bars = candles([104, 102, 100])
        self.assertIn('last two sessions', entry_candle_caution(bars))
        bars[-1]['high'] = bars[-2]['high']
        self.assertEqual(entry_candle_caution(bars), '')
        self.assertEqual(entry_candle_caution(candles([104, 102])), '')

    def test_overcoming_a_prior_lower_swing_removes_the_caution(self):
        swing = dict(high=dict(price=103.), previous_high=dict(price=107.),
                     low=dict(price=95.), previous_low=dict(price=99.))
        self.assertIn('$103.00', entry_candle_caution(candles([100, 101, 103]), swing))
        self.assertEqual(entry_candle_caution(candles([100, 101, 104]), swing), '')
        swing['low']['price'] = 100.
        self.assertEqual(entry_candle_caution(candles([100, 101, 103]), swing), '')

    def test_downside_break_is_dated_at_first_crossing_close(self):
        bars = candles([8, 7, 10, 6, 5, 8, 9, 6, 4, 7, 8, 3])
        self.assertNotIn('BOS', entry_candle_caution(bars[:-1]))
        self.assertIn('BOS', entry_candle_caution(bars))
        self.assertEqual(entry_candle_caution(bars), entry_candle_caution(bars, swing_structure(bars)))

    def test_failed_higher_low_marks_choch_only_on_the_first_close(self):
        bars = candles([11, 10, 5, 8, 9, 7, 6, 8, 9, 5.5, 5.4])
        self.assertNotIn('CHoCH', entry_candle_caution(bars[:-2]))
        self.assertIn('CHoCH', entry_candle_caution(bars[:-1]))
        self.assertNotIn('CHoCH', entry_candle_caution(bars))

    def test_upside_break_does_not_receive_a_bearish_warning(self):
        bars = candles([4, 5, 2, 6, 7, 4, 3, 6, 8, 5, 4, 9])
        self.assertEqual(swing_structure(bars)['direction'], 'up')
        self.assertEqual(entry_candle_caution(bars), '')

    def test_bad_bars_do_not_create_a_caution(self):
        self.assertEqual(entry_candle_caution([]), '')
        self.assertEqual(entry_candle_caution(candles([100, 102, 104])[::-1]), '')
        malformed = candles([104, 102, 100])
        malformed[-1]['high'] = float('nan')
        self.assertEqual(entry_candle_caution(malformed), '')


if __name__ == '__main__':
    unittest.main()
