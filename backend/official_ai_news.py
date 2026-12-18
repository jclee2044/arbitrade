"""Bounded, cached evidence from official AI newsrooms and release notes."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, UTC
from email.utils import parsedate_to_datetime
from html import unescape
from itertools import islice
import re
from threading import Lock
from time import monotonic
from urllib.parse import quote, urljoin, urlsplit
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
    Publication('OpenAI', 'ChatGPT release notes', 'https://help.openai.com/en/articles/6825453-chatgpt-release-notes', 'chatgpt'),
    Publication('OpenAI', 'OpenAI API', 'https://developers.openai.com/api/docs/changelog.md', 'openai-notes'),
    Publication('Anthropic', 'Anthropic', 'https://www.anthropic.com/news', 'anthropic'),
    Publication('Anthropic', 'Claude Platform', 'https://platform.claude.com/docs/en/release-notes/overview.md', 'notes'),
    Publication('Amazon', 'Amazon Bedrock', 'https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards-amazon.md',
                'amazon-cards'),
)

MAX_BYTES = 2_000_000
CACHE_SECONDS = 900
RETRY_SECONDS = 120
NAMED_LAUNCH = re.compile(r'^(?:Meet|Introducing|Announcing)\s+(.+)', re.I)
ROLLOUT = re.compile(r"\b(?:is rolling out|are rolling out|we[’']re rolling out|now (?:generally )?available|"
                     r"available (?:now|today)|starting today|can now)\b", re.I)
MAINTENANCE = re.compile(r'\b(?:bug fixes?|bugfix|maintenance|typos?|release notes|known issues?)\b', re.I)
MODEL_FAMILIES = {'Google': 'Gemini', 'OpenAI': 'GPT', 'Anthropic': 'Claude'}
AMAZON_CARD = re.compile(r'^\|\s*\[([^\]]+)\]\((model-card-amazon-[a-z0-9-]+\.md)\)\s*\|\s*([^|\n]+)\|', re.M)


def download(url, *, user_agent='Arbitrade/1.0', max_bytes=MAX_BYTES):
    request = Request(url, headers={'Accept-Encoding': 'identity'})
    if user_agent:
        request.add_header('User-Agent', user_agent)
    try:
        with build_opener(NoRedirects).open(request, timeout=5) as response:
            body = response.read(max_bytes + 1)
        if len(body) <= max_bytes:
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


def mark_model_introduction(row):
    # A newsroom introduction naming a model family and version can stand on its
    # own. Longer headlines about a feature or service still go through the editor.
    launch = NAMED_LAUNCH.match(row['title'])
    family = MODEL_FAMILIES.get(row['lab'])
    if family and launch:
        name = launch[1]
        if (re.fullmatch(rf'{family}(?:[\s\-‑][A-Z0-9][\w.\-‑]*){{1,4}}', name)
                and re.search(r'\d', name)
                and not re.search(r'\b(?:system card|benchmark|pricing|integration|support|API|SDK)\b', name, re.I)):
            row.update(model_release=True, product_release=True, release_name=name)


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
            row = news_row(source, item.findtext('title'), item.findtext('description'),
                           item.findtext('link'), stamp.astimezone(UTC).isoformat())
            if row and source.lab == 'OpenAI' and item.findtext('category') == 'Product':
                mark_model_introduction(row)
                launch = NAMED_LAUNCH.match(row['title'])
                if launch or ROLLOUT.search(row['description']):
                    row['product_release'] = True
                    if launch:
                        row['release_name'] = launch[1]
            elif row and source.lab == 'Google':
                mark_model_introduction(row)
                # Some product posts announce a companion API in the issuer's own lead sentence.
                lead = re.match(r'^(Google (?:updates|introduces) .{2,110}? and launches .{2,80}? API)\.', row['description'])
                if lead:
                    row.update(platform_release=True, product_release=True, title=lead[1])
            yield row


def parse_chatgpt(source, body):
    # Each dated H1 contains multiple products under H2 headings. The page's update
    # time applies to the whole archive and cannot date the individual releases.
    sections = re.split(r'<h1\b[^>]*>(.*?)</h1>', body, flags=re.I | re.S)
    for heading, section in zip(sections[1::2], sections[2::2]):
        try:
            day = datetime.strptime(plain(heading, 40), '%B %d, %Y').date().isoformat()
        except ValueError:
            continue
        entries = re.split(r'<h2\b[^>]*>(.*?)</h2>', section, flags=re.I | re.S)
        for name, entry in zip(entries[1::2], entries[2::2]):
            title = plain(name, 300)
            paragraphs = re.findall(r'<p\b[^>]*>(.*?)</p>', entry, re.I | re.S)
            description = plain(' '.join(paragraphs), 6000)
            if not title or not description:
                continue
            sentences = re.split(r'(?<=[.!?])\s+', description)
            rollout = next((part for part in sentences if ROLLOUT.search(part)), '')
            if rollout and rollout not in description[:480]:
                description = ' '.join(dict.fromkeys((sentences[0], rollout)))
            row = news_row(source, title, description, '#:~:text=' + quote(title, safe=''), day, release_note=True)
            if row and rollout and not MAINTENANCE.search(title):
                row['product_release'] = True
            yield row


ANTHROPIC_CARD = re.compile(
    r'<time[^>]*>([A-Za-z]+ \d{1,2}, \d{4})</time></header>\s*'
    r'<a\b[^>]*href="(/(?:news|research)/[^"?#]+)"[^>]*>\s*<h3\b[^>]*>(.*?)</h3>', re.S,
)


def parse_anthropic(source, body):
    for day, url, title in ANTHROPIC_CARD.findall(body)[:120]:
        row = news_row(source, title, '', url, datetime.strptime(day, '%b %d, %Y').date().isoformat())
        if row and url.startswith('/news/'):
            mark_model_introduction(row)
        yield row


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
                    title = description.partition('. ')[0]
                    launch = re.match(r'^(.+?) is (?:now |generally )?available\b', title, re.I)
                    is_launch = launch and paragraphs[0].startswith('Feature')
                    link = url + '#:~:text=' + quote(title[:100], safe='') if is_launch else url
                    row = news_row(source, title, description, link, stamp.isoformat(), release_note=True)
                    if row and is_launch:
                        row.update(product_release=True, release_name=launch[1])
                    yield row
        return
    heading = r'^#{2,3} ([A-Za-z]+ \d{1,2}, \d{4})[^\n]*\n(.*?)(?=^#{2,3} [A-Za-z]+ \d{1,2}, \d{4}|\Z)'
    for day, entry in re.findall(heading, body, re.M | re.S):
        stamp = datetime.strptime(day, '%B %d, %Y').date()
        fragment = stamp.strftime('%m-%d-%Y') if source.lab == 'Google' else day.lower().replace(',', '').replace(' ', '-')
        for bullet in re.findall(r'^\*[ \t]+([^\n]+(?:\n[ \t]+[^\n]+)*)', entry, re.M):
            description = plain(bullet, 480)
            title = description.partition(': ')[0] if '**:' in bullet else description.partition('. ')[0]
            row = news_row(source, title, description, url + '#' + fragment, stamp.isoformat(), release_note=True)
            if row and source.lab == 'Google':
                # A dated SDK changelog can explicitly announce availability using both the model name and ID.
                named = re.fullmatch(r'(Gemini [\w .-]{1,75}?) \(gemini-[a-z0-9-]+\)', title)
                if (named and re.search(r'\d', named[1])
                        and re.match(re.escape(title) + r': Released ' + re.escape(named[1]) + r' on the \w', description)):
                    row.update(model_release=True, product_release=True, release_name=named[1],
                               url=row['url'] + ':~:text=' + quote(title, safe=''))
            if row and source.lab == 'Anthropic':
                availability = re.match(r'^(.{3,95}?) (?:is|are) (?:now )?(out of beta|generally available)\b', title, re.I)
                if availability:
                    # Give distinct launches on the same dated page their own citation anchors.
                    row.update(platform_release=True, product_release=True,
                               title=availability[0], url=row['url'] + ':~:text=' + quote(availability[0], safe=''))
            yield row


PARSERS = {'rss': parse_rss, 'notes': parse_changelog, 'openai-notes': parse_changelog, 'anthropic': parse_anthropic,
           'chatgpt': parse_chatgpt}


class OfficialAINews:
    def __init__(self, *, read=download, clock=monotonic):
        self.read, self.clock = read, clock
        self.lock = Lock()
        self.cache = {}
        self.card_dates = {}

    def amazon_models(self, source, body):
        cards = AMAZON_CARD.findall(body)[:120]
        current = self.clock()
        paths = dict.fromkeys(path for _, path, _ in cards)
        self.card_dates = {path: cached for path, cached in self.card_dates.items() if path in paths}
        missing = [path for path in paths if self.card_dates.get(path, (0, None))[0] <= current]
        limited = False
        if missing:
            with ThreadPoolExecutor(max_workers=4) as pool:
                requests = {path: pool.submit(self.read, urljoin(source.url, path)) for path in missing}
                for path, request in requests.items():
                    try:
                        card = request.result()
                    except (ResearchUnavailable, OSError):
                        limited = True
                        continue
                    match = re.search(r'^\s*[-+*] \*\*Model launch date:\*\* ([A-Za-z]+) (\d{1,2}, \d{4})\s*$', card, re.M)
                    day = None
                    if match:
                        try:
                            fmt = '%b %d, %Y' if len(match[1]) == 3 else '%B %d, %Y'
                            day = datetime.strptime(match[1] + ' ' + match[2], fmt).date().isoformat()
                        except ValueError:
                            pass
                    self.card_dates[path] = (current + (86400 if day else CACHE_SECONDS), day)
        rows = []
        for name, path, summary in cards:
            day = self.card_dates.get(path, (0, None))[1]
            if day:
                row = news_row(source, name, summary, path.removesuffix('.md') + '.html', day)
                if row:
                    rows.append(dict(row, product_release=True, model_release=True, release_name=name))
        return tuple(rows), limited or not rows

    def fetch(self, source):
        try:
            body = self.read(source.url)
            if source.format == 'amazon-cards':
                return self.amazon_models(source, body)
            parsed = PARSERS[source.format](source, body)
            if source.format == 'chatgpt':
                parsed = islice(parsed, 120)
            rows = tuple(row for row in parsed if row)
            if rows:
                return rows, False
        except (ResearchUnavailable, ValueError, ElementTree.ParseError):
            pass
        return (), True

    def snapshot(self, labs, *, recheck=False):
        sources = [source for source in PUBLICATIONS if source.lab in labs]
        with self.lock:
            now = self.clock()
            refresh = [source for source in sources if recheck or source not in self.cache or now >= self.cache[source][0]]
            if refresh:
                with ThreadPoolExecutor(max_workers=len(refresh)) as pool:
                    for source, (rows, partial) in zip(refresh, pool.map(self.fetch, refresh)):
                        if rows:
                            self.cache[source] = (self.clock() + (RETRY_SECONDS if partial else CACHE_SECONDS), rows, partial)
                        else:
                            previous = self.cache.get(source, (0, (), False))
                            # Keep the previous response through the first retry after a failed refresh.
                            retained = previous[1] if not previous[2] else ()
                            self.cache[source] = (self.clock() + RETRY_SECONDS, retained, True)
            rows = {(row['url'], row['title']): row for source in sources for row in self.cache[source][1]}
            failures = sum(self.cache[source][2] for source in sources)
            return list(rows.values()), failures


official_ai_news = OfficialAINews()
