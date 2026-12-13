"""Evidence and interpretation rules shared by the two market report model calls."""

from backend.trading_guidance import TRADING_GUIDANCE
from backend.weinstein import in_breakout_range

POLICY = 'cutoff-evidence-v6'

PATTERN_GUIDANCE = (
    'Use Weinstein Stage 1 (base after a decline), Stage 2 (advance), Stage 3 (top after an advance), or Stage 4 '
    '(decline) only where the prior trend, price structure, and 30-week SMA direction support that reading. '
    'A flat range alone cannot distinguish Stage 1 from Stage 3. Check for bullish structures such as a regular cup and handle, '
    'an inverse head and shoulders, and Weinstein’s double bottom (Double-Barreled Action). Check for bearish structures '
    'such as an inverted cup and handle, a regular head and shoulders, and a double top. Name the key pivots and '
    'confirmation level when relevant. A bullish pattern requires a completed close above its pivot or neckline. '
    'A bearish pattern requires a completed close below its support or neckline. Until then, describe the pattern as '
    'unconfirmed. Use Elliott Wave as a tentative scenario '
    'when the visible swings support it, with a level that would invalidate it. Omit a stage or pattern if unclear. '
    'Do not infer earnings, wave probabilities, exact levels from unlabeled pixels, or unavailable observations.'
)

EVALUATION_GUIDANCE = TRADING_GUIDANCE + ' ' + (
    'Use the weekly evidence for the 30-week SMA and slope, comparative strength against SPY and the sector, and weekly volume '
    'against the prior four-week baseline. Check the completed daily close and 50-day and 200-day SMAs for '
    'alignment and extension. Inspect the supplemental weekly and daily charts when supplied. Their lower panes '
    'show downloaded bar volume, with gaps for unavailable observations. When visible, the solid blue 50-day and darker dashed 200-day lines are sampled at '
    'weekly closes. Refer to each average by its source interval. Only state a value or slope when supplied for '
    'that instrument, window and interval. The 30-week slope compares the latest SMA with four weeks earlier. '
    'Describe historical breakouts and breakdowns separately from the current chart decision. '
    'Explicitly identify missing sector evidence. Use stock_daily for the latest completed daily readings. A daily average crossing cannot '
    'confirm a weekly breakout. Volume is downloaded Yahoo bar volume in shares. Null means unknown. '
    'The benchmark-relative percentage is a change in the stock/benchmark close ratio over 13 completed weeks.'
    ' Use weekly_setups for the original pivot, observed date, status and structural invalidation. '
    'A retest held at a completed daily close. A failed probe never confirmed on a weekly close. '
    'If followup_complete is false, end any account of follow-up at followup_as_of and acknowledge the gap. '
    'An entry reading describes the cutoff quote. An intraday move across the pivot is not a completed failure. '
    'Describe the setup family only when provided and treat the invalidation level as a research reference.'
)

CHART_INSTRUCTIONS = (
    'Choose long, short or wait for a hypothetical swing setup at the report cutoff. '
    + EVALUATION_GUIDANCE + ' ' + PATTERN_GUIDANCE + ' '
    'Choose long only if the existing weekly breakout screen passes and the cutoff quote is still within the '
    'breakout range. Choose short only with a completed weekly close below prior support, a falling stock average, '
    'weak comparative strength, and declining market and sector context. A failed long setup alone is insufficient. '
    'Use wait if the needed evidence is missing or conflicting. The chart decision does not execute trades.'
)


def assessment_evidence(report, row):
    return dict(policy=POLICY, cutoff=report['slot'], source=report.get('source'),
                benchmark=report.get('benchmark'), benchmark_weekly=report.get('benchmark_evidence'),
                sector=row.get('sector'), sector_weekly=row.get('sector_evidence'),
                stock_daily=row.get('daily_evidence'), stock_weekly=row.get('weekly_evidence'),
                weekly_setups=row.get('weekly_setups', {}),
                relative_strength=dict(weeks=13, vs_benchmark_pct=row.get('relative_to_market_pct', row.get('relative_pct')),
                                       vs_sector_pct=row.get('relative_to_sector_pct')),
                weekly_screen=dict(version=report.get('rule_version'), status=row['status'], checks=row.get('checks', {}),
                                   cutoff_price_note=row.get('note'), breakout_level=row.get('resistance'),
                                   overhead_weeks=row.get('overhead_weeks'), volume_buildup_multiple=row.get('buildup_multiple')),
                weekly_chart_closed_at=row.get('preview_closed_at'), weekly_chart_bars=row.get('preview', []),
                cutoff_quote=row.get('quote'))


def directional_wait_reason(choice, evidence):
    quote = (evidence.get('cutoff_quote') or {}).get('price')
    screen = evidence['weekly_screen']
    setup = evidence.get('weekly_setups', {}).get(choice, {})
    if setup.get('status') == 'failed':
        return 'tracked_setup_failed'
    if choice == 'long':
        if screen['status'] != 'candidate':
            return 'weekly_breakout_unconfirmed'
        if not in_breakout_range(quote, screen['breakout_level']):
            return 'entry_range_unconfirmed'
    if choice == 'short':
        stock = evidence['stock_weekly'] or {}
        support = stock.get('prior_12_week_low')
        strength = evidence['relative_strength']['vs_benchmark_pct']
        if (support is None or quote is None or stock['close'] >= support or quote >= support
                or strength is None or strength >= 0
                or not all(declining(series) for series in (stock, evidence['benchmark_weekly'], evidence['sector_weekly']))):
            return 'weekly_breakdown_unconfirmed'
    if setup.get('entry') in ('across_pivot', 'extended'):
        return 'tracked_entry_out_of_range'
    if setup.get('followup_complete') is False:
        return 'tracked_followup_incomplete'
    return None


def declining(series):
    reading = series and series['trend']
    return bool(reading and reading['slope_pct'] < 0 and series['close'] < reading['average'])
