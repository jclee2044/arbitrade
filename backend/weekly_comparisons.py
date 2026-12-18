"""Resolve ordinary wave-origin and breakout-pivot questions against completed, dated weeks."""
from datetime import date, timedelta
import re
from statistics import fmean

from typing import Literal

from backend.news_event_dates import EXPLICIT_ISO, MONTH_DATE, MONTHS
from backend.provider_history import MARKET_ZONE
from backend.timeframes import exchange_sessions

Kind = Literal['bullish_wave', 'bearish_wave', 'long_retest', 'short_retest']


def mentions(day, question, cutoff):
    if day.isoformat() in EXPLICIT_ISO.findall(question):
        return True
    return any(day.month == MONTHS[m[1][:3].lower()] and day.day == int(m[2])
               and (day.year == int(m[3]) if m[3] else day.year == cutoff.year - ((day.month, day.day) > (cutoff.month, cutoff.day))) for m in MONTH_DATE.finditer(question))


def comparison_topic(question, weekly):
    words = question.lower()
    if (not weekly and not re.search(r'\b(weekly|1w|weeks?)\b', words)
            or re.search(r'\b(daily|intraday|hourly|minutes?)\b', words)):
        return False
    if len(MONTH_DATE.findall(words)) + len(EXPLICIT_ISO.findall(words)) < 2:
        return False
    wave = re.search(r'\bwave\s*(?:one|1|i)\b', words) and re.search(r'\bwave\s*(?:two|2|ii)\b', words)
    return bool(wave or re.search(r'\b(breakout|breakdown|pivot|retest)\b', words)
                and re.search(r'\b(hold|held|retest(?:ed)?|fail(?:ed)?|reject(?:ed)?)\b', words))


# These requests require the general analyst in addition to the level comparison.
OTHER_ANALYSIS = re.compile(r'\b(?:RSI|MACD|EMA|SMA|earnings|sector|fundamentals?|targets?|'
                            r'stop(?:s| loss)?|position siz(?:e|ing)|alternate count|alternative count|'
                            r'previous assessment|prior assessment|earlier assessment|compare with my|also|separately|in addition|additionally|unrelated)\b', re.I)


def week(day):
    return day - timedelta(days=day.weekday())


def completed_through(day, cutoff):
    """Last exchange week closed by both the requested date and the chart's actual cutoff."""
    sunday = week(day) + timedelta(days=6)
    sessions = exchange_sessions('NASDAQ', (sunday - timedelta(days=20)).isoformat(), sunday.isoformat())
    endings = {}
    for session in sessions:
        closed = session.closed
        endings[week(closed.astimezone(MARKET_ZONE).date())] = closed
    return max(stamp.astimezone(MARKET_ZONE).date() for stamp in endings.values()
               if stamp <= cutoff and stamp.astimezone(MARKET_ZONE).date() <= day)


def unavailable(reason):
    return dict(status='unavailable', text=reason)


def capture_rows(capture):
    readings = capture.weekly_readings
    return [dict(time=b.timestamp.astimezone(MARKET_ZONE).date().isoformat(), high=b.high, low=b.low, close=b.close,
                 volume=b.volume, volume_source=b.volume_source, complete=b.complete) for b in readings.bars
            ] if readings and readings.bars else []


def price(value):
    # Retain sub-cent differences when they decide the comparison.
    return '$' + (f'{value:,.2f}' if abs(round(value, 2) - value) < 1e-10 else f'{value:,.8f}'.rstrip('0'))


