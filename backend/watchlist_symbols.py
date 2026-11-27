"""Provider identities shared by the chart and its watchlist."""
import json
from pathlib import Path
import re

ROSTER = json.loads((Path(__file__).resolve().parents[1] / 'frontend/src/watchlist-roster.json').read_text())
INDEX_SYMBOLS = frozenset(item['symbol'] for item in ROSTER['market'])
SECTOR_SYMBOLS = frozenset(item['symbol'] for item in ROSTER['sectors'])


def valid_chart_symbol(symbol):
    return symbol in INDEX_SYMBOLS or re.fullmatch(r'[A-Z][A-Z0-9.-]{0,15}', symbol) is not None
