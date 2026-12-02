"""Run the checkout's watchlist and charts on a private loopback port and temporary storage."""
from contextlib import contextmanager
from dataclasses import dataclass
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import shutil
import socket
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Candidate:
    url: str
    database: Path
    scratch: Path


def _prepare(work, seed_cache):
    backend = work / 'backend'
    data = backend / 'data'
    data.mkdir(parents=True)
    for source in (ROOT / 'backend').glob('*.py'):
        if not source.name.startswith('test_'):
            shutil.copyfile(source, backend / source.name)
    shutil.copytree(ROOT / 'backend/data/research', data / 'research')
    shutil.copyfile(ROOT / 'backend/data/sample-candles.csv', data / 'sample-candles.csv')
    if seed_cache:
        for source in (ROOT / 'backend/data').glob('observations*.json'):
            if source.name.endswith(('.watchlist.json', '.history.json')):
                shutil.copyfile(source, data / source.name)
    (work / 'scripts').mkdir()
    for name in ('market_open_candidate.py', 'swing_knowledge.py'):
        shutil.copyfile(ROOT / 'scripts' / name, work / 'scripts' / name)

    frontend = work / 'frontend'
    frontend.mkdir()
    for name in ('package.json', 'index.html', 'vite.config.js'):
        shutil.copyfile(ROOT / 'frontend' / name, frontend / name)
    for name in ('public', 'src'):
        shutil.copytree(ROOT / 'frontend' / name, frontend / name)
    # Vite may create build caches beneath node_modules. Keep that directory private.
    modules = frontend / 'node_modules'
    modules.mkdir()
    for package in (ROOT / 'frontend/node_modules').iterdir():
        if not package.name.startswith('.'):
            (modules / package.name).symlink_to(package, target_is_directory=True)


def _serve(fd):
    import uvicorn
    from fastapi.responses import Response
    from fastapi.staticfiles import StaticFiles
    from backend.main import app
    from backend.observations import ObservationStore

    with ObservationStore(os.environ['ARBITRADE_DATABASE']):
        pass
    # All ledgers and source observations belong to this process's temporary copy.
    @app.middleware('http')
    async def read_only(request, call_next):
        if request.method not in ('GET', 'HEAD'):
            return Response(status_code=405)
        return await call_next(request)

    app.mount('/', StaticFiles(directory=ROOT / 'frontend/dist', html=True))
    server = uvicorn.Server(uvicorn.Config(app, access_log=False, timeout_graceful_shutdown=4))
    with socket.socket(fileno=fd) as listener:
        server.run(sockets=[listener])


@contextmanager
def start_candidate(*, live=False, seed_cache=True, startup_timeout=60):
    """Yield a Candidate after a production build and API health check. Live Yahoo is opt-in."""
    from scripts.smoke_test import stop

    deadline = time.monotonic() + startup_timeout
    node = shutil.which('node')
    if not node:
        raise RuntimeError('The installed Node executable is required to build the candidate')
    with TemporaryDirectory(prefix='arbitrade-market-candidate-') as directory:
        work = Path(directory)
        database = work / 'backend/data/observations.sqlite3'
        _prepare(work, seed_cache)
        env = {
            'PATH': str(Path(node).parent) + os.pathsep + os.defpath,
            'HOME': directory, 'XDG_CACHE_HOME': str(work / 'cache'),
            'XDG_CONFIG_HOME': str(work / 'config'), 'TMPDIR': directory,
            'PYTHONPATH': str(ROOT / 'backend/.packages'), 'PYTHONDONTWRITEBYTECODE': '1',
            'ARBITRADE_DATABASE': str(database),
            'ARBITRADE_CONFIG_DATABASE': str(database.with_name('chart-config.sqlite3')),
            'ARBITRADE_LIVE_FEED': 'on' if live else 'off',
        }
        front = work / 'frontend'
        vite = front / 'node_modules/vite/bin/vite.js'
        subprocess.run([node, str(vite), 'build'], cwd=front, env=env, check=True,
                       stdout=subprocess.DEVNULL, timeout=max(0.001, deadline - time.monotonic()))
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            port = listener.getsockname()[1]
            process = subprocess.Popen(
                ['/usr/bin/python', '-B', '-m', 'scripts.market_open_candidate', str(listener.fileno())],
                cwd=work, env=env, pass_fds=(listener.fileno(),), start_new_session=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        try:
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f'Isolated candidate exited during startup (status {process.returncode})')
                connection = HTTPConnection('127.0.0.1', port, timeout=0.5)
                try:
                    connection.request('GET', '/api/health')
                    response = connection.getresponse()
                    if response.status == 200 and response.read() == b'{"status":"ok"}':
                        break
                except OSError:
                    pass
                finally:
                    connection.close()
                time.sleep(0.1)
            else:
                raise TimeoutError('Isolated candidate did not become healthy before startup timeout')
            yield Candidate(f'http://127.0.0.1:{port}', database, work)
        finally:
            stop(process)


if __name__ == '__main__':
    _serve(int(sys.argv[1]))
