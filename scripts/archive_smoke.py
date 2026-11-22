"""Verify real Parquet-to-chart reads and fallback on a disposable market."""
import argparse
import os
from pathlib import Path
from unittest.mock import patch

from scripts.history_smoke import verify

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--benchmark', action='store_true', help='Run the 30-repetition click and receipt benchmark')
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-archive-smoke'))
    args = parser.parse_args()
    driver = 'scripts/chart_benchmark.mjs' if args.benchmark else 'scripts/archive_smoke.mjs'
    with patch.dict(os.environ, ARBITRADE_VERIFY_ARCHIVE='1'):
        verify(args.output.resolve(), 'scripts.archive_smoke_fixture:app', driver,
               'two-symbol SQLite market, verified Parquet session and frozen clock',
               ports=(18174, 15274), timeout=300)
