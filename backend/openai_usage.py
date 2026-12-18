"""Write allowlisted OpenAI attempt metadata to the private API service journal."""

import asyncio
from contextlib import contextmanager
from contextvars import ContextVar
import json
import logging
import re
from time import monotonic
from uuid import uuid4

from backend.openai_billing import is_billing_error

LOGGER = logging.getLogger('uvicorn.error')
PREFIX = 'OpenAI usage '
_operation = ContextVar('openai_usage_operation', default=None)
_MODEL = re.compile(r'(?:gpt-|chatgpt-|o[1-9]|codex-)[A-Za-z0-9._-]{1,72}')
_REQUEST_ID = re.compile(r'req_[A-Za-z0-9_-]{1,100}')
_RESPONSE_ID = re.compile(r'(?:resp_|chatcmpl-|decision_|sess_|lsess_)[A-Za-z0-9_-]{1,100}')
_RESULT_STATES = {'completed', 'failed', 'incomplete', 'cancelled', 'queued', 'in_progress'}
_TIERS = {'default', 'auto', 'flex', 'priority', 'scale', 'standard'}


@contextmanager
def operation(trigger):
    """Tie child requests and retries to the action that caused them."""
    if _operation.get() is not None:
        yield
        return
    token = _operation.set((trigger, uuid4().hex))
    try:
        yield
    finally:
        _operation.reset(token)


def _matched(pattern, value):
    return value if isinstance(value, str) and pattern.fullmatch(value) else None


def _mapping(value):
    return value if isinstance(value, dict) else {}


def _count(value):
    return value if type(value) is int and value >= 0 else None


def _tokens(payload):
    usage = _mapping(payload.get('usage'))
    inputs = _mapping(usage.get('input_tokens_details', usage.get('prompt_tokens_details')))
    outputs = _mapping(usage.get('output_tokens_details', usage.get('completion_tokens_details')))
    counts = dict(input_tokens=usage.get('input_tokens', usage.get('prompt_tokens')),
                  output_tokens=usage.get('output_tokens', usage.get('completion_tokens')),
                  cached_input_tokens=inputs.get('cached_tokens'), reasoning_tokens=outputs.get('reasoning_tokens'))
    return {key: n for key, value in counts.items() if (n := _count(value)) is not None}


class Attempt:
    def __init__(self, feature, stage, endpoint, *, model=None, retry=0, web_search_requested=None):
        trigger, trace_id = _operation.get() or ('direct', uuid4().hex)
        self.started = monotonic()
        self.fields = dict(version=1, feature=feature, stage=stage, endpoint=endpoint,
                           trigger=trigger, trace_id=trace_id, requested_model=_matched(_MODEL, model),
                           retry=retry, web_search_requested=web_search_requested)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, error, traceback):
        if 'outcome' not in self.fields:
            self.fields['outcome'] = ('cancelled' if isinstance(error, asyncio.CancelledError) else
                                      'timeout' if isinstance(error, TimeoutError) or
                                      getattr(error, 'status', None) == 'timeout' or
                                      (exc_type and exc_type.__name__.endswith('Timeout')) else 'no_response')
        self.fields['duration_ms'] = round(1000 * (monotonic() - self.started))
        LOGGER.info('%s%s', PREFIX, json.dumps({k: v for k, v in self.fields.items() if v is not None},
                                             separators=(',', ':')))

    def http(self, status, headers, payload=None, *, billing_error=False, streaming=False):
        """Use only known metadata, even when provider payloads contain arbitrary text."""
        payload = _mapping(payload)
        headers = headers or {}
        state = payload.get('status')
        state = state if isinstance(state, str) and state in _RESULT_STATES else None
        if billing_error or is_billing_error(_mapping(payload.get('error'))):
            outcome = 'quota_rejected'
        elif status == 429:
            outcome = 'rate_limited'
        elif not 200 <= status < 300:
            outcome = 'http_error'
        else:
            outcome = 'streaming' if streaming else state or 'accepted'
        session = _mapping(payload.get('session')) if self.fields['endpoint'] == 'live_sessions' else {}
        tier = payload.get('service_tier')
        self.fields.update(http_status=status, outcome=outcome, model=_matched(_MODEL, payload.get('model')),
                           service_tier=tier if isinstance(tier, str) and tier in _TIERS else None,
                           provider_request_id=_matched(_REQUEST_ID, headers.get('x-request-id')),
                           provider_response_id=_matched(_RESPONSE_ID, payload.get('id') or session.get('id')),
                           **_tokens(payload))
        tool_usage = _mapping(payload.get('tool_usage'))
        billable = _count(_mapping(tool_usage.get('web_search')).get('num_requests'))
        if billable is not None:
            self.fields['billable_web_searches'] = billable
        output = payload.get('output')
        if self.fields['endpoint'] == 'responses' and isinstance(output, list):
            self.fields['web_search_calls'] = sum(
                isinstance(item, dict) and item.get('type') == 'web_search_call' for item in output)


def _sdk_attempt(request, feature, stage):
    path = request.url.path
    if request.method != 'POST':
        return None
    if path.endswith('/responses'):
        endpoint = 'responses'
    elif path.endswith('/chat/completions'):
        endpoint = 'chat_completions'
    else:
        return None
    try:
        payload = _mapping(json.loads(request.content))
    except (ValueError, RuntimeError):
        payload = {}
    tools = payload.get('tools', [])
    search = any(isinstance(tool, dict) and tool.get('type') in ('web_search', 'web_search_preview')
                 for tool in tools) if payload and isinstance(tools, list) else None
    retry = request.headers.get('x-stainless-retry-count', '0')
    return Attempt(feature, stage, endpoint, model=payload.get('model'),
                   retry=int(retry) if re.fullmatch(r'[0-9]{1,4}', retry) else None, web_search_requested=search)


def _sdk_result(attempt, response, streaming):
    try:
        payload = None if streaming else response.json()
    except (ValueError, RuntimeError):
        payload = None
    attempt.http(response.status_code, response.headers, payload, streaming=streaming)


def sync_client(feature, stage, *, transport=None, **options):
    from openai import DefaultHttpxClient, OpenAI

    class ObservedClient(DefaultHttpxClient):
        def send(self, request, **kwargs):
            attempt = _sdk_attempt(request, feature, stage)
            if attempt is None:
                return super().send(request, **kwargs)
            with attempt:
                response = super().send(request, **kwargs)
                _sdk_result(attempt, response, kwargs.get('stream', False))
                return response

    return OpenAI(http_client=ObservedClient(transport=transport), **options)


def async_client(feature, stage, *, transport=None, **options):
    from openai import AsyncOpenAI, DefaultAsyncHttpxClient

    class ObservedClient(DefaultAsyncHttpxClient):
        async def send(self, request, **kwargs):
            attempt = _sdk_attempt(request, feature, stage)
            if attempt is None:
                return await super().send(request, **kwargs)
            with attempt:
                response = await super().send(request, **kwargs)
                _sdk_result(attempt, response, kwargs.get('stream', False))
                return response

    return AsyncOpenAI(http_client=ObservedClient(transport=transport), **options)
