"""Direct investor-relations checks for watchlist issuers with public feeds."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import re
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, build_opener
from xml.etree import ElementTree

from backend.company_news import in_window
from backend.official_ai_news import Publication, download, parse_rss, plain
from backend.stock_research_data import NoRedirects, ResearchUnavailable, https_link, timestamp

PAGES = {'LAES': ('SEALSQ Investor Relations', 'https://www.sealsq.com/investors/news-releases'),
         'NTDOY': ('Nintendo Investor Relations', 'https://www.nintendo.co.jp/corporate/common/data/news_en.xml'),
         'TTWO': ('Take-Two Investor Relations', 'https://ir.take2games.com/rss/news-releases.xml')}
ROUTINE = re.compile(r'\b(?:earnings release schedule|to report financial results|to announce .*results|'
                     r'to participate|will present|conference reminder)\b', re.I)
DEAL = re.compile(r'\b(?:signs?|entered into|completes?)\b.{0,110}\b(?:agreement|acquisition|financing)\w*\b', re.I)
WIRE_URL = re.compile(r'https://www\.prnewswire\.com/news-releases/[\w-]+\.html')
AMOUNT = r'(\$[\d,.]+\s+(?:billion|million))'


def wire_earnings(symbol, name, consulted, now, read=download):
    """Use only an attributed, dated issuer earnings release, including its wire copy."""
    issuer = re.sub(r'\W+', ' ', name.casefold()).strip()
    company = issuer.split()[0]
    urls = [url for url in sorted(consulted) if WIRE_URL.fullmatch(url) and company in url.casefold()]
    if not urls:
        mirrors = [url for url in sorted(consulted) if urlsplit(url).hostname == 'finance.yahoo.com'
                   and '/articles/' in urlsplit(url).path and company in url.casefold()]
        for url in mirrors[:2]:
            try:
                request = Request(url, headers={'User-Agent': 'Arbitrade/1.0', 'Accept-Encoding': 'identity'})
                with build_opener(NoRedirects).open(request, timeout=5) as response:
                    page = response.read(2_600_000).decode('utf-8', errors='replace')
                urls.extend(link for link in WIRE_URL.findall(page) if company in link.casefold())
            except OSError:
                continue
            if urls:
                break
    if not urls:
        slug = re.sub(r'[^a-z0-9.-]', '', '-'.join(name.casefold().split()))
        page_url = 'https://www.prnewswire.com/news/' + slug + '/'
        try:
            page = read(page_url)
            paths = re.findall(r'href="(/news-releases/[^"?#]+\.html)"', page)
            urls = [urljoin(page_url, path) for path in dict.fromkeys(paths)
                    if 'financial-results' in path and 'to-announce' not in path and 'to-report' not in path]
        except ResearchUnavailable:
            pass
    for url in dict.fromkeys(urls[:6]):
        try:
            body = read(url)
        except ResearchUnavailable:
            continue
        byline = re.search(r'<p[^>]*>\s*SOURCE\s+([^<]+)</p>', body, re.I)
        published = re.search(r'"datePublished"\s*:\s*"([^"]+)"', body)
        if not byline or not published:
            continue
        if not re.sub(r'\W+', ' ', byline[1].casefold()).strip().startswith(issuer):
            continue
        stamp = timestamp(published[1])
        if not stamp or not in_window(stamp.isoformat(), now - timedelta(hours=72), now):
            continue
        body_text = plain(body, 300_000)
        if not re.search(r'\b(?:nasdaq|nyse)\s*:\s*' + re.escape(symbol) + r'\b', body_text, re.I):
            continue
        revenue = re.search(r'\bRevenue of ' + AMOUNT + r' for the \w+ quarter,?\s*(?:(up|down) (\d+(?:\.\d+)?)\s*(?:percent|%))?', body_text, re.I)
        eps = re.search(r'(?<!non-)\bGAAP diluted EPS of (\$[\d.]+)', body_text, re.I)
        guidance = re.search(r'\brevenue guidance of (?:approximately |about )?' + AMOUNT, body_text, re.I)
        if not revenue:
            continue
        change = f', {revenue[2].lower()} {revenue[3]}% year over year' if revenue[2] else ''
        facts = [f'Reported quarterly revenue was {revenue[1]}{change}.']
        if eps:
            facts.append(f'GAAP diluted earnings per share were {eps[1]}.')
        if guidance:
            facts.append(f'The company guided to about {guidance[1]} in revenue for the next quarter.')
        return dict(title=f'{byline[1]} quarterly earnings release', description=' '.join(facts),
                    publisher=f'{byline[1]} via PR Newswire', url=url, tickers=[symbol], trust='primary',
                    published_at=stamp.isoformat(), confirmed_event_at=stamp.isoformat(), issuer_wire=True)
    return None


def cards(symbol, url, content):
    if symbol == 'TTWO':
        for row in parse_rss(Publication('Take-Two', PAGES[symbol][0], url, 'rss'), content):
            if row:
                yield row['title'], row['description'], row['url'], row['published_at']
    elif symbol == 'NTDOY':
        if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', content, re.I):
            raise ResearchUnavailable('invalid_issuer_feed')
        for entry in ElementTree.fromstring(content).findall('./item')[:40]:
            released = entry.findtext('date_released', '')
            if re.fullmatch(r'\d{4}\.\d{1,2}\.\d{1,2}', released):
                day = date(*map(int, released.split('.'))).isoformat()
                yield entry.findtext('name_sub', '') + entry.findtext('name_main', ''), '', entry.findtext('url', ''), day
    else:
        for card in re.findall(r'<article\b[^>]*>.*?</article>', content, re.S)[:40]:
            title = re.search(r'<h2\b[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>(.*?)</a>', card, re.S)
            released = re.search(r'<time\b[^>]*datetime="(\d{4}-\d{2}-\d{2})', card)
            detail = re.search(r'<p\b[^>]*class="[^"]*post-description[^"]*"[^>]*>(.*?)</p>', card, re.S)
            if title and released:
                yield title[2], detail[1] if detail else '', title[1], released[1]


def issuer_news(symbols, now, read=download):
    def read_issuer(symbol):
        name, url = PAGES[symbol]
        try:
            parsed = list(cards(symbol, url, read(url)))
            if not parsed:
                return symbol, None
            results = []
            for title, description, link, stamp in parsed:
                title = plain(title, 300)
                full = https_link(urljoin(url, link)) if link else None
                if (title and full and urlsplit(full).hostname == urlsplit(url).hostname
                        and not ROUTINE.search(title) and in_window(stamp, now - timedelta(hours=72), now)):
                    detail = plain(description, 450)
                    if symbol == 'LAES' and not detail.endswith(('.', '!', '?')):
                        try:
                            article = read(full)
                            meta = re.search(r'<meta\b[^>]*property="og:description"[^>]*content="([^"]+)"', article, re.I)
                            detail = plain(meta[1], 450) if meta else ''
                        except ResearchUnavailable:
                            detail = ''
                    results.append(dict(title=title, description=detail or title,
                                        url=full, published_at=stamp, confirmed_event_at=stamp,
                                        publisher=name, tickers=[symbol], trust='primary',
                                        issuer_deal=bool(DEAL.search(title))))
            return symbol, results
        except (ResearchUnavailable, ValueError, ElementTree.ParseError):
            return symbol, None

    tracked = sorted(symbols & PAGES.keys())
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(read_issuer, tracked))
    return [row for _, rows in results if rows is not None for row in rows], {symbol for symbol, rows in results if rows is not None}
