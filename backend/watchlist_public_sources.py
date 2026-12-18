"""Collect source-attributed reporting and filing evidence without a metered search."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from email.utils import parsedate_to_datetime
import re
from urllib.parse import quote, urlencode, urlsplit
from xml.etree import ElementTree

from backend.company_news import in_window, words
from backend.official_ai_news import download, plain
from backend.stock_filings import stock_filings
from backend.stock_research_data import ResearchUnavailable, https_link
from backend.watchlist_filing_text import filing_fact, filing_reader
from backend.watchlist_digest import digest_reports
from backend.watchlist_symbols import ROSTER_NAMES

PUBLISHERS = (
    ('Axios', 'axios.com', 'https://api.axios.com/feed/'),
    ('CNBC', 'cnbc.com', 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910'),
    ('Ars Technica', 'arstechnica.com', 'https://arstechnica.com/feed/'),
    ('TechCrunch', 'techcrunch.com', 'https://techcrunch.com/feed/'),
)
ALIASES = {'AAPL': 'Apple', 'AMD': 'AMD', 'CBRS': 'Cerebras', 'GOOG': 'Google', 'GOOGL': 'Google',
           'LAES': 'SEALSQ', 'META': 'Meta', 'MU': 'Micron', 'NTDOY': 'Nintendo', 'SMCI': 'Supermicro',
           'TTWO': 'Take-Two', 'UBER': 'Uber'}
PROXIES = {'PRE 14A', 'DEF 14A', 'PRE 14A/A', 'DEF 14A/A'}
CAPITAL_PHRASE = 'increase the number of authorized shares of common stock from'


def reporting(group, now, read=download):
    names = {symbol: {words(name) for name in (ROSTER_NAMES.get(symbol, ''), ALIASES.get(symbol, '')) if name}
             for symbol in group}

    def articles(feed):
        outlet, domain, url = feed
        try:
            body = read(url)
            if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', body, re.I):
                return None
            channel = ElementTree.fromstring(body).find('channel')
            if channel is None:
                return None
        except (ResearchUnavailable, ElementTree.ParseError):
            return None
        results = []
        for item in channel.findall('item')[:100]:
            try:
                stamp = parsedate_to_datetime(item.findtext('pubDate', '')).isoformat()
            except (ValueError, TypeError, OverflowError):
                continue
            link = https_link(item.findtext('link', ''))
            if not link or urlsplit(link).hostname.removeprefix('www.') != domain or not in_window(stamp, now - timedelta(hours=72), now):
                continue
            title, detail = plain(item.findtext('title'), 260), plain(item.findtext('description'), 900)
            content = f' {words(title + " " + detail)} '
            matched = [symbol for symbol, aliases in names.items() if any(f' {name} ' in content for name in aliases)
                       or re.search(r'\$' + re.escape(symbol) + r'\b', title + ' ' + detail)]
            if title and matched:
                # A publication date alone cannot date the underlying event.
                results.append(dict(title=title, description=detail, publisher=outlet, url=link,
                                    published_at=stamp, tickers=matched, trust='reporting'))
        return results

    with ThreadPoolExecutor(max_workers=len(PUBLISHERS) + 1) as pool:
        digest = pool.submit(digest_reports, names, now, read)
        pages = list(pool.map(articles, PUBLISHERS))
        reports = digest.result()
    if not reports and all(page is None for page in pages):
        return None
    rows = [row for page in pages if page for row in page]
    rows.extend(reports)
    # A ticker is attributed to a matching article, never merely to a feed request.
    return rows, {symbol for row in rows for symbol in row['tickers']}


def filing_evidence(group, now, filings, request=None, read=download):
    """Use original documents. Bind SEC full-text matches to the exact accession and main document."""
    request = request or stock_filings.request
    filings = [f for f in filings if set(f['tickers']).issubset(group) and re.fullmatch(
        r'https://www\.sec\.gov/Archives/edgar/data/\d+/\d{18}/[\w.-]+\.html?', f['url'])]
    results = []
    proxies = [f for f in filings if f.get('filing_form') in PROXIES]
    if proxies:
        query = urlencode(dict(q='"' + CAPITAL_PHRASE + '"',
                               ciks=','.join(sorted({urlsplit(f['url']).path.split('/')[4].zfill(10) for f in proxies})),
                               forms=','.join(sorted({f['filing_form'] for f in proxies})),
                               startdt=(now - timedelta(hours=72)).date().isoformat(), enddt=now.date().isoformat()),
                          quote_via=quote)
        try:
            hits = request('https://efts.sec.gov/LATEST/search-index?' + query)['hits']['hits']
        except (ResearchUnavailable, TypeError, KeyError):
            hits = []
        for f in proxies:
            accession, document = urlsplit(f['url']).path.split('/')[-2:]
            ident = f'{accession[:10]}-{accession[10:12]}-{accession[12:]}:{document}'
            if any(hit.get('_id') == ident and hit.get('_source', {}).get('form') == f['filing_form'] for hit in hits):
                results.append(dict(f, title=f"{f['tickers'][0]} proxy statement discusses increasing authorized common shares",
                                    description='The filed proxy text discusses increasing the number of authorized common shares.',
                                    event_kind='capital', published_at=f['confirmed_event_at'], trust='primary', publisher='SEC EDGAR'))
    documents = filing_reader(read)
    for f in filings:
        if f in proxies:
            continue
        for url, body in documents(f):
            row = dict(f, url=url, published_at=f['confirmed_event_at'], trust='primary', publisher='SEC EDGAR')
            if fact := filing_fact(f, body):
                title, description, kind = fact
                results.append(dict(row, title=title, description=description, event_kind=kind, document_headline=True))
                continue
            clauses = [sentence.strip() for sentence in re.split(r'(?<=[.!?])\s+(?=[A-Z])', body)
                       if 35 <= len(sentence) <= 400 and re.search(
                           r'\b(?:revenue (?:was|of|increased|decreased)|(?:entered into|signed) (?:a|an|the) .{0,50} agreement)\b',
                           sentence, re.I) and re.search(r'\$[\d,.]+', sentence)]
            if clauses:
                results.append(dict(row, description=clauses[0], event_kind='filing_update'))
    return results, {t for row in results for t in row['tickers']}