def compare_weeks(kind, first, second, through, rows):
    if not week(first) < week(second) <= week(through):
        return unavailable('The two anchors must be different weeks in chronological order within the requested cutoff.')
    dated = {}
    for row in rows:
        key = week(date.fromisoformat(row['time']))
        if key in dated:
            return unavailable('More than one candle was supplied for a requested week.')
        if row.get('complete', True):
            dated[key] = row
    a, b = week(first), week(second)
    wave = kind.endswith('wave')
    end = week(through) if wave else b
    begin = a if wave else a - timedelta(weeks=12)
    keys = [begin + timedelta(weeks=i) for i in range((end-begin).days//7+1)]
    if any(k not in dated for k in keys):
        return unavailable('The completed weekly bars do not cover the named anchors and their comparison window. '
                           'The requested price relationship is unverified.')
    first_bar, second_bar = dated[a], dated[b]
    if wave:
        if end <= b:
            return unavailable('There is no completed pullback week after the proposed wave-one endpoint.')
        bullish = kind == 'bullish_wave'
        origin = first_bar['low' if bullish else 'high']
        endpoint = second_bar['high' if bullish else 'low']
        if (endpoint <= origin if bullish else endpoint >= origin):
            return unavailable('The proposed first wave does not move from the named origin in the specified direction.')
        after = [dated[k] for k in keys if k > b]
        field = 'low' if bullish else 'high'
        extreme_bar = (min if bullish else max)(after, key=lambda row: row[field])
        extreme = extreme_bar[field]
        invalid = extreme <= origin if bullish else extreme >= origin
        relation = 'equal to' if extreme == origin else 'below' if extreme < origin else 'above'
        finding = ('The proposed count is invalid.' if invalid else 'The proposed count passes the wave-two origin test.')
        explanation = (f'{finding} The wave-one origin was {price(origin)} (week containing {first}) and its endpoint was '
                       f'{price(endpoint)} (week containing {second}). The subsequent {field} through the week of {end} was '
                       f'{price(extreme)} (week of {week(date.fromisoformat(extreme_bar["time"]))}), {relation} the origin.')
        if not invalid:
            explanation += ' Other impulse rules would still need to be checked.'
        return dict(status='ok', verdict='invalid' if invalid else 'origin_held', origin=origin, endpoint=endpoint,
                    extreme=extreme, text=explanation)

    up = kind == 'long_retest'
    prior = [dated[k] for k in keys if k < a]
    pivot = max(r['high'] for r in prior) if up else min(r['low'] for r in prior)
    beyond = first_bar['close'] > pivot if up else first_bar['close'] < pivot
    close = second_bar['close']
    extreme = second_bar['low' if up else 'high']
    first_extreme = first_bar['low' if up else 'high']
    def wrong_side(value):
        return value < pivot if up else value > pivot

    intervening_failure = any(wrong_side(dated[k]['close']) for k in keys if a < k < b)
    touched = extreme <= pivot if up else extreme >= pivot
    if not beyond:
        verdict, finding = 'no_break', 'The original weekly close did not break the prior range.'
    elif intervening_failure:
        verdict, finding = 'earlier_failure', 'A weekly close had already lost the original pivot before the proposed retest.'
    elif wrong_side(close):
        verdict, finding = 'lost', 'The retest lost the original pivot on the weekly close.'
    elif not touched:
        verdict, finding = 'untested', 'The close stayed on the breakout side, but this bar did not test the pivot.'
    else:
        verdict, finding = 'held', 'The retest held the original pivot on the weekly close.'
    side = 'low' if up else 'high'
    text = (f'{finding} The prior 12-week pivot was {price(pivot)}. The week of {a} closed at '
            f'{price(first_bar["close"])} with a {side} of {price(first_extreme)}. The week of {b} had a '
            f'{side} of {price(extreme)} and closed at {price(close)}.')
    v1, v2 = first_bar.get('volume'), second_bar.get('volume')
    source = first_bar.get('volume_source')
    pivot_relation = 'below' if extreme < pivot else 'above' if extreme > pivot else 'at'
    old_relation = 'below' if extreme < first_extreme else 'above' if extreme > first_extreme else 'equal to'
    text += (f' The retest {side} was {pivot_relation} the pivot and {old_relation} the original week’s {side}.')
    if v1 and v2 and source and source == second_bar.get('volume_source'):
        move = 'fell' if v2 < v1 else 'rose' if v2 > v1 else 'was unchanged'
        text += f' Weekly volume {move} from {v1:,g} to {v2:,g} shares.'
        if verdict == 'held':
            previous = [dated[b-timedelta(weeks=i)] for i in range(1,5)]
            if all(r.get('volume') and r.get('volume_source') == source for r in previous):
                multiple = v2 / fmean(r['volume'] for r in previous)
                text += f' Retest volume was {multiple:.2f}× its preceding four-week average.'
                if v2 < v1 and multiple < 1:
                    text += ' The contraction supports a quiet retest.'
                else:
                    text += ' The volume does not establish a quiet retest.'
            else:
                text += ' Its four-week volume comparison is unavailable.'
    else:
        text += ' Comparable volume for the two weeks is unavailable.'
    return dict(status='ok', verdict=verdict, pivot=pivot, breakout_extreme=first_extreme,
                retest_extreme=extreme, close=close, text=text)


def volume_window(rows):
    """Label the latest bar and four *preceding* consecutive weekly observations."""
    if len(rows) < 5:
        return None
    recent = rows[-5:]
    dates = [week(date.fromisoformat(row['time'])) for row in recent]
    if any(b-a != timedelta(weeks=1) for a,b in zip(dates, dates[1:])):
        return None
    return [dict(date=r['time'], shares=r.get('volume') or None) for r in recent]


def missing_volume_answer(question, tools):
    text = question.lower()
    if (OTHER_ANALYSIS.search(text) or not ('volume' in text and re.search(r'\b(latest|last)\b', text)
            and re.search(r'\b(four|4)[ -]week', text)) or re.search(r'extension|distance|near.*pivot|wave|retest', text)):
        return None
    charts = [t['result'] for t in tools if t['name'] == 'inspect_chart' and t['result'].get('status') == 'ok']
    if len(charts) != 1 or not (observations := charts[0].get('weekly_volume_window')):
        return None
    prior, latest = observations[:-1], observations[-1]
    if all(row['shares'] is not None for row in observations):
        return None
    def shares(row):
        return 'unavailable' if row['shares'] is None else f"{row['shares']:,g} shares"
    detail = ', '.join(f"{r['date']} ({shares(r)})" for r in prior)
    move = 'breakdown' if 'breakdown' in text else 'breakout' if 'breakout' in text else 'move'
    return (f"Volume cannot confirm the {move}. {charts[0]['ticker']} closed at {price(charts[0]['close'])} "
            f"for the week ending {latest['date']}. Its volume was {shares(latest)}. The four preceding "
            f"weekly readings were {detail}. The latest-to-average multiple is unavailable.")


def assessment_text(decision, capture):
    if decision.get('status') != 'valid':
        return f'The chart assessment returned {decision.get("status", "unavailable")}.'
    choice = decision['choice']
    probability = next((p['probability'] for p in (decision.get('answer') or {}).get('probabilities', [])
                        if p['value'] == choice), None)
    label = f' ({probability:.0%} choice probability)' if probability is not None else ''
    stamp = capture.candle_timestamp.astimezone(MARKET_ZONE)
    context = decision.get('context') or {}
    reading = context.get('visible_price_volume') or context.get('weekly_pixel_estimate')
    result = f'Decision API: {choice.title()}{label} for {capture.ticker}, weekly, {stamp:%Y-%m-%d %H:%M} ET.'
    if reading:
        result += ' ' + reading
    bar = (context.get('weekly_readings') or {}).get('latest') or {}
    if bar:
        multiple = bar.get('volume_multiple')
        result += (f' Latest weekly volume was {bar["volume"]:,g} shares, {multiple:.2f}× its preceding four-week mean.'
                   if bar.get('volume') is not None and multiple is not None
                   else ' A comparable latest weekly volume multiple is unavailable.')
    return result
