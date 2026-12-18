"""Early breakout review. Inputs must end at the last fully closed bar."""
from datetime import date
from math import floor, isfinite
from statistics import fmean


def _positive(value):
    return isinstance(value, (int, float)) and isfinite(value) and value > 0


def _valid(bar):
    return (isinstance(bar, dict) and isinstance(bar.get('date'), str)
            and all(_positive(bar.get(k)) for k in ('open', 'high', 'low', 'close'))
            and bar['low'] <= min(bar['open'], bar['close'])
            and bar['high'] >= max(bar['open'], bar['close']))


def _base_levels(weeks):
    """Replay complete weeks once, retaining the last qualifying pre-break shelf."""
    levels = [None] * len(weeks)
    averages = []
    active = below = False
    origin = breakout = None
    previous_week = None
    for i, week in enumerate(weeks):
        if (not isinstance(week, dict) or not isinstance(week.get('date'), str)
                or not all(_positive(week.get(k)) for k in ('high', 'low', 'close'))
                or not week['low'] <= week['close'] <= week['high']):
            return levels
        try:
            number = (date.fromisoformat(week['date']).toordinal() - 1) // 7
        except ValueError:
            return levels
        if previous_week is not None and number != previous_week + 1:
            return levels
        previous_week = number
        price = week['close']
        averages.append(fmean(w['close'] for w in weeks[i-29:i+1]) if i >= 29 else None)
        # Twenty-six observations of a 30-week average require 55 whole weeks.
        if i < 54:
            continue
        if active:
            if price < averages[i]:
                if below:
                    active = below = False
                    origin = breakout = None
                else:
                    below = True
            else:
                below = False
        elif (i >= 55 and price > averages[i] >= averages[i-4]
              and price > max(w['high'] for w in weeks[i-12:i])):
            # Any first weekly break starts the wave, including a continuation
            # without a previous Watch. Never renew the shelf inside that wave.
            active = True
            if origin is not None and price > pivot:
                breakout = i
            else:
                origin = None

        if origin is not None and (i - origin > 4 or price < max(bottom, .90*pivot)
                                   or (breakout is not None and price < pivot)):
            origin = breakout = None
        if not active:
            recent = weeks[i-11:i+1]
            top = max(w['high'] for w in recent)
            low = min(w['low'] for w in recent)
            if (price >= .90*top and low >= .65*top
                    and sum(weeks[k]['close'] < averages[k] for k in range(i-25, i+1)) >= 3
                    and any(weeks[k]['close'] <= 1.02*averages[k] for k in range(i-11, i+1))):
                origin, pivot, bottom = i, top, low
        if origin is not None:
            levels[i] = (origin, pivot, bottom, breakout)
    return levels


def _base_watch(weeks, price, levels):
    if levels is None or not _positive(price):
        return None
    origin, pivot, bottom, breakout = levels
    # A daily close can clear the pivot before the week closes. A stretched
    # close must not advertise an entry, even while the level is remembered.
    if not max(bottom, .90*pivot) <= price <= 1.10*pivot:
        return None
    if breakout is not None and price < pivot:
        return None
    if breakout is None and price <= pivot and origin < len(weeks)-1:
        return None
    distance = 100*(price/pivot - 1)
    if breakout is not None and price <= 1.03*pivot and price < max(w['close'] for w in weeks[breakout:]):
        state = 'retest'
        reason = f'The close returned to within 3% of the watched ${pivot:,.2f} breakout level. Watch for support on lighter volume.'
    elif breakout is not None or price > pivot:
        state = 'breakout'
        reason = (f'The close cleared the watched ${pivot:,.2f} base. '
                  + ('Watch for a pullback toward support.' if distance > 5
                     else 'Check volume and support risk before considering a Long.'))
    else:
        state = 'forming'
        reason = f'A base is forming near ${pivot:,.2f} resistance. Watch for a close above it on expanding volume.'
    return dict(state=state, as_of=weeks[-1]['date'], observed_on=weeks[origin]['date'],
                breakout_on=weeks[breakout]['date'] if breakout is not None else None,
                weeks_elapsed=len(weeks)-1-origin, pivot=pivot, distance_pct=distance, reason=reason)


def developing_base(weeks, price):
    """Return Watch context only, using all completed weeks and the last session close.

    Each qualifying inactive week can establish a shelf. After a weekly breakout
    the observed shelf stays fixed and expires four completed weeks from its origin.
    Price above the shelf midweek is a daily crossing, pending weekly confirmation.
    """
    if not weeks or len(weeks) < 55 or not _positive(price):
        return None
    return _base_watch(weeks, price, _base_levels(weeks)[-1])


