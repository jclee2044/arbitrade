"""Completed daily long-position reviews, isolated from orders and account state.

The caller supplies uninterrupted daily history (up to the decision cutoff),
the actual holding's opening session and, when reached, the existing investor
stop. Discretionary fills here are illustrations at the next session's open.
"""
from bisect import bisect_left
from collections import deque
from math import fsum, isfinite

# Each fraction is the cumulative share of original units to sell.
_PLANS = {
    'investor': {},
    'sma200': {'200': 1},
    'sma50': {'50': 1, '200': 1},
    'trend': {'20': .5, '50': 1, '200': 1},
    'half': {'20': .5, '50': 1, '200': 1},
    'thirds': {'20': 1/3, '50': 2/3, '200': 1},
    'split50': {'50': .5, '200': 1},
    'swing': {'swing': .5, '50': 1, '200': 1},
    'runner': {'swing': .5, '200': 1},
    'one_close': {'one_close': 1},
    'failure': {'failure': 1},
    'guard': {'failure': 1, '20': .5, '50': 1, '200': 1},
    'guard50': {'failure': 1, '50': .5, '200': 1},
}
RULES = tuple(_PLANS)
_WINDOWS = (20, 50, 200)
_SLOPE_SESSIONS = 5
_EPSILON = 1e-10


def _valid(value):
    return isinstance(value, (int, float)) and isfinite(value) and value > 0


def _trend(close, current, earlier):
    if '50' not in earlier:
        return 'unavailable'
    if current['20'] > earlier['20'] and current['50'] > earlier['50']:
        return 'up'
    if close < current['20'] < earlier['20'] and current['50'] < earlier['50']:
        return 'down'
    return 'mixed'


def daily_breaks(bars, entry_date, *, pivot=None, stop_date=None, stop_price=None):
    """Find first triggers after entry. No earlier bar refers to a later swing."""
    if not bars or not entry_date:
        return None
    start = bisect_left(bars, entry_date, key=lambda bar: bar['date'])
    if start == len(bars) or bars[start]['date'] != entry_date:
        return None
    if stop_date is not None and stop_date < entry_date:
        return None
    # Keep the full 200 prior observations for the previous day's SMA.
    offset = max(0, start - max(_WINDOWS))
    b = bars[offset:]
    start -= offset
    if any(a['date'] >= v['date'] for a, v in zip(b, b[1:])):
        return None
    if any(not _valid(v.get(k)) for v in b for k in ('close', 'low', 'open')):
        return None
    closes = [v['close'] for v in b]
    lows = [v['low'] for v in b]
    first, last, events, points = {}, {}, [], []
    # A raw cross can be canceled by a recovery. Only the first confirmed
    # cross per average can raise the cumulative fraction to sell.
    armed, confirmed, trend_events = {}, set(), []
    averages = deque(maxlen=_SLOPE_SESSIONS)
    swing = None
    below = 0
    stop = None
    previous = {}
    for i, bar in enumerate(b):
        if i >= start and stop_date and bar['date'] >= stop_date:
            if bar['date'] != stop_date:
                return None
            stop = dict(day=bar['date'], price=stop_price if _valid(stop_price) else None,
                        at_open=bool(_valid(stop_price) and stop_price == bar['open']))
            break
        # A trough at j is first observable two sessions later, at i.
        j = i - 2
        if j >= 2 and lows[j] < min(lows[j-2], lows[j-1], lows[j+1], lows[j+2]):
            swing = dict(level=lows[j], low_date=b[j]['date'], confirmed_on=bar['date'])
        if i < start - _SLOPE_SESSIONS:
            continue
        values = {str(n): fsum(closes[i+1-n:i+1]) / n for n in _WINDOWS if i+1 >= n}
        if i >= start:
            day, close = bar['date'], closes[i]
            earlier = averages[0] if len(averages) == _SLOPE_SESSIONS else {}
            trend = _trend(close, values, earlier)
            points.append((i, values, previous, earlier, trend))
            observed, actionable = [], []

            def record(key, level, **extra):
                if key in first:
                    return
                event = dict(day=day, close=close, reason=key, level=level, **extra)
                first[key] = event
                observed.append(event)

            # Prefer a deeper trend break when several triggers coincide.
            for key in ('200', '50', '20'):
                if key not in previous or key in confirmed:
                    continue
                if close >= values[key]:
                    armed.pop(key, None)
                    continue
                if closes[i-1] >= previous[key]:
                    record(key, values[key], prior_close=closes[i-1], prior_level=previous[key])
                    armed[key] = i
                if key in armed and (key == '200' or trend == 'down'):
                    crossed = armed.pop(key)
                    confirmed.add(key)
                    actionable.append(dict(day=day, reason=key, close=close, level=values[key],
                                           trend=trend, crossed_on=b[crossed]['date'],
                                           confirmed_on=day, delay_sessions=i-crossed))
            last = dict(day=day, close=close, sma=values, swing=swing, trend=trend,
                        below_since={key: b[index]['date'] for key, index in armed.items()})
            if ('20' in first and swing and i and closes[i-1] >= swing['level'] > close):
                record('swing', **swing)
            if _valid(pivot) and i-start < 10:
                below = below+1 if close < pivot else 0
                if below:
                    record('one_close', pivot, sessions=i-start+1)
                if below >= 2:
                    record('failure', pivot, sessions=i-start+1)
            if observed or actionable:
                next_bar = b[i+1] if i+1 < len(b) else None
                execution = (next_bar['date'], next_bar['open']) if next_bar else (None, None)
                if observed:
                    events.append((observed, *execution))
                if actionable:
                    trend_events.append((actionable, *execution))
        previous = values
        averages.append(values)
    return dict(first=first, last=last, events=events, trend_events=trend_events, points=points, bars=b,
                stop=stop, entry_date=entry_date,
                prior_count=start, pivot=pivot)


