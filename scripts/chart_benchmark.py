"""Measure live chart interactions on an isolated deterministic market."""
import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-chart-benchmark'))
    verify(parser.parse_args().output.resolve(), 'scripts.chart_benchmark_fixture:app',
           'scripts/chart_benchmark.mjs', 'constructed two-symbol, 720-minute history per ticker',
           ports=(18169, 15269), timeout=300)
