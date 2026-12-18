from datetime import datetime
import struct
import unittest
import zlib

from backend.chart_commands import chart_calendar, pack_source
from backend.chart_images import chart_png
from backend.provider_history import MARKET_ZONE
from backend.report_chart_studies import with_chart_studies


class DecisionChartStudiesTests(unittest.TestCase):
    def test_benchmark_alignment_daily_sma_and_missing_close(self):
        cutoff = datetime(2026, 12, 2, 13, tzinfo=MARKET_ZONE)
        sessions = [day for day, _, closed in chart_calendar(cutoff) if closed <= cutoff]
        def bar(price):
            return dict(open=price, high=price+1, low=price-1, close=price, volume=10)
        base = {d: bar(100) for d in sessions}
        stock = dict(base)
        last = sessions[-1]
        stock[last] = bar(110)
        daily = [dict(v, date=d) for d,v in stock.items()][-60:]
        weekly = [dict(bar(100), time='2026-11-27')]
        row = dict(daily_chart=daily,preview=weekly)
        blob = pack_source({'1d':stock})
        def study():
            return with_chart_studies(row, blob, pack_source({'1d':base}), cutoff.isoformat())
        views = study()
        end = views['daily_chart'][-1]
        self.assertAlmostEqual(end['mansfield_rs'], 100*(52*1.1/(51+1.1)-1))
        self.assertAlmostEqual(end['sma50'], 100.2)
        self.assertAlmostEqual(end['sma200'], 100.05)
        self.assertEqual(views['preview'][-1]['mansfield_rs'], 0)
        del base[last]
        self.assertIsNone(study()['daily_chart'][-1]['mansfield_rs'])
        self.assertNotIn('sma50', daily[-1])

    def test_main_chart_strokes_and_original_pixels(self):
        # Align the thin stroke to a pixel center and the thick one to a boundary.
        sma50 = 5 + (199 - 100.5) * 15 / 183
        sma200 = 5 + (199 - 70) * 15 / 183
        candles = [dict(open=9, close=10, high=20, low=5, sma50=sma50, sma200=sma200, volume=10) for _ in range(26)]
        for enhanced in [False,True]:
            bars = [dict(b, mansfield_rs=0) for b in candles] if enhanced else candles
            png = chart_png(bars, volume=True)
            width,height = struct.unpack('>II',png[16:24])
            self.assertEqual(height,344 if enhanced else 280)
            pixels = zlib.decompress(png[png.index(b'IDAT')+4:-16])
            def count(x, color):
                return sum(pixels[(width*3+1)*y+x*3+1:(width*3+1)*y+x*3+4] == bytes.fromhex(color) for y in range(216))
            self.assertEqual({count(x,'3a60d0') for x in range(25,350)}, {1})
            self.assertEqual({count(x,'2846a8') for x in range(25,350)}, {2} if enhanced else {0,2})

    def test_subpixel_sma_ramp_keeps_real_values_and_missing_intervals(self):
        # A tenth of one pixel per candle should still visibly move the line.
        bars = [dict(open=10, high=100, low=0, close=12, volume=10, mansfield_rs=0,
                     sma50=64 + i * .06, sma200=None) for i in range(8)]
        bars[4]['sma50'] = None
        png = chart_png(bars, volume=True)
        pixels = zlib.decompress(png[png.index(b'IDAT') + 4:-16])
        width = 384
        def profile(x):
            coverage = []
            for y in range(76, 88):
                i = y * (width * 3 + 1) + 1 + x * 3
                # The 50-day line blends blue over the plain chart background.
                coverage.append((246 - pixels[i]) / (246 - 58))
            return coverage
        sampled = []
        for i in (0, 1, 2):
            # Halfway between two successive candles, clear of the candle wick.
            x = 12 + (i + 1) * 45
            weights = profile(x)
            self.assertAlmostEqual(sum(weights), 1, delta=.04)
            center = sum((76 + j + .5) * v for j, v in enumerate(weights)) / sum(weights)
            expected = 199 - (64 + (i + .5) * .06) * 183 / 100
            self.assertAlmostEqual(center, expected, delta=.08)
            sampled.append(center)
        self.assertTrue(sampled[0] > sampled[1] > sampled[2])
        self.assertEqual(sum(profile(202)), 0, 'The renderer must break the line at a missing close')

    def test_subpixel_relative_strength_preserves_measurements_and_gaps(self):
        values = [1.6, 1.62, 1.64, 1.66, None, -4, None, 0]
        bars = [dict(open=9, high=12, low=8, close=10, volume=10, mansfield_rs=v) for v in values]
        png = chart_png(bars, volume=True)
        data = zlib.decompress(png[png.index(b'IDAT') + 4:-16])
        width = 384

        def red(x, y):
            return data[y * (width * 3 + 1) + 1 + x * 3]

        for i in range(3):
            x = 12 + (i + 1) * 45
            weights = [(246 - red(x, y)) / (246 - 24) for y in range(233, 244)]
            self.assertAlmostEqual(sum(weights), 2, delta=.05)
            center = sum((233 + j + .5) * weight for j, weight in enumerate(weights)) / sum(weights)
            expected = 248.5 - (values[i] + values[i + 1]) / 2 * 26 / 4
            self.assertAlmostEqual(center, expected, delta=.08)
        self.assertTrue(all(red(214, y) == 246 for y in range(217, 280)))  # Gap over a break in the zero guide.
        self.assertLess(red(259, 274), 246)  # Isolated negative observation.
        self.assertLess(red(349, 248), 176)  # Isolated zero observation on the guide.

    def test_flat_zero_and_unavailable_strength_are_distinct(self):
        for value, expected_red in ((0, 24), (None, 246)):
            with self.subTest(value=value):
                bars = [dict(open=9, high=12, low=8, close=10, volume=10, mansfield_rs=value)] * 4
                png = chart_png(bars, volume=True)
                data = zlib.decompress(png[png.index(b'IDAT') + 4:-16])
                # Sample the center of the trace in a dash gap of the zero guide.
                self.assertEqual(data[248 * (384 * 3 + 1) + 1 + 190 * 3], expected_red)

    def test_relative_strength_is_above_volume(self):
        bars = [dict(open=9, high=12, low=8, close=10, volume=15, mansfield_rs=value) for value in (-2, None, 3, 3)]
        png = chart_png(bars, volume=True)
        width, height = struct.unpack('>II', png[16:24])
        self.assertEqual((width, height), (384, 344))
        pixels = zlib.decompress(png[png.index(b'IDAT') + 4:-16])
        stride = 1 + 3 * width
        def ink_rows(color):
            ink = bytes.fromhex(color)
            return [y for y in range(height) if ink in pixels[y * stride + 1:(y + 1) * stride]]
        strength = ink_rows('185748')
        volume = ink_rows('608b78')
        self.assertTrue(strength and volume)
        self.assertGreaterEqual(min(strength), 216)
        self.assertLess(max(strength), 280)
        self.assertGreaterEqual(min(volume), 280)