def apply_exit_rule(history, rule='trend'):
    """Return a model review, without treating simulated fills as actual sales."""
    plan = _PLANS[rule]
    if history is None:
        return dict(rule=rule, action='unavailable', remaining=None, pending=None,
                    fills=[], first={}, last={}, trend='unavailable', below_since={})
    fills, sold, pending = [], 0., None
    stop = history['stop']
    for observed, next_day, next_open in history['trend_events' if rule == 'trend' else 'events']:
        trigger = max(observed, key=lambda event: plan.get(event['reason'], 0.))
        target = plan.get(trigger['reason'], 0.)
        if target <= sold + _EPSILON:
            continue
        signal = dict(trigger, fraction=target-sold)
        if next_day is None:
            pending = signal
            break
        # A gap straight through the protective stop preempts all queued sales.
        if stop and next_day == stop['day'] and stop['at_open']:
            break
        fills.append(dict(day=next_day, price=next_open, fraction=target-sold,
                          reason=trigger['reason'], signal=signal))
        sold = target
        if sold >= 1-_EPSILON:
            break
    if stop and sold < 1-_EPSILON:
        fills.append(dict(day=stop['day'], price=stop['price'], fraction=1-sold,
                          reason='stop', signal=None))
        sold, pending = 1., None
    remaining = 1-sold
    action = 'closed' if not remaining else 'hold'
    if pending:
        action = 'exit' if pending['fraction'] >= remaining-_EPSILON else 'reduce'
    return dict(rule=rule, action=action, remaining=remaining, pending=pending, fills=fills,
                trend=history['last'].get('trend', 'unavailable'),
                below_since=history['last'].get('below_since', {}) if remaining else {},
                first=history['first'], last=history['last'], prior_count=history['prior_count'])


def exit_review(bars, entry_date, *, pivot=None, stop_date=None, stop_price=None, rule='hybrid', fee=.001):
    """Analyze completed sessions, without those after the supplied cutoff."""
    if rule == 'hybrid':
        from backend.hybrid_exit import hybrid_review
        return hybrid_review(bars, entry_date, pivot=pivot, stop_date=stop_date,
                             stop_price=stop_price, fee=fee)
    return apply_exit_rule(daily_breaks(bars, entry_date, pivot=pivot,
                                       stop_date=stop_date, stop_price=stop_price), rule)


