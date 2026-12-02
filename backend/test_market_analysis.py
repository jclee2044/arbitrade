from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest

from backend.market_analysis import MarketAnalysis, slots, weekly_bars, price_reading
from backend.provider_history import MARKET_ZONE


def et(day, hour, minute=0):
    return datetime.fromisoformat(day).replace(hour=hour, minute=minute, tzinfo=MARKET_ZONE)


class ScheduleTests(unittest.IsolatedAsyncioTestCase):
    def test_dst_and_weekends(self):
        for day, offset in [('2026-07-04',-4),('2026-12-05',-5)]:
            for hour in (10,13,16):
                stamp = et(day,hour)
                self.assertEqual(slots(stamp)[0],stamp)
                self.assertEqual(slots(stamp-timedelta(seconds=1))[1],stamp)
                self.assertEqual(stamp.utcoffset(),timedelta(hours=offset))
        self.assertEqual(slots(et('2026-03-08',8))[1].hour,10)
        self.assertEqual(slots(et('2026-11-01',8))[0].hour,16)

    async def test_three_reports_restart_and_list_revision(self):
        now = et('2026-12-02',10)
        built = []
        async def make(tickers, slot):
            built.append((slot.hour,tickers))
            return dict(slot=slot.isoformat(), market=True, quote={'price':1},
                        generated_at=now.isoformat(), entries=[])
        with TemporaryDirectory() as d:
            path = Path(d)/'state.sqlite3'
            service = MarketAnalysis(path,make,clock=lambda:now)
            for hour in (10,13,16):
                now = et('2026-12-02',hour)
                await service.run_once()
                await service.run_once()
            service = MarketAnalysis(path,make,clock=lambda:now)
            await service.run_once()
            self.assertEqual([h for h,_ in built],[10,13,16])
            self.assertEqual(service.state()['report']['slot'],now.isoformat())
            self.assertIsNone(service.save(['AMD'])['report'])
            await service.run_once()
            service.save(['AMD'])
            await service.run_once()
            self.assertEqual(len(built),4)
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute('SELECT COUNT(*) FROM market_reports').fetchone()[0],4)

    def test_missing_day_and_early_close(self):
        days = {'2026-11-25':dict(close=102,high=103,volume=100),
                '2026-11-27':dict(close=105,high=106,volume=150)}
        sessions = [(day,et(day,9,30),et(day,hour)) for day,hour in
                    [('2026-11-24',16),('2026-11-25',16),('2026-11-27',13)]]
        friday = sessions[-1][2]
        self.assertEqual(weekly_bars(days,friday,[sessions]),[])
        self.assertEqual(weekly_bars(days,friday-timedelta(seconds=1),[sessions[1:]]),[])
        self.assertEqual(weekly_bars(days,friday,[sessions[1:]])[0]['volume'],250)
        days['2026-11-25']['volume']=0
        self.assertIsNone(weekly_bars(days,friday,[sessions[1:]])[0]['volume'])
        price=price_reading(days,friday,sessions[-1],sessions[-2],friday+timedelta(hours=3),[])
        self.assertEqual(price['price'],105)
        self.assertEqual(price['as_of'],friday.isoformat())
