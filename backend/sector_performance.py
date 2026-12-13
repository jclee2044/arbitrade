"""Resolve sector benchmarks and present same-session price comparisons."""
import re

from backend.watchlist_symbols import INDEX_SYMBOLS, valid_chart_symbol

SECTOR_ETFS = {
    'basic-materials': ('Materials', 'XLB'),
    'communication-services': ('Communication Services', 'XLC'),
    'consumer-cyclical': ('Consumer Discretionary', 'XLY'),
    'consumer-defensive': ('Consumer Staples', 'XLP'),
    'energy': ('Energy', 'XLE'),
    'financial-services': ('Financials', 'XLF'),
    'healthcare': ('Health Care', 'XLV'),
    'industrials': ('Industrials', 'XLI'),
    'real-estate': ('Real Estate', 'XLRE'),
    'technology': ('Technology', 'XLK'),
    'utilities': ('Utilities', 'XLU'),
}

SELECTED = r'(?:this|the selected|my) (?:stock|ticker|chart)|this(?: one)?|it'
SECTOR_SYMBOLS = frozenset(etf for _, etf in SECTOR_ETFS.values())
COMPARISON = re.compile(
    r'(?:(?:how (?:is|has|did|does)|what is|compare) )?'
    rf'(?P<subject>{SELECTED}|[a-z][a-z0-9.-]{{0,15}})(?:[’\']s)?'
    r'(?: performance| relative strength| perform(?:ed|ing)?| (?:do|done|doing|fare|fared|faring))?'
    r' (?:against|vs\.?|versus|relative to|compared (?:with|to)|to|with)'
    r' (?:(?:its|the) )?sector(?: etf| benchmark)?(?: performance)?'
    r'(?: and (?:show|include|check) (?:its )?relative strength)?[.?!]*',
    re.IGNORECASE,
)


def comparison_ticker(question, selected):
    match = COMPARISON.fullmatch(' '.join(question.split()))
    if match is None:
        return None
    subject = match['subject'].lower()
    ticker = selected if re.fullmatch(SELECTED, subject) else subject.upper()
    return ticker if ticker and valid_chart_symbol(ticker) else None


def sector_benchmark(ticker):
    if ticker in INDEX_SYMBOLS or ticker in SECTOR_SYMBOLS:
        return None
    # EDGAR identifies LAES as SIC 3674, Semiconductors & Related Devices.
    if ticker == 'LAES':
        return dict(sector='Technology', industry='Semiconductors', benchmark='XLK', classification_source='SEC EDGAR')

    import yfinance as yf
    from curl_cffi.requests.exceptions import RequestException
    from yfinance.exceptions import YFException

    try:
        profile = yf.Ticker(ticker).get_info()
    except (YFException, RequestException, OSError, ValueError, TypeError):
        return None
    if not isinstance(profile, dict) or profile.get('symbol') != ticker or profile.get('quoteType') != 'EQUITY':
        return None
    key = profile.get('sectorKey')
    mapping = SECTOR_ETFS.get(key) if isinstance(key, str) else None
    if mapping:
        sector, benchmark = mapping
        industry = profile.get('industry')
        return dict(sector=sector, industry=industry if isinstance(industry, str) else None, benchmark=benchmark,
                    classification_source='Yahoo Finance company profile')
    return None


def price_window(stock, etf, sessions):
    if min(len(stock), len(etf)) <= sessions:
        return None
    start, end = stock[-1-sessions], stock[-1]
    etf_start, etf_end = etf[-1-sessions], etf[-1]
    if (start['date'], end['date']) != (etf_start['date'], etf_end['date']):
        return None
    stock_pct = 100 * (end['close'] / start['close'] - 1)
    etf_pct = 100 * (etf_end['close'] / etf_start['close'] - 1)
    return dict(sessions=sessions, from_session=start['date'], through=end['date'],
                stock_close=end['close'], benchmark_close=etf_end['close'], stock_change_pct=stock_pct,
                benchmark_change_pct=etf_pct, difference_pp=stock_pct-etf_pct)


def comparison_answer(result):
    ticker = result['ticker']
    if not result.get('benchmark'):
        return f'I couldn’t verify a sector ETF for **{ticker}**.'
    benchmark = result['benchmark']
    sector = result['sector']
    industry = result.get('industry')
    label = f'{sector} · {industry}' if industry and industry != sector else sector
    lead = f'**{ticker}** ({label}) vs. **{benchmark}**, its sector benchmark.'
    lines = [lead, '']
    for row in result['windows']:
        period = 'Latest session' if row['sessions'] == 1 else f'{row["sessions"]} sessions'
        difference = row['difference_pp']
        direction = (f'{ticker} matched {benchmark} to two decimal places' if abs(difference) < .005 else
                     f'{ticker} {"outperformed" if difference > 0 else "trailed"} by {abs(difference):.2f} percentage points')
        lines.append(f'- **{period} ({row["from_session"]} to {row["through"]})** · '
                     f'{ticker} {row["stock_change_pct"]:+.2f}% and {benchmark} {row["benchmark_change_pct"]:+.2f}%. '
                     f'{direction}.')
    if not result['windows']:
        lines.append(f'- **Daily performance** · Shared closing prices through {result["through"]} are unavailable.')
    elif len(result['windows']) == 1:
        lines.append('- **20 sessions** · The series lack enough consecutive shared closes.')
    strength = result['relative_strength']
    if strength:
        lines.append(f'- **13-week relative strength ({strength["from_session"]} to {strength["through"]})** · '
                     f'The {ticker}/{benchmark} price ratio changed {strength["change_pct"]:+.2f}%.')
    else:
        lines.append('- **13-week relative strength** · The series lack enough completed weeks with shared closes.')
    return '\n'.join(lines)
