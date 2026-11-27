"""Run the multi-ticker paper trading browser and SQLite SmokeTest."""

import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-multi-ticker-paper'))
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--advanced', action='store_true', help='Verify advanced order and protection controls')
    modes.add_argument('--markers', action='store_true', help='Verify execution markers and capture chart screenshots')
    args = parser.parse_args()
    driver = 'advanced_orders_smoke' if args.advanced else 'multi_ticker_paper_smoke'
    if args.markers:
        verify(args.output.resolve(), 'scripts.execution_marker_fixture:app', 'scripts/execution_marker_smoke.mjs',
               'deterministic market receipts and a disposable broker ledger', ports=(18266, 15266), timeout=150)
    else:
        verify(args.output.resolve(), 'scripts.multi_ticker_paper_fixture:app', f'scripts/{driver}.mjs',
               'constructed Yahoo transport and disposable paper ledger',
               ports=(18265, 15265) if args.advanced else (18152, 15252))
