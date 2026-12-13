"""Run all-timeframe browser SmokeTest with isolated data and service cleanup."""
import argparse
from pathlib import Path
from scripts.history_smoke import verify

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-provider-history'))
    parser.add_argument('--closing-quote', action='store_true')
    args = parser.parse_args()
    if args.closing_quote:
        verify(args.output.resolve(), 'scripts.provider_history_fixture:app', 'scripts/daily_close_smoke.mjs',
               'constructed missing daily close and regular-session quote', ports=(18607, 15607))
    else:
        verify(args.output.resolve(), 'scripts.provider_history_fixture:app',
               'scripts/provider_history_smoke.mjs', 'constructed daily and intraday provider prices')