def swing_structure(bars):
    """A pivot requires two completed sessions to its right. No backdating."""
    out = dict(event=None, direction=None, high=None, low=None, previous_high=None,
               previous_low=None, higher_low=None, lower_high=None, level=None)
    if not bars or len(bars) < 7:
        return out
    bars = bars[-60:]
    if not all(_valid(b) for b in bars) or any(a['date'] >= b['date'] for a, b in zip(bars, bars[1:])):
        return out
    for key, sign in (('high', 1), ('low', -1)):
        pivots = []
        for i in range(len(bars) - 3, 1, -1):
            value = bars[i][key]
            if all(sign * (value - bars[j][key]) > 0 for j in (i-2, i-1, i+1, i+2)):
                pivots.append(dict(date=bars[i]['date'], price=value, confirmed_on=bars[i+2]['date']))
                if len(pivots) == 2:
                    break
        if pivots:
            out[key] = pivots[0]
        if len(pivots) == 2:
            out['previous_' + key] = pivots[1]
            out['lower_high' if key == 'high' else 'higher_low'] = sign * (pivots[0]['price'] - pivots[1]['price']) < 0
    close = bars[-1]['close']
    for key, sign in (('high', 1), ('low', -1)):
        point = out[key]
        if not point or sign * (close - point['price']) <= 0:
            continue
        if any(sign * (b['close'] - point['price']) > 0 for b in bars[:-1] if b['date'] > point['date']):
            continue
        change = out['lower_high' if key == 'high' else 'higher_low']
        trend = out['higher_low' if key == 'high' else 'lower_high']
        event = 'CHoCH' if change else 'BOS' if trend else 'break'
        out.update(event=event, level=point['price'], direction='up' if key == 'high' else 'down')
        break
    return out


def entry_candle_caution(bars, swing=None):
    """Explain weak price action at the signal close without vetoing a Long."""
    recent = bars[-3:] if bars else []
    if (not recent or not all(_valid(bar) for bar in recent)
            or any(a['date'] >= b['date'] for a, b in zip(recent, recent[1:]))):
        return ''
    last = recent[-1]
    if swing is None:
        swing = swing_structure(bars)
    if swing.get('direction') == 'down' and swing.get('event') in ('CHoCH', 'BOS'):
        return f"The close broke a confirmed swing low ({swing['event']})."

    high, low, old_high, old_low = (
        (swing.get(key) or {}).get('price')
        for key in ('high', 'low', 'previous_high', 'previous_low')
    )
    # A new close above the latest lower high has already reclaimed that level.
    if (all(_positive(p) for p in (high, low, old_high, old_low))
            and high < old_high and low < old_low and last['close'] <= high):
        return f"Swing highs and lows fell. The close has yet to clear ${high:,.2f}."
    if len(recent) == 3 and all(b['high'] < a['high'] and b['low'] < a['low']
                                for a, b in zip(recent, recent[1:])):
        return 'The last two sessions each made a lower high and a lower low.'
    if last['close'] < last['open'] and last['close'] < (last['high'] + last['low']) / 2:
        return "The session closed below its open and the midpoint of its range."
    return ''


def _weekly(rows):
    recent = fmean(b['close'] for b in rows[-30:])
    old = fmean(b['close'] for b in rows[-34:-4])
    return recent, recent >= old, rows[-1]['close'] > recent


def _volume(bars, previous_week):
    values = {b['date']: b.get('volume') for b in bars[-14:]}
    previous = [values.get(w if isinstance(w, str) else w[0]) for w in previous_week if w]
    today = bars[-1].get('volume')
    if not previous or len(previous) != len(previous_week) or not all(_positive(v) for v in [*previous, today]):
        return None
    return today / fmean(previous)


def _weekly_volume(weeks, day):
    if weeks[-1]['date'] != day:
        return False
    recent = weeks[-13:]
    v = [b.get('volume') for b in recent]
    if not all(_positive(n) for n in v):
        return False
    surge = v[-1] >= 2 * fmean(v[-5:-1])
    buildup = v[-1] > v[-2] and any(fmean(v[-n-1:-1]) >= 2*fmean(v[-n-9:-n-1]) for n in (3, 4))
    return recent[-1]['close'] > max(b['high'] for b in recent[:-1]) and (surge or buildup)


