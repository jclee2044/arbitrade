"""Run the Trade Strategist browser SmokeTest against disposable local services."""
import argparse
import tempfile
from pathlib import Path

from scripts.history_smoke import verify

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend', type=Path, help='Test a built dashboard')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='arbitrade-strategist-smoke-') as output:
        logs = Path(output)
        try:
            verify(logs, fixture='scripts.trade_strategist_fixture:app',
                   driver='scripts/trade_strategist_smoke.mjs', data='synthetic PDF and controlled model', ports=(18168, 15268),
                   frontend=args.frontend.resolve() if args.frontend else None)
        except Exception:
            for path in (logs / 'browser.log', logs / 'services.log'):
                if path.exists():
                    print(path.read_text())
            raise
