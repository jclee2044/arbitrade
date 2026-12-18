"""Cutoff-only long research. Technical entries and management of an open long are distinct."""
from bisect import bisect_left, bisect_right
from contextlib import closing
from datetime import date, datetime, timedelta
from itertools import groupby
import math
from pathlib import Path
import sqlite3
from statistics import fmean

from backend.chart_history import weekly_bars
from backend.exit_timing import attach_review, exit_review
from backend.opening_hour import opening_hour
from backend.stage2_entry import developing_base, entry_candle_caution, stage2_review
from backend.market_analysis_guidance import assessment_evidence, retest_confirmation
from backend.market_structure import risk_anchor, weekly_setups
from backend.provider_history import MARKET_ZONE
from backend.weinstein import analyze, in_breakout_range, relative_change, trend

VERSION = 'weinstein-investor-v21'
DAILY_VOLUME = 1.5
FULL_VOLUME = 2.0
CONTINUATION_SESSIONS = 5
CROSS_SESSIONS = 10
MAX_RISK = 0.15
# Review thresholds for an earlier 52-week Watch. They never authorize an order.
RETEST_WEEKS = 13
RETEST_PROXIMITY = .02
CORRECTION = 0.08
RECOVERY = 0.97
# App interpretation of the optional partial sale on an unusually fast advance.
PROFIT_WEEKS = 13
FAST_ADVANCE = 0.30
EXTENSION = 0.30
CONTEXT = ('market', 'group', 'above_average', 'average_slope', 'relative_strength', 'overhead')


def stop_below(value):
    # Normalize float32 price noise before flooring fractional cents on split-restated bars.
    cents = value * 100
    if abs(cents - round(cents)) < .01:
        cents = round(cents)
    return (math.floor(cents) - 1) / 100


def initial_stop(weeks):
    if len(weeks) < 12:
        return None
    support, day, basis = risk_anchor(weeks[-12:], 'long')
    stop = stop_below(support)
    if stop <= 0:
        return None
    return dict(initial_stop=stop, support=support, support_date=day, basis=basis)


def daily_test(bars, previous_week):
    """Compare with the previous exchange week, including a shortened week as observed."""
    if len(bars) < 61 or not previous_week:
        return None
    last = bars[-1]
    pivot = max(bar['high'] for bar in bars[-61:-1])
    by_date = {bar['date']: bar.get('volume') for bar in bars[-12:]}
    volumes = [by_date.get(day) for day, *_ in previous_week]
    today = last.get('volume')
    if not all(v and math.isfinite(v) and v > 0 for v in [today, *volumes]):
        return None
    baseline = fmean(volumes)
    return dict(day=last['date'], pivot=pivot, high=last.get('high'), close=last['close'], volume=today,
                prior_week_end=previous_week[-1][0], prior_week_mean=baseline,
                multiple=today / baseline, minimum=DAILY_VOLUME,
                confirmed=pivot < last['close'] <= pivot * 1.05 and today > DAILY_VOLUME * baseline)


def entry_structure(weeks, pivot, price):
    """Estimate the two chart patterns in charts 3-1 and 3-3 using pre-breakout weeks.

    The numerical tolerances are our screener's approximations, not book quotations.
    A moving 60-session high cannot create a new base by itself.
    """
    if len(weeks) < 46:
        return dict(eligible=False, reason='Need more completed weeks to verify the original range.')
    base = weeks[-12:]
    # Leave at least three complete weeks for a reaction after the reference high.
    peak = max(range(9), key=lambda i: base[i]['high'])
    ceiling = base[peak]['high']
    low = min(range(peak+1, 12), key=lambda i: base[i]['low'])
    trough = base[low]['low']
    average = trend(weeks[:len(weeks)-11+low])['average']
    before, now = trend(weeks[:len(weeks)-12+peak]), trend(weeks)
    depth = 100 * (1 - trough / ceiling)
    distance = 100 * (trough / average - 1)
    age = 12 - peak
    evidence = dict(eligible=False, ceiling=ceiling, ceiling_date=base[peak]['date'], weeks=age,
                    low=trough, low_date=base[low]['date'], depth_pct=depth, above_sma_pct=distance)
    if price < ceiling or pivot < ceiling:
        return dict(evidence, reason=f"The current pivot does not clear the original ${ceiling:,.2f} resistance.")
    if max(price, pivot) > ceiling * 1.05 or sum(w['close'] > ceiling for w in base[peak+1:]) >= 2:
        return dict(evidence, reason=f"The original ${ceiling:,.2f} range high from the week ending {base[peak]['date']} "
                    "already broke. Wait for a new consolidation instead of chasing another high.")
    if not 4 <= depth <= 30:
        return dict(evidence, reason=f"The {depth:.1f}% reaction after the ${ceiling:,.2f} high is outside "
                    "the 4–30% consolidation range.")
    if distance > 10:
        return dict(evidence, reason=f"The pullback low stayed {distance:.1f}% above its 30-week average. "
                    "Wait for a consolidation closer to that average.")
    if not now['nondeclining'] or price <= now['average']:
        return dict(evidence, reason="Price needs to clear a flat or rising 30-week average.")
    # A change of stage needs evidence of prior weakness. An established uptrend
    # can continue without a fresh moving-average cross.
    prior = weeks[-16:]
    below = sum(w['close'] < fmean(x['close'] for x in weeks[i-29:i+1])
                for i, w in enumerate(prior, len(weeks)-16))
    decline = min(w['close'] for w in prior) <= .9 * max(w['high'] for w in weeks[-26:-16])
    if age >= 6 and below >= 2 and decline:
        family = 'Base breakout'
    elif before['above'] and before['slope_pct'] > 0 and now['slope_pct'] >= .5:
        family = 'Continuation breakout'
    else:
        return dict(evidence, reason="No established base after weakness or consolidation in a rising trend.")
    return dict(evidence, eligible=True, family=family,
                reason=f"{family} above the {age}-week range with resistance at ${ceiling:,.2f}.")


def older_resistance(weeks, day):
    """Identify a cleared older ceiling without silently changing the tradable pivot.

    Longer formations can outlive the rolling 12-week screen. Only flag a
    completed weekly breakout still within 5% of a distinct 26- or 52-week
    high. Require a real reaction after that high, excluding the break itself.
    """
    if len(weeks) < 27 or weeks[-1]['date'] != day:
        return None
    price = weeks[-1]['close']
    near = max(w['high'] for w in weeks[-13:-1])
    for span in (52, 26):
        if len(weeks) <= span:
            continue
        prior = weeks[-span-1:-1]
        peak = max(range(span), key=lambda j: prior[j]['high'])
        pivot = prior[peak]['high']
        if not near < pivot < price <= 1.05 * pivot:
            continue
        bottom = min(w['low'] for w in prior[peak+1:])
        if bottom > .96 * pivot:
            continue
        return dict(span=span, pivot=pivot, high_on=prior[peak]['date'],
                    recent=near, closed_on=day, close=price)


def daily_sma(bars, periods, offset=0):
    end = len(bars) - offset
    return fmean(b['close'] for b in bars[end-periods:end])


def price_cross_down(bars):
    """Require a change of side at a completed close, not a touch or an intraday low."""
    if len(bars) < 21 or bars[-2]['close'] < daily_sma(bars, 20, 1):
        return None
    average = daily_sma(bars, 20)
    if bars[-1]['close'] < average:
        return dict(kind='price', date=bars[-1]['date'], slow=20, close=bars[-1]['close'], average=average)


def cross_description(cross):
    if cross.get('kind') == 'price':
        return (f"The ${cross['close']:,.2f} close crossed below the 20-day SMA "
                f"at ${cross['average']:,.2f}.")
    return f"The {cross['fast']}-day SMA crossed below the {cross['slow']}-day SMA."


def trader_warning(position):
    """An isolated crossover carries no execution instruction."""
    cross = position['close_signal']
    return (f"SMA review on {cross['date']}. {cross_description(cross)} A cross alone does not trigger a sale. "
            f"The stop plan still says Hold with protection at ${position['stop']:,.2f}. "
            "No sale assumed.")


def opening_signal(signal):
    """Preserve the signal behind the example, before any subsequent stop raises."""
    if signal.get('pivot_sessions') == 15:
        basis = 'early 15-session breakout'
    elif signal.get('investor_stop', signal['initial_stop']) != signal['initial_stop']:
        basis = f"trader stop under the {signal['basis']}"
    elif signal.get('setup') == 'retest':
        basis = 'retest'
    else:
        basis = (signal.get('structure') or {}).get('family') or 'breakout'
    return dict(grade=signal['grade'], basis=basis, pivot=signal['pivot'])


