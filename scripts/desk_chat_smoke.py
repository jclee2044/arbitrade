"""Browser SmokeTest for the desk chat, with disposable chart and audit storage."""
import argparse
import os
import json
import sys
from hashlib import sha256
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
from contextlib import closing

from scripts.chart_smoke import paper_records
from scripts.smoke_test import ROOT, stop, wait_ready


def verify(output, live, conversation, strategy=False, research=False, *, orchestrator=False, weekly=False, frontend=None, api_root=ROOT):
    if strategy:
        from scripts.backtest_smoke import run
        return run(output, frontend, api_root)
    output.mkdir(parents=True, exist_ok=True)
    with socket.socket() as api_socket, socket.socket() as ui_socket:
        for listener in (api_socket, ui_socket):
            listener.bind(('127.0.0.1', 0))
        api_port, ui_port = (listener.getsockname()[1] for listener in (api_socket, ui_socket))
    with tempfile.TemporaryDirectory(prefix='arbitrade-desk-chat-') as directory, (output / 'services.log').open('w') as log:
        state = Path(directory) / 'state.sqlite3'
        env = dict(os.environ, ARBITRADE_CONFIG_DATABASE=str(state),
                   ARBITRADE_DATABASE=str(Path(directory) / 'market.sqlite3'),
                   ARBITRADE_LIVE_FEED='off', ARBITRADE_BACKEND_PORT=str(api_port), ARBITRADE_FRONTEND_PORT=str(ui_port),
                   PYTHONPATH=str(ROOT / 'backend/.packages'),
                   ARBITRADE_CHAT_SMOKE_PROVIDER='live' if live else 'controlled',
                   ARBITRADE_CHAT_CONVERSATION='1' if conversation else '0')
        if not live:
            env.pop('OPENAI_API_KEY', None)

        def launch(command, cwd=ROOT):
            return subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=log, start_new_session=True)

        backend = web = None
        try:
            backend = launch([sys.executable, '-m', 'uvicorn', 'scripts.desk_chat_fixture:app', '--port', str(api_port)],
                             api_root)
            wait_ready(backend, f'http://127.0.0.1:{api_port}/api/health')
            before = paper_records(state)
            command = (['npm', '--prefix', 'frontend', 'run', 'preview', '--', '--outDir', str(frontend)]
                       if frontend else ['npm', '--prefix', 'frontend', 'run', 'dev'])
            web = launch(command)
            wait_ready(web, f'http://127.0.0.1:{ui_port}/api/health')
            driver = ('scripts/weekly_assessment_smoke.mjs' if weekly else 'scripts/orchestrator_smoke.mjs' if orchestrator else 'scripts/stock_research_smoke.mjs' if research else
                      'scripts/desk_chat_smoke.mjs')
            subprocess.run(['node', driver, str(output), 'live' if live else 'controlled',
                            'conversation' if conversation else 'single'],
                           cwd=ROOT, env=env, check=True, timeout=200 if live else 90)
            after = paper_records(state)
            if research or orchestrator:
                assert after == before
                expected = 0
            elif conversation:
                for table in ('paper_orders', 'paper_fills'):
                    assert after[table] == before[table]
                expected = 2 if live else 3
            else:
                assert after == before
                expected = 1 if live else 4
            with closing(sqlite3.connect(state)) as db:
                assert db.execute('SELECT COUNT(*) FROM classroom_decisions').fetchone()[0] == expected
                if orchestrator:
                    scopes = db.execute('SELECT scope, question FROM desk_chat_turns ORDER BY rowid').fetchall()
                    threads = {}
                    for scope, question in scopes:
                        identifier, role, *_ = json.loads(scope)
                        if role == 'orchestrator':
                            threads.setdefault(identifier, []).append(question)
                    assert len(threads) == 4, threads
                    assert sorted(map(len, threads.values())) == [1, 1, 11, 11], threads
                    for questions in threads.values():
                        if len(questions) > 1:
                            assert questions[-5:-2] == ['What did MSFT report?', 'Any recent news about MSFT?', 'Test']
                            assert questions[-2].startswith('Inspect IBM daily from July 6 through July 8')
                            assert questions[-1] == 'How is LAES performance against its sector performance?'
                    answers = db.execute('SELECT answer FROM desk_chat_turns WHERE question LIKE ?',
                                         ('How is LAES performance%',)).fetchall()
                    assert len(answers) == 2
                    assert all('XLK' in answer and '13-week relative strength' in answer for answer, in answers)
                elif research:
                    turns = db.execute('SELECT scope, question FROM desk_chat_turns ORDER BY rowid').fetchall()
                    reporter = [scope for scope, _ in turns if json.loads(scope)[1] == 'stock_research']
                    assert len(reporter) == 6 and len(set(reporter)) == 2, turns
                    desk = [q for scope, q in turns if json.loads(scope)[1] == 'orchestrator']
                    assert len(desk) == 8 and desk.count('Explain the wait rule.') == 2, turns
                elif strategy:
                    evidence = json.loads((output / 'strategy.json').read_text())
                    facts = evidence['selected_facts']
                    payloads = db.execute('SELECT facts, png_hash FROM strategy_payloads ORDER BY rowid').fetchall()
                    saved = db.execute('SELECT result_json,png FROM classroom_decisions ORDER BY rowid').fetchall()
                    assert len(payloads) == len(saved) == 3
                    for (packet, digest), (record, png) in zip(payloads, saved):
                        assert json.loads(packet) == json.loads(record)['strategy_facts'] == facts
                        assert sha256(png).hexdigest() == digest
                    assert db.execute('SELECT COUNT(*) FROM desk_assessments').fetchone()[0] == 1
                    print('PASS: all provider input packets and PNG digests match the saved decision audits')
                elif conversation:
                    assert db.execute('SELECT COUNT(*) FROM desk_assessments WHERE data_mode = ?', ('replay',)).fetchone()[0] == expected
                    if not live:
                        saved, = db.execute('SELECT answer FROM desk_chat_turns WHERE question LIKE ?',
                                            ('What does WAIT%',)).fetchone()
                        assert saved.startswith('**WAIT** keeps the account flat.\n\n- Stay out of the market.')
            print('PASS: expected chart audit rows; paper orders and fills unchanged')
        finally:
            stop(web)
            stop(backend)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-desk-chat'))
    parser.add_argument('--live', action='store_true', help='Use backend credentials and real OpenAI calls with constructed chart data')
    parser.add_argument('--conversation', action='store_true', help='Compare two consecutive chart snapshots in one chat')
    parser.add_argument('--strategy', action='store_true', help='Verify frozen strategy evidence with controlled providers')
    parser.add_argument('--orchestrator', action='store_true', help='Verify AI routing, follow-ups, sources and voice')
    parser.add_argument('--research', action='store_true', help='Verify Company Reporter with controlled providers')
    parser.add_argument('--weekly', action='store_true', help='Verify visible weekly readings, missing volume and older daily captures')
    parser.add_argument('--frontend', type=Path, help='Use a prebuilt dashboard')
    parser.add_argument('--api-root', type=Path, default=ROOT, help='Run the API from this checkout or release stage')
    args = parser.parse_args()
    if sum((args.strategy, args.research, args.orchestrator, args.weekly)) > 1 or ((args.strategy or args.research or args.orchestrator or args.weekly) and (args.live or args.conversation)):
        parser.error('Select one offline specialist scenario at a time')
    verify(args.output.resolve(), args.live, args.conversation, args.strategy, args.research,
           orchestrator=args.orchestrator, weekly=args.weekly, frontend=args.frontend.resolve() if args.frontend else None, api_root=args.api_root.resolve())
