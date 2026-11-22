"""A durable derived-minute projection must agree with immutable receipt history."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from backend import history, minute_store
from backend.candles import utc_label
from backend.live import LiveFeed
from backend.observations import ObservationStore
from backend.replay import Replay


class MinuteStoreTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(TemporaryDirectory())
        self.raw = Path(temp) / 'quotes.sqlite3'
        self.sidecar = minute_store.store_path(self.raw)
        self.feed = LiveFeed(self.raw)
        self.store = self.enterContext(ObservationStore(self.raw))
        self.start = datetime(2026, 11, 10, 15, tzinfo=UTC)

    def moment(self, offset):
        return self.start + timedelta(seconds=offset)

    def add(self, source, receipt, price, total, supersedes=None):
        message = dict(id='AAPL', price=price, day_volume=total, time=source, test_data=True)
        return self.store.record(message, self.moment(receipt), supersedes_id=supersedes,
                                 source_time_utc=self.moment(source).isoformat())

    def reference(self, offset, **kwargs):
        return history.history_response(source='observations', database=self.raw,
                                        as_of=self.moment(offset), **kwargs)

    def read(self, offset, revision=None):
        with history.pin_live_minutes(revision, self.moment(offset)):
            return self.feed.snapshot()

    def persisted(self):
        with closing(sqlite3.connect(self.sidecar)) as db:
            receipt, = db.execute('SELECT receipt FROM minute_state WHERE symbol=?', ('AAPL',)).fetchone()
            return receipt, minute_store.read_range(db, 'AAPL')

    def check(self, offset):
        expected = self.reference(offset)
        actual = self.read(offset)
        for field in ('candles', 'moving_averages', 'coverage', 'unbucketed_observation_ids', 'as_of'):
            self.assertEqual(actual[field], expected[field], field)
        return actual['candles']

    def seed(self):
        self.add(-50, -50, 99, 990)
        self.add(5, 5, 100, 1000)
        self.add(5, 7, 103, 1020)
        self.add(67, 67, 102, 1040)

    def test_indexed_half_open_range_and_independent_process_restart(self):
        self.seed()
        raw_hash = sha256(self.raw.read_bytes()).digest()
        expected = self.check(120)
        self.assertEqual([row['volume'] for row in expected], [None, 30, 20])
        with closing(sqlite3.connect(self.sidecar)) as db:
            queries = []
            db.set_trace_callback(queries.append)
            subset = minute_store.read_range(db, 'AAPL', utc_label(self.start), utc_label(self.moment(60)))
            self.assertEqual(subset, [expected[1]])
            select = next(sql for sql in queries if 'minute_bars' in sql.lower())
            plan = ' '.join(row[3] for row in db.execute('EXPLAIN QUERY PLAN ' + select))
            self.assertIn('SEARCH minute_bars', plan)
            self.assertIn('timestamp>?', plan)
            self.assertIn('timestamp<?', plan)

        child = """
from datetime import datetime
import json, sys
from unittest.mock import patch
from backend.history import history_response, pin_live_minutes
with pin_live_minutes(None, datetime.fromisoformat(sys.argv[2])):
    with patch('backend.history.form_candles', side_effect=AssertionError('unexpected raw scan')):
        result = history_response(source='observations', database=sys.argv[1], live_minutes=True)
