"""Evidence and interpretation rules shared by the two market report model calls."""

from backend.trading_guidance import TRADING_GUIDANCE
from backend.market_structure import ENTRY_DISTANCE
from backend.weinstein import in_breakout_range

POLICY = 'cutoff-evidence-v29-hybrid'

PLAN_GUIDANCE = (
    'Use the saved plan at its cutoff. Preserve older decisions under their recorded rules. '
    'A developing setup is Watch only. Give its dated pivot and reason. Distinguish a forming base '
    'from a prior breakout or retest tracked for up to four weeks. A missing breakout_on means no completed '
    'weekly break has been recorded for that Watch. Proximity alone never qualifies a Long. '
    'Use setup_label and setup_kind to distinguish a fresh Stage 2 base from a continuation or retest. '
    'An early swing break alone cannot confirm a base. Keep extended-entry cautions, Long* and gold as graded. '
    'For a position, lead with any breached protective stop. Otherwise use the saved trader action and summary '
    'separately from weekly protection. In v21 the hybrid may trim half once after confirmed weakness '
    'on a 20- or 50-day break. Keep the core under weekly protection and the SMA 200 safety exit. '
    'Both SMAs must fall over five sessions and price remain below SMA 20 and the breached line. '
    'Use the recorded candle evidence. Lower highs, lower lows or a bearish CHoCH alone cannot trigger a sale. '
    'A recovery needs a rising SMA 20 and a close above SMA 20, SMA 50 and the preceding five highs. '
    'When provided, hybrid_result is the simulated net result. Keep it separate from gross weekly returns. '
    'Restore refers only to a prior simulated trim. It needs a confirmed rally, the stated next-open '
    'price range and sufficient net sale proceeds. Never add beyond original units. For paper holdings '
    'verify an actual trim and any execution first. Do not treat a recovery as a Long for someone flat. '
    'candle_caution qualifies a Long. older_resistance is chart context only, never a new buy level. '
    'For archived v20 plans, price must actually cross below the relevant average during '
    'the holding period. For a 20 or 50 exit, SMA 20 and SMA 50 must each be below their value five completed '
    'sessions earlier and the close must still be below both SMA 20 and the broken line. Hold through an '
    'unconfirmed cross when trend is up, mixed or unavailable. A qualifying 20 break models a half trim '
    'and a 50 break exits the balance at the next open. The SMA 200 safety exit bypasses the trend test. '
    'Never repeat modeled sales or assume an order filled. A close_signal, failed pivot, swing break or '
    'bearish pair alone cannot establish a sale, a stop breach or Stage 4. '
)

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
    'against the prior four-week baseline. For a weekly long, either a 2× surge or a prior three- or four-week '
    'mean of at least 2× its own preceding eight-week mean with a further increase on the break qualifies. '
    'Check the completed daily close and 50-day and 200-day SMAs for '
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
    'Describe the setup family only when provided and treat the invalidation level as a research reference. '
    + PLAN_GUIDANCE
)

