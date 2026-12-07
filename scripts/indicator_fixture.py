"""Clearly labeled indicator candles, never production observations."""

from datetime import UTC, datetime, timedelta
from backend.observations import ObservationStore


def create_fixture(database):
    start = datetime(2026, 11, 10, 15, tzinfo=UTC)
    with ObservationStore(database) as store:
        for index, (high, low) in enumerate([(12, 9), (15, 10), (13, 11)]):
            minute = start + timedelta(minutes=index)
            for offset, price in [(10, low), (40, high)]:
                source = minute + timedelta(seconds=offset)
                received = minute + timedelta(seconds=11) if offset == 10 else minute + timedelta(minutes=1)
                store.record(dict(id='AAPL', time=int(source.timestamp()*1000), price=price,
                                  test_data=True), received, source_time_utc=source.isoformat())
    return dict(start=(start+timedelta(seconds=11)).isoformat(),
                end=(start+timedelta(minutes=3)).isoformat())


def add_structure_fixture(database):
    start = datetime(2026, 11, 10, 15, tzinfo=UTC)
    bars = [
        (10, 8, 9), (11, 9, 10), (14, 10, 13), (13, 9, 12),
        (12, 7, 8), (13, 8, 12), (15, 9, 14), (16, 12, 15),
        (18, 14, 17), (17, 13, 15), (16, 8, 12), (19, 12, 18),
        (20, 13, 19), (15, 6, 8), (12, 5, 7), (11, 4, 6),
    ]
    with ObservationStore(database) as store:
        for index, (high, low, close) in enumerate(bars):
            minute = start + timedelta(minutes=index)
            for offset, delay, price in [(10, 11, low), (20, 21, high), (50, 60, close)]:
                source = minute + timedelta(seconds=offset)
                store.record(dict(id='MSFT', time=int(source.timestamp() * 1000), price=price, test_data=True),
                             minute + timedelta(seconds=delay), source_time_utc=source.isoformat())
    return len(bars) * 3


def add_average_fixture(database):
    start = datetime(2026, 11, 10, 14, 30, tzinfo=UTC)
    count = 245
    with ObservationStore(database) as store:
        for index in range(count):
            minute = start + timedelta(minutes=index)
            swing = 24 - abs(index % 48 - 24)
            close = round(114 + index / 25 + swing / 2 + (index % 3 - 1) * .65, 2)
            for offset, price in [(10, close - .8), (25, close + 1), (50, close)]:
                source = minute + timedelta(seconds=offset)
                received = minute + timedelta(seconds=60 if offset == 50 else offset + 1)
                store.record(dict(id='TSLA', time=int(source.timestamp() * 1000), price=price, test_data=True),
                             received, source_time_utc=source.isoformat())
    return count * 3
