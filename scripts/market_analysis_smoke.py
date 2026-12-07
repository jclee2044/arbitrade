"""Check the scheduled watchlist page using disposable services and Chromium."""
from pathlib import Path
from scripts.history_smoke import verify

if __name__ == '__main__':
    verify(Path('/tmp/arbitrade-market-analysis-smoke'), 'scripts.market_analysis_fixture:app',
           'scripts/market_analysis_smoke.mjs', 'Constructed stock, sector and market bars with controlled Decisions and Responses',
           ports=(18462,15462), timeout=110)
