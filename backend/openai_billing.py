"""Recognize OpenAI billing failures without exposing provider error text."""
from http.client import HTTPException
import json

API_LIMIT_REACHED = 'openai_api_limit_reached'
BILLING_CODES = frozenset({'insufficient_quota', 'credit_balance_exhausted', 'billing_hard_limit_reached'})


def is_billing_error(error):
    if isinstance(error, dict):
        codes = (error.get('code'), error.get('type'))
    else:
        codes = (getattr(error, 'code', None), getattr(error, 'type', None))
    return any(isinstance(code, str) and code in BILLING_CODES for code in codes)


def is_http_billing_error(error):
    try:
        with error:
            if error.code not in (400, 402, 403, 429) or error.fp is None:
                return False
            body = json.loads(error.read(8192))
    except (HTTPException, OSError, ValueError):
        return False
    return isinstance(body, dict) and is_billing_error(body.get('error'))
