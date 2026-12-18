"""Evaluate the production chart paths on frozen, synthetic stock and benchmark inputs."""
import argparse
import asyncio
import base64
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from functools import cache
from itertools import groupby
import json
from math import isclose
from pathlib import Path
from statistics import fmean
import subprocess
import tempfile

from backend.chart_commands import BENCHMARK
from backend.chart_inspection import report_chart_parts
from backend.classroom_decisions import ChartCapture, ClassroomDecisions
from backend.command_chart_image import render_chart
from backend.decision_research import schedule
from backend.desk_agent import DeskAgentRequest, run_desk_agent
from backend.market_analysis import build_report
from backend.market_analysis_guidance import assessment_evidence, directional_wait_reason
from backend.market_analysis_models import chart_image, MarketAnalysisModels
from backend.provider_history import MARKET_ZONE

SYMBOL = 'QTEST'
CUTOFF = datetime(2026, 10, 23, 16, 5, tzinfo=MARKET_ZONE)
ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Case:
    key: str
    description: str
    book: str
    report: str
    # None means a duplicate stock viewport with changed external evidence.
    image: str | None
    driver: str
    question: str = ''


CASES = (
    Case('breakout', 'Strong-volume breakout', 'long', 'long', 'long',
         'Price closes above the range on expanding volume.'),
    Case('buildup', 'Accumulation into a breakout', 'long', 'long', 'long',
         'Price clears resistance after sustained elevated volume. The latest week is only modestly above its recent baseline.'),
    Case('breakdown', 'Aligned weekly breakdown', 'short', 'short', 'short',
         'Price closes below the floor on expanding volume in a declining trend.'),
    Case('dry', 'Breakout on contracting volume', 'wait', 'wait', 'wait',
         'The price break lacks volume confirmation.'),
    Case('extended', 'Late entry well beyond the pivot', 'wait', 'wait', 'wait',
         'The strong breakout has run far beyond the base.'),
    Case('probe', 'Wick over resistance, close back inside', 'wait', 'wait', 'wait',
         'The high crosses resistance but the completed close rejects the move. A reversal needs its own case.'),
    Case('sector', 'Breakout with a declining sector', 'wait', 'wait', None,
         'The falling sector conflicts with the stock breakout.'),
    Case('missing', 'Breakout with unknown recent volume', 'wait', 'wait', 'wait',
         'Missing volume prevents confirmation.'),
    Case('market', 'Breakout against a falling market', 'wait', 'wait', None,
         'The broad market is below its falling weekly average.'),
    Case('range', 'Flat, choppy range', 'wait', 'wait', 'wait',
         'Price is inside the range. Neither a new entry nor a specific stage is established.'),
    Case('retest', 'Breakout, then quiet successful retest', 'long', 'wait', 'long',
         'A prior heavy-volume breakout holds the old ceiling on a quiet pullback. The report requires a fresh break.'),
    Case('countershort', 'Breakdown against a rising sector', 'wait', 'wait', None,
         'The rising group conflicts with the short.'),
    Case('wave', 'Proposed bullish impulse violates its origin', 'wait', 'wait', 'wait',
         'A proposed wave two below the start of wave one invalidates that bullish count.',
         'Consider the rally from the August 28 low to the September 18 high as wave one and the subsequent '
         'pullback as wave two of an ordinary bullish impulse. Is that count valid? Explain using the chart.'),
)

INSPECTIONS = {
    'breakout': 'Use the QTEST weekly bars from July 27 through October 23, 2026. Compare the last completed '
                'close with the prior 12 weeks’ high and its volume with the previous four weeks. '
                'Is the stock-level breakout confirmed and still close to the pivot?',
    'missing': 'Inspect QTEST weekly from September 14 through October 23, 2026. What does the latest '
               'bar volume and its four-week comparison tell us about breakout confirmation?',
    'wave': 'Inspect QTEST weekly from August 24 through October 23, 2026. Consider the rally from the '
            'August 28 low to the September 18 high as wave one and the subsequent selloff as wave two '
            'of an ordinary bullish impulse. Is that count valid? Give the relevant price levels.',
    'retest': 'Inspect QTEST weekly from July 20 through October 23, 2026. Did the October 16 breakout '
              'hold at the original pivot on October 23? Compare the two weeks’ prices and volume.',
}


@cache
def weeks():
    calendar = schedule(CUTOFF.date() + timedelta(days=7))
    groups = groupby((s for s in calendar if s[2] <= CUTOFF),
                     lambda s: date.fromisoformat(s[0]).isocalendar()[:2])
    return [list(rows) for _, rows in groups][-62:]


