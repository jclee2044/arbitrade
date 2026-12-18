"""Model one defensive trim and a funded recovery while keeping the investor core."""
from collections import deque
from math import isfinite
from statistics import fmean

from backend.exit_timing import _valid, daily_breaks


def _turns(bars, i, pivots):
    """The candidate two bars ago has just received its second confirmation."""
    j = i - 2
    if j < 2:
        return
    for side, sign in (('high', 1), ('low', -1)):
        points = pivots[side]
        while points and points[0]['index'] <= i - 60:
            points.popleft()
        value = bars[j].get(side)
        others = [bars[k].get(side) for k in (j-2, j-1, j+1, j+2)]
        if _valid(value) and all(_valid(v) and sign * (value-v) > 0 for v in others):
            points.append(dict(index=j, day=bars[j]['date'], price=value,
                               confirmed_on=bars[i]['date']))


def _structure(pivots, start, bar, previous, broken):
    highs, lows = pivots['high'], pivots['low']
    lower_high = len(highs) == 2 and highs[-1]['price'] < highs[0]['price']
    lower_low = len(lows) == 2 and lows[-1]['price'] < lows[0]['price']
    higher_low = len(lows) == 2 and lows[-1]['price'] > lows[0]['price']
    if broken and (bar['close'] >= broken['price'] or not lows or broken['day'] < lows[0]['day']):
        broken = None
    if higher_low and previous >= lows[-1]['price'] > bar['close']:
        broken = dict(lows[-1], lost_on=bar['date'])
    falling = (lower_high and lower_low and max(highs[-1]['index'], lows[-1]['index']) >= start
               and bar['close'] < highs[-1]['price'])
    event = 'CHoCH' if broken else 'LH/LL' if falling else None
    return dict(event=event, falling=falling, lower_high=lower_high, lower_low=lower_low,
                high=highs[-1] if highs else None, prior_high=highs[0] if len(highs) == 2 else None,
                low=lows[-1] if lows else None, prior_low=lows[0] if len(lows) == 2 else None,
                lost_low=broken)


def _recovery(bars, i, sma, earlier, span, volume):
    if '50' not in sma or '20' not in earlier or sma['20'] <= earlier['20'] or i < span:
        return None
    if span:
        highs = [b.get('high') for b in bars[i-span:i]]
        if not all(_valid(h) for h in highs):
            return None
        high = max(highs)
    else:
        high = max(sma['20'], sma['50'])
    floor = max(high, sma['20'], sma['50'])
    if not floor < bars[i]['close'] <= 1.05 * high:
        return None
    if volume:
        prior = [b.get('volume') for b in bars[i-20:i]]
        current = bars[i].get('volume')
        if (len(prior) != 20 or not _valid(current) or not all(_valid(v) for v in prior)
                or current <= volume * fmean(prior)):
            return None
    return dict(level=high, floor=floor, cap=high*1.05, span=span, sma20=sma['20'], sma50=sma['50'])


