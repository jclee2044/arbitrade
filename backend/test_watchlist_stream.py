"""Watchlist viewers share a reconnecting socket and release it on expiry."""
import asyncio
import unittest

from backend.watchlist_stream import WatchlistStream


class FakeClient:
    def __init__(self):
        self.subscriptions = []
        self.removals = []
        self.messages = asyncio.Queue()
        self.closed = asyncio.Event()

    async def subscribe(self, symbols):
        self.subscriptions.append(set(symbols))

    async def unsubscribe(self, symbols):
        self.removals.append(set(symbols))

    async def close(self):
        self.closed.set()


async def receive(client, on_tick):
    while True:
        message = await client.messages.get()
        if message is None:
            raise ConnectionError('fixture dropped connection')
        on_tick(message)


class WatchlistStreamTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clients = []
        self.messages = []
        def create(*, verbose):
            client = FakeClient()
            self.clients.append(client)
            return client
        self.stream = WatchlistStream(self.messages.append, client_factory=create, listen=receive)
        self.addAsyncCleanup(self.stream.stop)

    async def until(self, test):
        async with asyncio.timeout(4):
            while not test():
                await asyncio.sleep(0.01)

    async def test_shared_leases_receive_and_expire(self):
        self.stream.request({'AAPL', 'AMD'}, 15)
        await self.until(lambda: self.clients and self.clients[0].subscriptions)
        client = self.clients[0]
        self.assertEqual(client.subscriptions, [{'AAPL', 'AMD'}])
        self.stream.request({'AAPL', 'NVDA'}, 15)
        await self.until(lambda: len(client.subscriptions) == 2)
        self.assertEqual(client.subscriptions[-1], {'NVDA'})
        await client.messages.put({'id': 'NVDA', 'price': 100})
        await self.until(lambda: self.messages)
        self.stream.request({'AMD'}, 0)
        await self.until(lambda: client.removals)
        self.assertEqual(client.removals, [{'AMD'}])
        self.stream.request({'AAPL', 'NVDA'}, 0)
        await asyncio.wait_for(client.closed.wait(), 3)
        self.assertEqual(self.clients, [client])

    async def test_reconnect_resubscribes_and_shutdown_closes_listener(self):
        self.stream.request({'AAPL'}, 15)
        await self.until(lambda: self.clients and self.clients[0].subscriptions)
        await self.clients[0].messages.put(None)
        await self.until(lambda: len(self.clients) == 2 and self.clients[1].subscriptions)
        self.assertTrue(self.clients[0].closed.is_set())
        self.assertEqual(self.clients[1].subscriptions, [{'AAPL'}])
        await self.stream.stop()
        self.assertTrue(self.clients[1].closed.is_set())
        self.assertTrue(self.stream.task.done())