def stage2_review(bars, weeks, benchmark, sector, benchmark_daily, previous_week, anchor):
    """Pass 70 daily bars, 52 completed weeks, 34 aligned market and sector weeks,
    SPY daily bars by date, prior exchange-week sessions and the prior support anchor.
    A swing trigger is experimental and separately identified by setup and swing_break.
    """
    result = dict(choice='wait', grade=None, setup=None, phase='unavailable', pivot=None,
                  initial_stop=None, max_entry=None, structure=None,
                  reason='Need 70 complete daily and 52 weekly bars with aligned benchmarks.')
    if not bars or not weeks or not benchmark or not sector or not benchmark_daily:
        return result
    bars, weeks = bars[-70:], weeks[-52:]
    if len(bars) < 70 or len(weeks) < 52 or len(benchmark) < 34 or len(sector) < 34:
        return result
    if not all(_valid(b) for b in bars) or any(a['date'] >= b['date'] for a, b in zip(bars, bars[1:])):
        return result
    day = bars[-1]['date']
    if not all(isinstance(w, dict) and isinstance(w.get('date'), str) for w in weeks):
        return result
    week_days = [w['date'] for w in weeks]
    if (any(a >= b for a, b in zip(week_days, week_days[1:])) or week_days[-1] > day
            or not all(_positive(w.get('close')) and _positive(w.get('high')) for w in weeks)):
        return result
    for rows in (benchmark, sector):
        if (not all(isinstance(w, dict) and _positive(w.get('close')) for w in rows[-34:])
                or [w.get('date') for w in rows[-34:]] != week_days[-34:]):
            return result
    spy = [(benchmark_daily.get(b['date']) or {}).get('close') for b in (bars[-21], bars[-1])]
    if not all(_positive(n) for n in spy):
        return result
    p = bars[-1]['close']
    ma20, ma50 = (fmean(b['close'] for b in bars[-n:]) for n in (20, 50))
    ma30, rising, _ = _weekly(weeks)
    market, group = (all(_weekly(v)[1:]) for v in (benchmark, sector))
    rs = 100*((p/spy[-1])/(bars[-21]['close']/spy[0])-1)
    volume = _volume(bars, previous_week or [])
    week_ok = _weekly_volume(weeks, day)
    volume_ok = week_ok or (volume is not None and volume > 1.5)
    previous = bars[-21:-1]
    pivot = max(b['high'] for b in previous)
    total = sum(b['close'] for b in bars[:50])
    last_reset = None
    for i, b in enumerate(previous, 49):
        if b['low'] <= 1.02 * total / 50:
            last_reset = b['date']
        total += bars[i+1]['close'] - bars[i-49]['close']
    structure = swing_structure(bars)
    swing = structure['direction'] == 'up' and structure['event'] in ('CHoCH', 'BOS')
    breakout = p > pivot
    trigger = pivot if breakout or not swing else structure['level']
    extended = p > 1.15*ma30 or p > 1.10*ma50 or p > 1.05*trigger
    above = p > max(ma20, ma50, ma30)
    phase = ('weak' if not above or not rising else 'extended' if extended
             else 'continuation' if last_reset is None else 'early')
    stop = (anchor or {}).get('initial_stop')
    cap = floor(min(trigger*1.05, stop/.85)*100+1e-6)/100 if _positive(stop) else None
    result.update(phase=phase, day=day, level20=pivot, pivot=trigger, close=p, sma20=ma20,
                  sma50=ma50, sma30w=ma30, slope_ok=rising, reset=last_reset, market_ok=market,
                  group_ok=group, rs20_pct=rs, volume_multiple=volume, weekly_confirmed=week_ok,
                  volume_ok=volume_ok, range_break=breakout, swing_break=swing,
                  structure=structure, initial_stop=stop, max_entry=cap,
                  setup='range20' if breakout else 'swing' if swing else None,
                  risk_pct=100*(1-stop/p) if _positive(stop) else None)
    issues = []
    if not (breakout or swing):
        issues.append('no fresh break of USD %.2f or a confirmed swing high' % pivot)
    if not above:
        issues.append('price below one or more of the 20-day, 50-day and 30-week averages')
    if not rising:
        issues.append('falling 30-week average')
    if extended:
        issues.append('too far above the trigger or trend averages')
    if not last_reset:
        issues.append('no pullback near the 50-day average in the prior 20 sessions')
    if not market or not group:
        issues.append('weekly trend unfavorable for ' + ('market and sector' if not market and not group else 'market' if not market else 'sector'))
    if rs <= 0:
        issues.append(f'20-session relative strength versus SPY {rs:+.1f}%')
    if not _positive(stop) or stop >= trigger or cap is None or p > cap:
        issues.append('no intact weekly support within the 15% risk limit')
    result['price_ready'] = not issues
    if not volume_ok:
        issues.append(f'daily volume {volume:.2f}× with no weekly confirmation' if volume else 'volume unavailable')
    result['issues'] = issues
    if issues:
        result['choice'] = 'watch' if result['price_ready'] else 'wait'
        result['reason'] = 'Early setup pending. ' + '. '.join(v[:1].upper()+v[1:] for v in issues) + '.'
    else:
        label = '20-session high' if breakout else structure['event']+' swing high'
        volume_text = 'completed weekly volume confirmed' if week_ok else f'daily volume reached {volume:.2f}× the prior week’s mean'
        result.update(choice='long', grade='ordinary' if breakout and (week_ok or volume > 2) else 'qualified',
                      reason=f'After a pullback near the 50-day average, the {day} close cleared the {label} of USD {trigger:,.2f} and {volume_text}. Relative strength versus SPY rose {rs:.1f}% in 20 sessions.')
    return result