def sma20_comparison(bars, start):
    """Counterfactual only. Use the first close through SMA 20 and its next completed bar."""
    if start < 20:
        return None
    for i in range(start, len(bars) - 1):
        if price_cross_down(bars[i-20:i+1]):
            session = bars[i+1]
            return dict(signal_on=bars[i]['date'], exit_on=session['date'], price=session['open'],
                        return_pct=100 * (session['open'] / bars[start]['open'] - 1))


def flag_profit_review(position, bars, weeks):
    """One optional review per long. A later SMA warning can recall it once.

    Only completed weekly bars define an extension. Never assume the investor
    sold any shares. The active stop and any faster trader warning take priority.
    """
    if not position or position['action'] != 'hold' or not weeks or not bars:
        return
    day, entry = bars[-1]['date'], position['entry_date']
    warning = position.get('close_signal')
    if entry > day or (weeks[-1]['date'] != day and not warning):
        return
    price = position['entry_price']
    first = bisect_left(weeks, entry, key=lambda w: w['date'])
    if first < 29:
        return  # Cannot establish the first qualifying week since purchase.
    for i in range(first, len(weeks)):
        week = weeks[i]
        if week['date'] > day:
            break
        prior = weeks[i-PROFIT_WEEKS]
        ref, base = (entry, price) if prior['date'] <= entry else (prior['date'], prior['close'])
        close = week['close']
        if base <= 0 or close <= price or close < base * (1 + FAST_ADVANCE):
            continue
        average = fmean(w['close'] for w in weeks[i-29:i+1])
        if average <= 0 or close < average * (1 + EXTENSION):
            continue
        # A paper lot may have been enlarged since entry. Do not present a
        # profit review at a loss or backdate a decision using the latest cost.
        if week['date'] == day:
            if warning or close <= position.get('average_cost', price):
                return
            position['profit_review'] = dict(
                date=day, from_date=ref, gain_pct=100 * (close / base - 1),
                above_sma_pct=100 * (close / average - 1), close=close, sma30=average)
        elif warning and warning.get('kind') == 'price' and position['source'] == 'example':
            start = bisect_right(bars, week['date'], key=lambda b: b['date'])
            if start >= 20 and not any(price_cross_down(bars[j-20:j+1]) for j in range(start, len(bars)-1)):
                position['after_extension'] = week['date']
        return


def reaction_anchor(bars, pivot, price):
    """Keep distinct trader risk references separate from the investor's weekly anchor."""
    for i in range(len(bars)-3, len(bars)-27, -1):
        low = bars[i]['low']
        if low < bars[i-1]['low'] and low < min(b['low'] for b in bars[i+1:-1]) and low < bars[-1]['low']:
            stop = stop_below(low)
            if price * (1 - MAX_RISK) <= stop < pivot:
                return dict(initial_stop=stop, basis='daily reaction low', support=low, support_date=bars[i]['date'])
            break
    # An explicitly qualified, non-book alternative, only on a rising average.
    average = daily_sma(bars, 50)
    if average > daily_sma(bars, 50, 5) and price * (1 - MAX_RISK) <= stop_below(average) < pivot:
        return dict(initial_stop=stop_below(average), basis='50-day SMA', support=average, support_date=bars[-1]['date'])


def continuation_plan(bars, weeks, spy, facts, daily, anchor):
    """Reconcile a completed daily range with the preceding weekly snapshot.

    A local pivot or alternate stop is a separate trader idea. Keep its caveat,
    original weekly limit and the measured trigger in the saved decision.
    """
    if len(bars) < 64 or not daily or daily['multiple'] <= DAILY_VOLUME or len(weeks) < 52 or not anchor:
        return None
    checks = facts['weekly_screen']['checks']
    if not all(checks.get(k) is True for k in ('market', 'group', 'above_average', 'average_slope')):
        return None
    price = (facts.get('cutoff_quote') or {}).get('price')
    close, ceiling = daily['close'], daily['pivot']
    if not price or close <= max(daily_sma(bars, 20), daily_sma(bars, 50)):
        return None
    local = max(b['high'] for b in bars[-16:-1])
    if not local < close <= ceiling * 1.05:
        return None
    early = close < ceiling
    pivot = local if early else ceiling
    if not pivot < close <= pivot * 1.05 or not in_breakout_range(price, pivot):
        return None
    setup = facts['weekly_setups'].get('long') or {}
    if setup.get('followup_complete') is False:
        return None
    if setup.get('status') == 'failed' and pivot <= setup['pivot']:
        # Only a complete, newly formed shelf may supersede an older failure.
        if not early or not setup.get('status_on') or setup['status_on'] >= bars[-16]['date']:
            return None
    full = daily['multiple'] > FULL_VOLUME
    if early and (not full or not ceiling * .95 <= close or price >= ceiling or not any(
            bars[-1-j]['close'] > daily_sma(bars, 50, j) and bars[-2-j]['close'] <= daily_sma(bars, 50, j+1)
            for j in range(10))):
        return None
    # Find the actual high and the low AFTER it, including the current partial
    # week through yesterday. Do not let today's high or low form its own base.
    prior = bars[-61:-1]
    top = max(range(60), key=lambda k: prior[k]['high'])
    if 60-top < CONTINUATION_SESSIONS:
        return None
    trough = min(prior[top+1:], key=lambda b: b['low'])
    depth = 100 * (1 - trough['low'] / ceiling)
    at_low = trend(weeks[:bisect_right(weeks, trough['date'], key=lambda b: b['date'])])
    recent = trend(weeks)
    if not at_low or not 4 <= depth <= 30 or recent['slope_pct'] < .5 or close <= recent['average']:
        return None
    distance = 100 * (trough['low'] / at_low['average'] - 1)
    if distance > 10:
        return None

    def rs(n):
        first, last = bars[-n-1], bars[-1]
        start = (spy.get(first['date']) or {}).get('close')
        end = (spy.get(last['date']) or {}).get('close')
        if start and end and min(start, end) > 0:
            return 100 * ((last['close'] / first['close']) / (end / start) - 1)

    short, month, quarter = rs(10), rs(20), rs(63)
    if short is None or short <= 0:
        return None
    notes = []
    if early:
        notes.append(f"Early trader entry. The ${ceiling:,.2f} high is still overhead. "
                     "The investor entry remains Wait.")
        if checks.get('relative_strength') is not True:
            notes.append('The 13-week comparison with SPY is still weak.')
    else:
        if month is None or month <= 0:
            return None
        if checks.get('overhead') is not True or checks.get('relative_strength') is not True:
            # A stale Friday reading can lag a breakout that cleared a year's highs.
            if (quarter is None or quarter <= 0 or close <= max(w['high'] for w in weeks[-52:])
                    or checks.get('relative_strength') is None or checks.get('overhead') is None):
                return None
            notes.append(f"The close cleared 52 weeks of highs and beat SPY by {quarter:.2f}% "
                         "over 63 sessions. The weekly checks still lag.")
        if not full:
            notes.append('Daily volume did not exceed 2× the prior week’s mean.')
    budget = max(close, price) * (1 - MAX_RISK)
    original = anchor
    if anchor['initial_stop'] < budget:
        if early or not full:
            return None
        anchor = reaction_anchor(bars, pivot, max(close, price))
        if not anchor:
            return None
        notes.append(f"Trader stop below the {anchor['basis']}. The investor stop "
                     f"at ${original['initial_stop']:,.2f} exceeds 15% risk.")
    stop = anchor['initial_stop']
    if not 0 < stop < pivot:
        return None
    cap = min(pivot * 1.05, stop / (1-MAX_RISK), ceiling if early else math.inf)
    cap = math.floor(cap*100+1e-6)/100
    if price > cap + 1e-6 or close > cap + 1e-6:
        return None
    days = 15 if early else 60
    reason = (f"The {daily['day']} close of ${close:,.2f} cleared the {days}-session high of "
              f"${pivot:,.2f} on {daily['multiple']:.2f}× the prior week’s daily volume. "
              f"The pullback measured {depth:.1f}%. Relative strength versus SPY rose {short:.2f}% in 10 sessions.")
    structure = dict(family='Daily continuation', eligible=True, ceiling=ceiling, ceiling_date=prior[top]['date'],
                     low=trough['low'], low_date=trough['date'], depth_pct=depth, above_sma_pct=distance)
    return dict(choice='long', setup='daily', reason=reason, pivot=pivot, max_entry=cap, structure=structure,
                risk_pct=100*(1-stop/price), investor_stop=original['initial_stop'], pivot_sessions=days,
                rs10_pct=short, rs20_pct=month, rs63_pct=quarter, caveat=' '.join(notes), **anchor)


