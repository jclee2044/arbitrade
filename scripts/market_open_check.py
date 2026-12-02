"""Observe the serving dashboard and the checkout on a real market open."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from datetime import UTC, date, datetime, time, timedelta
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import subprocess
from tempfile import NamedTemporaryFile
from zoneinfo import ZoneInfo

from scripts.market_open_candidate import start_candidate


ROOT = Path(__file__).resolve().parents[1]
EASTERN = ZoneInfo('America/New_York')
DASHBOARD = 'http://127.0.0.1:5173'
LABELS = {'dashboard': 'Running dashboard', 'checkout': 'Updated checkout with disposable storage'}


def now():
    return datetime.now(UTC)


def atomic_write(path, content):
    with NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, delete=False) as tmp:
        tmp.write(content)
    Path(tmp.name).replace(path)


def receipt_check(database, packet, session):
    if not packet:
        return {'status': 'unverified', 'reason': 'No current-session chart receipt in the browser evidence.'}
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        row = db.execute(
            "SELECT o.ticker, o.source_time_utc, r.received_at_utc, o.payload_json "
            "FROM receipts r JOIN observations o ON o.id=r.observation_id "
            "WHERE o.provider='yahoo' AND o.id=? AND r.id=?",
            (packet['observationId'], packet['receiptId']),
        ).fetchone()
    if not row:
        return {'status': 'failed', 'reason': 'The chart receipt did not resolve in the isolated recorder.'}
    source_time = datetime.fromisoformat(row[1])
    payload = json.loads(row[3])
    matches = (row[0] == payload.get('id') == packet['symbol'] and payload.get('price') == packet['price']
               and source_time == datetime.fromisoformat(packet['sourceTime'])
               and datetime.fromisoformat(row[2]) == datetime.fromisoformat(packet['receivedAt'])
               and source_time >= datetime.combine(session, time(9, 30), EASTERN)
               and source_time.astimezone(EASTERN).date() == session)
    return {'status': 'pass' if matches else 'failed', 'symbol': row[0],
            'receiptId': packet['receiptId'], 'observationId': packet['observationId'],
            'sourceTime': row[1], 'receivedAt': row[2], 'recordedPrice': payload.get('price')}


def browser_run(label, url, session, directory):
    output = directory / (label + '-browser.json')
    command = [shutil.which('node') or 'node', 'scripts/verify_market_open.mjs', '--url', url,
               '--session', session.isoformat(), '--output', str(output), '--timeout-seconds', '120']
    env = {key: os.environ[key] for key in ('PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'XDG_RUNTIME_DIR')
           if key in os.environ}
    process = subprocess.Popen(command, cwd=ROOT, env=env, start_new_session=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        exit_code = process.wait(timeout=210)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        return {'status': 'failed', 'reason': 'The live browser check exceeded 210 seconds.'}
    if not output.is_file():
        return {'status': 'failed', 'reason': f'Browser exited {exit_code} before saving evidence.'}
    data = json.loads(output.read_text())
    if data['session'] != session.isoformat():
        raise ValueError('Browser report session mismatch')
    status = data['status']
    if status == 'pass' and exit_code != 0:
        status = 'failed'
    return {'status': status, 'transport': data['transport'], 'watchlist': data['watchlist']['status'],
            'chart': data['chart']['status'], 'watchReason': data['watchlist'].get('reason'),
            'chartReason': data['chart'].get('reason'), 'exitCode': exit_code,
            'tick': data['watchlist'].get('matched'), 'fallback': data['watchlist'].get('fallbackMatched'),
            'browserFile': output.name, 'chartReceipt': data.get('chartReceipt')}


def measure(label, session, directory):
    if label == 'dashboard':
        return browser_run(label, DASHBOARD, session, directory)
    with start_candidate(live=True) as candidate:
        result = browser_run(label, candidate.url, session, directory)
        try:
            result['recorder'] = receipt_check(candidate.database, result.get('chartReceipt'), session)
        except (sqlite3.Error, KeyError, ValueError, TypeError) as exc:
            result['recorder'] = {'status': 'unverified', 'reason': f'Chart receipt lookup error ({type(exc).__name__}).'}
        if result['recorder']['status'] == 'failed':
            result['status'] = 'failed'
        elif result['recorder']['status'] == 'unverified' and result['status'] == 'pass':
            result['status'] = 'degraded'
        return result


def write_report(directory, session, started, state, results):
    updated = now().astimezone(EASTERN).isoformat(timespec='seconds')
    lines = [f'# Market-open test · {session}', '', f'**{state}** · Updated {updated}', '',
             f'Scheduled for 9:31 a.m. Eastern. Started {started.astimezone(EASTERN).isoformat(timespec="seconds")}.', '']
    for key, title in LABELS.items():
        result = results.get(key)
        lines.extend([f'## {title}', ''])
        if result is None:
            lines.extend(['No observation recorded yet.', ''])
            continue
        lines.extend([f'**{result["status"].upper()}**', ''])
        if 'browserFile' in result:
            lines.extend([f'Quote transport `{result["transport"]}`. Watchlist `{result["watchlist"]}`. '
                          f'Chart return `{result["chart"]}`.', ''])
            for field in ('watchReason', 'chartReason'):
                if result.get(field):
                    lines.extend([result[field], ''])
            tick = result.get('tick')
            if tick:
                lines.extend([f'{tick["symbol"]} showed **{tick["visibleCells"][0]}** for the '
                              f'Yahoo update at {tick["asOf"]}. Source time to browser arrival was '
                              f'{tick["sourceToBrowserArrivalMs"]:.0f} ms. The visible row matched '
                              f'{tick["browserArrivalToDomCheckMs"]:.0f} ms after browser arrival.', ''])
            elif result.get('fallback'):
                fallback = result['fallback']
                lines.extend([f'The HTTP fallback displayed **{fallback["visibleCells"][0]}** for '
                              f'{fallback["symbol"]}, with source time {fallback["asOf"]}.', ''])
            lines.extend([f'[Browser measurements and source times]({result["browserFile"]})', ''])
        if 'recorder' in result:
            receipt = result['recorder']
            lines.extend([f'The SQLite check of the chart receipt returned **{receipt["status"]}**.', ''])
            if receipt['status'] == 'pass':
                lines.extend([f'Receipt {receipt["receiptId"]} for {receipt["symbol"]} matched '
                              f'the chart feed at {receipt["recordedPrice"]} with source time '
                              f'{receipt["sourceTime"]}.', ''])
            elif receipt.get('reason'):
                lines.extend([receipt['reason'], ''])
        if result.get('reason'):
            lines.extend([result['reason'], ''])
    lines.extend(['The check compares Yahoo data received by the application with what the local browser shows. '
                  'An independent exchange price and the remote client connection are outside this measurement.', '',
                  '[Scheduler receipt](schedule.txt) · [Machine-readable results](result.json)', ''])
    atomic_write(directory / 'result.json', json.dumps(dict(session=session.isoformat(), state=state,
                 startedAt=started.isoformat(), updatedAt=updated, targets=results), indent=2) + '\n')
    atomic_write(directory / 'report.md', '\n'.join(lines))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--session', type=date.fromisoformat, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    started = now()
    slot = datetime.combine(args.session, time(9, 31), EASTERN)
    if started < slot:
        print('The scheduled observation window has not started.', flush=True)
        return 2
    directory = args.output.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    # A repeated invocation must preserve the first run's observation and its timestamp.
    try:
        with (directory / 'started-utc.txt').open('x') as marker:
            marker.write(started.isoformat() + '\n')
    except FileExistsError:
        print('An invocation already owns this report directory.', flush=True)
        return 2
    results = {}
    if not slot <= started < slot + timedelta(minutes=1):
        write_report(directory, args.session, started, 'Missed the 9:31 a.m. observation window', results)
        return 2
    write_report(directory, args.session, started, 'Running', results)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = {pool.submit(measure, key, args.session, directory): key for key in LABELS}
        for future in as_completed(futures):
            key = futures[future]
            try:
                results[key] = future.result()
            except Exception as exc:
                results[key] = {'status': 'failed', 'reason': f'Check could not complete ({type(exc).__name__}).'}
            write_report(directory, args.session, started, 'Running', results)
    passed = all(entry['status'] == 'pass' for entry in results.values())
    state = 'Both checks passed' if passed else 'Finished with failed or unverified checks'
    write_report(directory, args.session, started, state, results)
    print(state, flush=True)
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
