"""Verify dated reporting linked from a publisher's current business newsletter."""
from datetime import timedelta
import json
import re

from backend.company_news import words
from backend.official_ai_news import plain
from backend.stock_research_data import ResearchUnavailable, timestamp

CLOSER = 'https://www.axios.com/newsletters/axios-closer'
ISSUE = re.compile(r'"publishedDate":"([^"]+)","permalink":"(https://www\.axios\.com/newsletters/axios-closer-[0-9a-f-]{36})"')
ARTICLE = re.compile(r'href="(https://www\.axios\.com/20\d\d/\d\d/\d\d/[a-z0-9-]+)"')
ACTION = re.compile(r'\b(?:is (?:delaying|launching|acquiring|recalling|suspending)|'
                    r'has (?:delayed|launched|acquired|recalled|suspended)|announced|agreed to acquire)\b', re.I)


def fetch(read, url):
    for _ in range(2):
        try:
            return read(url)
        except ResearchUnavailable:
            continue
    return ''


def digest_reports(names, now, read):
    start = now - timedelta(hours=72)
    page = fetch(read, CLOSER)
    issue = ISSUE.search(page.replace(r'\"', '"'))
    issue_time = timestamp(issue[1]) if issue else None
    if not issue_time or not start <= issue_time <= now:
        return []
    results, visited = [], set()
    for paragraph in re.findall(r'<p\b[^>]*>(.*?)</p>', page, re.S | re.I):
        links = set(ARTICLE.findall(paragraph))
        if len(links) != 1:
            continue
        link, = links
        # Attribute one development to both the newsletter and the original report.
        lead = plain(paragraph.split('(<a', 1)[0], 450)
        lead = re.sub(r'^[^\w]+', '', lead)
        tickers = [symbol for symbol, aliases in names.items() if any(
            f' {alias} ' in f' {words(lead)} ' for alias in aliases)]
        if not tickers or not ACTION.search(lead) or link in visited:
            continue
        visited.add(link)
        article = fetch(read, link)
        paragraphs = [plain(p, 600) for p in re.findall(r'<p\b[^>]*>(.*?)</p>', article, re.S | re.I)]
        if any(words(lead) == words(p) for p in paragraphs[:30]):
            for raw in re.findall(r'<script\b[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', article, re.S):
                try:
                    data = json.loads(raw)
                except ValueError:
                    continue
                rows = data if isinstance(data, list) else [data]
                report = next((r for r in rows if isinstance(r, dict) and r.get('@type') == 'NewsArticle'
                               and r.get('url') == link and r.get('headline')), None)
                reported = timestamp(report.get('datePublished')) if report else None
                if not reported or not start <= reported <= issue_time:
                    continue
                # Date the publisher's report. The company's internal decision can be earlier.
                stamp = report['datePublished']
                title = 'Axios reports ' + re.split(r'\s+amid\s+', lead, maxsplit=1)[0].rstrip('.')
                issue_source = dict(title=plain(report['headline'], 160), description=lead, url=issue[2],
                                    published_at=issue[1], publisher='Axios Closer', tickers=tickers, trust='reporting')
                results.append(dict(title=title, description=lead, url=link, publisher='Axios', tickers=tickers,
                                    confirmed_event_at=stamp, published_at=stamp, reported_action=True,
                                    event_kind='operations', trust='reporting', corroboration=issue_source))
                break
        if len(visited) >= 4:
            break
    return results
