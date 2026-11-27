"""Verify a real worker restart and a trailing OCO exit with no frontend running."""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scripts.smoke_test import ROOT, stop, wait_ready


def until(check):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError(f'Timed out waiting for {check.__name__}')


def verify(output):
    output.mkdir(parents=True, exist_ok=True)
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = probe.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    report = dict(result='FAIL', input='Constructed Yahoo transport, production lifespan',
                  frontend_processes=0, browser_pages=0, backend_pids=[])
    with tempfile.TemporaryDirectory(prefix='arbitrade-protection-') as directory:
        ledger = Path(directory) / 'ledger.sqlite3'
        env = dict(os.environ, PYTHONPATH=str(ROOT/'backend/.packages'), ARBITRADE_LIVE_FEED='off',
                   ARBITRADE_CONFIG_DATABASE=str(ledger), ARBITRADE_DATABASE=str(Path(directory)/'market.sqlite3'))
        env.pop('OPENAI_API_KEY', None)
        def call(path, body=None):
            request = Request(base + path, data=None if body is None else json.dumps(body).encode(),
                              headers={'Content-Type': 'application/json'})
            with urlopen(request, timeout=5) as response:
                return json.load(response)

        def tick(seconds, price):
            call('/fixture/market?' + urlencode(dict(symbol='MSFT', price=price,
                 timestamp=f'2026-11-10T15:00:{seconds:02d}Z')), {})

        def orders():
            with closing(sqlite3.connect(ledger.as_uri() + '?mode=ro', uri=True)) as c:
                c.row_factory = sqlite3.Row
                return [dict(r) for r in c.execute("""
                    SELECT id,origin,status,order_type,stop_price,limit_price,quantity,
                           cancellation_reason FROM paper_orders
                    WHERE account_id='live' AND symbol='MSFT' ORDER BY id""")]

        def high_seen():
            return any(r['stop_price'] == '110' and r['status'] == 'pending' for r in orders())

        def subscribed():
            state = call('/fixture/subscriptions')
            return state if 'MSFT' in state['upstream'] and not state['viewers'].get('MSFT') else None

        server = None
        with (output/'services.log').open('w') as logs:
            def start():
                nonlocal server
                server = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'scripts.multi_ticker_paper_fixture:app',
                    '--host', '127.0.0.1', '--port', str(port)], cwd=ROOT, env=env,
                    stdout=logs, stderr=logs, start_new_session=True)
                report['backend_pids'].append(server.pid)
                wait_ready(server, base+'/api/health')

            try:
                start()
                result = call('/api/paper/v2/actions', dict(action='buy', symbol='MSFT', quantity=3,
                    request_id='protected-breakout', order_type='stop', stop_price='100',
                    protection=dict(trailing_mode='dollars', trailing_distance='5', take_profit='130')))
                assert result['result']['status'] == 'pending' and len(orders()) == 1
                until(subscribed)
                tick(1, 100)
                until(lambda: len(orders()) == 3)
                tick(2, 115)
                until(high_seen)
                report['before_restart'] = orders()
                stop(server)
                start()
                report['restored_subscriptions'] = until(subscribed)
                assert high_seen() and len(set(report['backend_pids'])) == 2
                tick(3, 108)
                until(lambda: all(r['status'] in ('filled', 'cancelled') for r in orders()))
                report['after_exit'] = orders()
                with closing(sqlite3.connect(ledger.as_uri()+'?mode=ro', uri=True)) as c:
                    c.row_factory = sqlite3.Row
                    fills = [dict(r) for r in c.execute("""SELECT o.origin,o.side,f.quantity,f.price,
                        f.receipt_id,f.observation_id,f.executed_at,f.price_source FROM paper_fills f
                        JOIN paper_orders o ON o.id=f.order_id WHERE o.account_id='live' ORDER BY f.id""")]
                    assert [(r['origin'], r['price'], r['quantity']) for r in fills] == [
                        ('manual', '100', 3), ('protective', '108', 3)]
                    cash = c.execute("SELECT cash FROM paper_accounts WHERE id='live'").fetchone()[0]
                    shares = c.execute("SELECT shares FROM paper_positions WHERE account_id='live' AND symbol='MSFT'").fetchone()[0]
                    assert (cash, shares) == ('1024', 0)
                    assert any(r['limit_price'] == '130' and r['status'] == 'cancelled' for r in orders())
                    report.update(result='PASS', fills=fills, cash=cash, shares=shares)
            finally:
                stop(server)
                report['server_stopped'] = server is None or server.poll() is not None
                (output/'report.json').write_text(json.dumps(report, indent=2)+'\n')
                print(json.dumps(report, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-protection-recovery'))
    verify(parser.parse_args().output.resolve())
