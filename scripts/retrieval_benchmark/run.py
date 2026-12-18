"""Time the watchlist, chart and saved-Yahoo history against isolated fixtures."""
import argparse
from contextlib import ExitStack, closing
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter
from urllib.parse import urlencode
from urllib.request import urlopen

from scripts.smoke_test import ROOT, stop, wait_ready

STAGES = {
    'watch': ('scripts.retrieval_benchmark.fixture:app', 'watch.mjs'),
    'chart': ('scripts.chart_benchmark_fixture:app', 'chart_benchmark.mjs'),
    'recorded': ('scripts.recorded_volume_fixture:app', 'recorded_volume_smoke.mjs'),
}


def digest(paths):
    result = hashlib.sha256()
    for path in sorted(set(paths)):
        result.update(path.relative_to(ROOT).as_posix().encode() + b'\0')
        result.update(hashlib.sha256(path.read_bytes()).digest())
    return result.hexdigest()


def fingerprint():
    backend = [p for p in (ROOT / 'backend').glob('*.py') if not p.name.startswith('test_')]
    frontend = [p for name in ('src', 'public') for p in (ROOT / 'frontend' / name).rglob('*') if p.is_file()]
    frontend.extend(ROOT / 'frontend' / name for name in ('index.html', 'package.json', 'package-lock.json', 'vite.config.js'))
    workload = [Path(__file__), Path(__file__).with_name('fixture.py'), Path(__file__).with_name('watch.mjs')]
    workload.extend(ROOT / 'scripts' / name for name in (
        'smoke_test.py', 'watchlist_fixture.py', 'chart_benchmark_fixture.py', 'chart_benchmark.mjs',
        'chart-benchmark-checks.mjs', 'chart-browser.mjs', 'recorded_volume_fixture.py', 'recorded_volume_smoke.mjs'))
    workload.extend([ROOT / 'frontend/src/watchlist-roster.json',
                     ROOT / 'docs/evidence/volume-2026-11-16/source-observations.json'])
    revision = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True, check=True)
    return dict(git_head=revision.stdout.strip(), application_sha256=digest(backend + frontend),
                workload_sha256=digest(workload))


def available_ports():
    with socket.socket() as backend, socket.socket() as frontend:
        backend.bind(('127.0.0.1', 0))
        frontend.bind(('127.0.0.1', 0))
        return backend.getsockname()[1], frontend.getsockname()[1]


def prepare(scratch, loops):
    frontend = scratch / 'frontend'
    frontend.mkdir()
    for name in ('src', 'public', 'index.html', 'package.json', 'vite.config.js'):
        source = ROOT / 'frontend' / name
        if source.is_dir():
            shutil.copytree(source, frontend / name)
        else:
            shutil.copy(source, frontend / name)
    # Vite can modify its dependency cache. Isolate it from a running dev server.
    shutil.copytree(ROOT / 'frontend/node_modules', frontend / 'node_modules', symlinks=True,
                    ignore=shutil.ignore_patterns('.vite', '.vite-temp'))
    drivers = scratch / 'scripts'
    drivers.mkdir()
    for name in ('chart_benchmark.mjs', 'chart-benchmark-checks.mjs', 'chart-browser.mjs', 'recorded_volume_smoke.mjs'):
        shutil.copy(ROOT / 'scripts' / name, drivers / name)
    shutil.copy(Path(__file__).with_name('watch.mjs'), drivers / 'watch.mjs')

    # Arbitrade credentials and proxy settings are unnecessary for these local fixtures.
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'XDG_RUNTIME_DIR') if k in os.environ}
    env.update(PYTHONDONTWRITEBYTECODE='1', PYTHON_DOTENV_DISABLED='1', ARBITRADE_LIVE_FEED='off',
               PYTHONPATH=os.pathsep.join((str(ROOT), str(ROOT / 'backend/.packages'))),
               ARBITRADE_WATCHLIST_SMOKE_STAGE='live', ARBITRADE_BENCH_REPEATS=str(loops),
               ARBITRADE_BENCH_DIST=str(frontend / 'dist'))
    return env


def read_url(url):
    with urlopen(url, timeout=15) as response:
        return response.read()


