"""Compare the old and new long watchlists using one immutable, local daily archive."""
import argparse
from collections import defaultdict
from contextlib import closing
from datetime import date, timedelta
from itertools import groupby
import json
from pathlib import Path
import sqlite3
from statistics import fmean

from backend.chart_commands import unpack_source
from backend.chart_history import weekly_bars
from backend.decision_research import schedule
from backend.long_watchlist import long_watchlist
from backend.market_analysis import weekly_evidence
from backend.market_structure import weekly_setups
from backend.weinstein import analyze, favorable, relative_change, trend

SLOT = '2026-12-15T18:11:18.984702-05:00'
DATABASE = Path(__file__).resolve().parents[1] / 'backend/data/chart-config.sqlite3'


def frozen():
    with closing(sqlite3.connect(f'{DATABASE.as_uri()}?mode=ro', uri=True)) as db:
        row = db.execute('SELECT body FROM market_reports WHERE revision=5 AND slot=?', (SLOT,)).fetchone()
    if not row:
        raise ValueError('The December 15 evening report is required for this replay.')
    return json.loads(row[0])


def leader(row, both=False):
    """Independent price checks, without consulting rank or entry status."""
    w, d = row['weekly_evidence'], row['daily_evidence']
    boundary = max if both else min
    return (w['close'] > w['sma30'] and row['relative_to_market_pct'] > 0 and row['relative_to_sector_pct'] > 0
            and d['close'] > boundary(d['sma50'], d['sma200']))


def replay(report, depth):
    # Use only complete weeks with 52 weeks of history and four subsequent weeks.
    end = date.fromisoformat(report['week'])
    calendar = schedule(end + timedelta(days=7))
    weeks = [list(g) for _, g in groupby(calendar, lambda s: date.fromisoformat(s[0]).isocalendar()[:2])]
    weeks = [w for w in weeks if w[-1][0] <= report['week']]
    sectors = {t['ticker']: t['sector'] for t in report['entries']}
    days = {s: {day: dict(bar, date=day) for day, bar in unpack_source(blob)['1d'].items()}
            for s, blob in report['chart_archive'].items()}
    for i in range(51, len(weeks) - 4):
        window = weeks[i-51:i+1]
        day, _, cutoff = window[-1][-1]
        dates = [s[0] for week in window for s in week]
        bars = {s: weekly_bars(series, cutoff, window) for s, series in days.items()}
        spy = bars['SPY']
        if len(spy) != 52:
            continue
        rows = []
        for ticker, sector in sectors.items():
            stock, group = bars[ticker], bars[sector]
            if len(stock) != 52 or len(group) != 52:
                continue
            screen = analyze(stock, spy, group)
            daily = [days[ticker][d] for d in dates[-200:]]
            quote = dict(price=daily[-1]['close'])
            studies = dict(close=quote['price'], sma50=fmean(b['close'] for b in daily[-50:]),
                           sma200=fmean(b['close'] for b in daily))
            rows.append(dict(ticker=ticker, quote=quote, daily_evidence=studies, weekly_evidence=weekly_evidence(stock),
                             weekly_setups=weekly_setups(stock, daily[-80:], quote, day),
                             preview=[dict(bar, time=bar['date']) for bar in stock[-26:]],
                             entry_in_range=screen['status'] == 'candidate',
                             relative_to_sector_pct=relative_change(stock, group),
                             relative_to_market_pct=screen['relative_pct'], **screen))
        if len(rows) < depth:
            continue
        rows.sort(key=lambda r: (('candidate', 'wait', 'incomplete').index(r['status']), -r['relative_pct'], r['ticker']))
        view = long_watchlist(dict(market=favorable(trend(spy)), benchmark_evidence=weekly_evidence(spy), entries=rows))

        # Consult outcomes only after both lists have been fixed. Never substitute another ticker.
        entry, exit_day = weeks[i+1][0][0], weeks[i+4][-1][0]
        def gain(t):
            return 100 * (days[t][exit_day]['close'] / days[t][entry]['open'] - 1)

        results = {}
        for name, order in [('old', rows), ('new', view['entries'])]:
            first = order[:depth]
            gains = [gain(r['ticker']) for r in first]
            results[name] = dict(leaders_pct=100*fmean(map(leader, first)),
                                 above_both_leaders_pct=100*fmean(leader(r, True) for r in first),
                                 below_both_pct=100*fmean(r['daily_evidence']['close'] < min(
                                     r['daily_evidence']['sma50'], r['daily_evidence']['sma200']) for r in first),
                                 mean_four_week_return_pct=fmean(gains),
                                 beat_spy_pct=100*fmean(g > gain('SPY') for g in gains))
        yield day, view['long_regime'], results


def evaluate(depth=4):
    report = frozen()
    view = long_watchlist(report)
    groups = defaultdict(list)
    for day, regime, result in replay(report, depth):
        groups['all'].append((day, result))
        groups[regime].append((day, result))
    output = dict(slot=SLOT, top=depth, cutoff={}, history={})
    for key, entries in [('old', report['entries']), ('new', view['entries'])]:
        output['cutoff'][key] = dict(order=[r['ticker'] for r in entries],
                                     leaders=sum(leader(r) for r in entries[:depth]))
    for regime, samples in groups.items():
        summary = dict(weeks=len(samples), first=samples[0][0], last=samples[-1][0])
        for order in ('old', 'new'):
            summary[order] = {k: round(fmean(result[order][k] for _, result in samples), 3)
                              for k in samples[0][1][order]}
        if regime == 'all':
            # Split the overlapping windows into four separate starting offsets.
            for name in ('old', 'new'):
                summary[name]['offset_means_pct'] = [
                    round(fmean(r[name]['mean_four_week_return_pct'] for _, r in samples[i::4]), 3)
                    for i in range(4)]
            changes = [round(r['new']['mean_four_week_return_pct'] - r['old']['mean_four_week_return_pct'], 8)
                       for _, r in samples]
            summary['wins_ties_losses'] = [sum(v > 0 for v in changes), changes.count(0), sum(v < 0 for v in changes)]
        output['history'][regime] = summary
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--depth', type=int, choices=(4, 10), default=4)
    print(json.dumps(evaluate(parser.parse_args().depth), indent=2))