def flag_close(position, bars):
    """Show a completed daily bearish cross once. It never records a fill or replaces a stop."""
    if not position or position['action'] != 'hold' or not bars or bars[-1]['date'] < position['entry_date']:
        return
    for fast, slow in ((20, 50), (50, 100)):
        if len(bars) < slow + 1:
            continue

        def spread(end):
            return (fmean(b['close'] for b in bars[end-fast:end])
                    - fmean(b['close'] for b in bars[end-slow:end]))

        if spread(len(bars)-1) >= 0 > spread(len(bars)):
            position['close_signal'] = dict(date=bars[-1]['date'], fast=fast, slow=slow)
            return
    if signal := price_cross_down(bars):
        position['close_signal'] = signal


def bullish_crosses(bars):
    """Completed daily SMA pairs only. A recross cancels the earlier signal."""
    events = []
    for fast, slow in ((20, 50), (50, 100)):
        for i in range(len(bars)-1, max(slow-1, len(bars)-CROSS_SESSIONS-1), -1):
            def spread(end):
                return (fmean(b['close'] for b in bars[end-fast:end])
                        - fmean(b['close'] for b in bars[end-slow:end]))
            if spread(i+1) <= 0:
                break
            if spread(i) <= 0:
                events.append(dict(fast=fast, slow=slow, date=bars[i]['date']))
                break
    return events


def review_wave(plan, wave, quote):
    """Apply entry safeguards before grading. Never let a local break promote a Wait."""
    if not wave:
        return plan
    plan['stage2'] = wave
    swing = wave['swing']
    if swing['event'] in ('CHoCH', 'BOS'):
        point = swing['high' if swing['direction'] == 'up' else 'low']
        wave['swing_note'] = (f"{swing['event']} · {wave['as_of']} close "
                              f"{'above' if swing['direction'] == 'up' else 'below'} the "
                              f"${swing['level']:,.2f} swing from {point['date']}, confirmed {point['confirmed_on']}.")
    if plan['choice'] != 'long':
        if ((wave['early_confirmed'] or wave['early_volume_wait']) and quote
                and wave['pivot'] <= quote <= wave['max_entry'] and not plan.get('watch_level')):
            plan.update(watch=True, early_watch=wave['pivot'],
                        reason="Early Watch. " + wave['reason'] + " " + plan['reason'])
        return plan

    weak_group = wave['sector_vs_spy_pct'] is not None and wave['sector_vs_spy_pct'] <= 0
    if wave['phase'] == 'weak':
        return dict(plan, choice='wait', watch=True,
                    reason=f"Watch only. The close must be above SMA 20, SMA 50 and a flat or rising "
                           f"30-week average. Recheck the ${plan['pivot']:,.2f} pivot after a recovery.")
    caveats = [plan['caveat']] if plan.get('caveat') else []
    if (wave['peak_share'] or 0) > .5:
        caveats.append(f"One session supplied {wave['peak_share']:.0%} of the completed week’s volume.")
    if wave['overhead'] >= 2 and not wave['range_break']:
        caveats.append(f"{wave['overhead']} weekly highs remain within 10% above price. "
                       "The close did not clear the 20-session high.")
    if wave['phase'] == 'extended':
        caveats.append(f"Extended move. The close was {wave['above_30w_pct']:+.1f}% versus the 30-week "
                       f"and {wave['above_50d_pct']:+.1f}% versus the 50-day average. No fresh base signal.")
    elif wave['phase'] == 'continuation':
        caveats.append('Mature advance. No pullback near SMA 50 in the last 20 sessions.')
    if weak_group:
        caveats.append(f"The sector trailed SPY over 13 weeks ({wave['sector_vs_spy_pct']:+.1f}%).")
    if caveats:
        plan['caveat'] = ' '.join(caveats)
    return plan


def grade_entry(plan, daily, bars, sector_strength):
    """Grade accepted entries only. Crossovers never override a failed entry check."""
    if plan.get('choice') != 'long':
        return plan
    crosses = bullish_crosses(bars)
    daily_full = bool(daily and daily['confirmed'] and daily['multiple'] > FULL_VOLUME)
    dual = plan['setup'] == 'weekly' and daily_full
    # A weak candle may downgrade an eligible long. It can never create a trade.
    candle = entry_candle_caution(bars, (plan.get('stage2') or {}).get('swing'))
    if candle:
        plan = dict(plan, candle_caution=candle,
                    caveat=' '.join(filter(None, (plan.get('caveat'), candle))))
    caution = bool(plan.get('caveat')) or (plan['setup'] == 'daily' and not daily_full)
    leader = sector_strength is not None and sector_strength > 0
    wave = plan.get('stage2') or {}
    fresh_base = ((plan.get('structure') or {}).get('family') == 'Base breakout'
                  and wave.get('phase') == 'early' and wave.get('range_break')
                  and wave.get('early_confirmed') and wave.get('weekly_confirmed')
                  and (wave.get('sector_vs_spy_pct') or 0) > 0)
    grade = 'qualified' if caution else 'exceptional' if leader and dual and fresh_base else 'ordinary'
    notes = []
    if plan.get('caveat'):
        notes.append('Long* · ' + plan['caveat'])
    if plan['setup'] == 'daily' and not daily_full and (not plan.get('caveat') or candle):
        notes.append('Long* meets the relaxed daily volume rule but did not exceed 2× the prior week’s daily mean.')
    if dual:
        notes.append('Daily and weekly breakouts both confirmed.')
    for event in crosses:
        notes.append(f"SMA {event['fast']} crossed above SMA {event['slow']} on {event['date']} and remains above.")
    if grade == 'exceptional':
        notes.append('Fresh base breakout. The stock beat its sector and the sector beat SPY over 13 weeks.')
    if wave.get('phase') == 'extended':
        kind, label = 'extended', 'Extended move · trader setup'
    elif plan['setup'] == 'retest':
        kind, label = 'retest', 'Breakout retest'
    elif (plan.get('structure') or {}).get('family') == 'Base breakout':
        kind, label = 'base', 'Stage 2 base breakout'
    else:
        kind, label = 'continuation', 'Stage 2 continuation · trader setup'
    return dict(plan, grade=grade, crosses=crosses, quality_note=' '.join(notes),
                setup_kind=kind, setup_label=label)


def daily_context(evidence, pivot):
    """Shared weekly guards for a daily break and a volume-only Watch."""
    setup = evidence['weekly_setups'].get('long') or {}
    checks = evidence['weekly_screen']['checks']
    return (all(checks.get(k) is True for k in CONTEXT)
            and setup.get('followup_complete') is not False
            and (setup.get('status') != 'failed' or pivot > setup['pivot']))


def entry_plan(evidence, daily, anchor):
    """Respect the tracked weekly pivot. A distinct daily high has its own volume test."""
    weekly = evidence['entry_reading']
    setup = evidence['weekly_setups'].get('long') or {}
    checks = evidence['weekly_screen']['checks']
    quote = (evidence.get('cutoff_quote') or {}).get('price')
    reason = weekly['reason']
    kind = None
    pivot = None
    if weekly['side'] == 'long':
        kind = 'retest' if retest_confirmation(evidence) else 'weekly'
        pivot = setup['pivot'] if kind == 'retest' else evidence['weekly_screen']['breakout_level']
    elif (daily and daily['confirmed'] and daily_context(evidence, daily['pivot'])
          and in_breakout_range(quote, daily['pivot'])):
        kind, pivot = 'daily', daily['pivot']
        reason = (f"The {daily['day']} close of ${daily['close']:,.2f} cleared the 60-session high "
                  f"of ${pivot:,.2f} on {daily['multiple']:.2f}× the prior week’s average daily volume. "
                  "The weekly entry did not confirm.")
    elif setup.get('entry') == 'extended' and checks.get('volume') and checks.get('breakout'):
        reason = (f"Price is {setup['distance_pct']:.2f}% above the tracked ${setup['pivot']:,.2f} pivot "
                  f"from {setup['observed_on']}. The entry band ends at 5%.")
    if not kind and daily:
        day = f" on {daily['day']}" if daily.get('day') else ''
        high, close, level = daily.get('high'), daily['close'], daily['pivot']
        if close > level:
            reason += (f" The daily close{day} was ${close:,.2f}, above the "
                       f"60-session high of ${level:,.2f}.")
            if close > level * 1.05:
                reason += " It was beyond the 5% entry band."
            elif quote is not None and not in_breakout_range(quote, level):
                reason += f" The cutoff price of ${quote:,.2f} is outside the daily entry band."
        elif high is not None and high > level:
            reason += (f" The daily high{day} reached ${high:,.2f}, but the ${close:,.2f} close "
                       f"did not clear the 60-session high of ${level:,.2f}.")
    if not kind and daily and daily['pivot'] < daily['close'] <= daily['pivot'] * 1.05:
        names = dict(market='market trend', group='sector trend', above_average='price above the weekly average',
                     average_slope='weekly average slope', relative_strength='strength versus SPY',
                     overhead='clearance of overhead resistance')
        cleared = daily.get('cleared_52_week_high')
        missing = [names[k] for k in CONTEXT if checks.get(k) is not True
                   and not (k == 'overhead' and cleared and checks.get(k) is False)]
        if cleared and checks.get('overhead') is False:
            reason += (f" This close cleared the prior 52-week high of ${cleared:,.2f}. "
                       "The weekly resistance check has yet to confirm the break.")
        if daily['multiple'] <= DAILY_VOLUME:
            reason += f" Daily volume was {daily['multiple']:.3f}× and must exceed {DAILY_VOLUME:g}×."
        if missing:
            reason += " The daily entry also needs confirmation of " + ", ".join(missing) + "."
        if setup.get('followup_complete') is False:
            reason += " Follow-up on the previous breakout is incomplete."
        elif setup.get('status') == 'failed' and daily['pivot'] <= setup['pivot']:
            reason += f" The previous breakout at ${setup['pivot']:,.2f} failed."
    result = dict(choice='wait', reason=reason, setup=kind, pivot=pivot)
    if not kind or not quote:
        return result
    if not anchor or anchor['initial_stop'] >= quote:
        return dict(result, reason='No intact support below the cutoff price establishes a protective stop.')
    stop = anchor['initial_stop']
    risk = 100 * (1 - stop / quote)
    result.update(anchor, risk_pct=risk, max_entry=math.floor(min(pivot * 1.05, stop / (1-MAX_RISK))*100+1e-6)/100)
    if risk > 100 * MAX_RISK + 1e-8:
        return dict(result, reason=(f"The {kind} setup qualifies technically, but the ${stop:,.2f} support stop "
                                    f"risks {risk:.2f}% at ${quote:,.2f}, above the 15% entry limit."))
    return dict(result, choice='long')


