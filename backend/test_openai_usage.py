import asyncio
from io import BytesIO
import json
import os
import unittest
from unittest.mock import patch

import httpx2

from backend.decision_provider import MODEL, OpenAIDecisions
from backend.openai_usage import operation, sync_client
from scripts.openai_usage import events, summarize


class OpenAIUsageTests(unittest.IsolatedAsyncioTestCase):
    async def test_parallel_usage_keeps_one_trace_and_excludes_request_and_result_content(self):
        private = 'private test text'

        def provider(request):
            assert private in request.content.decode()
            return httpx2.Response(200, headers={'x-request-id': 'req_offline'}, json={
                'id': 'resp_offline', 'model': 'gpt-offline', 'status': 'incomplete', 'service_tier': 'priority',
                'usage': {'input_tokens': 81, 'output_tokens': 0, 'input_tokens_details': {'cached_tokens': 17}},
                'tool_usage': {'web_search': {'num_requests': 1}},
                'output': [{'type': 'web_search_call', 'action': {'query': private}},
                           {'type': 'web_search_call', 'action': {'query': private}},
                           {'type': 'message', 'content': private}],
            })

        def search():
            with sync_client('watchlist_news', 'group_research', api_key='offline-placeholder',
                             transport=httpx2.MockTransport(provider)) as client:
                return client.responses.create(model='gpt-offline', input=private, tools=[{'type': 'web_search'}])

        with self.assertLogs('uvicorn.error', 'INFO') as capture:
            with operation('watchlist_refresh'):
                replies = await asyncio.gather(asyncio.to_thread(search), asyncio.to_thread(search))
        self.assertEqual([reply.status for reply in replies], ['incomplete'] * 2)
        rows = list(events(record.getMessage() for record in capture.records))
        self.assertEqual(len(rows), 2)
        self.assertEqual(len({row['trace_id'] for row in rows}), 1)
        for row in rows:
            self.assertTrue(row['web_search_requested'])
            self.assertEqual(row['web_search_calls'], 2)
            self.assertEqual(row['billable_web_searches'], 1)
            self.assertEqual(row['cached_input_tokens'], 17)
            self.assertEqual(row['output_tokens'], 0)
            self.assertEqual(row['service_tier'], 'priority')
            self.assertEqual(row['provider_request_id'], 'req_offline')
            self.assertNotIn(private, str(row))
            self.assertNotIn('offline-placeholder', str(row))
        totals = dict(summarize(rows))['watchlist_refresh', 'watchlist_news', 'group_research', 'gpt-offline']
        self.assertEqual((totals['input_tokens'], totals['web_search_calls'], totals['outcome:incomplete']),
                         (162, 4, 2))

    async def test_decisions_usage_joins_the_market_analysis_trace(self):
        body = {'id': 'decision_offline', 'model': MODEL, 'usage': {'input_tokens': 20, 'output_tokens': 2},
                'answers': [{'choice': 'private outcome'}]}
        response = BytesIO(json.dumps(body).encode())
        response.status = 200
        response.headers = {'x-request-id': 'req_decision_fixture'}
        with (patch.dict(os.environ, OPENAI_API_KEY='offline-placeholder', ARBITRADE_DECISION_MODEL=MODEL),
              patch('backend.decision_provider.urlopen', return_value=response),
              self.assertLogs('uvicorn.error', 'INFO') as capture,
              operation('market_analysis_manual')):
            returned = await asyncio.to_thread(OpenAIDecisions().post, {'model': MODEL})
        self.assertEqual(returned, body)
        row, = events(record.getMessage() for record in capture.records)
        self.assertEqual((row['endpoint'], row['trigger'], row['stage'], row['input_tokens']),
                         ('decisions', 'market_analysis_manual', 'chart_decision', 20))
        self.assertNotIn('private outcome', str(row))

    def test_http_timeout_leaves_usage_unknown(self):
        def timeout(request):
            raise httpx2.ReadTimeout('private reason', request=request)

        from openai import APITimeoutError

        with self.assertLogs('uvicorn.error', 'INFO') as capture:
            with sync_client('skills', 'generate_description', api_key='offline-placeholder', max_retries=0,
                             transport=httpx2.MockTransport(timeout)) as client:
                with self.assertRaises(APITimeoutError):
                    client.responses.create(model='gpt-offline', input='private request')
        row, = events(record.getMessage() for record in capture.records)
        self.assertEqual(row['outcome'], 'timeout')
        self.assertNotIn('input_tokens', row)
        self.assertNotIn('private', str(row))
