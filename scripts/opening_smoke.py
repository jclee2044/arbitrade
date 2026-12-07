"""Verify the opening screen in Chromium with disposable services."""
from pathlib import Path

from scripts.history_smoke import verify

if __name__ == '__main__':
    verify(Path('/tmp/arbitrade-opening-smoke'), driver='scripts/opening_smoke.mjs',
           data='Constructed three-day chart history', ports=(18550, 15550))
