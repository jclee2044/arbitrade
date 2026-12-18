"""Order long research at the report cutoff, independently of entry decisions."""

from backend.investor import trader_warning
from backend.market_analysis_guidance import declining, retest_confirmation
from backend.market_structure import ENTRY_DISTANCE


def market_regime(report):
    if report.get('market') is True:
        return 'bullish'
    if report.get('market') is None:
        return 'unknown'
    return 'defensive' if declining(report.get('benchmark_evidence')) else 'neutral'


def priority(row, regime):
    """Return a sortable key and the main reason to watch or defer this stock."""
    plan = row.get('investor')
    if plan:
        entry, position = plan['entry'], plan.get('position')
        if position and position['action'] == 'sell':
            label = 'Paper' if position['source'] == 'paper' else 'Example'
            return (-3, position['source'] != 'paper'), f"{label} stop reached on {position['breached_on']}."
        # A cross awaiting confirmation is information, not an urgent sale.
        trader = (position or {}).get('trader')
        observing = plan.get('version') in ('weinstein-investor-v20', 'weinstein-investor-v21') and (
            not trader or trader['action'] == 'hold')
        if trader and not observing and (trader['fresh'] or position.get('close_signal')):
            return (-2, -1, position['source'] != 'paper'), trader['summary']
        if position and not observing and position.get('close_signal'):
            return (-2, 0, position['source'] != 'paper'), trader_warning(position)
        if position and position['source'] == 'paper':
            return (-2, 1), position.get('reason') or f"Open paper long. Protective stop ${position['stop']:,.2f}."
        if entry['choice'] == 'long':
            tier = {'exceptional': 0, 'ordinary': 1, 'qualified': 2}.get(entry.get('grade'), 1)
            reason = (f"Quiet retest held the ${entry['pivot']:,.2f} pivot."
                      if entry['setup'] == 'retest' else entry['reason'])
            # Keep grades primary. Prefer a new base to another high in an existing
            # advance before using recent crossovers and support risk to break ties.
            kind = {'base': 0, 'retest': 1, 'continuation': 2, 'extended': 3}.get(entry.get('setup_kind'), 2)
            return (-1, tier, kind, not entry.get('crosses'), entry['risk_pct']), reason
        if entry.get('watch'):
            if base := entry.get('developing'):
                return (0, 1, base['state'] == 'forming', abs(base['distance_pct'])), entry['reason']
            if plan.get('version') in ('weinstein-investor-v20', 'weinstein-investor-v21') and (
                    entry.get('early_watch') or entry.get('watch_level') or entry.get('volume_wait')):
                return (0, 0), entry['reason']
            return (1, 1, 1), entry['reason']
        if entry.get('structure', {}).get('eligible') is False:
            return (4,), entry['reason']
    status = row.get('status')
    if status == 'unavailable':
        return (9,), row.get('reason') or 'Weekly history unavailable.'
    checks = row.get('checks') or {}
    daily = row.get('daily_evidence') or {}
    weekly = row.get('weekly_evidence') or {}
    price = (row.get('quote') or {}).get('price')
    close, fast, slow = (daily.get(k) for k in ('close', 'sma50', 'sma200'))
    rs = row.get('relative_to_market_pct', row.get('relative_pct'))
    sector_rs = row.get('relative_to_sector_pct')
    ceiling = row.get('resistance') or weekly.get('prior_12_week_high')
    if (status == 'incomplete' or None in (price, close, fast, slow, rs, sector_rs)
            or not ceiling or not checks):
        return (8,), 'Missing price, trend or comparison data limits the ranking.'

    setup = (row.get('weekly_setups') or {}).get('long') or {}
    retest = retest_confirmation(dict(weekly_setups={'long': setup}, weekly_screen=dict(checks=checks),
                                      cutoff_quote=row['quote'], stock_weekly=weekly,
                                      weekly_chart_bars=row.get('preview') or []))
    pivot = setup['pivot'] if retest else ceiling
    distance = abs(price / pivot - 1)
    near = pivot * (1 - ENTRY_DISTANCE) <= price <= pivot * (1 + ENTRY_DISTANCE)
    broken = (setup.get('status') in ('failed', 'failed_probe') or setup.get('followup_complete') is False
              or setup.get('entry') in ('across_pivot', 'extended'))
    trend = checks.get('above_average') is True
    rising = checks.get('average_slope') is True
    group = checks.get('group') is True
    clear = checks.get('overhead') is True
    averages = int(close > fast) + int(close > slow)
    leader = trend and rs > 0 and sector_rs > 0 and averages > 0
    aligned = leader and rising and averages == 2
    fresh = status == 'candidate' and row.get('entry_in_range') is True and not broken

    # A tracked retest has its own pivot and volume test. A quote near a high
    # alone cannot earn breakout or retest priority.
    if not plan and regime == 'bullish' and (retest or fresh):
        reason = (f'Quiet retest held the ${pivot:,.2f} pivot.' if retest else
                  f'Volume confirmed the weekly breakout. Price remains within 5% of ${pivot:,.2f}.')
        return (0, not aligned, distance, -rs), reason
    if regime in ('bullish', 'neutral') and aligned and near and not broken and clear and (
            group or regime == 'neutral'):
        return (1, distance, not group, -rs), f'Daily and weekly trends agree within 5% of ${pivot:,.2f} resistance.'
    if leader:
        held = 'both daily averages' if averages == 2 else 'only the 50-day average' if close > fast else 'only the 200-day average'
        reason = (f'Beat SPY by {rs:.2f}% and its sector by {sector_rs:.2f}% over 13 weeks. '
                  f'The weekly close was above the 30-week average and the daily close was above {held}.')
        if regime == 'defensive':
            # Reward resilience before proximity to a breakout in a falling market.
            return (2, -averages, not rising, not group, not clear, broken, -rs, -sector_rs), reason
        return (2, not aligned, not group, broken, not clear, not near, distance, -rs), reason

    if averages == 0:
        reason = 'The daily close is below both the 50-day and 200-day averages.'
    elif not trend:
        reason = 'The weekly close has yet to clear the 30-week average.'
    else:
        reason = 'The stock has yet to outperform both SPY and its sector over 13 weeks.'
    return (3, averages == 0, not trend, -averages, not rising, rs <= 0, sector_rs <= 0, not group, -rs), reason


def long_watchlist(report):
    """Project a fresh view without modifying stored evidence, verdicts or retry hashes."""
    regime = market_regime(report)
    ranked = []
    for row in report['entries']:
        key, reason = priority(row, regime)
        ranked.append((key, dict(row, long_priority=reason)))
    # Equal evidence keeps the saved order, including legacy rows without studies.
    ranked.sort(key=lambda pair: pair[0])
    return dict(report, long_regime=regime, entries=[row for _, row in ranked])
