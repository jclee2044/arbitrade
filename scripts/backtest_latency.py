"""Measure the current Backtest UI on a disposable workstation."""
import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-backtest-latency'))
    args = parser.parse_args()
    verify(args.output.resolve(), 'scripts.backtest_fixture:app', 'scripts/backtest_latency.mjs',
           'cold and repeat mobile opens, versioned summary and a separate replay',ports=(18183,15283))
