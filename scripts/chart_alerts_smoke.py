"""Start disposable services and verify mobile chart alerts in Chromium."""

import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-chart-alerts-smoke'))
    args = parser.parse_args()
    verify(args.output, 'scripts.chart_alerts_fixture:app', 'scripts/chart_alerts_smoke.mjs',
           'constructed closes and a controlled Web Push transport', ports=(18494, 15494))
