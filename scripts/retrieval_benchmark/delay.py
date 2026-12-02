"""Run the retrieval workload with a controlled 40 ms delay on each market-data leg."""
import asyncio
import importlib
from unittest.mock import patch

from scripts.retrieval_benchmark import run


def delayed(module):
    async def service(scope, receive, send):
        app = importlib.import_module(module).app
        if scope.get('path') not in {'/api/live', '/api/watchlist/stream', '/api/watchlist/quotes'}:
            return await app(scope, receive, send)

        async def deliver(message):
            if message['type'] in {'websocket.send', 'http.response.body'}:
                await asyncio.sleep(.040)
            await send(message)

        await asyncio.sleep(.040)
        await app(scope, receive, deliver)
    return service


watch = delayed('scripts.retrieval_benchmark.fixture')
chart = delayed('scripts.chart_benchmark_fixture')


if __name__ == '__main__':
    stages = {stage: (f'scripts.retrieval_benchmark.delay:{stage}', run.STAGES[stage][1])
              for stage in ('watch', 'chart')}
    with patch.dict(run.STAGES, stages):
        run.main()
