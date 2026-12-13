"""Bounded HTTP and evidence helpers for the read-only research providers."""

from datetime import datetime, UTC
import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from backend.watchlist_symbols import INDEX_SYMBOLS, valid_chart_symbol


class ResearchUnavailable(Exception):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_json(url, headers, *, max_bytes=2_000_000):
    request = Request(url, headers={'Accept': 'application/json', **headers})
    try:
        with build_opener(NoRedirects).open(request, timeout=7) as response:
            body = response.read(max_bytes + 1)
    except HTTPError as error:
        error.close()
        code = {401: 'access_denied', 403: 'access_denied', 404: 'not_found', 429: 'rate_limited'}.get(error.code)
        raise ResearchUnavailable(code or 'provider_http_error') from None
    except (TimeoutError, URLError, OSError):
        raise ResearchUnavailable('provider_unreachable') from None
    if len(body) > max_bytes:
        raise ResearchUnavailable('response_too_large')
    try:
        data = json.loads(body)
    except (ValueError, UnicodeError):
        raise ResearchUnavailable('invalid_response') from None
    if not isinstance(data, dict):
        raise ResearchUnavailable('invalid_response')
    return data


def stock_symbol(value):
    symbol = value.strip().upper()
    if symbol in INDEX_SYMBOLS or not valid_chart_symbol(symbol):
        raise ResearchUnavailable('unsupported_symbol')
    return symbol


def timestamp(value):
    if isinstance(value, str):
        try:
            stamp = datetime.fromisoformat(value)
        except ValueError:
            return None
        if stamp.tzinfo is not None:
            return stamp.astimezone(UTC)
    return None


def https_link(value):
    if isinstance(value, str) and len(value) <= 2048 and not any(char.isspace() for char in value):
        try:
            parts = urlsplit(value)
        except ValueError:
            return None
        if parts.scheme == 'https' and parts.hostname and parts.username is None and parts.password is None:
            return value
    return None


def short_text(value, limit):
    return ' '.join(value.split())[:limit] if isinstance(value, str) else ''
