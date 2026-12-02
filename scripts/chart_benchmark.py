"""Measure live chart interactions on an isolated deterministic market."""
import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-chart-benchmark'))
    checks = parser.add_mutually_exclusive_group()
    checks.add_argument('--verify-cache', action='store_true',
                        help='Check exact paged preview, revision recovery, memory bounds and capture gating')
    checks.add_argument('--verify-range', action='store_true',
                        help='Compare complete wire bytes for the same paged interval on six ticker returns')
    args = parser.parse_args()
    driver = 'scripts/chart_cache_smoke.mjs' if args.verify_cache else 'scripts/chart_benchmark.mjs'
    if args.verify_range:
        driver = 'scripts/retrieval_benchmark/coverage.mjs'
    verify(args.output.resolve(), 'scripts.chart_benchmark_fixture:app',
           driver, 'constructed two-symbol, 720-minute history per ticker',
           ports=(18169, 15269), timeout=300)
