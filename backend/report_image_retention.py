"""Five-day retention for images belonging to Market Analysis reports."""
import asyncio
from contextlib import closing
from datetime import UTC, datetime, timedelta
import json
import logging
import sqlite3

IMAGE_LIFETIME = timedelta(days=5)
# Only report assessments have market_evidence. Earlier captures can lack its cutoff.
CAPTURE_STAMP = """coalesce(json_extract(result_json, '$.market_evidence.cutoff'),
    json_extract(result_json, '$.context.captured_at'), json_extract(result_json, '$.created_at'))"""
REPORT_IMAGES = """instr(body, '"view_images":') > 0"""
REPORT_CAPTURE = """length(png) > 0 AND json_type(result_json, '$.market_evidence') = 'object'"""


def image_deadline(stamp):
    return datetime.fromisoformat(stamp).astimezone(UTC) + IMAGE_LIFETIME


def discard_images(report):
    for row in report.get('entries', []):
        if decision := row.get('chart_decision'):
            decision.pop('view_images', None)


def prepare_cleanup(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(f'''CREATE INDEX IF NOT EXISTS report_images_by_age
            ON market_reports(julianday(slot)) WHERE {REPORT_IMAGES}''')
        db.execute(f'''CREATE INDEX IF NOT EXISTS report_captures_by_age
            ON classroom_decisions(julianday({CAPTURE_STAMP})) WHERE {REPORT_CAPTURE}''')


def cleanup(path, now):
    """Remove only image payloads, and return the next known expiry."""
    cutoff = (now.astimezone(UTC) - IMAGE_LIFETIME).isoformat()
    with closing(sqlite3.connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        # Lock before reading a report so a concurrent model checkpoint cannot be lost.
        expired = db.execute(f'''SELECT rowid FROM market_reports WHERE {REPORT_IMAGES}
            AND julianday(slot) <= julianday(?)''', (cutoff,)).fetchall()
        for (rowid,) in expired:
            report = json.loads(db.execute('SELECT body FROM market_reports WHERE rowid=?', (rowid,)).fetchone()[0])
            discard_images(report)
            db.execute('UPDATE market_reports SET body=? WHERE rowid=?', (json.dumps(report, allow_nan=False), rowid))
        db.execute(f"""UPDATE classroom_decisions SET png=x'' WHERE {REPORT_CAPTURE}
            AND julianday({CAPTURE_STAMP}) <= julianday(?)""", (cutoff,))
        oldest = [db.execute(f'''SELECT slot FROM market_reports WHERE {REPORT_IMAGES}
                      ORDER BY julianday(slot) LIMIT 1''').fetchone(),
                  db.execute(f'''SELECT {CAPTURE_STAMP} FROM classroom_decisions WHERE {REPORT_CAPTURE}
                      ORDER BY julianday({CAPTURE_STAMP}) LIMIT 1''').fetchone()]
    return min((image_deadline(row[0]) for row in oldest if row), default=None)


async def maintain_images(path, clock, next_expiry):
    while True:
        # Recheck for new or imported reports even when there was no upcoming deadline.
        delay = min(60, max(0, (next_expiry - clock()).total_seconds())) if next_expiry else 60
        await asyncio.sleep(delay)
        try:
            next_expiry = await asyncio.to_thread(cleanup, path, clock())
        except sqlite3.Error:
            logging.getLogger(__name__).exception('Could not clean up expired Market Analysis images')
            next_expiry = None
