"""Run the desktop and mobile Relative Strength SmokeTest."""
from pathlib import Path

from scripts.history_smoke import verify


if __name__ == '__main__':
    verify(Path('/tmp/arbitrade-relative-strength-smoke'), fixture='scripts.relative_strength_fixture:app',
           driver='scripts/relative_strength_smoke.mjs', data='constructed official-index and ticker closes',
           ports=(18159, 15259))