CHART_INSTRUCTIONS = (
    'Choose long or wait for a hypothetical long setup at the report cutoff. '
    + EVALUATION_GUIDANCE + ' ' + PATTERN_GUIDANCE + ' '
    'Require the measured base or continuation. Watch means Wait. A new high alone cannot authorize entry. '
    'sector_comparison measures 13-week ratio changes. A rising sector may lag SPY. '
    'Separate stock versus sector from sector versus SPY. Do not override the saved grade or decision. '
    'A Watch after a 52-week breakout refers to a level already cleared. Wait for a quiet retest. '
    'retest_review dates a prior Watch. A quiet retest alone never authorizes a Long. A failed close retires that level. '
    'For volume_wait the daily close cleared resistance with insufficient volume. Keep Wait. '
    'Use weekly_breakout_on to date an earlier weekly confirmation. Remaining in range does not imply a new breakout today. '
    'pivot_strength compares the stock/SPY closing ratio at the prior resistance high and the breakout. '
    'Its change_pct is separate from rolling relative strength. Use its dates and interval. A decline on this '
    'comparison alone does not cancel a Long or trigger an exit. '
    'resistance_context explains a Wait. A prior_probe compares the previous session’s intraday high '
    'and volume with a subsequent close above the older level. Never transfer that volume to the next session. '
    'A recent_high age applies only to the separate daily continuation check. Neither is a buy signal. '
    'opening_hour is first-hour price context only. Never use it to change entry, grade or exit. '
    'warning_context dates the completed weekly close, 30-week SMA, its four-week change and 13-week strength vs SPY. '
    'Keep these separate from the daily signal. Weakening relative strength alone cannot authorize a sale. '
    'position.opening_signal belongs to the original simulated entry on signal_date. '
    'position.sma20_comparison is a hypothetical alternative sale, never a fill, stop or new decision. '
    'position.profit_review describes a rapid advance. In v20 and v21, speed or extension alone does not call for a trim. '
    'position.after_extension dates the rise preceding the first subsequent 20-day warning. '
    'Classify a NEW entry separately from managing an open position. When investor is supplied, use its entry. '
    'An in-range daily breakout on strictly more than 1.5 times the preceding exchange week’s mean daily volume can qualify '
    'independently of weekly volume. Leave weekly participation tests unchanged. The 15% maximum distance to the structural stop applies to new entries. '
    'Respect the saved entry grade. For Long* repeat the measured caveat. Distinguish early trader entries or alternate stops from investor rules. Only describe an exceptional '
    'Long or a bullish SMA crossover when the measured entry says so. A crossover never makes a Wait eligible. '
    'A Hold or Sell concerns only the specified position. Never call a sell a short. '
    'If an investor plan exists, use its saved entry choice. Otherwise select long for a qualifying near-pivot '
    'breakout or a quiet, held retest of an earlier volume-confirmed break. A completed break does not require '
    'another retest. When no long qualifies, select wait. The chart decision does not execute trades.'
)


def assessment_evidence(report, row):
    evidence = dict(policy=POLICY, long_only=True, cutoff=report['slot'], source=report.get('source'),
                benchmark=report.get('benchmark'), benchmark_weekly=report.get('benchmark_evidence'),
                sector=row.get('sector'), sector_weekly=row.get('sector_evidence'),
                stock_daily=row.get('daily_evidence'), stock_weekly=row.get('weekly_evidence'),
                weekly_setups={k: v for k, v in (row.get('weekly_setups') or {}).items() if k == 'long'},
                relative_strength=dict(weeks=13, vs_benchmark_pct=row.get('relative_to_market_pct', row.get('relative_pct')),
                                       vs_sector_pct=row.get('relative_to_sector_pct')),
                weekly_screen=dict(version=report.get('rule_version'), status=row['status'], checks=row.get('checks', {}),
                                   cutoff_price_note=row.get('note'), breakout_level=row.get('resistance'),
                                   overhead_weeks=row.get('overhead_weeks'), volume_buildup_multiple=row.get('buildup_multiple'),
                                   volume_buildup_four_multiple=row.get('buildup_four_multiple')),
                weekly_chart_closed_at=row.get('preview_closed_at'), weekly_chart_bars=row.get('preview', []),
                cutoff_quote=row.get('quote'))
    if plan := row.get('investor'):
        evidence['investor'] = plan
    evidence['entry_reading'] = entry_reading(evidence)
    return evidence


def retest_in_context(evidence):
    setup = evidence.get('weekly_setups', {}).get('long') or {}
    checks = evidence['weekly_screen'].get('checks') or {}
    quote = (evidence.get('cutoff_quote') or {}).get('price')
    return (setup.get('status') == 'retested' and setup.get('volume_confirmed') is True
            and setup.get('followup_complete') is True and setup.get('entry') == 'in_range'
            and in_breakout_range(quote, setup.get('pivot'))
            and all(checks.get(k) is True for k in
                    ('above_average', 'average_slope', 'market', 'group', 'relative_strength', 'overhead')))


