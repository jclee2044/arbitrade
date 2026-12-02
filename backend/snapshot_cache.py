"""Share live chart builds and reuse only data from the same verified input."""
import asyncio
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import partial
import json
from pathlib import Path
from threading import Lock

from backend import history
from backend.candles import utc_label
from backend.live import LiveFeed

MAX_SNAPSHOTS = 12
MAX_SNAPSHOT_ROWS = 240_000  # Across all entries, including studies and coverage.


@dataclass
class Entry:
    revision: tuple
    minutes: tuple
    as_of: datetime
    data: dict
    rows: int
    page_tokens: dict = field(default_factory=dict)


class SnapshotCache:
    def __init__(self):
        self.completed = OrderedDict()
        self.lock = Lock()
        self.pending = {}

    def page_token(self, address, built_indicators, bounds, revision=None):
        """Only exact pages of a validated build may skip re-hashing chart rows."""
        with self.lock:
            entry = self.completed.get(address)
            if entry is None or entry.data['indicators'] is not built_indicators:
                return None
            if revision is not None:
                if len(entry.page_tokens) >= 12 and bounds not in entry.page_tokens:
                    del entry.page_tokens[next(iter(entry.page_tokens))]
                entry.page_tokens[bounds] = revision
            return entry.page_tokens.get(bounds)

    async def get(self, feed, key, store, build):
        # Each socket owns cancellation; another reader may still need this task.
        pending_key = feed, key
        while (prior := self.pending.get(pending_key)) is not None and not prior.done():
            # A request that arrives after a settings/receipt/provider change
            # may be waiting on older inputs. Validate after that build ends.
            await asyncio.shield(prior)
        task = asyncio.create_task(asyncio.to_thread(self._read, feed, key, store, build))
        self.pending[pending_key] = task

        def finished(done):
            if self.pending.get(pending_key) is done:
                del self.pending[pending_key]
            if not done.cancelled():
                done.exception()  # Retrieve failures even if every waiting socket disconnected.

        task.add_done_callback(finished)
        return await asyncio.shield(task)

    def _read(self, feed, key, store, build):
        symbol, frame, matrix, _, _, mobile = key
        path = Path(feed.database).resolve()
        address = (path, key)
        for attempt in range(2):
            settings = store.snapshot_settings(symbol, frame, matrix, mobile=mobile)
            if type(feed).snapshot is not LiveFeed.snapshot:
                # Custom providers/fixtures may implement a different clock or source.
                return build(settings, feed.snapshot)
            config = json.dumps(settings, sort_keys=True, separators=(',', ':'))
            frames = {frame} | {p['timeframe'] for p in settings[1] if 'timeframe' in p
                                 and not (symbol == 'AAPL' and p['timeframe'] == '1d'
                                          and p['settings']['window'] == 200 and feed.history is None)}
            with feed.receipt_lock:
                now = history.datetime.now(UTC)
                receipt = history.live_receipt_revision(feed.database)
                state = feed.feed_state()
            provider = feed.history.snapshot_revision(frames, now) if feed.history else ()
            minute = now.replace(second=0, microsecond=0)
            revision = (minute, receipt, config, provider, state['source_time_utc'])
            current = history.live_minutes_revision(feed.database, symbol, now)
            with self.lock:
                entry = self.completed.get(address)
                if (entry and entry.revision == revision and current == entry.minutes and now >= entry.as_of):
                    self.completed.move_to_end(address)
                    data = entry.data
                    return dict(data, as_of=utc_label(now), feed=dict(state, historical=data.get('historical')))
            source = partial(feed.snapshot, quote_state=state, as_of=now)
            with history.pin_live_minutes(receipt, now) as pinned:
                data = build(settings, source)
            # A busy market still gets a coherent result for the captured prefix.
            # Retry one newer receipt, then allow the subscription to deliver its next update.
            if receipt != history.live_receipt_revision(feed.database):
                if attempt == 0:
                    continue
                return data
            if provider is None or (feed.history and provider != feed.history.snapshot_revision(frames, now)):
                return data
            pinned_input = pinned.get((path, symbol))
            rows = len(data['candles']) * (3 + len(data.get('presets', ())) + len(data.get('indicators', ())))
            rows += len(data.get('unbucketed_observation_ids', ())) + len(data.get('excluded_out_of_session_minutes', ()))
            if pinned_input and rows <= MAX_SNAPSHOT_ROWS:
                minutes = pinned_input[1]
                token = minutes.revision, minutes.built_at
                with self.lock:
                    self.completed[address] = Entry(revision, token, now, data, rows)
                    self.completed.move_to_end(address)
                    while (len(self.completed) > MAX_SNAPSHOTS
                           or sum(item.rows for item in self.completed.values()) > MAX_SNAPSHOT_ROWS):
                        self.completed.popitem(last=False)
            return data