def paper_positions(path, cutoff):
    """Read only completed live paper fills recorded by the cutoff. Never infer positions from orders."""
    if not path or not Path(path).is_file():
        return {}
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='paper_pnl_history'").fetchone():
            return {}
        positions = {}
        for symbol, stamp, shares, cost in db.execute(
                """SELECT symbol,event_time,shares,average_cost FROM paper_pnl_history
                   WHERE account_id='live' AND fill_id IS NOT NULL AND julianday(event_time)<=julianday(?)
                   ORDER BY id""", (cutoff.isoformat(),)):
            if not shares:
                positions.pop(symbol, None)
                continue
            opened = datetime.fromisoformat(stamp).astimezone(MARKET_ZONE)
            positions.setdefault(symbol, dict(day=opened.date().isoformat(), opened_at=opened,
                                               price=float(cost)))['average_cost'] = float(cost)
        return positions


def follow_position(bars, weeks, opening, anchor, *, paper=False, partial_entry=False, quote=None):
    """Process lows with the stop already in force. A weekly raise applies next session."""
    stop = anchor['initial_stop']
    position = dict(source='paper' if paper else 'example', action='hold', entry_date=bars[0]['date'],
                    entry_price=opening, stop=stop, stop_from=bars[0]['date'], **anchor)
    weekly_index = {b['date']: i for i, b in enumerate(weeks)}
    high, correction, recovered = opening, None, None
    for i, bar in enumerate(bars):
        day = bar['date']
        partial = partial_entry and not i
        low = bar['close'] if partial else bar['low']
        if low <= stop:
            # The whole daily low is unsafe if the user bought later in that session.
            position.update(action='sell', breached_on=day, trigger_price=low,
                            gap=not partial and bar['open'] < stop)
            if not paper:
                position['modeled_exit'] = min(stop, bar['open'])
            return position
        if not correction and i and low <= high * (1 - CORRECTION):
            correction = low, day
        elif correction and low < correction[0]:
            correction = low, day
        if not correction:
            high = max(high, bar['close'] if partial else bar['high'])
        index = weekly_index.get(day)
        if index is None:
            continue
        if correction and day > correction[1] and bar['close'] >= high * RECOVERY:
            recovered, correction, high = correction, None, bar['high']
        if not recovered or index < 33:
            continue
        mean = fmean(b['close'] for b in weeks[index-29:index+1])
        old = fmean(b['close'] for b in weeks[index-33:index-3])
        support, support_day = recovered
        use_average = mean > old and mean < support
        target = stop_below(mean if use_average else support)
        if stop < target < bar['close']:
            stop = target
            position.update(stop=stop, raised_after=day, correction_date=support_day, correction_low=support,
                            stop_from=bars[i+1]['date'] if i+1 < len(bars) else None,
                            basis='30-week SMA' if use_average else 'recovered low')
    if quote and quote.get('as_of') and quote['price'] <= stop:
        stamp = datetime.fromisoformat(quote['as_of']).astimezone(MARKET_ZONE)
        if stamp.date().isoformat() > bars[-1]['date']:
            position.update(action='sell', breached_on=stamp.date().isoformat(), trigger_price=quote['price'],
                            intraday=True)
    return position


def completed_hybrid(position, bars):
    """Compare the hybrid with the weekly exit only on a fully observed simulated stop day."""
    if (not position or position.get('source') != 'example' or position.get('action') != 'sell'
            or not position.get('modeled_exit') or not bars or bars[-1]['date'] != position['breached_on']):
        return None
    fee = .001
    review = exit_review(bars, position['entry_date'], stop_date=position['breached_on'],
                         stop_price=position['modeled_exit'], fee=fee)
    if review['action'] != 'closed' or not review['fills'] or review.get('cash') is None:
        return None
    return dict(exit_on=review['fills'][-1]['day'], fee_pct=fee * 100,
                net_pct=100 * (review['cash'] / (position['entry_price'] * (1 + fee)) - 1),
                fills=[{k: f[k] for k in ('side', 'reason', 'price', 'fraction', 'day')}
                       for f in review['fills']])


def week_key(day):
    return date.fromisoformat(day).isocalendar()[:2]