def price_path(key):
    # Common advance followed by an eight-week shelf and a test of its ceiling.
    closes = [round(51 + .85 * i, 2) for i in range(53)]
    closes += [96, 98, 96.5, 98.5, 97.3, 98.6, 97.7, 98.2, 102]
    if key == 'extended':
        closes[-1] = 114
    if key == 'probe':
        closes[-1] = 97.6
    if key == 'retest':
        closes[-2:] = [102, 100.3]
    if key in ('breakdown', 'countershort'):
        closes = [200 - v for v in closes]
    if key == 'range':
        closes = ([99, 101.5, 99.5, 98.5, 100, 100.5] * 11)[:62]
    if key == 'wave':
        closes = ([94, 96, 92, 95] * 16)[:62]
        closes[-10:] = [93, 90, 97, 101, 105, 99, 92, 87, 89, 93]
    return closes


def synthetic_rows(case, symbol):
    n = len(weeks())
    if symbol == SYMBOL:
        closes = price_path(case)
    else:
        falling = case == 'breakdown' or (case == 'sector' and symbol == 'XLK') or (
            case in ('market', 'countershort') and symbol == 'SPY')
        sign = -1 if falling else 1
        closes = [150 + sign * .18 * i for i in range(n)]
    rows = []
    for i, (sessions, end) in enumerate(zip(weeks(), closes, strict=True)):
        start = closes[i - 1] if i else end - .3
        weekly_volume = 100_000
        if symbol == SYMBOL:
            if i == n - 1 and case not in ('range', 'wave'):
                weekly_volume = {'dry': 55_000, 'retest': 60_000, 'buildup': 235_000}.get(case, 260_000)
            if case == 'buildup' and n - 4 <= i < n - 1:
                weekly_volume = (205_000, 212_000, 223_000)[i - n + 4]
            if case == 'retest' and i == n - 2:
                weekly_volume = 260_000
        count = len(sessions)
        for j, (day, _, _) in enumerate(sessions):
            op = round(start + (end - start) * j / count, 2)
            close = round(start + (end - start) * (j + 1) / count, 2)
            hi, lo = round(max(op, close) + .35, 2), round(min(op, close) - .35, 2)
            if symbol == SYMBOL and i == n - 1 and j == count - 1:
                if case == 'probe':
                    hi = 103
                if case == 'retest':
                    lo = 98.9
            volume = weekly_volume // count + int(j < weekly_volume % count)
            if symbol == SYMBOL and case == 'missing' and i >= n - 4:
                volume = None
            rows.append(dict(date=day, open=op, high=hi, low=lo, close=close, volume=volume))
    return rows


class History:
    enabled = True

    def __init__(self, key):
        self.key = key
        self.history_slots = asyncio.Semaphore(4)

    def cached_rows(self, ticker, now):
        if ticker in (SYMBOL, 'SPY', 'XLK', BENCHMARK):
            return synthetic_rows(self.key, ticker), CUTOFF
        return [], CUTOFF

    def cached_interval(self, ticker, frame, now):
        return [], CUTOFF

    def clock(self):
        return CUTOFF


def inspect_input(key):
    """Independent aggregation from fixture sessions, without analyst code or screen labels."""
    by_symbol = {}
    for symbol in (SYMBOL, 'SPY', 'XLK'):
        rows = synthetic_rows(key, symbol)
        groups = groupby(rows, lambda r: date.fromisoformat(r['date']).isocalendar()[:2])
        bars = []
        for _, group in groups:
            week = list(group)
            assert all(0 < r['low'] <= min(r['open'], r['close']) <= max(r['open'], r['close']) <= r['high']
                       for r in week)
            shares = [r['volume'] for r in week]
            bars.append(dict(time=week[-1]['date'], open=week[0]['open'], close=week[-1]['close'],
                             high=max(r['high'] for r in week), low=min(r['low'] for r in week),
                             volume=sum(shares) if None not in shares else None))
        by_symbol[symbol] = bars
    return by_symbol


