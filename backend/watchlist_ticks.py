"""Combine regular-session Yahoo ticks with independently timed watchlist bar statistics."""
from datetime import UTC, datetime
from sys import float_info

from backend.candles import utc_datetime, utc_label
from backend.watchlist_symbols import INDEX_SYMBOLS


def finite(value):
    if type(value) in (int, float) and -float_info.max <= value <= float_info.max:
        return value
    return None


def positive(value):
    value = finite(value)
    return value if value is not None and value > 0 else None


def tick_time(raw):
    # Yahoo's protobuf decoder emits int64 fields as decimal strings.
    if isinstance(raw, str) and len(raw) in (10, 13) and raw.isascii() and raw.isdecimal():
        raw = int(raw)
    if type(raw) not in (int, float):
        return None
    if 10**9 <= raw < 10**10:
        return datetime.fromtimestamp(raw, UTC)
    if 10**12 <= raw < 10**13:
        return datetime.fromtimestamp(raw / 1000, UTC)
    return None


def counter(raw):
    if isinstance(raw, str) and len(raw) <= 19 and raw.isascii() and raw.isdecimal():
        raw = int(raw)
    if type(raw) is int and 0 <= raw <= 2**63 - 1:
        return raw
    return None


def accept_tick(last, message, session, now):
    """Return the next per-symbol state, or None if this receipt must be ignored."""
    if not isinstance(message, dict) or session is None:
        return None
    symbol = message.get('id')
    price = positive(message.get('price'))
    when = tick_time(message.get('time'))
    if (not isinstance(symbol, str) or not symbol or price is None or when is None
            or not session.opened <= when <= min(session.closed, now)
            or type(message.get('market_hours', 1)) is not int or message.get('market_hours', 1) != 1):
        return None

    prior = last if last and last['session'] == session.label and last['symbol'] == symbol else {}
    if prior and when < prior['time']:
        return None

    # Keep the session high-water mark even if an intervening counter is
    # absent or reset. A lower total cannot become valid by repeating it.
    high = prior.get('volumeHigh')
    volume = None
    if symbol not in INDEX_SYMBOLS:
        total = counter(message.get('day_volume'))
        if total is not None and (high is None or total >= high):
            volume = high = total

    opening = prior.get('sessionOpen') or positive(message.get('open_price'))
    previous = prior.get('previousClose')
    if prior and when == prior['time']:
        price = prior['price']
    else:
        previous = positive(message.get('previous_close')) or previous
        if previous is None:
            change = finite(message.get('change'))
            if change is not None:
                previous = positive(price - change)
            else:
                percent = finite(message.get('change_percent'))
                if percent is not None and percent > -100:
                    previous = positive(price / (1 + percent / 100))
    return dict(symbol=symbol, session=session.label, time=when, price=price,
                volumeHigh=high, volume=volume, sessionOpen=opening, previousClose=previous)


def overlay_tick(base, tick, session):
    """Use source time for price precedence and keep completed-bar RVOL dated separately."""
    if not tick or session is None or tick['session'] != session.label:
        return base
    bar_time = None
    stamp = base.get('asOf') if base else None
    if isinstance(stamp, str):
        try:
            bar_time = utc_datetime(stamp)
        except (ValueError, OverflowError):
            pass
    if bar_time and (bar_time > tick['time'] or bar_time == session.closed):
        return base
    current = base if base and base.get('session') == session.label else {}
    price = tick['price']
    opening = positive(current.get('sessionOpen')) or tick['sessionOpen']
    previous = positive(current.get('previousClose')) or tick['previousClose']
    stamp = utc_label(tick['time'])
    in_session = bar_time is not None and session.opened <= bar_time <= session.closed
    rvol = finite(current.get('rvol')) if in_session and tick['symbol'] not in INDEX_SYMBOLS else None
    return dict(price=price, asOf=stamp, session=tick['session'], source='tick',
                openChange=finite((price / opening - 1) * 100) if opening else None,
                previousChange=finite((price / previous - 1) * 100) if previous else None,
                volume=tick['volume'], volumeAsOf=stamp if tick['volume'] is not None else None,
                rvol=rvol, rvolAsOf=current.get('asOf') if rvol is not None else None)
