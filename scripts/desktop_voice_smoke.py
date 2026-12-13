"""Check desktop voice caption formatting and scrolling in Chromium."""

import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-desktop-voice'))
    parser.add_argument('--frontend', type=Path, help='Use a prebuilt dashboard')
    args = parser.parse_args()
    verify(args.output.resolve(), fixture='scripts.voice_fixture:app', driver='scripts/desktop_voice_smoke.mjs',
           data='controlled WebRTC voice captions', ports=(18157, 15257),
           frontend=args.frontend.resolve() if args.frontend else None)
