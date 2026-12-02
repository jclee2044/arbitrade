"""Run the disposable, student-operated Part 4.2 recording session."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen

from scripts.smoke_test import ROOT, stop, wait_ready

BACKEND = 'http://127.0.0.1:18423'
FRONTEND = 'http://127.0.0.1:15423'


def api(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = Request(BACKEND + path, data=data, headers={'Content-Type': 'application/json'})
    with urlopen(request, timeout=5) as response:
        return json.load(response)


def wait_for(predicate, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate(api('/api/paper/automation')):
            return
        time.sleep(0.25)
    raise RuntimeError('Timed out. Restart the demo and follow the printed setup steps.')


def event(clock, price=None):
    body = {'now': '2026-11-10T15:' + clock + 'Z'}
    if price is not None:
        body['price'] = price
    api('/fixture/event', body)


def main():
    with tempfile.TemporaryDirectory(prefix='arbitrade-part42-') as directory:
        env = dict(os.environ, ARBITRADE_DATABASE=str(Path(directory) / 'market.sqlite3'),
                   ARBITRADE_CONFIG_DATABASE=str(Path(directory) / 'state.sqlite3'),
                   ARBITRADE_PAPER_ORDER_SIZE='4', ARBITRADE_LIVE_FEED='off',
                   ARBITRADE_BACKEND_PORT='18423', ARBITRADE_FRONTEND_PORT='15423',
                   PYTHONPATH=str(ROOT / 'backend/.packages'))
        env.pop('OPENAI_API_KEY', None)
        services = []
        try:
            for command, url in [
                ([sys.executable, '-m', 'uvicorn', 'scripts.workstation_fixture:app',
                  '--host', '127.0.0.1', '--port', '18423'], BACKEND + '/api/health'),
                (['npm', '--prefix', 'frontend', 'run', 'dev'], FRONTEND),
            ]:
                service = subprocess.Popen(command, cwd=ROOT, env=env, start_new_session=True,
                                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                services.append(service)
                wait_ready(service, url)
            print('Open ' + FRONTEND + ' in one tab. Use AAPL, Live, 1m. In Signals > Crossover windows, apply 2 and 3.')
            print('Open Trade > Automation > Start paper automation. Click Trade again to return to Signals.', flush=True)
            print('Waiting for the demo browser.', flush=True)
            wait_for(lambda s: s['run'] and s['run']['enabled'], 900)
            print('Automation started.', flush=True)
            event('07:10', 13)
            event('08:00')
            wait_for(lambda s: any(a['candle_timestamp'].startswith('2026-11-10T15:07:')
                                   and a['status'] == 'no_order' for a in s['attempts']), 30)
            api('/fixture/control', {'scenario': 'buy'})
            event('08:10', 19)
            event('09:00')
            wait_for(lambda s: any(a.get('signal') == 'up' and a['status'] == 'pending'
                                   for a in s['attempts']), 30)
            input('Select Upward 10:08 ET. Ready to record. Press Enter here to release the $20 fill in 15 seconds. ')
            time.sleep(15)
            event('09:10', 20)
            wait_for(lambda s: any(a.get('signal') == 'up' and a['status'] == 'filled'
                                   for a in s['attempts']), 15)
            print('Four shares filled. Press Ctrl+C after recording to shut down.', flush=True)
            while True:
                time.sleep(60)
        finally:
            for service in reversed(services):
                stop(service)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