def timed_recorded_queries(base, database):
    evidence = json.loads(read_url(base + '/api/verification/volume-evidence'))
    target = evidence['timestamp'].replace('Z', '+00:00')
    end = evidence['as_of']
    url = base + '/api/history?' + urlencode(dict(source='observations', timeframe='1m', as_of=end, include_status='true'))
    samples = []
    for _ in range(30):
        start = perf_counter()
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
            baseline = db.execute(evidence['sql'], ('2026-11-16T15:16:00+00:00', target, end)).fetchone()
            current = db.execute(evidence['sql'], (target, '2026-11-16T15:18:00+00:00', end)).fetchone()
        sql_ms = (perf_counter() - start) * 1000
        assert current[3] - baseline[3] == evidence['expected_volume'] == 67670
        start = perf_counter()
        payload = read_url(url)
        http_ms = (perf_counter() - start) * 1000
        row = next(row for row in json.loads(payload)['candles'] if row['timestamp'] == evidence['timestamp'])
        assert row['close'] == current[2] == 354.04 and row['volume'] == evidence['expected_volume']
        samples.append(dict(sql_ms=sql_ms, http_ms=http_ms, bytes=len(payload)))
    return samples


def start(stack, command, cwd, env, url):
    process = subprocess.Popen(command, cwd=cwd, env=env, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, start_new_session=True)
    stack.callback(stop, process)
    wait_ready(process, url)


def measure(stage, scratch, output, env):
    api, web = available_ports()
    if stage == 'watch':
        web = api
    fixture, driver = STAGES[stage]
    market = scratch / f'{stage}.sqlite3'
    env = dict(env, ARBITRADE_DATABASE=str(market), ARBITRADE_CONFIG_DATABASE=str(scratch / f'{stage}-state.sqlite3'),
               ARBITRADE_BACKEND_PORT=str(api), ARBITRADE_FRONTEND_PORT=str(web))
    results = output / stage
    results.mkdir()
    base = f'http://127.0.0.1:{api}'
    with ExitStack() as stack:
        start(stack, ['/usr/bin/python', '-m', 'uvicorn', fixture, '--host', '127.0.0.1', '--port', str(api)],
              ROOT, env, base + '/api/health')
        if stage != 'watch':
            start(stack, [str(scratch / 'frontend/node_modules/.bin/vite')], scratch / 'frontend', env,
                  f'http://127.0.0.1:{web}')
        if stage == 'recorded':
            samples = timed_recorded_queries(base, market)
            (results / 'sql-http.json').write_text(json.dumps(samples, indent=2) + '\n')
        run = subprocess.run(['node', str(scratch / 'scripts' / driver), str(results)], cwd=scratch, env=env,
                             capture_output=True, text=True, timeout=400, check=True)
        summary = json.loads(run.stdout)
        if stage == 'recorded':
            summary['timing'] = {}
            for key in ('sql_ms', 'http_ms', 'bytes'):
                values = sorted(sample[key] for sample in samples)
                summary['timing'][key] = dict(p50=values[14], p95=values[28])
    (output / f'{stage}.json').write_text(json.dumps(summary, indent=2) + '\n')
    print(stage, json.dumps(summary), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path, help='New directory for summaries and individual samples')
    parser.add_argument('--stages', nargs='+', choices=STAGES, default=list(STAGES))
    parser.add_argument('--loops', type=int, choices=range(1, 101), default=30, metavar='1-100',
                        help='Chart iterations. Watchlist and saved-data sample counts are fixed.')
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    before = fingerprint()
    metadata = dict(before=before, stages=args.stages, chart_loops=args.loops)
    (output / 'fingerprint.json').write_text(json.dumps(metadata, indent=2) + '\n')
    with TemporaryDirectory(prefix='arbitrade-perf-isolated-') as directory:
        scratch = Path(directory)
        env = prepare(scratch, args.loops)
        if 'watch' in args.stages:
            subprocess.run([str(scratch / 'frontend/node_modules/.bin/vite'), 'build'], cwd=scratch / 'frontend',
                           env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45, check=True)
        for stage in args.stages:
            measure(stage, scratch, output, env)
    metadata['after'] = fingerprint()
    (output / 'fingerprint.json').write_text(json.dumps(metadata, indent=2) + '\n')
    if metadata['before'] != metadata['after']:
        raise RuntimeError('Application, workload, or Git HEAD changed during this run; see fingerprint.json')


if __name__ == '__main__':
    main()