def retest_confirmation(evidence):
    if not retest_in_context(evidence):
        return None
    setup = evidence['weekly_setups']['long']
    pivot = setup['pivot']
    weekly = evidence.get('stock_weekly') or {}
    bars = evidence.get('weekly_chart_bars') or []
    day = setup.get('status_on')
    if not day:
        return None
    if (len(bars) >= 2 and bars[-1]['time'] == weekly.get('week')
            and setup['observed_on'] <= bars[-2]['time'] < day <= bars[-1]['time']
            and bars[-1]['low'] <= pivot <= bars[-1]['close']):
        ratio = weekly.get('volume_vs_prior_4_weeks')
        original = next((bar.get('volume') for bar in bars if bar['time'] == setup['observed_on']), None)
        if ratio is not None and 0 < ratio < 1 and original and bars[-1].get('volume') and bars[-1]['volume'] < original:
            return f'weekly volume at {ratio:.2f}× its prior four-week average'
    ratio = setup.get('retest_relative_volume')
    if (weekly.get('week') and day > weekly['week'] and day == setup.get('followup_as_of')
            and ratio is not None and 0 < ratio < 1):
        return f'retest-day volume at {ratio:.2f}× its prior four-session average'
    return None


def directional_wait_reason(choice, evidence):
    if choice == 'long' and (plan := evidence.get('investor')):
        return None if plan['entry']['choice'] == 'long' else 'investor_entry_unconfirmed'
    quote = (evidence.get('cutoff_quote') or {}).get('price')
    screen = evidence['weekly_screen']
    setup = evidence.get('weekly_setups', {}).get(choice, {})
    if setup.get('status') == 'failed':
        return 'tracked_setup_failed'
    if choice == 'long':
        if retest_confirmation(evidence):
            return None
        if screen['status'] != 'candidate':
            return 'weekly_breakout_unconfirmed'
        if not in_breakout_range(quote, screen['breakout_level']):
            return 'entry_range_unconfirmed'
    if choice == 'short':
        if evidence.get('long_only'):
            return 'long_only'
        stock = evidence['stock_weekly'] or {}
        support = stock.get('prior_12_week_low')
        strength = evidence['relative_strength']['vs_benchmark_pct']
        if (support is None or quote is None or stock['close'] >= support or quote >= support
                or strength is None or strength >= 0
                or not all(declining(series) for series in (stock, evidence['benchmark_weekly'], evidence['sector_weekly']))):
            return 'weekly_breakdown_unconfirmed'
        if min(quote, stock['close']) < support * (1 - ENTRY_DISTANCE):
            return 'tracked_entry_out_of_range'
    if setup.get('entry') in ('across_pivot', 'extended'):
        return 'tracked_entry_out_of_range'
    if setup.get('followup_complete') is False:
        return 'tracked_followup_incomplete'
    return None


def declining(series):
    reading = series and series.get('trend')
    return bool(reading and reading['slope_pct'] < 0 and series['close'] < reading['average'])


def entry_reading(evidence):
    """Explain the deciding condition using only facts known at this report cutoff."""
    if plan := evidence.get('investor'):
        entry = plan['entry']
        return dict(side=entry['choice'], reason=entry['reason'])
    screen = evidence['weekly_screen']
    stock = evidence.get('stock_weekly') or {}
    close = stock.get('close')
    ceiling, floor = stock.get('prior_12_week_high'), stock.get('prior_12_week_low')
    if close is None or ceiling is None or floor is None:
        return dict(side='wait', reason='Completed weekly prices do not cover the setup range.')
    quote = (evidence.get('cutoff_quote') or {}).get('price')
    if quote is None:
        return dict(side='wait', reason='The cutoff price is unavailable to check the entry against its pivot.')
    setup = evidence.get('weekly_setups', {}).get('long') or {}
    quiet = retest_confirmation(evidence)
    if quiet:
        return dict(side='long', reason=f"The {setup['status_on']} retest held the original "
                    f"${setup['pivot']:,.2f} breakout pivot on a completed close, with {quiet}.")
    if close > ceiling:
        reason = breakout_reading(evidence, close, ceiling, quote)
        return dict(side='wait' if directional_wait_reason('long', evidence) else 'long', reason=reason)
    if close < floor:
        if evidence.get('long_only'):
            return dict(side='wait', reason=f'The weekly close fell below ${floor:,.2f} support without a qualifying long setup.')
        if not directional_wait_reason('short', evidence):
            return dict(side='short', reason=f'The weekly close broke ${floor:,.2f} support with weak relative '
                        'strength and declining stock, market and sector trends.')
        for label, series in (('stock', stock), ('market', evidence.get('benchmark_weekly')),
                              ('sector', evidence.get('sector_weekly'))):
            if not declining(series):
                return dict(side='wait', reason=f'The close broke ${floor:,.2f} support, but the {label} '
                            'has no confirmed decline below a falling 30-week average.')
        if (evidence['relative_strength'].get('vs_benchmark_pct') or 0) >= 0:
            return dict(side='wait', reason='The support break lacks confirmed underperformance against the market.')
        if quote >= floor:
            return dict(side='wait', reason=f'The cutoff price has reclaimed the ${floor:,.2f} breakdown level.')
        if min(quote, close) < floor * (1 - ENTRY_DISTANCE):
            return dict(side='wait', reason=f'The breakdown is more than 5% below the ${floor:,.2f} floor, beyond the short entry band.')
        return dict(side='wait', reason='The tracked breakdown failed, is outside its entry range or has incomplete follow-up.')
    bars = evidence.get('weekly_chart_bars') or []
    last = bars[-1] if bars and bars[-1]['time'] == stock.get('week') else {}
    if last.get('high', close) > ceiling:
        return dict(side='wait', reason=f'The high probed ${last["high"]:,.2f}, but the ${close:,.2f} weekly '
                    f'close did not clear ${ceiling:,.2f} resistance.')
    if last.get('low', close) < floor:
        return dict(side='wait', reason=f'The low pierced ${floor:,.2f} support, but the weekly close recovered inside the range.')
    if retest_in_context(evidence) and setup.get('status_on') == setup.get('followup_as_of'):
        return dict(side='wait', reason='The original breakout pivot held, but comparable volume '
                    'does not establish a quiet pullback at this cutoff.')
    week = f" on {stock['week']}" if stock.get('week') else ''
    return dict(side='wait', reason=f'The weekly close{week} was ${close:,.2f}, inside the ${floor:,.2f}–${ceiling:,.2f} range '
                'without a qualifying break or retest.')


