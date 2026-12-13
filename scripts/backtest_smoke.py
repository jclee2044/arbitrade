"""Exercise setup outcomes with local services, a real browser and disposable SQLite."""
import argparse
from pathlib import Path
from scripts.history_smoke import verify
from scripts.smoke_test import ROOT


def run(output,frontend=None,api_root=ROOT):
    verify(output, 'scripts.backtest_fixture:app', 'scripts/backtest_smoke.mjs',
           'bounded synthetic stock, sector and benchmark sessions',ports=(18182,15282),frontend=frontend,api_root=api_root)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=Path('/tmp/arbitrade-backtest-outcomes'))
    parser.add_argument('--frontend',type=Path)
    parser.add_argument('--api-root',type=Path,default=ROOT)
    args=parser.parse_args()
    run(args.output.resolve(),args.frontend.resolve() if args.frontend else None,args.api_root.resolve())
