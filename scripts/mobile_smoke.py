"""Exercise the mobile workspace in Chromium with disposable services."""
from pathlib import Path

from scripts.history_smoke import verify

if __name__ == '__main__':
    verify(Path('/tmp/arbitrade-mobile-smoke'), driver='scripts/mobile_smoke.mjs')
