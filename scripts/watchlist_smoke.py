"""Verify the watchlist in Chromium with isolated services and disposable data."""

import argparse
import os
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group()
    target.add_argument('--stage', choices=('layout', 'chart', 'quotes', 'starred', 'live', 'stream', 'latency'),
                        default='quotes',
                        help='Verify through the named stage, or run only Starred, live ticks, or stream checks.')
    target.add_argument('--starred-release', type=Path, help='Check Starred on a built dashboard with disposable data.')
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-watchlist'))
    args = parser.parse_args()
    stage = 'starred' if args.starred_release else args.stage
    extended = stage in ('stream', 'latency')
    os.environ['ARBITRADE_WATCHLIST_SMOKE_STAGE'] = 'live' if extended else stage
    os.environ['ARBITRADE_WATCHLIST_PERF_ONLY'] = '1' if stage == 'latency' else '0'
    driver = 'scripts/watchlist_stream_smoke.mjs' if extended else 'scripts/watchlist_smoke.mjs'
    fixture = 'scripts.watchlist_stream_fixture:app' if extended else 'scripts.watchlist_fixture:app'
    verify(args.output.resolve(), fixture, driver,
           'Constructed session bars and immutable recorded observations',
           ports=(18354, 15354) if stage == 'latency' else (18353, 15353), timeout=180,
           frontend=args.starred_release.resolve() if args.starred_release else None)