def apply_hybrid(history, *, fee=.001, candles='none', recovery=5, volume=0.):
    """Forward simulation. Quantities are fractions of the original position.

    Reserve trim proceeds until restored or closed. The optional parameters
    support controlled comparisons on exactly the same entries.
    """
    if not isfinite(fee) or not 0 <= fee < 1:
        raise ValueError('Fee must be in [0, 1).')
    if history is None:
        return dict(rule='hybrid', action='unavailable', fills=[], remaining=None, pending=None,
                    trend='unavailable', below_since={}, first={}, last={}, structure={}, fresh=[])
    bars, start, stop = history['bars'], history['prior_count'], history['stop']
    pivots = {side: deque(maxlen=2) for side in ('high', 'low')}
    for j in range(max(0, start-60), start):
        _turns(bars, j, pivots)
    units, cash, trimmed, restored = 1., 0., False, False
    structure, waiting, fills, fresh = {}, {}, [], []
    pending = canceled = None
    for i, sma, previous, earlier, trend in history['points']:
        bar = bars[i]
        day, price = bar['date'], bar['close']
        prior = bars[i-1]['close'] if i else price
        fresh = []
        _turns(bars, i, pivots)
        old_structure = structure
        structure = _structure(pivots, start, bar, prior, old_structure.get('lost_low'))
        if structure['event'] and (old_structure.get('event') != structure['event']
                                   or old_structure.get('lost_low') != structure['lost_low']
                                   or old_structure.get('falling') != structure['falling']):
            fresh.append('structure')
        for key in ('200', '50', '20'):
            if key not in previous:
                continue
            if price >= sma[key]:
                waiting.pop(key, None)
            elif prior >= previous[key]:
                waiting[key] = i
                fresh.append(key)
        signal = None
        if '200' in waiting:
            signal = dict(reason='200', side='sell', fraction=units, level=sma['200'])
        elif not trimmed and waiting and '50' in earlier and price < sma['20'] < earlier['20']:
            weak = bool(structure['event'])
            allow = trend == 'down'
            if candles == 'either':
                allow = allow or weak
            elif candles == 'lhll':
                allow = allow or structure['falling']
            elif candles == 'both':
                allow = allow and weak
            if allow:
                key = '50' if '50' in waiting else '20'
                signal = dict(reason=key, side='sell', fraction=.5, level=sma[key], structure=structure)
        elif trimmed and not restored and recovery is not None:
            levels = _recovery(bars, i, sma, earlier, recovery, volume)
            if levels:
                signal = dict(reason='recovery', side='buy', fraction=.5, budget=cash, **levels)
        if not signal:
            continue
        reason = signal['reason']
        if reason not in fresh:
            fresh.insert(0, reason)
        crossed = waiting.get(reason, i)
        signal.update(day=day, close=price, trend=trend, crossed_on=bars[crossed]['date'],
                      confirmed_on=day, delay_sessions=i-crossed)
        if i+1 >= len(bars):
            pending = signal
            break
        nxt = bars[i+1]
        if stop and nxt['date'] == stop['day'] and stop['at_open']:
            break
        opening, fraction = nxt['open'], signal['fraction']
        if signal['side'] == 'buy':
            if not signal['floor'] <= opening <= signal['cap']:
                canceled = dict(day=nxt['date'], price=opening, signal=signal)
                continue
            fraction = min(fraction, cash/(opening*(1+fee)))
            cash = max(0., cash - fraction*opening*(1+fee))
            units += fraction
            restored = True
        else:
            units -= fraction
            cash += fraction*opening*(1-fee)
            trimmed = True
        fills.append(dict(day=nxt['date'], price=opening, fraction=fraction, side=signal['side'],
                          reason=reason, signal=signal))
        if not units:
            fresh = []
            break
    if stop and units:
        fills.append(dict(day=stop['day'], price=stop['price'], fraction=units,
                          side='sell', reason='stop', signal=None))
        cash = cash+units*stop['price']*(1-fee) if stop['price'] else None
        units, pending, fresh = 0., None, []
    last = history['last']
    if units:
        for key in ('failure', 'one_close'):
            if (history['first'].get(key) or {}).get('day') == last.get('day'):
                fresh.append(key)
    action = 'hold' if units else 'closed'
    if pending:
        action = 'restore' if pending['side'] == 'buy' else 'exit' if pending['reason'] == '200' else 'reduce'
    return dict(rule='hybrid', action=action, remaining=units, cash=cash, pending=pending, fills=fills,
                first=history['first'], last=last, trend=last.get('trend', 'unavailable'),
                below_since={k: bars[j]['date'] for k, j in waiting.items()} if units else {},
                prior_count=start, structure=structure, fresh=fresh, canceled=canceled, restored=restored)


def hybrid_review(bars, entry_date, *, pivot=None, stop_date=None, stop_price=None, fee=.001,
                  variant='hybrid'):
    """Review the original holding. The caller supplies any actual protective stop fill."""
    if variant != 'hybrid':
        raise ValueError('Use exit_review for a historical rule.')
    history = daily_breaks(bars, entry_date, pivot=pivot, stop_date=stop_date, stop_price=stop_price)
    return apply_hybrid(history, fee=fee)


