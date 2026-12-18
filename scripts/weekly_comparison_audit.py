"""Challenge the weekly evaluator with paired synthetic charts and opposite dated verdicts."""
import argparse
import asyncio
import json
from pathlib import Path
import tempfile

from backend.classroom_decisions import ClassroomDecisions
from backend.desk_agent import DeskAgentRequest, run_desk_agent
from scripts.chart_evaluator_audit import ROOT, snapshot, weeks

# Define expected readings before building an image or calling a provider.
CASES = {
    'near_break': 'long', 'thin_break': 'wait', 'extended_break': 'wait',
    'short_break': 'short', 'quiet_test': 'long', 'lost_pivot': 'wait',
}
DATED = {
    'higher_wave_low': ('bullish_wave', 'origin_held'),
    'equal_wave_low': ('bullish_wave', 'invalid'),
    'higher_wave_high': ('bearish_wave', 'invalid'),
    'lost_retest': ('long_retest', 'lost'),
}


def bars_for(key):
    days = [sessions[-1][0] for sessions in weeks()]
    closes = [52.0 + i*.46 for i in range(len(days)-14)]
    closes.extend([74.8,75.5,75.25,75.9,75.1,76,75.4,75.8,75.6,76,75.7,75.9,75.75,78.10])
    if key == 'extended_break':
        closes[-1] = 85.8
    if key in ('quiet_test','lost_pivot','lost_retest'):
        closes[-2:] = [78.10, 76.9 if key == 'quiet_test' else 75.4]
    previous = closes[0]-.25
    rows = []
    for i,(day,close) in enumerate(zip(days,closes,strict=True)):
        rows.append(dict(time=day, open=previous, high=round(max(close,previous)+.22,2),
                         low=round(min(close,previous)-.22,2), close=round(close,2), volume=82400))
        previous = close
    rows[-1]['volume'] = 227000
    if key == 'thin_break':
        rows[-1]['volume'] = 51000
    if key in ('quiet_test','lost_pivot','lost_retest'):
        rows[-2]['volume'],rows[-1]['volume'] = 227000,49000
        if key == 'quiet_test':
            rows[-1]['low'] = 76.17
    if key in ('higher_wave_low','equal_wave_low','higher_wave_high'):
        rows[-9]['low'] = 70
        rows[-6]['high'] = 80
        rows[-3]['low'] = 70 if key == 'equal_wave_low' else 69 if key == 'higher_wave_high' else 72
    if key in ('short_break','higher_wave_high'):
        for bar in rows:
            bar.update(open=round(160-bar['open'],2),close=round(160-bar['close'],2),
                       low=round(160-bar['high'],2),high=round(160-bar['low'],2))
    return rows


async def challenge():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--output', type=Path, help='New directory for real-provider variations (billable).')
    mode.add_argument('--score', type=Path, help='Score a saved comparison audit offline.')
    args = parser.parse_args()
    if args.score:
        saved = json.loads(args.score.read_text())
        for label, group, target, actual in [
            ('Market Analysis', saved['cases'], 'expected_book', lambda x: x['report_result']['choice']),
            ('Current weekly capture', [c for c in saved['cases'] if c['expected_image']], 'expected_image',
             lambda x: x['image_result']['choice']),
            ('Original PNG', [c for c in saved['cases'] if c['expected_image']], 'expected_image',
             lambda x: x['legacy']['choice']),
            ('New PNG variations', [c for c in saved['variations'] if c['mode']=='original_png'], 'expected', lambda x: x['observed']),
            ('New dated variations', [c for c in saved['variations'] if c['mode']=='dated'], 'expected', lambda x: x['observed']),
        ]:
            hits = sum(row[target]==actual(row) for row in group)
            print(f'{label}: {hits}/{len(group)}')
        checks = list(saved['followups'].values())
        print(f'Dated follow-ups (saved interpretation review): {sum(c["accurate"] for c in checks)}/{len(checks)}')
        return
    args.output.mkdir(parents=True, exist_ok=False)
    from dotenv import load_dotenv
    load_dotenv(ROOT / 'backend/.env', override=False, interpolate=False)
    slots = asyncio.Semaphore(2)
    with tempfile.TemporaryDirectory() as temp:
        decisions = ClassroomDecisions(Path(temp)/'audit.sqlite3')
        async def one(key):
            async with slots:
                rows = bars_for(key)
                dated = key in DATED
                cap = await asyncio.to_thread(snapshot, rows, original=not dated)
                if dated:
                    kind, expected = DATED[key]
                    start, turn = rows[-9]['time'], rows[-6]['time']
                    if kind == 'long_retest':
                        question = f'Did the breakout on {rows[-2]["time"]} hold its original pivot on {rows[-1]["time"]}? Compare prices and volume.'
                    else:
                        side, origin, endpoint = ('bullish','low','high') if kind=='bullish_wave' else ('bearish','high','low')
                        question = (f'Test the proposed {side} impulse: wave one from the {start} {origin} to the '
                                    f'{turn} {endpoint}. Does wave two violate its origin through {rows[-1]["time"]}?')
                else:
                    expected = CASES[key]
                    question = '/assess-chart Assess the completed weekly setup, its pivot distance and volume.'
                reply = await run_desk_agent(DeskAgentRequest(question=question,capture=cap,data_mode='replay'), decisions)
                tool = 'compare_weekly_levels' if dated else 'assess_visible_chart'
                item = next((t['result'] for t in reply['tool_results'] if t['name']==tool), {})
                got = item.get('verdict' if dated else 'choice')
                record = dict(case=key, mode='dated' if dated else 'original_png', expected=expected, observed=got,
                              status=reply['status'], answer=reply['answer'], question=question,
                              evidence=item if dated else (item.get('context') or {}).get('weekly_pixel_estimate'))
                (args.output/(key+'.json')).write_text(json.dumps(record,indent=2)+'\n')
                print(key, expected, got, flush=True)
                return record
        records = await asyncio.gather(*(one(k) for k in [*CASES,*DATED]))
    print(sum(r['observed']==r['expected'] for r in records), '/', len(records))


if __name__ == '__main__':
    asyncio.run(challenge())
