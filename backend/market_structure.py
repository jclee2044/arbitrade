"""Replay recent weekly levels against the completed closes available at a cutoff."""

from statistics import fmean

from backend.weinstein import confirms_volume, trend, weekly_participation

LOOKBACK_WEEKS = 12
PAUSE_WEEKS = 4
ENTRY_DISTANCE = 0.05


def pause(bars):
    closes = [bar['close'] for bar in bars]
    return (max(bar['high'] for bar in bars) <= 1.10 * min(bar['low'] for bar in bars)
            and any(a < b for a, b in zip(closes, closes[1:]))
            and any(a > b for a, b in zip(closes, closes[1:])))


def setup_family(weeks, side, paused):
    before = trend(weeks[:-1-PAUSE_WEEKS])
    current = trend(weeks)
    up = side == 'long'
    if not paused or before is None or current is None or current['above'] != up:
        return 'unclassified'
    base = weeks[-1-PAUSE_WEEKS:-1]
    sign = 1 if up else -1
    near_mean = any(bar['low'] <= current['average'] * 1.05 and bar['high'] >= current['average'] * .95
                    for bar in base)
    if before['above'] == up and before['slope_pct'] * sign > 0 and current['slope_pct'] * sign > 0 and near_mean:
        return 'continuation'
    if before['above'] != up:
        return 'initial'
    return 'unclassified'


def risk_anchor(base, side):
    # A swing needs a bar on both sides to confirm it. An anchor already
    # exceeded during the base is superseded by the deeper swing or range edge.
    sign, field = (1, 'low') if side == 'long' else (-1, 'high')
    levels = [sign * bar[field] for bar in base]
    for index in range(len(levels) - 2, 0, -1):
        level = levels[index]
        if level < min(levels[index-1], levels[index+1]) and level <= min(levels[index+1:]):
            return (base[index][field], base[index]['date'], 'weekly_swing')
    index = levels.index(min(levels))
    return (base[index][field], base[index]['date'], 'range_edge')


def observe(setup, bar, recent_daily_volumes):
    sign, touch = (1, 'low') if setup['side'] == 'long' else (-1, 'high')
    pivot = setup['pivot']
    if sign * (bar['close'] - pivot) < 0:
        setup.update(status='failed', status_on=bar['date'])
        return
    if sign * (bar[touch] - pivot) <= 0:
        volume = bar.get('volume')
        ratio = (volume / fmean(recent_daily_volumes) if volume and volume > 0
                 and len(recent_daily_volumes) == 4 and all(v and v > 0 for v in recent_daily_volumes) else None)
        setup.update(status='retested', status_on=bar['date'], retest_relative_volume=ratio)


def weekly_setups(weeks, sessions, quote, expected_session=None):
    """Keep one recent setup per side with its original pivot and risk anchor.

    Weeks and sessions contain only completed bars. Sessions form a continuous
    suffix ending at the latest observed daily close. Quotes only assess entry distance.
    """
    setups = {}
    session_index = 0
    coverage_start = sessions[0]['date'] if sessions else None

    def observe_through(day):
        nonlocal session_index
        while session_index < len(sessions) and sessions[session_index]['date'] <= day:
            bar = sessions[session_index]
            for setup in setups.values():
                if (setup['status'] in ('confirmed', 'retested') and coverage_start <= setup['observed_on']
                        and bar['date'] > setup['observed_on']):
                    prior = sessions[max(0, session_index-4):session_index]
                    observe(setup, bar, [b.get('volume') for b in prior])
            session_index += 1

    for index in range(max(LOOKBACK_WEEKS, len(weeks) - LOOKBACK_WEEKS), len(weeks)):
        bar, base = weeks[index], weeks[index-LOOKBACK_WEEKS:index]
        observe_through(bar['date'])
        paused = pause(base[-PAUSE_WEEKS:])
        multiple, three, four, increased = weekly_participation(weeks[:index+1])
        for side, field, sign in (('long', 'high', 1), ('short', 'low', -1)):
            volume = confirms_volume(multiple, three, four if side == 'long' else None, increased)
            if not paused and not volume:
                continue
            pivot_bar = max(base, key=lambda b: sign * b[field])
            pivot = pivot_bar[field]
            active = setups.get(side)
            if sign * (bar[field] - pivot) <= 0:
                continue
            confirmed = sign * (bar['close'] - pivot) > 0
            if not confirmed and sign * (bar['close'] - pivot) == 0:
                continue
            # A later pivot formed after a failed setup can support a distinct high-volume
            # break. Simply reclaiming the old pivot does not erase the failed close.
            new_level = (active and active['status'] == 'failed' and confirmed and volume
                         and pivot_bar['date'] > active['status_on'] and sign * (pivot - active['pivot']) > 0)
            if active and active['status'] != 'failed_probe' and not new_level and (
                    not confirmed or not paused or base[-PAUSE_WEEKS]['date'] <= active['observed_on']
                    or pivot_bar['date'] <= active['observed_on']):
                continue
            level, level_on, basis = risk_anchor(base, side)
            setups[side] = dict(side=side, family=setup_family(weeks[:index+1], side, paused) if confirmed else 'unclassified',
                                status='confirmed' if confirmed else 'failed_probe', observed_on=bar['date'],
                                status_on=bar['date'], pivot=pivot, pivot_on=pivot_bar['date'],
                                invalidation=level, invalidation_on=level_on, invalidation_basis=basis,
                                volume_confirmed=volume)

    if sessions:
        observe_through(sessions[-1]['date'])
    for side, setup in setups.items():
        if setup['status'] != 'failed_probe':
            if coverage_start is None or coverage_start > setup['observed_on']:
                setup.update(status='followup_unavailable', status_on=None, followup_complete=False)
            else:
                as_of = sessions[-1]['date']
                setup.update(followup_as_of=as_of, followup_complete=expected_session in (None, as_of))
        price = (quote or {}).get('price')
        if price is not None and setup['status'] in ('confirmed', 'retested'):
            sign = 1 if side == 'long' else -1
            distance = sign * (price - setup['pivot']) / setup['pivot']
            boundary = setup['pivot'] * (1 + sign * ENTRY_DISTANCE)
            setup.update(distance_pct=100 * distance,
                         entry='across_pivot' if distance < 0 else 'extended' if sign * (price - boundary) > 0 else 'in_range',
                         risk_per_share=sign * (price - setup['invalidation']) if distance >= 0 else None)
    return setups
