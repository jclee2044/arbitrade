"""Bounded, cached evidence from official AI newsrooms and release notes."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, UTC
from email.utils import parsedate_to_datetime
from html import unescape
import re
from threading import Lock
from time import monotonic
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, build_opener
from xml.etree import ElementTree

from backend.stock_research_data import NoRedirects, ResearchUnavailable, https_link, short_text


@dataclass(frozen=True)
class Publication:
    lab: str
    name: str
    url: str
    format: str


PUBLICATIONS = (
    Publication('Google', 'Google', 'https://blog.google/innovation-and-ai/technology/ai/rss/', 'rss'),
    Publication('Google', 'Google', 'https://blog.google/innovation-and-ai/models-and-research/gemini-models/rss/', 'rss'),
    Publication('Google', 'Gemini API', 'https://aistudio.google.com/docs/changelog.md', 'notes'),
    Publication('OpenAI', 'OpenAI', 'https://openai.com/news/rss.xml', 'rss'),
    Publication('OpenAI', 'OpenAI API', 'https://developers.openai.com/api/docs/changelog.md', 'openai-notes'),
    Publication('Anthropic', 'Anthropic', 'https://www.anthropic.com/news', 'anthropic'),
    Publication('Anthropic', 'Claude Platform', 'https://platform.claude.com/docs/en/release-notes/overview.md', 'notes'),
)

MAX_BYTES = 2_000_000
CACHE_SECONDS = 900
RETRY_SECONDS = 120


def download(url):
    request = Request(url, headers={'User-Agent': 'Arbitrade/1.0', 'Accept-Encoding': 'identity'})
    try:
        with build_opener(NoRedirects).open(request, timeout=5) as response:
            body = response.read(MAX_BYTES + 1)
        if len(body) <= MAX_BYTES:
            return body.decode('utf-8')
    except (OSError, UnicodeError):
        pass
    raise ResearchUnavailable('official_source_unavailable')


def plain(value, limit):
    value = re.sub(r'\[([^\]]+)\]\([^\s)]+\)', r'\1', value or '')
    return short_text(unescape(re.sub(r'<[^>]+>', ' ', value)).replace('**', '').replace('`', ''), limit)


def news_row(source, title, description, url, published, *, release_note=False):
    url = https_link(urljoin(source.url, url)) if url else None
    title = plain(title, 300)
    if not (title and url and published and urlsplit(url).netloc == urlsplit(source.url).netloc):
        return None
    return dict(title=title, description=plain(description, 480), url=url, published_at=published,
                publisher=source.name, lab=source.lab, official=True, release_note=release_note)


def parse_rss(source, body):
    # Public feeds have no need for DTDs or custom entities.
    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', body, re.I):
        raise ResearchUnavailable('invalid_official_feed')
    for item in ElementTree.fromstring(body).findall('./channel/item')[:120]:
        try:
            stamp = parsedate_to_datetime(item.findtext('pubDate', ''))
        except (ValueError, TypeError, OverflowError):
            continue
        if stamp.tzinfo:
            yield news_row(source, item.findtext('title'), item.findtext('description'),
                           item.findtext('link'), stamp.astimezone(UTC).isoformat())


ANTHROPIC_CARD = re.compile(
    r'<time[^>]*>([A-Za-z]+ \d{1,2}, \d{4})</time></header>\s*'
    r'<a\b[^>]*href="(/(?:news|research)/[^"?#]+)"[^>]*>\s*<h3\b[^>]*>(.*?)</h3>', re.S,
)


def parse_anthropic(source, body):
    for day, url, title in ANTHROPIC_CARD.findall(body)[:120]:
        yield news_row(source, title, '', url, datetime.strptime(day, '%b %d, %Y').date().isoformat())


def parse_changelog(source, body):
    url = source.url.removesuffix('.md')
    if source.format == 'openai-notes':
        for year, month_body in re.findall(r'^## [A-Za-z]+, (\d{4})\n(.*?)(?=^## |\Z)', body, re.M | re.S):
            for day, entry in re.findall(r'^### ([A-Za-z]+ \d{1,2})\n(.*?)(?=^### |\Z)', month_body, re.M | re.S):
                stamp = datetime.strptime(f'{day}, {year}', '%b %d, %Y').date()
                paragraphs = entry.strip().split('\n\n')
                if len(paragraphs) > 1:
                    description = plain(' '.join(paragraphs[1:]), 480)
                    # One manifest URL can carry multiple independently dated entries.
                    yield news_row(source, description.partition('. ')[0], description, url,
                                   stamp.isoformat(), release_note=True)
        return
    heading = r'^#{2,3} ([A-Za-z]+ \d{1,2}, \d{4})[^\n]*\n(.*?)(?=^#{2,3} [A-Za-z]+ \d{1,2}, \d{4}|\Z)'
    for day, entry in re.findall(heading, body, re.M | re.S):
        stamp = datetime.strptime(day, '%B %d, %Y').date()
        fragment = stamp.strftime('%m-%d-%Y') if source.lab == 'Google' else day.lower().replace(',', '').replace(' ', '-')
        for bullet in re.findall(r'^\*[ \t]+([^\n]+(?:\n[ \t]+[^\n]+)*)', entry, re.M):
            description = plain(bullet, 480)
            title = description.partition(': ')[0] if '**:' in bullet else description.partition('. ')[0]
            yield news_row(source, title, description, url + '#' + fragment, stamp.isoformat(), release_note=True)


PARSERS = {'rss': parse_rss, 'notes': parse_changelog, 'openai-notes': parse_changelog, 'anthropic': parse_anthropic}


class OfficialAINews:
    def __init__(self, *, read=download, clock=monotonic):
        self.read, self.clock = read, clock
        self.lock = Lock()
        self.cache = {}

    def fetch(self, source):
        try:
            rows = tuple(row for row in PARSERS[source.format](source, self.read(source.url)) if row)
            if rows:
                return rows
        except (ResearchUnavailable, ValueError, ElementTree.ParseError):
            pass
        return ()

    def snapshot(self, labs):
        sources = [source for source in PUBLICATIONS if source.lab in labs]
        with self.lock:
            now = self.clock()
            refresh = [source for source in sources if source not in self.cache or now >= self.cache[source][0]]
            if refresh:
                with ThreadPoolExecutor(max_workers=len(refresh)) as pool:
                    for source, rows in zip(refresh, pool.map(self.fetch, refresh)):
                        if rows:
                            self.cache[source] = (self.clock() + CACHE_SECONDS, rows, False)
                        else:
                            previous = self.cache.get(source, (0, (), False))
                            # Keep the previous response through the first retry after a failed refresh.
                            retained = previous[1] if not previous[2] else ()
                            self.cache[source] = (self.clock() + RETRY_SECONDS, retained, True)
            rows = {(row['url'], row['title']): row for source in sources for row in self.cache[source][1]}
            failures = sum(self.cache[source][2] for source in sources)
            return list(rows.values()), failures


official_ai_news = OfficialAINews()
