"""Run the Watchlist news browser SmokeTest with disposable services."""
import argparse
import os
from pathlib import Path
import socket
import subprocess
import tempfile

from scripts.smoke_test import ROOT, stop, wait_ready


def verify(frontend, api_root, browser_script='scripts/watchlist_news_smoke.mjs', *,
           fixture='scripts.watchlist_news_fixture:app', verify_log=None):
    with socket.socket() as api_socket, socket.socket() as ui_socket:
        for listener in (api_socket, ui_socket):
            listener.bind(('127.0.0.1', 0))
        api_port, ui_port = (listener.getsockname()[1] for listener in (api_socket, ui_socket))
    with tempfile.TemporaryDirectory(prefix='arbitrade-watchlist-news-') as directory:
        state = Path(directory)
        env = dict(os.environ, ARBITRADE_CONFIG_DATABASE=str(state / 'state.sqlite3'),
                   ARBITRADE_DATABASE=str(state / 'market.sqlite3'), ARBITRADE_LIVE_FEED='off',
                   ARBITRADE_BACKEND_PORT=str(api_port), ARBITRADE_FRONTEND_PORT=str(ui_port),
                   PYTHONPATH=os.pathsep.join(map(str, (api_root, ROOT / 'backend/.packages', ROOT))))
        for key in ('OPENAI_API_KEY', 'MASSIVE_API_KEY', 'ARBITRADE_MASSIVE_KEY_FILE'):
            env.pop(key, None)
        processes = []
        with (state / 'services.log').open('w') as log:
            def launch(command, cwd):
                process = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=log, start_new_session=True)
                processes.append(process)
                return process

            try:
                api = launch(['/usr/bin/python', '-m', 'uvicorn', fixture, '--host',
                              '127.0.0.1', '--port', str(api_port)], api_root)
                wait_ready(api, f'http://127.0.0.1:{api_port}/api/health')
                command = ['node', 'node_modules/vite/bin/vite.js']
                if frontend:
                    command += ['preview', '--outDir', str(frontend)]
                ui = launch(command, ROOT / 'frontend')
                wait_ready(ui, f'http://127.0.0.1:{ui_port}/api/health')
                subprocess.run(['node', browser_script], cwd=ROOT, env=env, check=True, timeout=90)
                if verify_log:
                    with (state / 'services.log').open() as observed:
                        verify_log(observed)
            except (RuntimeError, subprocess.SubprocessError):
                print((state / 'services.log').read_text()[-8000:])
                raise
            finally:
                for process in reversed(processes):
                    stop(process)
                print('Disposable services stopped:', all(process.poll() is not None for process in processes))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend', type=Path)
    parser.add_argument('--api-root', type=Path, default=ROOT)
    checks = parser.add_mutually_exclusive_group()
    checks.add_argument('--facets', action='store_true', help='Check AI backgrounds and fixed-scale drawer expansion')
    checks.add_argument('--voice', action='store_true', help='Check the story voice composer and WebRTC lifecycle')
    checks.add_argument('--display-time', action='store_true', help='Check date labels and Eastern midnight rollover')
    checks.add_argument('--text-selection', action='store_true', help='Select and copy news, analysis and chat text')
    checks.add_argument('--cache', action='store_true', help='Check cached headlines during delayed and failed refreshes')
    checks.add_argument('--headlines', action='store_true', help='Check the expanded headline list and story navigation')
    checks.add_argument('--agent', action='store_true', help='Check Company Reporter in the expanded headline list')
    checks.add_argument('--azure-swell', action='store_true', help='Check the shared AI button gradient and both actions')
    checks.add_argument('--weekend', action='store_true', help='Replay the weekend source and date regressions')
    checks.add_argument('--openai-releases', action='store_true', help='Check standalone OpenAI news and its sources')
    checks.add_argument('--model-launches', action='store_true', help='Replay the Ergo and Astra model launches')
    args = parser.parse_args()
    script = 'watchlist_news_smoke'
    fixture = 'scripts.watchlist_news_fixture:app'
    if args.facets:
        script = 'sky_facets_smoke'
    elif args.voice:
        script = 'watchlist_story_voice_smoke'
    elif args.display_time:
        script = 'display_time_smoke'
    elif args.text_selection:
        script = 'text_selection_smoke'
    elif args.cache:
        script = 'watchlist_news_cache_smoke'
    elif args.headlines:
        script = 'watchlist_news_headlines_smoke'
    elif args.agent:
        script = 'watchlist_news_agent_smoke'
        fixture = 'scripts.desk_chat_fixture:app'
    elif args.azure_swell:
        script = 'azure_swell_smoke'
    elif args.weekend:
        script = 'watchlist_news_weekend_smoke'
    elif args.openai_releases:
        script = 'watchlist_openai_releases_smoke'
    elif args.model_launches:
        script = 'watchlist_model_launches_smoke'
    verify(args.frontend.resolve() if args.frontend else None, args.api_root.resolve(), f'scripts/{script}.mjs', fixture=fixture)
