"""Read real Parquet files and verify which receipt history the live chart sees."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from importlib.util import find_spec
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from backend import history, minute_store
from backend.live import LiveFeed
from backend.observations import ObservationStore
from backend.replay import Replay


@unittest.skipUnless(find_spec('pyarrow'), 'Install the optional Parquet dependency to run archive round trips')
class ArchiveTests(unittest.TestCase):
    def setUp(self):
        from backend import archive
        self.archive = archive
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.raw = self.root / 'quotes.sqlite3'
        self.store = self.enterContext(ObservationStore(self.raw))
        self.feed = LiveFeed(self.raw)
        self.day = date(2026, 11, 10)
        self.start = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.now = self.start + timedelta(days=2, seconds=150)

    def stamp(self, seconds):
        return self.start + timedelta(seconds=seconds)

    def add(self, seconds, price, counter, *, received=None, supersedes=None):
        source = self.stamp(seconds)
        return self.store.record(dict(id='AAPL', price=price, day_volume=counter,
                                      time=int(source.timestamp()*1000), test_data=True),
                                 received or source, source_time_utc=source.isoformat(), supersedes_id=supersedes)

    def seed(self):
        # Mixed integer/float OHLC with a real low-order bit beyond IEEE double precision.
        self.add(0, 2**53 + 1, 0)
        self.add(60, 0.10000000000000003, 2**53 + 1)
        target = self.add(120, 102, 2**53 + 2)
        self.add(86400, 202.5, 40)
        self.add(86460, 203, 50)
        self.add(86520, 205, 70)
        return target['observation_id']

    def current(self, now=None, revision=None):
        history._minute_cache.cache_clear()
        now = now or self.now
        with history.pin_live_minutes(revision, now):
            return self.feed.snapshot()

    def reference(self, now=None, receipt=None):
        return history.history_response(source='observations', database=self.raw, as_of=now or self.now,
                                        receipt_limit=receipt)

    def check_chart(self, now=None, revision=None):
        expected = self.reference(now, revision[-1] if revision else None)
        result = self.current(now, revision)
        for field in ('candles', 'coverage', 'moving_averages', 'excluded_out_of_session_minutes',
                      'unbucketed_observation_ids', 'as_of'):
            self.assertEqual(result[field], expected[field], field)
        return result['candles']

    def export(self):
        return self.archive.export_day(self.raw, 'AAPL', self.day, now=self.now)

    def test_round_trip_preserves_numeric_types_and_coverage_across_boundary(self):
        import pyarrow.parquet as pq
        self.seed()
        original = sha256(self.raw.read_bytes()).digest()
        expected = self.check_chart()
        published = self.export()
        path = Path(published['path'])
        self.assertEqual(pq.ParquetFile(path).metadata.num_rows, 3)
        self.assertEqual(sha256(path.read_bytes()).hexdigest(), published['sha256'])
        decoded = self.archive.read_partition(path, published['sha256'], 'AAPL', self.day.isoformat())
        self.assertEqual(decoded, expected[:3])
        for row, ref in zip(decoded, expected):
            for field in ('open', 'high', 'low', 'close', 'volume'):
                self.assertIs(type(row[field]), type(ref[field]))
        self.assertEqual([r['volume'] for r in decoded], [None, 2**53 + 1, 1])
        with patch.object(self.archive, 'read_partition', wraps=self.archive.read_partition) as reads:
            self.assertEqual(self.check_chart(), expected)
            self.assertGreater(reads.call_count, 0, 'Live chart must hydrate its old window from Parquet')
        self.assertEqual(sha256(self.raw.read_bytes()).digest(), original)

    def test_late_correction_crossing_archive_boundary_and_replay_prefix(self):
        old_id = self.seed()
        before = self.check_chart()
        previous = history.live_receipt_revision(self.raw)
        self.export()
        corrected_at = self.now + timedelta(seconds=1)
        self.add(86475, 211, 57, received=corrected_at, supersedes=old_id)
        after = self.check_chart(corrected_at)
        self.assertEqual(len(after), 5, 'Superseded minute disappears from archived day')
        self.assertEqual(after[-2]['close'], 211)
        self.assertEqual(after[-1]['volume'], 13)
        self.assertEqual(self.check_chart(self.now, previous), before)
        self.assertEqual(self.check_chart(corrected_at), after)
        replay = self.enterContext(closing(Replay(self.raw, 'AAPL', self.start, corrected_at)))
        for _ in range(6):
            replay.step()
        self.assertEqual(replay.snapshot()['candles'], before)
        self.assertEqual(replay.step()['candles'], after)

    def test_missing_or_corrupt_archive_falls_back_and_reexport_recovers(self):
        self.seed()
        expected = self.check_chart()
        info = self.export()
        target = Path(info['path'])
        target.write_bytes(b'incomplete parquet')
        self.assertEqual(self.check_chart(), expected)
        target.unlink(missing_ok=True)
        self.assertEqual(self.check_chart(), expected)
        for malformed in ('damaged-day', '2026-W46-2'):
            with closing(sqlite3.connect(minute_store.store_path(self.raw))) as db:
                db.execute("UPDATE minute_archive SET day=? WHERE symbol='AAPL'", (malformed,))
                db.commit()
            self.assertEqual(self.check_chart(), expected)
            with closing(sqlite3.connect(minute_store.store_path(self.raw))) as db:
                db.row_factory = sqlite3.Row
                self.assertEqual(self.archive.read_range(db, self.raw, 'AAPL'), expected)
        repaired = self.export()
        self.assertEqual(self.archive.read_partition(Path(repaired['path']), repaired['sha256'], 'AAPL', self.day.isoformat()),
                         expected[:3])
        self.assertEqual(self.check_chart(), expected)

    def test_completed_day_with_pending_future_receipt_never_leaks_or_stays_stale(self):
        self.seed()
        initial = self.check_chart()
        self.export()
        future = self.now + timedelta(seconds=10)
        self.add(77, 99, 2**53 + 2, received=future)
        self.assertEqual(self.check_chart(), initial)
        # The visible prefix can be published. The recorded activation time
        # will retire it exactly when the previously hidden receipt becomes eligible.
        visible = self.export()
        self.assertEqual(self.archive.read_partition(Path(visible['path']), visible['sha256'],
                         'AAPL', self.day.isoformat()), initial[:3])
        after = self.check_chart(future)
        self.assertEqual(after[1]['close'], 99)
        self.assertEqual(after[1]['volume'], 2**53 + 2)
        self.assertEqual(after[2]['volume'], 0)
        self.assertEqual(self.check_chart(self.now), initial)

    def test_interrupted_publish_retry_and_half_open_join(self):
        self.seed()
        expected = self.check_chart()
        with patch.object(self.archive.os, 'replace', side_effect=OSError('injected export interruption')):
            with self.assertRaises(OSError):
                self.export()
        self.assertEqual(self.check_chart(), expected)
        self.export()
        with closing(sqlite3.connect(minute_store.store_path(self.raw))) as db:
            db.row_factory = sqlite3.Row
            db.execute('BEGIN')
            read = lambda start, end: self.archive.read_range(db, self.raw, 'AAPL', start, end)
            start, split, end = [self.stamp(s).isoformat().replace('+00:00', 'Z') for s in (60, 86400, 86520)]
            left = read(start, split)
            right = read(split, end)
            self.assertEqual(left, expected[1:3])
            self.assertEqual(right, expected[3:5])
            self.assertEqual(read(start, end), left + right)
            self.assertEqual(read(split, split), [])

    def test_quiet_utc_day_can_be_published_on_completion_without_new_receipt(self):
        self.add(0, 100.125, 300)
        midnight = self.start.replace(hour=0) + timedelta(days=1)
        self.current(midnight - timedelta(seconds=1))
        with self.assertRaises(ValueError):
            self.archive.export_day(self.raw, 'AAPL', self.day, now=midnight - timedelta(microseconds=1))
        revision = history.live_receipt_revision(self.raw)
        expected = self.check_chart(midnight)
        info = self.archive.export_day(self.raw, 'AAPL', self.day, now=midnight)
        self.assertEqual(history.live_receipt_revision(self.raw), revision)
        self.assertEqual(expected, self.archive.read_partition(Path(info['path']), info['sha256'], 'AAPL', self.day.isoformat()))

    def test_concurrent_export_cannot_republish_a_superseded_partition(self):
        self.seed()
        before = self.check_chart()
        entered, release = Event(), Event()
        read_partition = self.archive.read_partition

        def hold_first_candidate(path, digest, symbol, day):
            rows = read_partition(path, digest, symbol, day)
            if Path(path).suffix == '.tmp' and not entered.is_set():
                entered.set()
                if not release.wait(10):
                    raise TimeoutError('Writer held before archive publication')
            return rows

        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(self.archive, 'read_partition', side_effect=hold_first_candidate):
            first = pool.submit(self.export)
            try:
                self.assertTrue(entered.wait(10))
                self.assertEqual(self.check_chart(), before)
                self.add(135, 107, 2**53 + 5, received=self.now)
                updated = self.check_chart()
                current = self.export()
            finally:
                release.set()
            try:
                first.result(timeout=10)
            except ValueError:
                pass  # The obsolete candidate may be rejected before registration.
        self.assertEqual(self.check_chart(), updated)
        self.assertEqual(self.archive.read_partition(Path(current['path']), current['sha256'], 'AAPL', self.day.isoformat()),
                         updated[:3])