def breakout_reading(evidence, close, pivot, quote):
    checks = evidence['weekly_screen']['checks']
    if quote < pivot:
        return f'The weekly close was above ${pivot:,.2f}, but the cutoff price fell back below it.'
    if max(quote, close) > pivot * (1 + ENTRY_DISTANCE):
        source = 'cutoff price' if quote >= close else 'weekly close'
        distance = 100 * (max(quote, close) / pivot - 1)
        return f'The {source} is {distance:.2f}% above the ${pivot:,.2f} pivot, beyond the 5% entry band.'
    for key, label in [('market', 'market'), ('group', 'sector')]:
        if checks.get(key) is not True:
            series = evidence.get('benchmark_weekly' if key == 'market' else 'sector_weekly')
            status = 'is below its falling 30-week average' if declining(series) else 'lacks a confirmed supportive weekly trend'
            return f'The weekly close cleared ${pivot:,.2f}, but the {label} {status}.'
    ratio = evidence['stock_weekly'].get('volume_vs_prior_4_weeks')
    if checks.get('volume') is not True:
        if ratio is None:
            return f'The weekly close cleared ${pivot:,.2f}, but missing weekly volume prevents breakout confirmation.'
        return f'The weekly close cleared ${pivot:,.2f} on {ratio:.2f}× the prior four-week mean volume, without confirmed volume buildup.'
    for key, label in [('above_average', 'price above the 30-week average'), ('average_slope', 'a flat or rising average'),
                       ('relative_strength', 'improving strength against the market'), ('overhead', 'clear overhead resistance')]:
        if checks.get(key) is not True:
            return f'The price break lacks confirmation of {label}.'
    if directional_wait_reason('long', evidence):
        return 'The tracked breakout lacks a current, in-range entry with complete follow-up.'
    if ratio is not None and ratio < 2:
        for length, key in [('three', 'volume_buildup_multiple'), ('four', 'volume_buildup_four_multiple')]:
            buildup = evidence['weekly_screen'].get(key)
            if buildup is not None and buildup >= 2:
                return (f'The weekly close cleared ${pivot:,.2f} on a further volume increase after the prior '
                        f'{length} weeks averaged {buildup:.2f}× the preceding eight-week volume.')
    if ratio is not None:
        return f'The weekly close cleared ${pivot:,.2f} on {ratio:.2f}× the prior four-week average volume and the cutoff price is in range.'
    return f'The qualified weekly breakout through ${pivot:,.2f} remains in its entry band.'
