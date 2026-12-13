from datetime import UTC, date, datetime
import unittest

from backend.backtest_window import completed_rows, periods, window_start


class WindowTests(unittest.TestCase):
    def test_exact_months_and_partial_weeks(self):
        self.assertEqual(window_start(date(2026, 8, 31)), date(2024, 2, 29))
        self.assertEqual(window_start(date(2025, 8, 31)), date(2023, 2, 28))
        sessions, weeks = periods(date(2026, 12, 8))
        self.assertEqual(sessions[0][0], '2024-06-10')
        self.assertEqual(weeks[-1][-1][0], '2026-12-04')
        self.assertEqual(periods(date(2026, 12, 11))[1][0][0][0], '2024-06-17')

    def test_receipt_and_cutoff_precede_first_unfinished_bar(self):
        rows = [dict(date=d) for d in ('2024-06-07','2024-06-10','2026-12-07','2026-12-08')]
        now = datetime(2026,12,8,22,tzinfo=UTC)
        self.assertEqual(list(completed_rows(rows, now.replace(hour=15), now)), ['2024-06-10','2026-12-07'])


class HistoricalParity(unittest.TestCase):
    def test_frozen_window_matches_review(self):
        from scripts.weinstein_evaluation import DATA, SYMBOLS
        from backend.weinstein import GROUPS
        from backend.backtest_results import weekly_results, daily_results
        from backend.daily_history import HISTORY
        import gzip, json
        data = json.loads(gzip.decompress(DATA.read_bytes()))
        sessions, weeks = periods(date(2026,12,8))
        by_week = {k:{b['date']:b for b in seq} for k,seq in data.items()}
        panel = {k:[bars.get(w[-1][0]) for w in weeks] for k,bars in by_week.items()}
        events = [e for k in SYMBOLS for e in weekly_results(k,panel[k],panel['SPY'],panel[GROUPS[k]])]
        self.assertEqual([sum(e[3]>=i for e in events) for i in range(4)], [312,53,2,1])
        replay, = [e for e in events if e[3]==3]
        self.assertEqual(replay[:3],('IBM','2025-10-24','2025-11-21'))
        self.assertEqual(len(json.loads(replay[-1])['candles']),17)
        raw = json.loads(HISTORY.read_text())
        rows = completed_rows(raw['rows'],datetime.fromisoformat(raw['fetched_at']),datetime(2026,12,8,22,tzinfo=UTC))
        daily = list(daily_results('AAPL',rows,sessions))
        self.assertEqual(daily[0][1],'2025-03-27')
        self.assertEqual(round(json.loads(daily[-1][-1])[0][0],2),1076.67)


class TransportBoundary(unittest.TestCase):
    def test_cutoff_revision_and_return_coverage(self):
        import json
        from pathlib import Path
        import sqlite3
        from tempfile import TemporaryDirectory
        from types import SimpleNamespace
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.backtest_api import outcomes, signal
        from backend.backtest_results import SCHEMA

        with TemporaryDirectory() as temp, patch('backend.backtest_api.datetime') as clock:
            clock.now.return_value=datetime(2026,12,8,22,tzinfo=UTC)
            market=Path(temp)/'market.sqlite3'
            request=SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(feed=SimpleNamespace(database=market))),headers={})
            with sqlite3.connect(market.with_suffix('.backtest.sqlite3')) as db:
                db.executescript(SCHEMA)
                db.execute("INSERT INTO metadata VALUES('2026-12-08','2024-06-08','2026-12-08','generation','{}',1)")
                db.execute("INSERT INTO symbol VALUES('IBM','IBM','XLK','stock',NULL)")
                db.executemany('INSERT INTO session VALUES(?,?)',[(d,d+'T21:00:00Z') for d in ['2026-12-07','2026-12-08']])
                db.execute("INSERT INTO event VALUES('IBM','2026-11-06','2026-12-08',3,-2,-3,?)",
                           (json.dumps(dict(entry=10,candles=[[None,10,10,10,10]]*17)),))
            before=datetime(2026,12,8,20,59,59,tzinfo=UTC)
            after=datetime(2026,12,8,21,0,0,1,tzinfo=UTC)
            self.assertFalse(json.loads(outcomes(request,cutoff=before).body)['signals'])
            self.assertEqual(json.loads(outcomes(request,cutoff=after).body)['counts'][3],[1,0,1])
            self.assertEqual(outcomes(request).status_code,200)
            request.headers['If-None-Match']=outcomes(request).headers['etag']
            self.assertEqual(outcomes(request).status_code,304)
            for request_call,status in [
                (lambda:outcomes(request,cutoff=datetime(2024,6,7,tzinfo=UTC)),422),
                (lambda:outcomes(request,cutoff=datetime(2027,1,1,tzinfo=UTC)),422),
                (lambda:signal(request,'IBM',date(2026,11,6),'previous'),409),
                (lambda:signal(request,'IBM',date(2026,11,6),'generation',before),404)]:
                with self.assertRaises(HTTPException) as error:
                    request_call()
                self.assertEqual(error.exception.status_code,status)


class IncrementalHistory(unittest.TestCase):
    def test_extend_a_verified_overlap_and_refetch_when_prices_change(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from backend.backtest_refresh import load_symbol

        now = datetime(2026, 12, 8, 22, tzinfo=UTC)
        stored_at = datetime(2026, 12, 7, 22, tzinfo=UTC)
        def bar(day, price):
            return dict(date=day, open=price, high=price, low=price, close=price, volume=1000)
        stored = [bar('2026-12-04', 10), bar('2026-12-07', 11)]
        with (TemporaryDirectory() as temp,
              patch('backend.backtest_refresh.datetime', wraps=datetime) as clock,
              patch('backend.backtest_refresh.existing_rows', return_value=(stored, stored_at))):
            clock.now.return_value = now
            root = Path(temp)
            for overlap, expected_starts in [(11, ['2026-12-07']), (22, ['2026-12-07', '2024-06-08'])]:
                starts = []
                def fetch(symbol, *, start, end):
                    self.assertEqual(end, date(2026, 12, 9))
                    starts.append(str(start))
                    new = [bar('2026-12-07', overlap), bar('2026-12-08', 23)]
                    return [bar('2026-12-04', 20)] + new if start == date(2024, 6, 8) else new
                _, data, _ = load_symbol('IBM', root/'snapshot', root/'market.sqlite3', now, '2026-12-08', fetch)
                self.assertEqual(starts, expected_starts)
                self.assertEqual(sorted(data), ['2026-12-04','2026-12-07','2026-12-08'])
                self.assertEqual(data['2026-12-04']['close'], 10 if overlap == 11 else 20)
