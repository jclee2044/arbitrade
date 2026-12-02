"""One Yahoo connection for the union of symbols recently requested by viewers."""

import asyncio
from contextlib import suppress
import logging

from backend.yahoo_stream import listen_continuously


class WatchlistStream:
    def __init__(self, on_tick, *, on_connection=None, client_factory=None, listen=listen_continuously):
        if client_factory is None:
            from yfinance import AsyncWebSocket
            client_factory = AsyncWebSocket
        self.client_factory = client_factory
        self.on_tick = on_tick
        self.on_connection = on_connection
        self.viewers = {}
        self.listen = listen
        self.loop = asyncio.get_running_loop()
        self.expirations = {}
        self.task = None
        self.closed = False

    def request(self, symbols, seconds_remaining, owner=None):
        # HTTP handlers run in FastAPI's thread pool. The asyncio loop owns the leases.
        expiry = self.loop.time() + min(15, seconds_remaining)
        self.loop.call_soon_threadsafe(self._renew, tuple(symbols), expiry, owner)

    def release(self, owner):
        self.loop.call_soon_threadsafe(self._release, owner)

    def _release(self, owner):
        self.viewers.pop(owner, None)

    def _renew(self, symbols, expiry, owner):
        if self.closed:
            return
        if owner is None:
            self.expirations.update(dict.fromkeys(symbols, expiry))
        else:
            self.viewers[owner] = (symbols, expiry)
        if self.task is None or self.task.done():
            self.task = self.loop.create_task(self._run())

    def _wanted(self):
        now = self.loop.time()
        self.expirations = {s: expiry for s, expiry in self.expirations.items() if expiry > now}
        self.viewers = {key: lease for key, lease in self.viewers.items() if lease[1] > now}
        return set(self.expirations).union(*(symbols for symbols, _ in self.viewers.values()))

    async def _connected(self, client, subscribed):
        await asyncio.wait_for(client.subscribe(sorted(subscribed)), 10)
        if self.on_connection:
            self.on_connection(True)
        listener = asyncio.create_task(self.listen(client, self.on_tick))
        try:
            while True:
                done, _ = await asyncio.wait({listener}, timeout=1)
                if done:
                    listener.result()
                    raise ConnectionError('Yahoo watchlist listener ended')
                wanted = self._wanted()
                if not wanted:
                    return
                if added := wanted - subscribed:
                    await asyncio.wait_for(client.subscribe(sorted(added)), 5)
                if removed := subscribed - wanted:
                    await asyncio.wait_for(client.unsubscribe(sorted(removed)), 5)
                subscribed = wanted
        finally:
            listener.cancel()
            await asyncio.gather(listener, return_exceptions=True)

    async def _run(self):
        backoff = 1
        while wanted := self._wanted():
            client = self.client_factory(verbose=False)
            started = self.loop.time()
            try:
                await self._connected(client, wanted)
            except Exception as exc:
                logging.getLogger(__name__).info('Watchlist stream reconnecting (%s)', type(exc).__name__)
            finally:
                if self.on_connection:
                    self.on_connection(False)
                with suppress(Exception):
                    await asyncio.wait_for(client.close(), 3)
            if self._wanted():
                if self.loop.time() - started > 30:
                    backoff = 1
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 15)

    async def stop(self):
        self.closed = True
        self.expirations.clear()
        self.viewers.clear()
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
