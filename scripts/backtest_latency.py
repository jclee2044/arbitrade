"""Benchmark cold and repeat Backtest opens using a disposable workstation."""
import argparse
import json
from pathlib import Path
from time import perf_counter

from backend.daily_strategy import backtest
from scripts.history_fixture import app
from scripts.history_smoke import verify


@app.middleware('http')
async def measure_backtest(request, call_next):
    start = perf_counter()
    response = await call_next(request)
    if request.url.path == '/api/backtests/daily':
        duration = (perf_counter() - start) * 1000
        response.headers['Server-Timing'] = f'endpoint;dur={duration:.3f}'
    return response


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-backtest-latency'))
    output = parser.parse_args().output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    # Generate the reference in this process. Uvicorn starts with empty caches.
    (output / 'reference.json').write_text(json.dumps(backtest('baseline')))
    verify(output, 'scripts.backtest_latency:app', 'scripts/backtest_latency.mjs',
           'frozen daily research data, baseline strategy, 1 cold and 30 warm opens')
