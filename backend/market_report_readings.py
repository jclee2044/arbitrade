"""Sentences built from the measurements in one saved Market Analysis report."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class TickerSummary(BaseModel):
    model_config = ConfigDict(extra='forbid')
    ticker: str = Field(min_length=1, max_length=16)
    highlights: list[Literal['weekly_trend', 'sampled_daily_averages', 'sector', 'relative_strength', 'weekly_volume', 'daily_volume',
                             'resistance', 'market_trend', 'long_setup', 'short_setup']] = Field(max_length=3)
    possible_pattern: Literal['cup and handle', 'inverse head and shoulders', 'double bottom',
                              'inverted cup and handle', 'head and shoulders', 'double top'] | None


def relation(price, level):
    return 'above' if price > level else 'below' if price < level else 'at'


def daily_reading(row):
    daily = row.get('daily_evidence') or {}
    close = daily.get('close')
    if close is None:
        return 'A completed daily close is unavailable.'
    comparisons, missing = [], []
    for window in (50, 200):
        average = daily.get(f'sma{window}')
        label = f'{window}-day SMA'
        if average is None:
            missing.append(label)
        else:
            comparisons.append(f'{relation(close, average)} the {label} (${average:,.2f})')
    text = f'The daily close was ${close:,.2f}'
    if comparisons:
        text += ', ' + ' and '.join(comparisons)
    text += '.'
    if missing:
        text += ' The ' + ' and '.join(missing) + (' is' if len(missing) == 1 else ' are') + ' unavailable.'
    return text


def trend_reading(symbol, weekly):
    trend = (weekly or {}).get('trend') or {}
    close = (weekly or {}).get('close')
    average = (weekly or {}).get('sma30', trend.get('average'))
    slope = trend.get('slope_pct')
    if close is None or average is None:
        return None
    slope_text = '' if slope is None else f' (SMA change {slope:+.2f}% over four weeks)'
    return f'{symbol} closed the week at ${close:,.2f}, {relation(close, average)} its 30-week SMA of ${average:,.2f}{slope_text}.'


def sampled_daily_averages(preview):
    if len(preview) < 2:
        return None
    previous, latest = preview[-2:]
    moves = []
    for window in (50, 200):
        key = f'sma{window}'
        start, end = previous.get(key), latest.get(key)
        if start is None or end is None:
            continue
        direction = 'rose' if end > start else 'fell' if end < start else 'was flat'
        moves.append(f'the {window}-day SMA {direction}')
    if moves:
        return f'Between the {previous["time"]} and {latest["time"]} weekly closes, ' + ' and '.join(moves) + '.'
    return None


def setup_reading(setup):
    side = setup['side']
    event = 'breakout' if side == 'long' else 'breakdown'
    family = setup.get('family')
    if family in ('initial', 'continuation'):
        event = f'{family} {event}'
    pivot, day = setup.get('pivot'), setup.get('observed_on')
    if pivot is None or not day:
        return None
    label = f'The {day} {event}'
    status = setup.get('status')
    if status == 'failed_probe':
        return f'{label} attempt at ${pivot:,.2f} failed to confirm on the weekly close.'
    if status == 'failed' and setup.get('status_on'):
        return f'{label} at ${pivot:,.2f} failed on {setup["status_on"]}.'
    if not setup.get('followup_complete'):
        return f'{label} at ${pivot:,.2f} has incomplete daily follow-up.'
    distance = setup.get('distance_pct')
    if setup.get('entry') == 'extended' and distance is not None:
        direction = 'above' if side == 'long' else 'below'
        return f'At the cutoff, price was {abs(distance):.2f}% {direction} the ${pivot:,.2f} pivot of the {day} {event}.'
    if status == 'retested' and setup.get('status_on'):
        return f'{label} at ${pivot:,.2f} held on the {setup["status_on"]} retest.'
    return f'{label} through ${pivot:,.2f} was confirmed on that weekly close.'


def ticker_readings(report, row):
    weekly = row.get('weekly_evidence') or {}
    facts = {}
    facts['weekly_trend'] = trend_reading(row['ticker'], weekly)
    facts['sampled_daily_averages'] = sampled_daily_averages(row.get('preview') or [])
    facts['market_trend'] = trend_reading(report.get('benchmark') or 'SPY', report.get('benchmark_evidence'))
    if (sector := row.get('sector')) and (rs := row.get('relative_to_sector_pct')) is not None:
        facts['sector'] = f'Its 13-week relative performance against {sector} was {rs:+.2f}%.'
    if (rs := row.get('relative_to_market_pct')) is not None:
        facts['relative_strength'] = f'Its 13-week relative performance against SPY was {rs:+.2f}%.'
    if (ratio := weekly.get('volume_vs_prior_4_weeks')) is not None:
        facts['weekly_volume'] = f'Weekly volume was {ratio:.2f}× the prior four-week average.'
    daily = row.get('daily_evidence') or {}
    if (ratio := daily.get('volume_vs_prior_20_sessions')) is not None:
        facts['daily_volume'] = f'Daily volume was {ratio:.2f}× the prior 20-session average.'
    pivot = weekly.get('prior_12_week_high')
    if pivot is not None and (close := weekly.get('close')) is not None:
        facts['resistance'] = f'The weekly close was {relation(close, pivot)} the prior 12-week high of ${pivot:,.2f}.'
    for side, setup in (row.get('weekly_setups') or {}).items():
        facts[side + '_setup'] = setup_reading(setup)
    return {key: value for key, value in facts.items() if value}


def render_ticker_summary(row, selection, facts):
    """Prioritize limitations and the active decision. Fit only whole sentences."""
    sentences = [daily_reading(row)]
    if not row.get('sector'):
        sentences.append('The sector comparison is unavailable.')
    elif row.get('relative_to_sector_pct') is None:
        sentences.append(f'The 13-week comparison with {row["sector"]} is unavailable.')
    weeks = (row.get('weekly_evidence') or {}).get('completed_weeks')
    if weeks is not None and weeks < 30:
        sentences.append(f'The 30-week SMA is unavailable with {weeks} completed weeks.')
    elif row.get('status') == 'unavailable' and row.get('reason'):
        sentences.append(row['reason'].rstrip('.') + '.')
    choice = (row.get('chart_decision') or {}).get('choice')
    if choice in ('long', 'short', 'wait'):
        sentences.append(f'The current chart decision is {choice.title()}.')
    for side, setup in (row.get('weekly_setups') or {}).items():
        if setup.get('entry') == 'extended' and (reading := facts.get(side + '_setup')):
            sentences.append(reading)
    sentences.extend(facts[key] for key in selection.highlights if key in facts)
    if selection.possible_pattern:
        sentences.append(f'The charts suggest a possible {selection.possible_pattern}.')
    paragraph = ''
    for sentence in dict.fromkeys(sentences):
        candidate = ' '.join(filter(None, (paragraph, sentence)))
        if len(candidate) <= 400:
            paragraph = candidate
    return paragraph
