"""Weekly long-entry screen. All sequences end at the same completed exchange week."""
from statistics import fmean

from backend.watchlist_symbols import ROSTER

GROUPS = {stock['symbol']: group['symbol'] for group in ROSTER['sectors'] for stock in group['stocks']}
# Use sector ETFs for diversified watchlist groups where an instrument has a clearer proxy.
GROUPS.update(AMZN='XLY', TSLA='XLY', GOOG='XLC', META='XLC', NFLX='XLC',
              SPCX='XLC', TTWO='XLC', NTDOY='XLC', UBER='XLI')
MARKET = 'SPY'
VERSION = 'weekly-breakout-v4'
LABELS = {
    'above_average': 'Price above the 30-week average',
    'average_slope': '30-week average flat or rising',
    'breakout': 'Close above the prior 12-week high',
    'market': 'Market trend supports longs',
    'group': 'Sector trend supports longs',
    'relative_strength': 'Improving strength versus the S&P 500',
    'volume': 'Breakout volume confirms',
    'entry_distance': 'Weekly close from the breakout level to 5% above it',
    'overhead': 'Clear of clustered overhead highs',
}


def trend(bars):
    if len(bars) < 34:
        return None
    mean = fmean(b['close'] for b in bars[-30:])
    prior = fmean(b['close'] for b in bars[-34:-4])
    return dict(average=mean, slope_pct=100*(mean/prior-1), above=bars[-1]['close'] > mean,
                nondeclining=mean >= prior)


def favorable(reading):
    return reading['above'] and reading['nondeclining'] if reading else None


def relative_change(stock, benchmark):
    recent_stock, recent_benchmark = stock[-14:], benchmark[-14:]
    if len(recent_stock) < 14 or [b['date'] for b in recent_stock] != [b['date'] for b in recent_benchmark]:
        return None
    first, last = recent_stock[0], recent_stock[-1]
    return 100 * ((last['close'] / recent_benchmark[-1]['close']) / (first['close'] / recent_benchmark[0]['close']) - 1)


def breakout_volume(stock):
    volumes = [b['volume'] for b in stock[-12:]]
    if len(volumes) < 12 or not all(v is not None and v > 0 for v in volumes):
        return None, None, None
    multiple = volumes[-1] / fmean(volumes[-5:-1])
    buildup = fmean(volumes[-4:-1]) / fmean(volumes[-12:-4])
    return multiple, buildup, multiple >= 2 or (buildup >= 2 and volumes[-1] > volumes[-2])


def in_breakout_range(price, level):
    if price is None or level is None:
        return None
    return level <= price <= level * 1.05


def analyze(stock, market, group):
    if len(stock) < 52:
        return dict(status='unavailable', reason='Need 52 complete consecutive stock weeks', checks={})
    last = stock[-1]
    dates = [b['date'] for b in stock[-52:]]
    market = market[-52:] if [b['date'] for b in market[-52:]] == dates else []
    group = group[-34:] if [b['date'] for b in group[-34:]] == dates[-34:] else []
    stock_trend = trend(stock)
    resistance = max(b['high'] for b in stock[-13:-1])
    distance = 100*(last['close']/resistance-1)
    rs = relative_change(stock, market)
    multiple, buildup, volume_ok = breakout_volume(stock)
    overhead_hits = sum(last['close'] <= b['high'] <= last['close']*1.10 for b in stock[-52:-13])
    checks = dict(above_average=stock_trend['above'], average_slope=stock_trend['nondeclining'],
                  breakout=last['close'] > resistance, market=favorable(trend(market)),
                  group=favorable(trend(group)), relative_strength=rs > 0 if rs is not None else None,
                  volume=volume_ok, entry_distance=in_breakout_range(last['close'], resistance), overhead=overhead_hits < 2)
    status = ('incomplete' if None in checks.values() else
              'candidate' if all(checks.values()) else 'wait')
    return dict(status=status, week=last['date'], close=last['close'], checks=checks,
                average=stock_trend['average'], slope_pct=stock_trend['slope_pct'], resistance=resistance,
                distance_pct=distance, relative_pct=rs, volume_multiple=multiple,
                buildup_multiple=buildup, overhead_weeks=overhead_hits)