def _candle_evidence(structure):
    if structure.get('event') == 'CHoCH':
        low = structure['lost_low']
        return (f"Bearish CHoCH on {low['lost_on']}. Price lost the higher low of "
                f"${low['price']:,.2f} from {low['day']}, confirmed {low['confirmed_on']}.")
    if structure.get('event') == 'LH/LL':
        return (f"Confirmed lower highs (${structure['prior_high']['price']:,.2f} to "
                f"${structure['high']['price']:,.2f}) and lower lows "
                f"(${structure['prior_low']['price']:,.2f} to ${structure['low']['price']:,.2f}).")
    return ''


def describe_hybrid(review, active_day, *, paper):
    """Give current instructions separately from the model's transaction history."""
    fills, pending, fresh = review['fills'], review['pending'], review['fresh']
    waiting, trend = review['below_since'], review['trend']
    if not (fills or pending or fresh or waiting or review['structure'].get('event')):
        return None
    today = review['last']['day']
    action = review['action']
    lines = []
    if pending:
        why = pending['reason']
        if why == 'recovery':
            if paper:
                lines.append("Review only. Verify an actual prior trim and the remaining position first.")
                action = 'review'
            else:
                lines.append("Recovery confirmed. Restore up to the trimmed half using only its net proceeds.")
            lines.append(f"On {today} the close cleared both averages and the prior {pending['span']}-session "
                         f"high of ${pending['level']:,.2f} with SMA 20 rising. "
                         f"Model opening range ${pending['floor']:,.2f}–${pending['cap']:,.2f}.")
        elif why == '200':
            lines.append(f"Exit the remaining position. Price broke SMA 200 "
                         f"(${pending['level']:,.2f}) on {today}.")
        else:
            lines.append(f"Trim half and keep the core. Price crossed below SMA {why} on "
                         f"{pending['crossed_on']}. Weakness confirmed on {today} "
                         f"with a ${pending['close']:,.2f} close below SMA {why} (${pending['level']:,.2f}).")
            lines.append("SMA 20 and 50 fell over five sessions." if trend == 'down'
                         else "SMA 20 fell over five sessions.")
            if candle := _candle_evidence(pending['structure']):
                lines.append(candle)
        if active_day:
            action = 'review'
            lines.insert(0, f"Review the model for the {active_day} open. Verify execution before acting.")
        else:
            lines.append("Model timing is the next open.")
    elif action == 'closed':
        lines.append("The modeled position is out.")
    elif fills:
        if review['restored']:
            lines.append("Hold. The model already restored the funded portion. No second trim or add.")
        else:
            lines.append("Hold the core. The model already trimmed once. Wait for a confirmed recovery.")
            if (review['canceled'] or {}).get('day') == today:
                lines.append("The opening price missed the recovery range.")
    elif waiting:
        levels = ' and '.join(f"SMA {key} on {day}" for key, day in waiting.items())
        lines.append(f"Hold. Price crossed below {levels}. Trend {trend} on {today}. "
                     "The decline is unconfirmed.")
    if action == 'hold' and (candle := _candle_evidence(review['structure'])):
        if not lines:
            lines.append("Hold.")
        lines.append(candle + " This is a warning only.")
    if 'failure' in fresh or 'one_close' in fresh:
        key = 'failure' if 'failure' in fresh else 'one_close'
        count = 'Two consecutive closes' if key == 'failure' else 'First close'
        lines.append(f"{count} below the ${review['first'][key]['level']:,.2f} pivot. Review the breakout.")
    for fill in fills:
        side = 'recovery purchase' if fill['side'] == 'buy' else 'sale'
        lines.append(f"Modeled {side} of {fill['fraction']:.1%} of original shares "
                     f"at ${fill['price']:,.2f} on {fill['day']}.")
    data = {k: review[k] for k in ('trend', 'below_since', 'fresh', 'remaining', 'rule',
                                   'fills', 'pending', 'structure', 'restored')}
    return dict(data, action=action, as_of=today,
                summary="Hybrid plan · " + ' '.join(lines) + " No actual trade assumed.")