class InvestorHistory:
    """Replay one direction at a time using only the closes available on each signal date."""
    def __init__(self, sessions, calendar_weeks, daily, weekly, benchmark, sector, benchmark_daily=None):
        self.sessions = sessions
        self.calendar_weeks = calendar_weeks
        self.week_keys = [w[-1][0] for w in calendar_weeks]
        self.bars = daily
        self.days = [b['date'] for b in daily]
        self.weeks = weekly
        self.ends = [b['date'] for b in weekly]
        self.benchmark = benchmark
        self.benchmark_daily = benchmark_daily or {}
        self.sector = sector
        self.screen = {}

    def previous_week(self, day):
        index = bisect_left(self.week_keys, day)
        return self.calendar_weeks[index-1] if index else []

    def anchor(self, signal):
        return initial_stop(self.weeks[:bisect_left(self.ends, signal)])

    def daily(self, i):
        day = self.days[i]
        daily = daily_test(self.bars[max(0, i-60):i+1], self.previous_week(day))
        n = bisect_left(self.ends, day)
        if daily and daily['close'] > daily['pivot'] and n >= 52:
            high = max(w['high'] for w in self.weeks[n-52:n])
            # The 60 sessions also cover earlier days in the signal week.
            if daily['pivot'] <= high < daily['close']:
                daily['cleared_52_week_high'] = high
        return daily

    def stage2_context(self, i):
        """Assess the current wave without borrowing a later weekly close."""
        day = self.days[i]

        def tail(series):
            end = bisect_right(series, day, key=lambda bar: bar['date'])
            return series[max(0, end-52):end]

        stock = tail(self.weeks)
        market, group = tail(self.benchmark), tail(self.sector)
        bars = self.bars[max(0, i-69):i+1]
        wave = stage2_review(bars, stock, market, group, self.benchmark_daily,
                             self.previous_week(day), self.anchor(day))
        if wave['phase'] == 'unavailable':
            return None
        # Only the current session's completed week can establish concentration.
        group_rs = relative_change(group, market)
        share = None
        if stock[-1]['date'] == day and stock[-1].get('volume'):
            this_week = [b for b in bars[-5:] if b['date'] > stock[-2]['date']]
            if all(b.get('volume') for b in this_week):
                share = max(b['volume'] for b in this_week) / stock[-1]['volume']
        old = self.weeks[max(0, bisect_left(self.ends, day)-52):bisect_left(self.ends, day)]
        overhead = sum(wave['close'] < b['high'] <= 1.1 * wave['close'] for b in old)
        # Experimental triggers remain context. Only the established plan may say Long.
        return dict(phase=wave['phase'], as_of=day, pivot=wave['pivot'], reset=wave['reset'],
                    max_entry=wave['max_entry'], range_break=wave['range_break'], swing=wave['structure'], rs20_pct=wave['rs20_pct'],
                    sma30w=wave['sma30w'], above_30w_pct=100*(wave['close']/wave['sma30w']-1),
                    above_50d_pct=100*(wave['close']/wave['sma50']-1), overhead=overhead,
                    sector_vs_spy_pct=group_rs, peak_share=share, weekly_confirmed=wave['weekly_confirmed'],
                    early_confirmed=wave['choice'] == 'long', early_volume_wait=wave['choice'] == 'watch',
                    reason=wave['reason'])

    def assess(self, i, facts, sector_strength, *, discover=True):
        """Use the same range, risk and quality tests for reports and replays."""
        plan = self.entry_at_close(i, facts)
        wave = self.stage2_context(i)
        plan = review_wave(plan, wave, (facts.get('cutoff_quote') or {}).get('price'))
        if plan['choice'] == 'long':
            plan = grade_entry(plan, self.daily(i), self.bars[max(0, i-109):i+1], sector_strength)
        elif discover:
            # Discovery uses the completed close, never the live quote or a later Friday.
            end = bisect_right(self.ends, self.days[i])
            base = developing_base(self.weeks[:end], self.bars[i]['close'])
            if base:
                plan.update(developing=base, setup_kind='developing', watch=True,
                            reason=f"Base observed {base['observed_on']}. {base['reason']} {plan['reason']}")
        if discover:
            # Provide the additional horizon only for the current report.
            day = self.days[i]
            end = bisect_right(self.ends, day)
            if older := older_resistance(self.weeks[max(0, end-53):end], day):
                plan['older_resistance'] = older
        if strength := self.pivot_strength(i, plan):
            plan['pivot_strength'] = strength
        if plan['choice'] == 'wait' and (context := self.resistance_context(i, plan)):
            plan['resistance_context'] = context
        return plan

    def resistance_context(self, i, plan):
        """Keep the two resistance levels distinct when a new high obscures the previous one."""
        if i < 60:
            return None
        day = self.bars[i]
        if plan.get('setup') == 'daily' and (plan.get('structure') or {}).get('eligible') is False:
            # Use the same high, including tie handling, as continuation_plan.
            peak = max(range(i-60, i), key=lambda j: self.bars[j]['high'])
            price = self.bars[peak]['high']
            if price == plan.get('pivot') and day['close'] > price and i-peak < CONTINUATION_SESSIONS:
                return dict(kind='recent_high', high_on=self.days[peak], high=price,
                            sessions=i-peak, required=CONTINUATION_SESSIONS)
        if i < 61 or day['close'] > self.bars[i-1]['high']:
            return None
        previous = self.daily(i-1)
        if (not previous or previous['multiple'] <= DAILY_VOLUME
                or not previous['close'] <= previous['pivot'] < day['close'] <= previous['high']):
            return None
        # Only the prior completed bar supplies its volume. A later close cannot inherit it.
        return dict(kind='prior_probe', high_on=previous['day'], high=previous['high'],
                    original=previous['pivot'], prior_close=previous['close'],
                    prior_multiple=previous['multiple'], closed_on=day['date'], close=day['close'])

    def pivot_strength(self, i, plan):
        """Compare matched closes at resistance and breakout, separately from the rolling RS tests."""
        if not self.benchmark_daily or plan.get('setup') == 'retest':
            return None
        long = plan['choice'] == 'long'
        weekly = plan.get('setup') == 'weekly'
        if weekly:
            k = bisect_right(self.ends, self.days[i])
            if not long or k < 13:
                return None
            signal = self.weeks[k-1]
            prior = self.weeks[k-13:k-1]
        else:
            count = plan.get('pivot_sessions', 60)
            if i < count:
                return None
            if not long:
                daily = self.daily(i)
                if not daily or not daily['confirmed']:
                    return None
            signal = self.bars[i]
            prior = self.bars[i-count:i]
        top = max(prior, key=lambda bar: bar['high'])
        if signal['close'] <= top['high'] or (long and top['high'] != plan.get('pivot')):
            return None

        def ratio(bar):
            spy = (self.benchmark_daily.get(bar['date']) or {}).get('close')
            stock = bar.get('close')
            if all(v and math.isfinite(v) and v > 0 for v in (spy, stock)):
                return stock / spy

        start, end = ratio(top), ratio(signal)
        if not start or not end:
            return None
        change = 100 * (end / start - 1)
        result = dict(reference_on=top['date'], breakout_on=signal['date'], change_pct=change,
                      interval='weekly' if weekly else 'daily', resistance=top['high'])
        # An isolated lower reading at a higher price isn't a persistent downtrend.
        k = bisect_left(self.ends, signal['date'])
        if k >= 52 and change < 0:
            prior = self.weeks[k-52:k]
            values = [ratio(bar) for bar in prior]
            if all(values):
                result.update(year_from=prior[0]['date'], year_change_pct=100 * (end / values[0] - 1),
                              vs_mean_pct=100 * (end / fmean([*values[1:], end]) - 1))
        # Keep the text on rejected setups for breaks with all three signs of weakness.
        if long or (result.get('year_change_pct', 0) < 0 and result.get('vs_mean_pct', 0) < 0):
            return result

    def entry_at_close(self, i, facts):
        bars = self.bars[max(0, i-109):i+1]
        day = self.days[i]
        daily = self.daily(i)
        anchor = self.anchor(day)
        plan = self.weekly_range(day, facts, daily, anchor, bars)
        if plan['choice'] != 'long' and daily and daily['multiple'] > DAILY_VOLUME and self.benchmark_daily:
            alternative = continuation_plan(bars, self.weeks[:bisect_left(self.ends, day)],
                                            self.benchmark_daily, facts, daily, anchor)
            if alternative:
                plan = alternative
            elif (plan.get('structure', {}).get('above_sma_pct', 0) > 10 and daily['confirmed']
                  and plan.get('risk_pct', 100) <= 100*MAX_RISK
                  and facts['weekly_screen']['checks'].get('volume') is False):
                plan.update(watch=True, reason=f"Watch only. Daily volume reached {daily['multiple']:.2f}×. "
                            "Weekly volume did not confirm. " + plan['reason'])
        if plan['choice'] == 'wait' and not plan.get('setup') and daily:
            quote = (facts.get('cutoff_quote') or {}).get('price')
            if not plan.get('watch') and daily.get('cleared_52_week_high') and daily['multiple'] > FULL_VOLUME:
                note = self.long_base_watch(bars, facts, daily, quote, anchor)
                if note:
                    return dict(plan, watch=True, watch_level=daily['cleared_52_week_high'], reason=note)
            if not plan.get('watch') and daily['multiple'] <= DAILY_VOLUME:
                if self.volume_watch(day, facts, daily, anchor, quote):
                    return dict(plan, watch=True, volume_wait=True, reason=(
                        f"Watch only. The {day} close of ${daily['close']:,.2f} cleared the "
                        f"60-session high of ${daily['pivot']:,.2f}. The range and support risk qualify, "
                        f"but daily volume was {daily['multiple']:.3f}× the prior week's daily average. "
                        f"Wait for a breakout on more than {DAILY_VOLUME:g}× volume."))
                note = self.advance_watch(bars, facts, daily, quote)
                if note:
                    plan.update(watch=True, reason=note + ' ' + plan['reason'])
            plan['reason'] += self.daily_obstacles(day, daily, anchor, quote)
        return plan

    def volume_watch(self, day, facts, daily, anchor, quote):
        """Price cleared the range. Keep the decision at Wait until volume confirms."""
        pivot, close = daily['pivot'], daily['close']
        if (not pivot < close <= pivot * 1.05 or not in_breakout_range(quote, pivot)
                or not anchor or not daily_context(facts, pivot)):
            return False
        price = max(quote, close)
        stop = anchor['initial_stop']
        if not price * (1 - MAX_RISK) <= stop < pivot:
            return False
        prior = self.weeks[:bisect_left(self.ends, day)]
        shape = entry_structure(prior, pivot, price)
        if not shape['eligible']:
            return False
        limit = min(pivot * 1.05, shape['ceiling'] * 1.05, stop / (1 - MAX_RISK))
        return price <= math.floor(limit * 100 + 1e-6) / 100 + 1e-6

    def long_base_watch(self, bars, facts, daily, quote, anchor):
        """Flag an older resistance break for review. Never substitute a stop for an order."""
        level, close = daily['cleared_52_week_high'], daily['close']
        checks = facts['weekly_screen']['checks']
        setup = facts['weekly_setups'].get('long') or {}
        if (len(bars) < 64 or not anchor or not quote or not level < min(close, quote)
                or max(close, quote) > level * 1.05
                or not all(checks.get(k) is True for k in CONTEXT[:4])
                or setup.get('followup_complete') is False
                or (setup.get('status') == 'failed' and level <= setup['pivot'])):
            return None
        start = (self.benchmark_daily.get(bars[-64]['date']) or {}).get('close')
        end = (self.benchmark_daily.get(daily['day']) or {}).get('close')
        if not (start and end and min(start, end) > 0 and close * start > bars[-64]['close'] * end):
            return None
        n = bisect_left(self.ends, daily['day'])
        weeks = self.weeks
        peak = next(j for j in range(n-1, n-53, -1) if weeks[j]['high'] == level)
        if (peak < 29 or n-peak < 12 or min(w['low'] for w in weeks[peak+1:n]) > .9 * level
                or min(close, quote) <= fmean(w['close'] for w in weeks[n-30:n])):
            return None
        below = sum(weeks[j]['close'] < fmean(w['close'] for w in weeks[j-29:j+1])
                    for j in range(peak+1, n))
        if below < 2:
            return None
        stop, price = anchor['initial_stop'], max(close, quote)
        if not 0 < stop < level:
            return None
        detail = "The shorter setup did not qualify."
        if stop < price * (1 - MAX_RISK):
            average = daily_sma(bars, 50)
            fast_stop = stop_below(average)
            if fast_stop < price * (1 - MAX_RISK):
                # A quiet retest can establish nearer support. Do not invent a percentage stop.
                if (not daily['confirmed'] or checks.get('relative_strength') is not True
                        or not entry_structure(weeks[:n], daily['pivot'], price)['eligible']):
                    return None
                detail = (f"No entry. Weekly support risks {1-stop/price:.2%} and a stop below the "
                          f"50-day SMA risks {1-fast_stop/price:.2%}. Both exceed {MAX_RISK:.0%}.")
            elif average <= daily_sma(bars, 50, 5) or fast_stop >= level:
                return None
            else:
                detail = (f"Weekly support risk reaches {1-stop/price:.2%}, above the {MAX_RISK:.0%} limit. "
                          f"The rising 50-day SMA alternative would risk {1-fast_stop/price:.2%}.")
        return (f"Watch for a retest of ${level:,.2f}. The {daily['day']} close cleared the prior "
                f"52-week high on {daily['multiple']:.2f}× daily volume after a {n-peak}-week base. "
                f"{detail} Wait for lighter volume and support at the breakout level.")

    def retest_review(self, i):
        """Reconstruct the last year-high Watch at its own close, regardless of later highs."""
        if i < 64:
            return None
        day = self.days[i]
        earliest = (date.fromisoformat(day) - timedelta(weeks=RETEST_WEEKS)).isoformat()
        # attach_plans has already restricted bars to contiguous completed sessions.
        for j in range(i-1, max(63, bisect_left(self.days, earliest))-1, -1):
            daily = self.daily(j)
            if not daily or not daily.get('cleared_52_week_high') or daily['multiple'] <= FULL_VOLUME:
                continue
            origin = self.historical_entry(j) or {}
            if not (level := origin.get('watch_level')):
                continue
            if any(b['close'] < level for b in self.bars[j+1:i]):
                return None
            bar = self.bars[i]
            close = bar['close']
            review = dict(breakout_on=self.days[j], level=level, closed_on=day, close=close, low=bar['low'])
            if close < level:
                return dict(review, status='failed')
            if bar['low'] > level * (1 + RETEST_PROXIMITY) or close > level * 1.05:
                return None
            volumes = [b.get('volume') for b in self.bars[i-5:i+1]]
            if not all(v and math.isfinite(v) and v > 0 for v in volumes):
                return dict(review, status='unavailable')
            average = fmean(volumes[:-1])
            lighter = volumes[-1] < min(average, daily['volume'])
            down = close < self.bars[i-1]['close']
            status = 'quiet' if down and lighter else 'higher_or_flat' if not down else 'volume'
            return dict(review, status=status, vs_five=volumes[-1]/average, vs_break=volumes[-1]/daily['volume'])
        return None

    def advance_watch(self, bars, facts, daily, quote):
        """Identify a range before the volume test is due. Never issue an entry here."""
        pivot = daily['pivot']
        if (not quote or len(bars) < 61 or not pivot * .95 <= quote < pivot
                or not pivot * .95 <= daily['close'] < pivot
                or min(quote, daily['close']) <= daily_sma(bars, 50)
                or max(b['high'] for b in bars[-60:]) != pivot):
            return ''
        checks = facts['weekly_screen']['checks']
        setup = facts['weekly_setups'].get('long') or {}
        if (not all(checks.get(k) is True for k in CONTEXT)
                or setup.get('followup_complete') is False
                or (setup.get('status') == 'failed' and pivot <= setup['pivot'])):
            return ''
        # The next session can use a week that just finished, never a future bar.
        weeks = self.weeks[:bisect_right(self.ends, daily['day'])]
        anchor = initial_stop(weeks)
        first_cent = (math.floor(pivot * 100 + 1e-6) + 1) / 100
        if not anchor or not first_cent * (1 - MAX_RISK) <= anchor['initial_stop'] < min(quote, daily['close']):
            return ''
        shape = entry_structure(weeks, pivot, first_cent)
        if not shape['eligible']:
            return ''
        return (f"Watch ${pivot:,.2f} resistance. After pulling back {shape['depth_pct']:.1f}%, "
                f"the stock closed {1 - daily['close']/pivot:.1%} below that level. The daily setup needs a close "
                f"above resistance on more than {DAILY_VOLUME:g}× the prior week's average daily volume. "
                "Recheck the range and support risk at the breakout.")

    def daily_obstacles(self, day, daily, anchor, quote):
        """Explain other failed investor checks even when volume or context blocked the daily break."""
        pivot = daily['pivot']
        if not (pivot < daily['close'] <= pivot * 1.05 and in_breakout_range(quote, pivot)):
            return ''
        n = bisect_left(self.ends, day)
        if n < 46:
            return ''
        # Use the same pre-breakout weeks as a qualifying daily setup. An
        # illustrative support level must not become a proposed order or stop.
        shape = entry_structure(self.weeks[:n], pivot, quote)
        message = '' if shape['eligible'] else ' ' + shape['reason']
        if anchor and 0 < anchor['initial_stop'] < quote:
            stop = anchor['initial_stop']
            risk = 100 * (1 - stop / quote)
            if risk > 100 * MAX_RISK + 1e-8:
                message += (f" A weekly support stop at ${stop:,.2f} would risk {risk:.2f}% "
                            f"at the cutoff price, above the {MAX_RISK:.0%} limit.")
        return message

    def weekly_range(self, day, facts, daily, anchor, bars):
        plan = entry_plan(facts, daily, anchor)
        kind = plan['setup']
        if not kind:
            if (daily and daily['multiple'] > DAILY_VOLUME and
                    daily['pivot'] * .95 <= daily['close'] <= daily['pivot'] and
                    daily['close'] > fmean(b['close'] for b in bars[-50:])):
                plan.update(watch=True, reason=(
                    f"Watch ${daily['pivot']:,.2f} resistance. The close was above the 50-day SMA "
                    f"on {daily['multiple']:.2f}× daily volume, but did not close above resistance. " + plan['reason']))
                if facts['weekly_screen']['checks'].get('relative_strength') is False:
                    plan['reason'] += " The 13-week comparison with SPY is also weak."
            return plan
        quote = (facts.get('cutoff_quote') or {}).get('price')
        if not quote:
            return plan
        when = day
        if kind == 'retest':
            when = facts['weekly_setups']['long']['observed_on']
        elif kind == 'weekly':
            when = self.ends[bisect_right(self.ends, day)-1]
        shape = entry_structure(self.weeks[:bisect_left(self.ends, when)], plan['pivot'], quote)
        plan['structure'] = shape
        if not shape['eligible']:
            reason = shape['reason']
            if plan.get('risk_pct', 0) > 100 * MAX_RISK:
                reason += f" Support risk is also {plan['risk_pct']:.2f}%, above the 15% limit."
            return dict(plan, choice='wait', reason=reason)
        if plan['choice'] == 'long':
            plan['max_entry'] = min(plan['max_entry'], math.floor(shape['ceiling'] * 105 + 1e-6) / 100)
            if kind == 'weekly' and when < day:
                plan['weekly_breakout_on'] = when
                plan['reason'] = f"Still in range from the {when} weekly breakout. " + plan['reason']
        plan['reason'] = shape['reason'] + ' ' + plan['reason']
        return plan

    def historical_entry(self, i):
        # Entry simulations start on a completed session. Never promote intraday prices to daily bars.
        day = self.days[i]
        n = bisect_right(self.ends, day)
        if n < 52:
            return None
        weeks = self.weeks[n-52:n]
        if n not in self.screen:
            def at(series):
                return [b for b in series if b['date'] <= day][-52:]
            self.screen[n] = analyze(weeks, at(self.benchmark), at(self.sector))
        screen = self.screen[n]
        if not all(screen['checks'].get(k) is True for k in CONTEXT):
            if not self.benchmark_daily or not all(screen['checks'].get(k) is True for k in CONTEXT[:4]):
                return None
            daily = self.daily(i)
            if not daily or daily['multiple'] <= DAILY_VOLUME:
                return None
        data = self.bars[max(0, i-79):i+1]
        quote = dict(price=data[-1]['close'])
        setups = weekly_setups(weeks, data, quote, day)
        # Use the same retest/failed-pivot rules and participation baselines as a fresh report.
        from backend.market_analysis import weekly_evidence
        row = dict(screen, quote=quote, weekly_evidence=weekly_evidence(weeks), weekly_setups=setups,
                   preview=[dict(b, time=b['date']) for b in weeks[-26:]])
        facts = assessment_evidence(dict(slot=day), row)
        group = self.sector[:bisect_right(self.sector, day, key=lambda b: b['date'])]
        # This loop looks for executable entries only. It need not rebuild the
        # full observation list at each prior close to simulate an open lot.
        return self.assess(i, facts, relative_change(weeks, group), discover=False)

    def example(self, quote, *, compare_first_cross=False):
        """One illustrative position, no pyramiding. Only report an exit at the relevant cutoff."""
        i = 0
        while i < len(self.bars)-1:
            signal = self.historical_entry(i)
            i += 1
            if not signal or signal['choice'] != 'long':
                continue
            opening = self.bars[i]['open']
            if not signal['pivot'] <= opening <= signal['max_entry'] + 1e-6:
                continue
            anchor = {k: signal[k] for k in ('initial_stop', 'support', 'support_date', 'basis')}
            position = follow_position(self.bars[i:], self.weeks, opening, anchor, quote=quote)
            position.update(signal_date=self.days[i-1], setup=signal['setup'])
            if position['action'] == 'hold' or position['breached_on'] >= self.days[-1]:
                position['opening_signal'] = opening_signal(signal)
                if compare_first_cross and (comparison := sma20_comparison(self.bars, i)):
                    position['sma20_comparison'] = comparison
                return position
            i = bisect_left(self.days, position['breached_on'])
        return None

    def manage_paper(self, holding, quote):
        day = holding['day']
        pending = dict(source='paper', action='review', entry_date=day, entry_price=holding['price'],
                       average_cost=holding['average_cost'], reason='Incomplete history since the paper entry. Verify the stop.')
        i = bisect_left(self.days, day)
        if i == 0 or (i < len(self.days) and self.days[i] != day):
            return pending
        anchor = self.anchor(self.days[i-1])
        if not anchor or anchor['initial_stop'] >= holding['price']:
            return pending
        if i == len(self.bars):
            if quote and quote.get('as_of') and datetime.fromisoformat(quote['as_of']) >= holding['opened_at']:
                return dict(pending, **anchor, stop=anchor['initial_stop'],
                            action='sell' if quote['price'] <= anchor['initial_stop'] else 'hold',
                            breached_on=day if quote['price'] <= anchor['initial_stop'] else None, reason=None)
            return pending
        # Exclude any pre-fill extremes when the lot was opened during the session.
        opened = self.sessions[day][1]
        position = follow_position(self.bars[i:], self.weeks, holding['price'], anchor, paper=True,
                                   partial_entry=holding['opened_at'] > opened, quote=quote)
        return dict(position, average_cost=holding['average_cost'])