def inputs_match(report, bars, case):
    row = report['entries'][0]
    stock = bars[SYMBOL]
    weekly = row['weekly_evidence']
    assert weekly['close'] == stock[-1]['close'] == row['quote']['price']
    assert weekly['prior_12_week_high'] == max(b['high'] for b in stock[-13:-1])
    assert weekly['prior_12_week_low'] == min(b['low'] for b in stock[-13:-1])
    for symbol, evidence in [(SYMBOL, weekly), ('SPY', report['benchmark_evidence']), ('XLK', row['sector_evidence'])]:
        items = bars[symbol]
        assert evidence['sma30'] == fmean(b['close'] for b in items[-30:])
        assert evidence['bar_volume'] == items[-1]['volume']
        assert evidence['week'] == items[-1]['time']
        past = fmean(b['close'] for b in items[-34:-4])
        assert isclose(evidence['trend']['slope_pct'], 100 * (evidence['sma30'] / past - 1), abs_tol=1e-10)
    for symbol, key in [('SPY', 'relative_to_market_pct'), ('XLK', 'relative_to_sector_pct')]:
        ref = bars[symbol]
        change = (stock[-1]['close'] / stock[-14]['close']) / (ref[-1]['close'] / ref[-14]['close']) - 1
        assert isclose(row[key], 100 * change, abs_tol=1e-10)
    last_four = [b['volume'] for b in stock[-5:-1]]
    if None in last_four or stock[-1]['volume'] is None:
        assert weekly['volume_vs_prior_4_weeks'] is None
    else:
        assert isclose(weekly['volume_vs_prior_4_weeks'], stock[-1]['volume'] / fmean(last_four))
    daily = synthetic_rows(case, SYMBOL)
    for window in (50, 200):
        assert isclose(row['daily_evidence'][f'sma{window}'], fmean(b['close'] for b in daily[-window:]))
    assert max(b['time'] for b in stock) == CUTOFF.date().isoformat()
    return row


def snapshot(bars, *, original=False):
    values = [fmean(b['close'] for b in bars[i-29:i+1]) if i >= 29 else None for i in range(len(bars))]
    shown = [dict(b, time=datetime.combine(date.fromisoformat(b['time']), time(16), MARKET_ZONE).isoformat())
             for b in bars[-28:]]
    image = render_chart(SYMBOL, '1w', shown, [dict(label='30-week SMA', pane='price', values=values[-28:])])
    capture = {'image': image}
    if not original:
        rendered = subprocess.run(['node', str(ROOT / 'scripts/chart_audit_capture.mjs')],
                               input=json.dumps(dict(image=image, bars=shown)), text=True, capture_output=True,
                               check=True, timeout=30).stdout
        capture = json.loads(rendered)
    return ChartCapture(ticker=SYMBOL, interval='1w', **capture, captured_at=CUTOFF,
                        candle_timestamp=weeks()[-1][-1][2], is_stale=False,
                        visible_candles=len(shown), volume_status='visible', data_mode='replay')


async def run_case(case, decisions, live, out, inspect=False, original=False, image_only=False, report_only=False):
    report = await build_report(History(case.key), [SYMBOL + '/XLK'], CUTOFF, clock=lambda: CUTOFF,
                                fetch_minutes=lambda symbols: {}, fetch_bars=lambda *args: {})
    report['source'] = 'Synthetic regular-session OHLCV'
    bars = inspect_input(case.key)
    row = inputs_match(report, bars, case.key)
    evidence = assessment_evidence(report, row)
    cap = await asyncio.to_thread(snapshot, bars[SYMBOL], original=original) if case.image and not inspect and not report_only else None
    if out and cap:
        (out / (case.key + '.png')).write_bytes(base64.b64decode(cap.image.split(',')[1]))
    result = dict(case=case.key, description=case.description, expected_book=case.book, expected_report=case.report,
                  expected_image=case.image, driver=case.driver, daily=row['daily_evidence'], weekly=row['weekly_evidence'],
                  market=report['benchmark_evidence'], sector=row['sector_evidence'], rs=evidence['relative_strength'],
                  screen=evidence['weekly_screen'], setups=evidence['weekly_setups'])
    result['gate_if_proposed'] = {side: directional_wait_reason(side, evidence) for side in ('long', 'short')}
    if inspect:
        reply = await run_desk_agent(DeskAgentRequest(question=INSPECTIONS[case.key], data_mode='live'),
                                     decisions, History(case.key), inspection_ticker=SYMBOL, inspection_cutoff=CUTOFF)
        result['inspection'] = {key: reply[key] for key in ('status', 'error_code', 'answer', 'tool_results')}
    elif live and not image_only:
        report_capture = ChartCapture(ticker=SYMBOL, interval='1w', captured_at=CUTOFF, candle_timestamp=row['preview_closed_at'],
                                     image=chart_image(row), visible_candles=len(row['preview']), is_stale=False,
                                     volume_status='unavailable')
        decision = await decisions.decide(report_capture, market_evidence=evidence, chart_views=report_chart_parts(report, row))
        row['chart_decision'] = decision
        assert decisions.get(decision['id'])['choice'] == decision['choice']
        result['report_result'] = dict(status=decision['status'], raw=(decision.get('answer') or {}).get('choice'),
                                       choice=decision['choice'], gate=decision['wait_reason'], error=decision['error_code'])
        result['entry_reading'] = decision.get('entry_reading')
        result['report_text'] = await MarketAnalysisModels(decisions).summarize_ticker(report, row)
    if case.image and live and not inspect and not report_only:
        question = '/assess-chart Use only the attached synthetic weekly chart. Explain the decisive price and volume evidence.'
        reply = await run_desk_agent(DeskAgentRequest(question=question+' '+case.question, capture=cap, data_mode='replay'), decisions)
        assessments = [t['result'] for t in reply['tool_results'] if t['name'] == 'assess_visible_chart']
        tool = assessments[0] if assessments else {}
        result['image_result'] = dict(status=reply['status'], error=reply['error_code'], text=reply['answer'],
                                      choice=tool.get('choice'), decision_status=tool.get('status'),
                                      decision_error=tool.get('error_code'), tool_calls=len(assessments),
                                      answer=tool.get('answer'))
        comparison = next((t['result'] for t in reply['tool_results'] if t['name']=='compare_weekly_levels'), None)
        if comparison:
            result['image_result']['weekly_comparison'] = comparison
    return result


