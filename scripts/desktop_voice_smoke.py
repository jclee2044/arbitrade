"""Check voice caption spacing on phones and desktops, archived captions and desktop scrolling in Chromium."""

import argparse
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-desktop-voice'))
    parser.add_argument('--frontend', type=Path, help='Use a prebuilt dashboard')
    parser.add_argument('--mobile-transcript', action='store_true', help='Check mobile voice controls and touch scrolling')
    args = parser.parse_args()
    driver = 'scripts/mobile_voice_smoke.mjs' if args.mobile_transcript else 'scripts/desktop_voice_smoke.mjs'
    verify(args.output.resolve(), fixture='scripts.voice_fixture:app', driver=driver,
           data='controlled WebRTC voice captions', ports=(18173, 15273) if args.mobile_transcript else (18157, 15257),
           frontend=args.frontend.resolve() if args.frontend else None)