def check_session(position, intraday, session, cutoff, holding):
    """A recovered close cannot undo an earlier stop hit in a completed regular-session bar."""
    if not position or not position.get('stop') or not session or not intraday:
        return
    day, opened, closed = session
    if position.get('breached_on') and position['breached_on'] < day:
        return
    after = max(opened, holding['opened_at']) if holding else opened
    for bar in sorted(intraday, key=lambda b: b['timestamp']):
        start = datetime.fromisoformat(bar['timestamp'])
        if not after <= start or start + timedelta(minutes=5) > min(cutoff, closed):
            continue
        price = bar.get('low') or bar.get('close')
        if not price or not 0 < price <= position['stop']:
            continue
        gap = start == opened and 0 < (bar.get('open') or 0) < position['stop']
        position.update(action='sell', breached_on=day, trigger_price=price, gap=gap, intraday=True)
        if not holding:
            position['modeled_exit'] = bar['open'] if gap else position['stop']
        return


def warning_context(ticker, position, weeks):
    """Put a daily warning alongside the latest completed weekly trend, without changing the stop."""
    warning = (position or {}).get('close_signal')
    if not warning or position['action'] != 'hold' or ticker == 'SPY':
        return None
    stock, market = weeks.get(ticker, [])[-34:], weeks.get('SPY', [])[-14:]
    if len(stock) != 34 or len(market) != 14 or stock[-1]['date'] > warning['date']:
        return None
    if any(a['date'] >= b['date'] for a, b in zip(stock, stock[1:])):
        return None
    if any(not b.get('close') or not math.isfinite(b['close']) or b['close'] <= 0 for b in stock + market):
        return None
    strength = relative_change(stock, market)
    if strength is None:
        return None
    reading = trend(stock)
    return dict(through=stock[-1]['date'], close=stock[-1]['close'], sma30=reading['average'],
                slope_pct=reading['slope_pct'], stock_vs_spy_pct=strength)


