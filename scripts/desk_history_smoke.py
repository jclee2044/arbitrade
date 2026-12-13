"""Exercise weekly Live AI transcripts through the real browser and a disposable API."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts.history_smoke import verify
from scripts.smoke_test import ROOT


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend', type=Path)
    parser.add_argument('--api-root', type=Path, default=ROOT)
    args = parser.parse_args()
    with TemporaryDirectory(prefix='arbitrade-desk-history-') as directory:
        output = Path(directory)
        try:
            verify(output, fixture='scripts.desk_chat_fixture:app', driver='scripts/desk_history_smoke.mjs',
                   data='controlled company filings', ports=(18171, 15271),
                   frontend=args.frontend.resolve() if args.frontend else None, api_root=args.api_root.resolve())
        except Exception:
            if (output/'browser.log').exists():
                print((output/'browser.log').read_text())
            raise