print(json.dumps(result['candles']))
"""
        result = subprocess.run([sys.executable, '-c', child, str(self.raw), self.moment(120).isoformat()],
                                check=True, capture_output=True, text=True, timeout=15)
        self.assertEqual(json.loads(result.stdout), expected)
        self.assertEqual(sha256(self.raw.read_bytes()).digest(), raw_hash)

    def test_late_tie_and_explicit_correction_update_successor_and_preserve_replay(self):
        self.seed()
        self.check(120)
        duplicate = self.add(5, 121, 103, 1020)
        self.assertTrue(duplicate['exact_repeat'])
        self.assertEqual(self.check(121)[-1]['volume'], 20)
        late = self.add(55, 122, 106, 1030)
        self.assertEqual([bar['volume'] for bar in self.check(122)], [None, 40, 10])
        self.add(61, 123, 105, 1035, supersedes=late['observation_id'])
        expected = self.check(124)
        self.assertEqual([bar['volume'] for bar in expected], [None, 30, 20])
        self.assertEqual(self.persisted(), (7, expected))
        replay = self.enterContext(closing(Replay(self.raw, 'AAPL', self.moment(-50), self.moment(124))))
        for offset in (-50, 5, 7, 67, 121, 122, 123):
            row = replay.step()
            ref = self.reference(offset, receipt_limit=row['replay']['current']['receipt_id'])
            for key in ('candles', 'coverage', 'moving_averages'):
                self.assertEqual(row[key], ref[key], key)

    def test_future_activation_rewind_and_session_gap(self):
        self.add(-1, -1, 100, 1000)
        self.add(11, 7, 110, 1010)
        self.add(20, 25, 120, 1020)
        for offset, close in ((6, 100), (10, 100), (11, 110), (24, 110), (25, 120), (5, 100), (30, 120)):
            history._minute_cache.cache_clear()  # Reopen entirely from persisted state each time.
            self.assertEqual(self.check(offset)[-1]['close'], close)
        tomorrow_open = 23 * 3600 + 30 * 60
        self.add(tomorrow_open, tomorrow_open, 125, 8)
        self.assertIsNone(self.check(tomorrow_open)[-1]['volume'])
        self.add(tomorrow_open + 60, tomorrow_open + 60, 122, 7)
        self.assertIsNone(self.check(tomorrow_open + 61)[-1]['volume'])

    def test_legacy_offset_tied_baseline_and_unbucketed_receipt_survive_update(self):
        self.add(-10, -10, 98, 980)
        self.add(40, 40, 99, 1000)
        # An older database can contain equivalent source instants with different ISO spellings.
        self.store.record(dict(id='AAPL', price=104, day_volume=990), self.moment(45),
                          source_time_utc='2026-11-10T10:00:40-05:00')
        unbucketed = self.store.record(dict(id='AAPL', price=120), self.moment(46))
        self.check(46)
        self.add(61, 61, 105, 1010)
        rows = self.check(61)
        self.assertEqual([row['volume'] for row in rows], [None, None, None])
        self.assertEqual(self.read(61)['unbucketed_observation_ids'], [unbucketed['observation_id']])

    def test_existing_unrelated_sibling_is_never_claimed(self):
        self.seed()
        with closing(sqlite3.connect(self.sidecar)) as other:
            other.execute('CREATE TABLE notes(note TEXT)')
            other.execute("INSERT INTO notes VALUES ('existing data')")
            other.commit()
        before = sha256(self.sidecar.read_bytes()).digest()
        self.assertEqual(self.check(120)[-1]['close'], 102)
        self.assertEqual(sha256(self.sidecar.read_bytes()).digest(), before)

    def test_abort_before_checkpoint_keeps_old_rows_and_retry_publishes_all(self):
        self.seed()
        self.check(120)
        before = self.persisted()
        self.add(55, 121, 106, 1030)
        with closing(sqlite3.connect(self.sidecar)) as db:
            for action in ('INSERT', 'UPDATE'):
                db.execute(f"""CREATE TRIGGER abort_{action} BEFORE {action} ON minute_state
                            BEGIN SELECT RAISE(ABORT,'simulated interruption'); END""")
            db.commit()
        self.check(122)  # Storage failure falls back to the receipt reference.
        self.assertEqual(self.persisted(), before)
        with closing(sqlite3.connect(self.sidecar)) as db:
            db.execute('DROP TRIGGER abort_INSERT')
            db.execute('DROP TRIGGER abort_UPDATE')
            db.commit()
        history._minute_cache.cache_clear()
        after = self.check(123)
        self.assertEqual(self.persisted(), (5, after))

    def test_concurrent_reader_sees_one_checkpoint_and_old_worker_cannot_replace_it(self):
        self.seed()
        old_rev = history.live_receipt_revision(self.raw)
        before = self.check(120)
        self.add(122, 122, 114, 1050)
        latest = self.reference(124)['candles']
        entered = Event()
        release = Event()
        calculate = history.form_candles

        def hold(*args, **kwargs):
            result = calculate(*args, **kwargs)
            entered.set()
            if not release.wait(5):
                raise TimeoutError('Reader did not release the writer')
            return result

        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(history, 'form_candles', side_effect=hold):
            with closing(sqlite3.connect(self.sidecar)) as reader:
                reader.execute('BEGIN')
                self.assertEqual(minute_store.read_range(reader, 'AAPL'), before)
                writer = pool.submit(self.read, 124)
                try:
                    self.assertTrue(entered.wait(5))
                    self.assertEqual(reader.execute("SELECT receipt FROM minute_state WHERE symbol='AAPL'").fetchone()[0], 4)
                    self.assertEqual(minute_store.read_range(reader, 'AAPL'), before)
                finally:
                    release.set()
                    reader.commit()
            self.assertEqual(writer.result(timeout=5)['candles'], latest)
        self.assertEqual(self.persisted(), (5, latest))
        self.assertEqual(self.read(120, old_rev)['candles'], before)
        self.assertEqual(self.persisted(), (5, latest))