def sector_comparison(ticker, sector, weeks):
    """Separate a rising sector from one outperforming SPY over the same completed weeks."""
    if not sector or sector in (ticker, 'SPY') or ticker == 'SPY':
        return None
    stock, group, market = (weeks.get(symbol, [])[-14:] for symbol in (ticker, sector, 'SPY'))
    if any(not (b.get('close') and math.isfinite(b['close']) and b['close'] > 0)
           for bars in (stock, group, market) for b in bars):
        return None
    relative = relative_change(stock, group)
    sector_rs = relative_change(group, market)
    if relative is None or sector_rs is None:
        return None
    return dict(ticker=ticker, sector=sector, from_date=group[0]['date'], through=group[-1]['date'],
                stock_vs_sector_pct=relative, sector_vs_spy_pct=sector_rs)


def summarize(plan):
    """One wording for the watchlist, chart and saved report, including the time of the stop."""
    entry = plan['entry']
    position = plan.get('position')
    if position and position['source'] == 'paper':
        if position['action'] == 'review':
            return position['reason']
        label = 'Paper long'
    elif position:
        label = 'Example long'
    else:
        label = None
    sentences = []
    if label:
        message = (f"{label} from {position['entry_date']} at ${position['entry_price']:,.2f}. ")
        if position['action'] == 'sell':
            message += (f"Sell signal on {position['breached_on']}. Price reached the ${position['stop']:,.2f} stop.")
            if position.get('gap'):
                message += " The session opened below it."
            if modeled := position.get('modeled_exit'):
                days = (date.fromisoformat(position['breached_on']) - date.fromisoformat(position['entry_date'])).days
                gain = modeled / position['entry_price'] - 1
                message += f" Weekly simulation at ${modeled:,.2f} ({gain:+.2%} over {days} days before costs)."
                if result := position.get('hybrid_result'):
                    message += (f" Hybrid simulation through {result['exit_on']} returned "
                                f"{result['net_pct']:+.2f}% after {result['fee_pct']:.2f}% per side.")
                    for fill in result['fills']:
                        side = 'Bought back' if fill['side'] == 'buy' else 'Sold'
                        message += (f" {side} {fill['fraction']:.1%} of original shares at "
                                    f"${fill['price']:,.2f} on {fill['day']}.")
        elif trader := position.get('trader'):
            message += (f"{trader['summary']} Weekly stop plan · Hold with protection at ${position['stop']:,.2f}.")
            if cross := position.get('close_signal'):
                if cross.get('kind') != 'price' or '20' not in trader['fresh']:
                    message += f" {cross['date']} · {cross_description(cross)}"
        elif position.get('close_signal'):
            message += trader_warning(position)
        else:
            message += f"Hold. Protective stop ${position['stop']:,.2f}."
            if position.get('raised_after'):
                message += f" Raised after {position['raised_after']} using the {position['basis']}."
        sentences.append(message)
        if not position.get('trader') and position['action'] == 'hold' and not position.get('close_signal') and (review := position.get('profit_review')):
            sentences.append(
                f"Profit review · {review['date']}. The weekly close gained {review['gain_pct']:.1f}% "
                f"from {review['from_date']} and stood {review['above_sma_pct']:.1f}% above the 30-week SMA. "
                "Hold with the stop in place. The rapid advance alone does not trigger a trim.")
        if position.get('close_signal') and position.get('after_extension'):
            sentences.append(f"First close below SMA 20 since the rapid advance on {position['after_extension']}.")
        if position['action'] == 'hold' and position.get('close_signal') and (week := plan.get('warning_context')):
            side = 'above' if week['close'] > week['sma30'] else 'below' if week['close'] < week['sma30'] else 'at'
            sentences.append(f"Week ending {week['through']} · close ${week['close']:,.2f} {side} "
                             f"the 30-week SMA of ${week['sma30']:,.2f}. "
                             f"SMA change over 4 weeks {week['slope_pct']:+.2f}%. "
                             f"Relative strength vs SPY over 13 weeks {week['stock_vs_spy_pct']:+.2f}%.")
        if position['source'] == 'example' and (origin := position.get('opening_signal')):
            grade = {'qualified': 'Long*', 'ordinary': 'Long', 'exceptional': 'Gold Long'}[origin['grade']]
            sentences.append(f"Original {grade} on {position['signal_date']} · {origin['basis']} "
                             f"with a ${origin['pivot']:,.2f} pivot.")
            if not position.get('trader') and (alternative := position.get('sma20_comparison')):
                sentences.append(f"First close below SMA 20 on {alternative['signal_on']}. "
                                 f"Selling at the {alternative['exit_on']} open of ${alternative['price']:,.2f} "
                                 f"would have returned {alternative['return_pct']:+.2f}% before costs.")
    if not position or position['source'] != 'paper':
        prefix = 'New entry' if not label else 'If flat'
        action = ('Long*' if entry.get('grade') == 'qualified' else
                  'Watch' if entry['choice'] == 'wait' and entry.get('watch') else entry['choice'].title())
        setup = f" · {entry['setup_label']}" if entry.get('setup_label') else ''
        sentences.append(f"{prefix} · {action}{setup}. {entry['reason']}")
        if test := entry.get('retest_review'):
            status = test['status']
            note = (f"Retest of ${test['level']:,.2f} from {test['breakout_on']}. "
                    f"On {test['closed_on']} the low was ${test['low']:,.2f} and the close was ${test['close']:,.2f}. ")
            note += {
                'failed': 'The close broke support. Stop tracking this level.',
                'unavailable': 'Support held at the close. Volume confirmation unavailable.',
                'quiet': 'Quiet pullback. Support held at the close. This alone does not qualify an entry.',
                'higher_or_flat': 'Support held, but the close did not decline.',
                'volume': 'Support held at the close. Volume did not fall below both comparisons.',
            }[status]
            if 'vs_five' in test:
                note += (f" Volume was {test['vs_five']:.3f}× the prior five-session average "
                         f"and {test['vs_break']:.3f}× breakout volume.")
            sentences.append(note)
        if note := (entry.get('stage2') or {}).get('swing_note'):
            sentences.append(note)
        if hour := plan.get('opening_hour'):
            sentences.append(hour['summary'])
        if entry.get('quality_note'):
            sentences.append(entry['quality_note'])
        if older := entry.get('older_resistance'):
            sentences.append(
                f"The {older['closed_on']} close cleared the older {older['span']}-week high "
                f"of ${older['pivot']:,.2f} from {older['high_on']}. The shorter 12-week high "
                f"was ${older['recent']:,.2f}. This is chart context only.")
        context = entry.get('resistance_context') or {}
        if context.get('kind') == 'prior_probe':
            sentences.append(
                f"On {context['high_on']}, price traded above ${context['original']:,.2f} on "
                f"{context['prior_multiple']:.2f}× volume but closed at ${context['prior_close']:,.2f}. "
                f"The {context['closed_on']} close of ${context['close']:,.2f} cleared that earlier level "
                f"but did not clear the new ${context['high']:,.2f} high.")
        elif context.get('kind') == 'recent_high':
            age = context['sessions']
            sentences.append(
                f"The 60-session high of ${context['high']:,.2f} on {context['high_on']} was "
                f"{age} session{'s' if age != 1 else ''} before this close. "
                f"The separate daily continuation check needs at least {context['required']}.")
        if strength := entry.get('pivot_strength'):
            previous = strength['reference_on']
            day = strength['breakout_on']
            period = 'weekly' if strength['interval'] == 'weekly' else 'daily'
            note = (f"Relative strength vs SPY changed {strength['change_pct']:+.2f}% between the {period} "
                    f"closes on {previous} (prior high) and {day} (breakout).")
            if 'vs_mean_pct' in strength:
                note += (f" The price ratio was {strength['vs_mean_pct']:+.2f}% relative to its 52-week mean "
                         f"and {strength['year_change_pct']:+.2f}% since {strength['year_from']}.")
            sentences.append(note)
        if entry['choice'] == 'long':
            sentences.append(f"Entry band ${entry['pivot']:,.2f}–${entry['max_entry']:,.2f}. "
                             f"Initial stop ${entry['initial_stop']:,.2f} ({entry['risk_pct']:.2f}% risk at cutoff).")
        if group := plan.get('sector_comparison'):
            sentences.append(f"13 weeks through {group['through']} · "
                             f"{group['sector']} vs SPY {group['sector_vs_spy_pct']:+.2f}%, "
                             f"{group['ticker']} vs {group['sector']} {group['stock_vs_sector_pct']:+.2f}%.")
    return ' '.join(sentences)


