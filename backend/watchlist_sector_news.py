"""Find independently dated chip and infrastructure developments in original reporting."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
import re
from zoneinfo import ZoneInfo

from backend.company_news import has_phrase, in_window, words
from backend.official_ai_news import download, plain
from backend.stock_research_data import ResearchUnavailable, timestamp

ORIGIN = 'https://www.axios.com'
EASTERN = ZoneInfo('America/New_York')
NAMES = {
    'AMD': ('amd',), 'AVGO': ('broadcom',), 'CRWV': ('coreweave',),
    'MU': ('micron',), 'NVDA': ('nvidia',), 'SMCI': ('supermicro', 'super micro'),
}
ARTICLE_PATH = re.compile(r'["\'](/20\d\d/\d\d/\d\d/[a-z0-9-]+)["\']')
ARTICLE_JSON = re.compile(r'<script\b[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', re.S)
ACTION = re.compile(r'\b(?:announc\w*|unveil\w*|launch\w*|approv\w*|block\w*|sign\w*|halt\w*)\b', re.I)
MATERIAL = re.compile(r'\b(?:ownership|export|chip supply|acquisition|financing|data cent(?:er|re)s?|cloud)\b', re.I)
LEAD = re.compile(r'\b(?:export\w*|congress|cloud|diversion|financ\w*|acqui\w*)\b', re.I)


def read_page(url, read):
    for _ in range(2):
        try:
            return read(url)
        except ResearchUnavailable:
            continue
    return ''


def dated_report(url, body, tickers, start, end):
    for raw in ARTICLE_JSON.findall(body):
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        for entry in data if isinstance(data, list) else [data]:
            if not isinstance(entry, dict) or entry.get('@type') != 'NewsArticle':
                continue
            title = plain(entry.get('headline'), 160)
            detail = plain(entry.get('description'), 440)
            stamp = timestamp(entry.get('datePublished'))
            if not (stamp and detail and ACTION.search(title) and MATERIAL.search(title + ' ' + detail)):
                continue
            # The original report must describe an action announced on its publication day.
            weekday = stamp.astimezone(EASTERN).strftime('%A')
            paragraphs = [plain(raw, 500) for raw in re.findall(r'<p\b[^>]*>(.*?)</p>', body, re.S)[:20]]
            contemporaneous = next((line for line in paragraphs if re.search(r'\b' + weekday + r'\b', line)
                                    and MATERIAL.search(line) and re.search(r'\b(?:said|announced|approved|signed|plans?)\b', line, re.I)), '')
            if contemporaneous and in_window(stamp.isoformat(), start, end):
                # Prefer the stated action when the publisher's headline only names a plan.
                lead = re.search(r'\bsaid (.{10,220}?), according to\b', contemporaneous)
                headline = title
                if lead and re.search(r'\bplan\b', title, re.I) and MATERIAL.search(lead[1]):
                    headline = lead[1].removesuffix(' moving forward')
                return dict(title=title, briefing_headline=headline, description=contemporaneous, url=url, tickers=tickers, publisher='Axios',
                            trust='reporting', event_kind='operations', sector_scout=True, reported_action=True,
                            published_at=stamp.isoformat(), confirmed_event_at=stamp.isoformat())
    return None


def search_sector(symbols, now, read=download):
    watched = NAMES.keys() & symbols
    if not watched:
        return [], set()
    local_day = now.astimezone(EASTERN).date()
    days = {(local_day - timedelta(days=offset)).strftime('%Y/%m/%d') for offset in range(4)}
    archives = [f'{ORIGIN}/technology/{day}' for day in sorted(days, reverse=True)]
    archives.append(f'{ORIGIN}/technology/big-tech')
    with ThreadPoolExecutor(max_workers=5) as pool:
        listings = list(pool.map(lambda url: read_page(url, read), archives))
        paths = dict.fromkeys(path for page in listings for path in ARTICLE_PATH.findall(page))
        selected = {}
        for path in paths:
            if path[1:11] not in days:
                continue
            slug = words(path.rsplit('/', 1)[1])
            tickers = sorted(ticker for ticker in watched if any(has_phrase(slug, name) for name in NAMES[ticker]))
            if tickers:
                selected[ORIGIN + path] = tickers
        urls = sorted(selected, key=lambda url: not LEAD.search(words(url.rsplit('/', 1)[1])))[:10]
        articles = pool.map(lambda url: read_page(url, read), urls)
        rows = [row for url, page in zip(urls, articles)
                if (row := dated_report(url, page, selected[url], now - timedelta(hours=72), now))]
    return (rows, set()) if any(listings) else None
