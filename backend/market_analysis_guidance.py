"""Evidence and interpretation rules shared by the two market report model calls."""

POLICY = 'weekly-stage-evidence-v1'

PATTERN_GUIDANCE = (
    'Use Weinstein Stage 1 (base after a decline), Stage 2 (advance), Stage 3 (top after an advance), or Stage 4 '
    '(decline) only where the prior trend, price structure, and 30-week SMA direction support that reading. '
    'A flat range alone cannot distinguish Stage 1 from Stage 3. Optional patterns include head and shoulders, '
    'an inverse head and shoulders, an inverted cup and handle, or Weinstein’s double bottom (Double-Barreled '
    'Action). Name the key pivots and confirmation level when relevant. Require a completed close across the '
    'neckline, support, or pivot before calling the pattern confirmed. Use Elliott Wave as a tentative scenario '
    'when the visible swings support it, with a level that would invalidate it. Omit a stage or pattern if unclear. '
    'Do not infer earnings, wave probabilities, exact levels from unlabeled pixels, or unavailable observations.'
)

EVALUATION_GUIDANCE = (
    'Use Weinstein’s market → sector → stock sequence. Start with the weekly trend, its 30-week SMA and slope, '
    'then assess the stock’s structure, comparative strength against SPY and its sector, and weekly volume '
    'against the prior four-week baseline. Check the completed daily close and 50-day and 200-day SMAs for '
    'alignment and extension. When visible, the solid blue 50-day and darker dashed 200-day lines are sampled at '
    'weekly closes. Use stock_daily for the latest completed daily readings. A daily average crossing cannot '
    'confirm a weekly breakout. Apply O’Neil’s pivot, '
    'extension and volume review, Grimes’s distinction between a confirmed break and a failed probe, and '
    'McDowell’s top-down and invalidation checks. Use the swing lesson on timeframe alignment and wait when '
    'opposing evidence remains unresolved. Volume is downloaded Yahoo bar volume in shares. Null means unknown. '
    'The benchmark-relative percentage is a change in the stock/benchmark close ratio over 13 completed weeks.'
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
                relative_strength=dict(weeks=13, vs_benchmark_pct=row.get('relative_to_market_pct', row.get('relative_pct')),
                                       vs_sector_pct=row.get('relative_to_sector_pct')),
                weekly_screen=dict(version=report.get('rule_version'), status=row['status'], checks=row.get('checks', {}),
                                   cutoff_price_note=row.get('note'), breakout_level=row.get('resistance'),
                                   overhead_weeks=row.get('overhead_weeks'), volume_buildup_multiple=row.get('buildup_multiple')),
                weekly_chart_closed_at=row.get('preview_closed_at'), weekly_chart_bars=row.get('preview', []),
                cutoff_quote=row.get('quote'))


def in_breakout_range(price, level):
    if price is None or level is None:
        return None
    return level <= price <= level * 1.05


def directional_wait_reason(choice, evidence):
    quote = (evidence.get('cutoff_quote') or {}).get('price')
    screen = evidence['weekly_screen']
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
    return None


def declining(series):
    reading = series and series['trend']
    return bool(reading and reading['slope_pct'] < 0 and series['close'] < reading['average'])