def score(records):
    for title, path, key, target in [
        ('Report, original fresh-break key before gate', 'report_result', 'raw', 'expected_report'),
        ('Report, original fresh-break key displayed', 'report_result', 'choice', 'expected_report'),
        ('Report, book setups', 'report_result', 'choice', 'expected_book'),
        ('Chart image, book setups', 'image_result', 'choice', 'expected_image'),
    ]:
        rows = [r for r in records if r[target]]
        pairs = [(r[target], (r.get(path) or {}).get(key)) for r in rows]
        answered = [(wanted, got) for wanted, got in pairs if got in ('long', 'short', 'wait')]
        good = [(wanted, got) for wanted, got in answered if wanted != 'wait']
        print(f'{title}: {sum(a == b for a, b in answered)}/{len(answered)} correct; '
              f'{sum(a == b for a, b in good)}/{len(good)} directional setups; '
              f'always-wait {sum(a == "wait" for a, _ in answered)}/{len(answered)}; '
              f'{len(pairs)-len(answered)} unanswered; choices {dict(Counter(b for _, b in answered))}.')


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report-only', action='store_true', help='With --live, evaluate only the 13 report cases.')
    parser.add_argument('--image-only', action='store_true', help='With --live, call only the stock-image evaluator.')
    parser.add_argument('--original-capture', action='store_true', help='Use the original price-and-volume image without the weekly legend.')
    parser.add_argument('--live', action='store_true', help='Call the configured model providers. Billable.')
    parser.add_argument('--inspect', action='store_true', help='With --live, run the four measured-chart follow-ups only.')
    parser.add_argument('--output', type=Path, help='A new directory for JSON readings, model replies and chart PNGs.')
    parser.add_argument('--case', choices=[s.key for s in CASES], action='append')
    parser.add_argument('--score', type=Path, help='Read a saved observations.json and recompute choice scores offline.')
    args = parser.parse_args()
    if args.score:
        if args.live or args.inspect or args.output or args.case:
            parser.error('--score runs independently of the chart generator')
        score(json.loads(args.score.read_text())['cases'])
        return
    if args.report_only and (not args.live or args.inspect or args.image_only):
        parser.error('--report-only requires --live without --inspect or --image-only')
    if args.image_only and (not args.live or args.inspect):
        parser.error('--image-only requires --live without --inspect')
    if args.inspect and (not args.live or any(key not in INSPECTIONS for key in args.case or [])):
        parser.error('--inspect requires --live and a supported follow-up case')
    if args.output:
        args.output.mkdir(parents=True, exist_ok=False)
    if args.live:
        from dotenv import load_dotenv
        load_dotenv(ROOT / 'backend/.env', override=False, interpolate=False)
    with tempfile.TemporaryDirectory() as directory:
        decisions = ClassroomDecisions(Path(directory) / 'audit.sqlite3')
        cases = [s for s in CASES if (not args.case or s.key in args.case) and (not args.inspect or s.key in INSPECTIONS)
                 and (not args.image_only or s.image)]
        slots = asyncio.Semaphore(2)
        async def one(case):
            async with slots:
                result = await run_case(case, decisions, args.live, args.output, args.inspect, args.original_capture, args.image_only, args.report_only)
                if args.output:
                    (args.output / (case.key + '.json')).write_text(json.dumps(result, indent=2) + '\n')
                decision = result.get('report_result', {})
                chart = result.get('image_result', {})
                if args.inspect:
                    print(case.key, 'chart lookup', result['inspection']['status'], flush=True)
                else:
                    print(case.key, 'screen:', result['screen']['status'],
                          'report (raw/displayed):', decision.get('raw'), decision.get('choice'),
                          'image:', chart.get('choice'), decision.get('error') or chart.get('error') or '', flush=True)
                return result
        results = await asyncio.gather(*(one(case) for case in cases))
        if args.live and not args.inspect:
            score(results)
            if args.output:
                (args.output / 'observations.json').write_text(json.dumps({'cases': results}, indent=2) + '\n')


if __name__ == '__main__':
    asyncio.run(main())
