"""Provider identities shared by the chart and its watchlist."""
from functools import lru_cache
import json
from pathlib import Path
import re

from backend.listing_names import listing_names

ROSTER = json.loads((Path(__file__).resolve().parents[1] / 'frontend/src/watchlist-roster.json').read_text())
TECH_AI = frozenset(stock['symbol'] for group in ROSTER['sectors'] if group['label'] == 'Tech/AI' for stock in group['stocks'])
INDEX_SYMBOLS = frozenset(item['symbol'] for item in ROSTER['market'])
SECTOR_SYMBOLS = frozenset(item['symbol'] for item in ROSTER['sectors'])
ROSTER_NAMES = {
    item['symbol']: item['name']
    for item in (
        *ROSTER['market'], *ROSTER['benchmarks'], *ROSTER['chartOnly'],
        *ROSTER['sectors'],
        *(stock for group in ROSTER['sectors'] for stock in group['stocks']),
    )
}


def valid_chart_symbol(symbol):
    return symbol in INDEX_SYMBOLS or re.fullmatch(r'[A-Z][A-Z0-9.-]{0,15}', symbol) is not None


def lookup_instrument_name(symbol):
    if symbol in ROSTER_NAMES:
        return ROSTER_NAMES[symbol]
    return listing_names.get(symbol) or _lookup_yahoo_name(symbol)


@lru_cache(maxsize=256)
def _lookup_yahoo_name(symbol):
    import yfinance as yf

    quotes = yf.Search(symbol, news_count=0, lists_count=0, recommended=0, include_cb=False, timeout=5).quotes
    for quote in quotes:
        if quote.get('symbol') == symbol:
            for field in ('longname', 'shortname'):
                name = quote.get(field)
                if isinstance(name, str) and name.strip() and name.strip().upper() != symbol:
                    return name.strip()
    return None
