"""Regular-session quotes from constructed bars, including partial and closed sessions."""
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from backend.timeframes import exchange_sessions
from backend.watchlist_quotes import BAR, WatchlistQuotes, quote_for, recent_sessions, yahoo_bars


class WatchlistQuoteTests(unittest.TestCase):
    def setUp(self):
        self.sessions = exchange_sessions('NASDAQ', '2026-11-01', '2026-11-25')[-11:]
        self.daily = [dict(date=s.label, open=100, close=100, volume=1000) for s in self.sessions]
        self.daily[-1].update(open=90, close=95, volume=1500)
        self.session = self.sessions[-1]
        self.bars = [dict(timestamp=(s.opened + i*BAR).isoformat(), open=100, close=101, volume=60)
                     for s in self.sessions for i in range(3)]
        self.bars[-3]['open'] = 98
        self.bars[-2].update(close=102, volume=180)
        self.bars[-1].update(close=110, volume=9000)

    def quote(self, now=None, symbol='AAPL'):
        return quote_for(symbol, self.daily, self.bars, self.sessions, now or self.session.closed)

    def test_daily_close_and_index_units(self):
        quote = self.quote()
        self.assertEqual((quote['price'], quote['volume'], quote['rvol']), (95, 1500, 1.5))
        self.assertAlmostEqual(quote['previousChange'], -5)
        self.assertAlmostEqual(quote['openChange'], (95/90-1)*100)
        self.assertEqual(self.quote(symbol='^DJI')['volume'], None)
        self.assertEqual(self.quote(symbol='^DJI')['rvol'], None)

    def test_intraday_uses_identical_elapsed_complete_bars(self):
        quote = self.quote(self.session.opened + 2.5*BAR)
        self.assertEqual((quote['price'], quote['volume'], quote['rvol']), (102, 240, 2))
        self.assertAlmostEqual(quote['openChange'], (102/98-1)*100)
        self.assertEqual(quote['asOf'], '2026-11-25T14:40:00Z')
        self.bars.pop(0)
        self.assertIsNone(self.quote(self.session.opened + 2.5*BAR)['rvol'])
        self.bars.pop(-3)
        quote = self.quote(self.session.opened + 2.5*BAR)
        self.assertEqual(quote['price'], 102)
        self.assertIsNone(quote['volume'])
        self.assertIsNone(self.quote(self.session.opened + BAR/2))

    def test_missing_daily_baseline_or_prices(self):
        self.daily.pop(-2)
        quote = self.quote()
        self.assertIsNone(quote['rvol'])
        self.assertIsNone(quote['previousChange'])
        self.daily.pop()
        self.assertEqual(self.quote()['source'], 'bar')
        self.bars.clear()
        self.assertIsNone(self.quote())

    def test_download_extracts_each_symbol_from_yahoo_table(self):
        import pandas as pd
        columns = pd.MultiIndex.from_product([['AAPL', '^GSPC'], ['Open', 'Close', 'Volume']])
        times = pd.DatetimeIndex(['2026-11-25T14:30:00Z', '2026-11-25T14:35:00Z'])
        frame = pd.DataFrame([[100, 102, 1000, 5000, 5003, 0],
                              [102, 101, 0, None, None, None]], columns=columns, index=times)
        with patch('yfinance.download', return_value=frame):
            bars = yahoo_bars({'AAPL', '^GSPC', 'ANT'}, '5m')
        self.assertEqual(bars['^GSPC'], [dict(timestamp=times[0].isoformat(), open=5000, close=5003, volume=None)])
        self.assertEqual(bars['AAPL'][0]['volume'], 1000)
        self.assertIsNone(bars['AAPL'][1]['volume'])
        self.assertNotIn('ANT', bars)

    def test_early_close_compares_prior_midday_volumes(self):
        sessions = exchange_sessions('NASDAQ','2026-11-01','2026-11-27')[-11:]
        current = sessions[-1]
        daily = [dict(date=s.label, open=100, close=101, volume=10_000) for s in sessions]
        daily[-1]['volume'] = 8400
        rows = [dict(timestamp=(s.opened+i*BAR).isoformat(), open=100, close=101, volume=100)
                for s in sessions[:-1] for i in range((current.closed - current.opened)//BAR)]
        self.assertEqual(quote_for('XLE', daily, rows, sessions, current.closed)['rvol'], 2)
        self.assertIsNone(quote_for('XLE', daily, rows[1:], sessions, current.closed)['rvol'])

    def test_intraday_reaches_past_short_sessions_and_missing_bars(self):
        sessions = exchange_sessions('NASDAQ', '2026-11-10', '2026-12-07')[-13:]
        current = sessions[-1]
        short = next(s for s in sessions if s.label == '2026-11-27')
        missing_at = sessions[-2].opened + 2 * BAR
        elapsed = short.closed - short.opened + BAR
        rows = []
        for session in sessions:
            volume = 50 if session == sessions[0] else 20 if session in (current, short) else 10
            stop = min(session.closed - session.opened, elapsed)
            for i in range(stop // BAR):
                stamp = session.opened + i * BAR
                if stamp != missing_at:
                    rows.append(dict(timestamp=stamp.isoformat(), close=10, volume=volume))

        before = quote_for('AAPL', [], rows, sessions, current.opened + elapsed - BAR)
        after = quote_for('AAPL', [], rows, sessions, current.opened + elapsed)
        self.assertAlmostEqual(before['rvol'], 20 / 11)
        self.assertEqual(after['volume'], 860)
        self.assertAlmostEqual(after['rvol'], 20 / 14)
        self.assertIsNone(quote_for('AAPL', [], rows, sessions[1:], current.opened + elapsed)['rvol'])

    def test_closing_baseline_recovers_missing_daily_volume_from_complete_bars(self):
        sessions = exchange_sessions('NASDAQ', '2026-11-10', '2026-12-07')[-13:]
        current = sessions[-1]
        recent = sessions[-2]
        daily = [dict(date=s.label, open=10, close=10, volume=1000) for s in sessions]
        daily[-1]['volume'] = 1500
        daily[-2]['volume'] = None
        daily[0]['volume'] = 2000
        bars = [dict(timestamp=(recent.opened + i * BAR).isoformat(), close=10, volume=10)
                for i in range((recent.closed - recent.opened) // BAR)]
        calls = []

        def source(symbols, interval):
            calls.append(interval)
            return {'AAPL': daily if interval == '1d' else bars}

        service = WatchlistQuotes(downloader=source, clock=lambda: current.closed)
        self.addCleanup(service.stop)
        closes, _ = service._load_batch({'AAPL'}, sessions, current.closed, (current.label, False))
        self.assertEqual(calls, ['1d', '5m'])
        self.assertAlmostEqual(closes['AAPL']['rvol'], 1500 / 978)
        self.assertAlmostEqual(quote_for('AAPL', daily, bars[1:], sessions, current.closed)['rvol'], 1500 / 1100)

    def test_closing_baseline_uses_available_window_beyond_sixteen_sessions(self):
        now = datetime(2026, 12, 7, 22, tzinfo=UTC)
        sessions = recent_sessions(now)
        eligible = [s for s in sessions[:-1] if s.closed - s.opened == sessions[-1].closed - sessions[-1].opened]
        dates = ['2026-11-11', *(s.label for s in eligible[-9:]), sessions[-1].label]
        daily = [dict(date=day, open=10, close=10, volume=1000) for day in dates]
        daily[-1]['volume'] = 1500
        self.assertEqual(quote_for('AAPL', daily, [], sessions, now)['rvol'], 1.5)

    def test_closed_session_uses_completed_bar_and_skips_short_rvol_baseline(self):
        sessions = exchange_sessions('NASDAQ', '2026-11-17', '2026-12-07')[-12:]
        session = sessions[-1]
        daily = [dict(date=s.label, open=10, close=10, volume=1_000) for s in sessions]
        short = next(s for s in sessions if s.label == '2026-11-27')
        next(row for row in daily if row['date'] == short.label)['volume'] = 5
        daily[-1].update(close=None, volume=2_000)
        bars = [dict(timestamp=(session.closed - BAR).isoformat(), close=11, volume=100),
                dict(timestamp=session.closed.isoformat(), close=50, volume=800)]
        now = session.closed + BAR
        quote = quote_for('LAES', daily, bars, sessions, now)
        self.assertEqual((quote['price'], quote['volume'], quote['rvol'], quote['source']), (11, 2_000, 2, 'bar'))
        self.assertAlmostEqual(quote['openChange'], 10)
        self.assertAlmostEqual(quote['previousChange'], 10)
        daily[0]['volume'] = None
        self.assertIsNone(quote_for('LAES', daily, bars, sessions, now)['rvol'])

    def test_after_close_gets_bars_for_missing_daily_close(self):
        calls = []
        closing_bar = dict(timestamp=(self.session.closed - BAR).isoformat(), close=99, volume=200)

        def source(symbols, interval):
            calls.append((symbols, interval))
            if interval == '5m':
                return {'LAES': [closing_bar]}
            return {'AAPL': self.daily, 'LAES': [*self.daily[:-1], {**self.daily[-1], 'close': None}],
                    'NTDOY': self.daily[:-1]}

        service = WatchlistQuotes(downloader=source, clock=lambda: self.session.closed)
        self.addCleanup(service.stop)
        symbols = {'AAPL', 'LAES', 'NTDOY'}
        service.get(symbols)
        if worker := service.worker:
            worker.join(3)
        self.assertEqual(calls, [(symbols, '1d'), ({'LAES', 'NTDOY'}, '5m')])
        result = service.get(symbols)['quotes']
        self.assertEqual((result['AAPL']['source'], result['LAES']['source']), ('daily-close', 'bar'))
        self.assertEqual(result['LAES']['freshness'], 'delayed')
        self.assertEqual((result['LAES']['price'], result['LAES']['volume'], result['LAES']['rvol']), (99, 1500, 1.5))
        self.assertEqual(result['NTDOY']['freshness'], 'prior-close')
        service.quotes['LAES'] = {**service.quotes['LAES'], 'price': 95, 'source': 'daily-close', 'rvol': None}
        service.retry_at.clear()
        service.get(symbols)
        if worker := service.worker:
            worker.join(3)
        row = service.get(symbols)['quotes']['LAES']
        self.assertEqual((row['price'], row['source'], row['rvol']), (95, 'daily-close', 1.5))

    def test_truncated_download_preserves_newer_bar_and_accepts_same_time_refresh(self):
        now = self.session.opened + BAR * 3
        def source(symbols, interval):
            return {'AAPL': self.daily if interval == '1d' else self.bars}

        service = WatchlistQuotes(downloader=source, clock=lambda: now)
        self.addCleanup(service.stop)
        def refresh():
            service.retry_at.clear()
            service.get(['AAPL'])
            if worker := service.worker:
                worker.join(3)
            return service.get(['AAPL'])['quotes']['AAPL']

        first = refresh()
        last = self.bars.pop()
        self.assertEqual(refresh(), first)
        self.bars.append({**last, 'close': 118})
        revised = refresh()
        self.assertEqual((revised['asOf'], revised['price']), (first['asOf'], 118))
        service.quotes['AAPL'] = {**first, 'asOf': 'legacy-date'}
        self.assertEqual(refresh(), revised)

    def test_first_tick_uses_today_open_before_first_complete_bar(self):
        now = self.session.opened + BAR / 2
        service = WatchlistQuotes(
            downloader=lambda symbols, interval: {'AAPL': self.daily} if interval == '1d' else {},
            clock=lambda: now)
        self.addCleanup(service.stop)
        service.get(['AAPL'])
        if worker := service.worker:
            worker.join(3)
        service.accept_tick(None)
        service.accept_tick({'id': []})
        service.accept_tick(dict(id='AAPL', time=int(now.timestamp()), price=99, day_volume='500'))
        result = service.get(['AAPL'])
        self.assertEqual(result['pollAfterMs'], 1000)
        quote = result['quotes']['AAPL']
        self.assertEqual((quote['price'], quote['volume'], quote['rvol']), (99, 500, None))
        self.assertAlmostEqual(quote['openChange'], 10)
        self.assertAlmostEqual(quote['previousChange'], -1)

    def test_coalesced_requests_failure_cache_and_disabled_feed(self):
        with TemporaryDirectory() as temp:
            path = Path(temp)/'cache.json'
            gate = Event()
            calls = []
            def source(symbols, interval):
                calls.append((set(symbols), interval))
                gate.wait(2)
                return {s: self.daily for s in symbols if s != 'ANT'}
            service = WatchlistQuotes(path, downloader=source, clock=lambda: self.session.closed)
            self.addCleanup(service.stop)
            group = ['LAES', 'ANT']
            self.assertEqual(service.get(group)['status'], 'loading')
            worker = service.worker
            service.get(group)
            gate.set()
            worker.join(3)
            snapshot = service.get(group)
            self.assertEqual(calls, [(set(group), '1d'), ({'ANT'}, '5m')])
            self.assertEqual(snapshot['status'], 'partial')
            self.assertEqual(snapshot['quotes']['LAES']['rvol'], 1.5)
            self.assertNotIn('ANT', snapshot['quotes'])
            saved = WatchlistQuotes(path, downloader=lambda *_: self.fail('Feed disabled'),
                                    clock=lambda: self.session.closed, enabled=False)
            self.assertEqual(saved.get(group), snapshot)
            self.assertEqual(saved.get(['ANT'])['status'], 'unavailable')
