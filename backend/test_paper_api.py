"""Exercise the paper HTTP contracts against a disposable ledger."""

from datetime import UTC, datetime
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from backend.main import app
from backend.observations import ObservationStore
from backend.paper import PaperBroker


class PaperApiTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        market = Path(folder.name) / 'market.sqlite3'
        with ObservationStore(market):
            pass
        self.now = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.broker = PaperBroker(Path(folder.name) / 'paper.sqlite3', market, clock=lambda: self.now)
        self.broker.create_account()
        self.tracker = AsyncMock()
        self.replays = {}
        state = SimpleNamespace(paper=self.broker, paper_replays=self.replays,
                                subscriptions=SimpleNamespace(track_paper=self.tracker))
        self.enterContext(patch.object(app, 'state', state))

    async def post(self, path, payload):
        messages = []

        async def receive():
            return dict(type='http.request', body=json.dumps(payload).encode(), more_body=False)

        async def send(message):
            messages.append(message)

        await app(dict(type='http', method='POST', path=path, scheme='http', query_string=b'',
                       headers=[(b'content-type', b'application/json')]), receive, send)
        return messages[0]['status'], json.loads(messages[1]['body'])

    async def test_order_conflict_cancel_and_subscription_release(self):
        payload = dict(action='buy', symbol='IBM', quantity=2, request_id='breakout',
                       order_type='stop_limit', stop_price='100', limit_price='101')
        status, result = await self.post('/api/paper/v2/actions', payload)
        self.assertEqual(status, 200)
        order = result['result']
        self.assertEqual((order['status'], order['order_type']), ('pending', 'stop_limit'))
        self.assertEqual(result['state']['orders'], [order])
        self.tracker.assert_awaited_with({'IBM'})
        conflict, _ = await self.post('/api/paper/actions', dict(payload, limit_price='102'))
        self.assertEqual(conflict, 409)
        path = f"/api/paper/orders/{order['id']}/cancel"
        status, result = await self.post(path, dict(request_id='cancel'))
        self.assertEqual((status, result['result']['status']), (200, 'cancelled'))
        self.tracker.assert_awaited_with(set())
        self.assertEqual((status, result), await self.post(path, dict(request_id='cancel')))
        for field in ('origin', 'automation_attempt_id', 'submitted_at', 'after_receipt_id'):
            status, _ = await self.post('/api/paper/actions', dict(payload, **{field: 'caller'}))
            self.assertEqual(status, 422, field)

    async def test_replay_mutation_bounds_and_exact_retry_after_close(self):
        account = self.broker.create_account('replay', now=self.now)
        self.replays[account] = SimpleNamespace(symbol='MSFT', current={'receipt_id': 11}, evaluation=self.now)
        payload = dict(action='buy', account_id=account, request_id='replay-entry', symbol='MSFT', quantity=1)
        status, _ = await self.post('/api/paper/actions', dict(payload, symbol='IBM'))
        self.assertEqual(status, 422)
        status, result = await self.post('/api/paper/actions', payload)
        self.assertEqual(status, 200)
        order = result['result']
        self.assertEqual((order['order_type'], order['after_receipt_id'], order['submitted_at']),
                         ('market', 11, self.now.isoformat()))
        path = f"/api/paper/orders/{order['id']}/cancel"
        wrong_account, _ = await self.post(path, {'request_id': 'another-account'})
        self.assertEqual(wrong_account, 422)
        cancel = dict(request_id='cancel-it', account_id=account)
        status, result = await self.post(path, cancel)
        self.assertEqual((status, result['result']['status']), (200, 'cancelled'))
        del self.replays[account]
        self.assertEqual((status, result), await self.post(path, cancel))
        closed_session, _ = await self.post('/api/paper/actions', dict(payload, request_id='new-intent'))
        self.assertEqual(closed_session, 422)
        self.tracker.assert_not_awaited()
