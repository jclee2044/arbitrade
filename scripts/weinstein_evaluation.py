"""Compare three cumulative screens on a frozen, retrospective weekly panel."""
import argparse
from collections import Counter
from copy import deepcopy
from hashlib import sha256
import gzip
import json
from pathlib import Path

from backend.weinstein import analyze, favorable, trend, GROUPS, LABELS

DATA = Path(__file__).resolve().parents[1]/'docs/evidence/weinstein-analysis/weekly.json.gz'
SYMBOLS = 'AAPL AMD IBM BA CAT DE AXP BAC JPM JNJ PFE MRK'.split()
GATES = (
    ('above_average', 'average_slope', 'breakout'),
    ('above_average', 'average_slope', 'breakout', 'market', 'group', 'relative_strength', 'volume'),
    tuple(LABELS),
)


def qualifies(result, version):
    return all(result['checks'].get(key) is True for key in GATES[version-1])


def cases():
    def bar(i, close, volume=100):
        return dict(date=str(i), close=close, high=close+0.5, volume=volume)
    stock = [bar(i, 70+i/2) for i in range(52)]
    stock[-1].update(close=97, high=98, volume=220)
    market = [bar(i, 100+i/10) for i in range(52)]
    group = deepcopy(market)
    def sample():
        return deepcopy((stock, market, group))
    yield 'confirmed breakout', True, sample()
    s,m,g = sample(); s[-1]['volume']=140
    yield 'dry breakout', False, (s,m,g)
    s,m,g = sample()
    for b,v in zip(s[-4:],(205,210,215,220)): b['volume']=v
    yield 'multiweek volume buildup', True,(s,m,g)
    s,m,g = sample(); s[-3]['volume']=0
    yield 'unknown volume',False,(s,m,g)
    s,m,g = sample(); m[-1]['close']=85
    yield 'bearish market',False,(s,m,g)
    s,m,g = sample(); g[-1]['close']=85
    yield 'weak sector',False,(s,m,g)
    s,m,g = sample(); m[-1]['close']=125
    yield 'lagging relative strength',False,(s,m,g)
    s,m,g = sample(); s[-1]['close']=94
    yield 'under resistance',False,(s,m,g)
    s,m,g = sample()
    for b in s[-34:-30]: b['close']=b['high']=110
    yield 'falling average',False,(s,m,g)
    s,m,g = sample(); s[-1]['close']=110
    yield 'late entry',False,(s,m,g)
    s,m,g = sample(); s[2]['high']=s[5]['high']=99
    yield 'overhead supply',False,(s,m,g)
    s,m,g = sample(); g.pop()
    yield 'outdated sector evidence',False,(s,m,g)
    s,m,g = sample(); s=s[-30:]
    yield 'short history',False,(s,m,g)


def evaluate(version, sample):
    raw = DATA.read_bytes()
    if sha256(raw).hexdigest() != '905b6c70a25ce63c91b0c6b9425e426a1da5c2116ba9e78239fca7ce554a9497':
        raise ValueError('Weekly evaluation panel checksum mismatch')
    data = json.loads(gzip.decompress(raw))
    start, end = ('2011', '2021') if sample=='development' else ('2021','2026')
    panel = {symbol: {b['date']: b for b in bars} for symbol,bars in data.items()}
    dates = sorted(panel['SPY'])
    counts = Counter()
    market_outcomes = {'favorable': Counter(), 'unmet': Counter()}
    for i in range(51,len(dates)-4):
        if dates[i] < start or dates[i+4] >= end:
            continue
        market = data['SPY']
        group = 'favorable' if favorable(trend(market[i-51:i+1])) else 'unmet'
        market_outcomes[group]['weeks'] += 1
        market_outcomes[group]['positive'] += market[i+4]['close'] > market[i+1]['open']
    failures = [name for name,expected,bars in cases() if qualifies(analyze(*bars),version) != expected]
    for symbol in SYMBOLS:
        sector = GROUPS[symbol]
        for i in range(51,len(dates)-4):
            day, entry, exit_day = dates[i], dates[i+1], dates[i+4]
            if day < start or exit_day >= end: continue
            window = dates[i-51:i+1]
            if not all(d in panel[symbol] and d in panel[sector] for d in window): continue
            if entry not in panel[symbol] or exit_day not in panel[symbol]: continue
            def performance(key):
                return panel[key][exit_day]['close']/panel[key][entry]['open']-1
            gain = performance(symbol)
            counts['eligible'] += 1
            counts['base_positive'] += gain > 0
            counts['base_beat'] += gain > performance('SPY')
            result = analyze(*([panel[key][d] for d in window] for key in (symbol,'SPY',sector)))
            if qualifies(result,version):
                counts['signals'] += 1
                counts['positive'] += gain > 0
                counts['beat_spy'] += gain > performance('SPY')
    return dict(version=version,sample=sample,**counts, market_outcomes=market_outcomes, case_count=len(list(cases())),failed_cases=failures)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iteration',type=int,choices=(1,2,3),required=True)
    parser.add_argument('--sample',choices=('development','holdout'),default='development')
    args=parser.parse_args()
    print(json.dumps(evaluate(args.iteration,args.sample),indent=2))
