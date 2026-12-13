"""Exercise Skills in Chromium against a disposable backend and SQLite database."""

import argparse
from contextlib import closing
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile

from scripts.smoke_test import ROOT, stop, wait_ready


def verify(frontend: Path | None, api_root: Path, output: Path):
    with socket.socket() as api_listener, socket.socket() as web_listener:
        for listener in (api_listener, web_listener):
            listener.bind(('127.0.0.1', 0))
        api_port, web_port = (listener.getsockname()[1] for listener in (api_listener, web_listener))

    with tempfile.TemporaryDirectory(prefix='arbitrade-skills-') as directory, output.open('w') as log:
        state = Path(directory) / 'state.sqlite3'
        env = dict(os.environ, ARBITRADE_CONFIG_DATABASE=str(state),
                   ARBITRADE_DATABASE=str(state.with_name('observations.sqlite3')),
                   ARBITRADE_LIVE_FEED='off', ARBITRADE_BACKEND_PORT=str(api_port),
                   ARBITRADE_FRONTEND_PORT=str(web_port), PYTHONPATH=str(ROOT / 'backend/.packages'))
        env.pop('OPENAI_API_KEY', None)
        processes = []

        def launch(command, cwd):
            process = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=log, start_new_session=True)
            processes.append(process)
            return process

        try:
            api = launch([sys.executable, '-m', 'uvicorn', 'scripts.skills_fixture:app', '--host', '127.0.0.1',
                          '--port', str(api_port)], api_root)
            wait_ready(api, f'http://127.0.0.1:{api_port}/api/health')
            vite = [str(ROOT / 'frontend/node_modules/vite/bin/vite.js')]
            if frontend:
                vite += ['preview', '--outDir', str(frontend)]
            web = launch(['node', *vite], ROOT / 'frontend')
            wait_ready(web, f'http://127.0.0.1:{web_port}/api/health')
            subprocess.run(['node', 'scripts/skills_smoke.mjs'], cwd=ROOT, env=env, check=True, timeout=110)
            with closing(sqlite3.connect(state)) as db:
                saved = db.execute('SELECT command, prompt, description FROM ai_skills ORDER BY command').fetchall()
                overrides = db.execute('SELECT command, prompt FROM builtin_skill_prompts').fetchall()
                context_turns = db.execute("SELECT question, answer FROM desk_chat_turns WHERE question LIKE '/contextualize%' ORDER BY rowid").fetchall()
                assert db.execute('SELECT COUNT(*) FROM classroom_decisions').fetchone()[0] == 0
            assert saved == [('/persisted', 'Verify the saved prompt.', 'Summarize evidence for /persisted.')]
            assert overrides == [('/assess-chart', 'Assess the visible chart snapshot and explain the nearest support level.')]
            assert [question for question, _ in context_turns] == ['/contextualize', '/contextualize XOM', '/contextualize XOM']
            for (_, answer), etf in zip(context_turns, ['XLK', 'XLE', 'XLE']):
                assert 'SPY' in answer and etf in answer and answer.count('13-week relative strength') == 2
            print('PASS: SQLite retained the saved skill and Chart Evaluator replies without decision audit rows')
        finally:
            for process in reversed(processes):
                stop(process)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend', type=Path, help='Use a prebuilt dashboard')
    parser.add_argument('--api-root', type=Path, default=ROOT, help='Run the API from this checkout or release stage')
    parser.add_argument('--log', type=Path, default=Path('/tmp/arbitrade-skills-smoke.log'))
    args = parser.parse_args()
    verify(args.frontend.resolve() if args.frontend else None, args.api_root.resolve(), args.log.resolve())
