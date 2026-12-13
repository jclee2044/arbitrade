"""Exercise mobile dictation with the installed Parakeet weights and disposable services."""

import argparse
from pathlib import Path

from scripts.smoke_test import ROOT
from scripts.watchlist_news_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend', type=Path)
    parser.add_argument('--api-root', type=Path, default=ROOT)
    args = parser.parse_args()
    verify(args.frontend.resolve() if args.frontend else None, args.api_root.resolve(),
           'scripts/dictation_smoke.mjs')