def attach_plans(report, calendar, histories, positions, intraday=None):
    """Build from dated Yahoo daily bars only. No chart pixels, ledger writes or model calls."""
    cutoff = datetime.fromisoformat(report['slot'])
    sessions = [s for s in calendar if s[2] <= cutoff]
    by_date = {s[0]: s for s in sessions}
    calendar_weeks = [list(group) for _, group in groupby(calendar, lambda s: week_key(s[0]))]
    periods = [w for w in calendar_weeks if w[-1][2] <= cutoff]
    forming = next((s for s in calendar if s[1] <= cutoff < s[2]), None)
    weeks = {t: weekly_bars(days, receipt, periods) for t, (days, receipt) in histories.items()}
    spy, spy_receipt = histories['SPY']
    spy_bars = {day: spy[day] for day, _, closed in sessions if spy_receipt and closed <= spy_receipt and day in spy}
    for row in report['entries']:
        ticker = row['ticker']
        days, receipt = histories[ticker]
        bars = []
        for day, _, closed in reversed(sessions):
            if not receipt or receipt < closed or day not in days:
                break
            bars.append(days[day])
        bars.reverse()
        history = InvestorHistory(by_date, periods, bars, weeks[ticker], weeks['SPY'], weeks.get(row['sector'], []), spy_bars)
        facts = assessment_evidence(report, row)
        daily = history.daily(len(bars)-1) if bars else None
        entry = history.assess(len(bars)-1, facts, row.get('relative_to_sector_pct')) if bars else dict(
            choice='wait', setup=None, reason='Missing the latest completed daily bar. Verify the price history.')
        holding = positions.get(ticker)
        if (bars and not holding and entry['choice'] == 'wait' and not entry.get('watch_level')
                and (review := history.retest_review(len(bars)-1))):
            entry['retest_review'] = review
        if holding:
            position = history.manage_paper(holding, row['quote'])
        else:
            position = history.example(row['quote']) if bars else None
        check_session(position, (intraday or {}).get(ticker), forming, cutoff, holding)
        attach_review(position, bars, forming[0] if forming else None)
        if completed := completed_hybrid(position, bars):
            position['hybrid_result'] = completed
        flag_close(position, bars)
        flag_profit_review(position, bars, weeks[ticker])
        plan = dict(version=VERSION, as_of=sessions[-1][0], entry=entry, daily=daily,
                    weekly=facts['entry_reading'], position=position)
        if context := warning_context(ticker, position, weeks):
            plan['warning_context'] = context
        if (not holding and (entry['choice'] == 'long' or entry.get('watch'))
                and (comparison := sector_comparison(ticker, row['sector'], weeks))):
            plan['sector_comparison'] = comparison
        if not holding:
            pivot = (entry.get('watch_level') or (entry.get('developing') or {}).get('pivot')
                     or entry.get('early_watch') or entry.get('pivot')
                     or ((daily or {}).get('pivot') if entry.get('watch') else None))
            if hour := opening_hour((intraday or {}).get(ticker), forming, cutoff, pivot):
                plan['opening_hour'] = hour
        plan['summary'] = summarize(plan)
        row['investor'] = plan
