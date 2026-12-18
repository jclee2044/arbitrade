"""Cutoff and storage checks for the two Market Analysis image stores."""
import asyncio
from contextlib import closing
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from fastapi import HTTPException

from backend.classroom_decisions import ClassroomDecisions
from backend.market_analysis import MarketAnalysis
from backend.report_image_retention import cleanup, image_deadline, maintain_images, prepare_cleanup


class ReportRetentionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)/'reports.sqlite3'
        self.slot = '2026-10-30T16:00:00-04:00'
        self.deadline = datetime(2026, 11, 4, 20, tzinfo=UTC)
        self.now = self.deadline - timedelta(seconds=1)
        self.reports = MarketAnalysis(self.path, None, clock=lambda: self.now)
        self.decisions = ClassroomDecisions(self.path, clock=lambda: self.now)
        prepare_cleanup(self.path)

    def save_sample(self, slot, ticker='IBM'):
        bar = dict(date=slot[:10], open=2, high=4, low=1, close=3, volume=5)
        decision = dict(choice='wait', view_images={'1d':'data:image/png;base64,cG5n'})
        report = dict(slot=slot, generated_at=slot, entries=[dict(ticker=ticker, daily_chart=[bar], chart_decision=decision)])
        self.reports.store_report(report, 1, slot)
        return report

    def save_capture(self, ident, stamp, report=True):
        result = dict(context=dict(captured_at=stamp), choice='wait', created_at=stamp)
        if report:
            result['market_evidence'] = {'cutoff': stamp}
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('INSERT INTO classroom_decisions VALUES (?,?,?)', (ident, json.dumps(result), b'original'))

    def test_boundary_guards_fallback_cleanup_and_retries(self):
        self.assertEqual(image_deadline(self.slot), self.deadline)
        old = self.save_sample(self.slot)
        new_slot = self.now.isoformat()
        fresh = self.save_sample(new_slot)
        self.save_capture('report', self.slot)
        self.save_capture('desk', self.slot, report=False)
        self.save_capture('fresh', new_slot)
        self.assertEqual(cleanup(self.path, self.now), self.deadline)
        self.assertEqual(self.reports.decision_chart(1, self.slot, self.slot, 'IBM', '1d'), b'png')
        self.assertEqual(self.decisions.image('report'), b'original')

        self.now = self.deadline
        before = self.reports.state(1, self.slot)
        self.assertEqual(before['chart_image_ttl'], 0)
        self.assertEqual(before['report']['entries'][0]['chart_views'], {})
        with self.assertRaises(ValueError):
            self.decisions.image('report')
        with self.assertRaises(HTTPException) as expired:
            self.reports.decision_chart(1, self.slot, self.slot, 'IBM', '1d')
        self.assertEqual(expired.exception.status_code, 410)
        self.assertEqual(cleanup(self.path, self.now), image_deadline(new_slot))
        # A late checkpoint or retry cannot restore an expired attachment.
        old['generated_at'] = self.now.isoformat()
        self.reports.store_report(old, 1, self.slot)
        entry = self.reports.saved_report(1, self.slot)['entries'][0]
        self.assertEqual(entry['chart_decision'], {'choice':'wait'})
        self.assertEqual(entry['daily_chart'][0]['close'], 3)
        with self.assertRaises(HTTPException) as legacy:
            self.reports.decision_chart(1, self.slot, old['generated_at'], 'IBM', '1d')
        self.assertEqual(legacy.exception.status_code, 410)
        self.assertEqual(self.reports.saved_report(1, new_slot), fresh)
        self.assertEqual(self.decisions.get('report')['choice'], 'wait')
        self.assertEqual(self.decisions.image('desk'), b'original')
        self.assertEqual(self.decisions.image('fresh'), b'original')
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT length(png) FROM classroom_decisions WHERE id='report'").fetchone()[0], 0)

    async def test_worker_deletes_images_without_reads(self):
        self.save_sample(self.slot)
        self.save_capture('report', self.slot)
        due = cleanup(self.path, self.now)
        loop = asyncio.get_running_loop()
        start = loop.time()
        def clock():
            return self.deadline + timedelta(seconds=loop.time() - start - .1)
        task = asyncio.create_task(maintain_images(self.path, clock, due))
        try:
            async with asyncio.timeout(3):
                while True:
                    await asyncio.sleep(.05)
                    with closing(sqlite3.connect(self.path)) as db:
                        row = db.execute("SELECT length(png) FROM classroom_decisions WHERE id='report'").fetchone()
                    if row == (0,):
                        break
            self.assertNotIn('view_images', self.reports.saved_report(1, self.slot)['entries'][0]['chart_decision'])
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
