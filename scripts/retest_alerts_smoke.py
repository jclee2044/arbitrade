"""Open Live AI on a phone, enable its retest proposal and inspect progress in the chart bell."""
import argparse
from pathlib import Path
from scripts.history_smoke import verify

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-retest-alerts'))
    parser.add_argument('--frontend', type=Path)
    parser.add_argument('--api-root', type=Path, default=Path.cwd())
    args = parser.parse_args()
    verify(args.output.resolve(), 'scripts.retest_alerts_fixture:app', 'scripts/retest_alerts_smoke.mjs',
           'controlled conversation routing, completed LAES candles and local push transport',
           ports=(18723, 15723), frontend=args.frontend.resolve() if args.frontend else None, api_root=args.api_root.resolve())