def _evidence(signal):
    cross = f"Price crossed below SMA {signal['reason']} on {signal['crossed_on']}."
    if signal['reason'] == '200':
        return cross + " The 200-day exit applies in any trend."
    return (f"{cross} Downtrend confirmed on {signal['confirmed_on']}. "
            "Both averages were lower than five sessions earlier and price closed below SMA 20.")


def attach_review(position, bars, active_day=None, *, rule='hybrid'):
    """Keep faster management visible alongside the unmodified weekly stop.

    Only a simulated entry has a known breakout pivot. Paper lots have a real
    cost basis, but their investment thesis is unknown. Never guess it.
    """
    if not position:
        return
    position.pop('trader', None)
    if position['action'] != 'hold' or not bars:
        return
    pivot = (position.get('opening_signal') or {}).get('pivot')
    review = exit_review(bars, position['entry_date'], pivot=pivot, rule=rule)
    if review['action'] == 'unavailable':
        return
    if rule == 'hybrid':
        from backend.hybrid_exit import describe_hybrid
        trader = describe_hybrid(review, active_day, paper=position.get('source') == 'paper')
        if trader:
            position['trader'] = trader
        return
    first = review['first']
    today = bars[-1]['date']
    pending = review['pending']
    fills = review['fills']
    trend, waiting = review['trend'], review['below_since']
    fresh = [key for key in ('200', '50', '20', 'swing', 'failure', 'one_close')
             if (first.get(key) or {}).get('day') == today or waiting.get(key) == today
             or (pending and pending['reason'] == key)]
    lines = []
    if pending:
        action = 'Exit the balance' if fills else 'Exit'
        if review['action'] == 'reduce':
            action = 'Trim half'
        timing = (f"{action} was the plan for the {active_day} open. Check execution before acting."
                  if active_day else f"{action} at the next open.")
        lines.append(f"{timing} {_evidence(pending)} "
                     f"Close ${pending['close']:,.2f} vs SMA {pending['reason']} ${pending['level']:,.2f}.")
    elif '200' in fresh:
        lines.append(f"Last exit warning for any remaining shares. The close on {today} broke SMA 200 "
                     f"(${first['200']['level']:,.2f}).")
    elif waiting:
        levels = ' and '.join(f"SMA {key} on {day}" for key, day in waiting.items())
        lines.append(f"Hold. Price crossed below {levels}. Trend {trend} on {today}. "
                     "A sale needs both averages lower than five sessions ago and a close below SMA 20.")
    if 'failure' in fresh:
        lines.append(f"Failed breakout on {today}. Two consecutive closes below the ${pivot:,.2f} "
                     "pivot in the first ten sessions. Review the breakout thesis.")
    elif 'one_close' in fresh:
        lines.append(f"Breakout at risk on {today}. First close back under the ${pivot:,.2f} pivot.")
    if 'swing' in fresh:
        swing = first['swing']
        lines.append(f"On {today} the close also lost the ${swing['level']:,.2f} swing low "
                     f"from {swing['low_date']}, confirmed {swing['confirmed_on']}, after the SMA 20 break.")
    if fills:
        for fill in fills:
            signal = fill['signal']
            confirmation = (f", downtrend confirmed {signal['confirmed_on']}"
                            if fill['reason'] != '200' else '')
            lines.append(f"Modeled sale of {fill['fraction']:.0%} of original shares at "
                         f"${fill['price']:,.2f} on {fill['day']} open after the "
                         f"{signal['crossed_on']} SMA {fill['reason']} break{confirmation}.")
    if not lines:
        return
    if review['action'] == 'hold' and not waiting:
        lines.append(f"Hold the balance. Trend {trend}. No new confirmed sale." if fills else
                     f"Hold. Trend {trend}. No confirmed sale.")
    elif review['action'] == 'closed':
        lines.append("The modeled trader position is out.")
    action = review['action']
    if pending and active_day:
        action = 'review'
    elif action == 'hold' and fresh and not waiting:
        action = 'review'
    position['trader'] = dict(
        action=action, as_of=today, fresh=fresh, remaining=review['remaining'], rule=review['rule'],
        trend=trend, below_since=waiting,
        fills=fills, pending=pending, summary="Trader plan · " + ' '.join(lines) + " No actual sale assumed.")
