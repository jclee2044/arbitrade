"""Verify the watchlist in Chromium with isolated services and disposable data."""

import argparse
import os
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', choices=('layout', 'chart', 'quotes', 'live'), default='quotes',
                        help='Verify through the named stage, or use live for the open-session tick check.')
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-watchlist'))
    args = parser.parse_args()
    os.environ['ARBITRADE_WATCHLIST_SMOKE_STAGE'] = args.stage
    verify(args.output.resolve(), 'scripts.watchlist_fixture:app', 'scripts/watchlist_smoke.mjs',
           'Constructed session bars and immutable recorded observations', ports=(18353, 15353), timeout=120)
