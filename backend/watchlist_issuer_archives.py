"""Dated issuer archives for company releases, regional launches and clinical presentations."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import re
from urllib.parse import urljoin, urlsplit

from backend.company_news import EASTERN, in_window
from backend.official_ai_news import plain
from backend.stock_research_data import ResearchUnavailable, https_link, timestamp

ARCHIVES = {
    'AXP': ('American Express', 'https://www.americanexpress.com/en-us/newsroom/'),
    'MRK': ('Merck', 'https://www.merck.com/media/news/'),
    'MRNA': ('Moderna', 'https://investors.modernatx.com/scientific-medical-meetings'),
    'NTDOY': ('Nintendo Indonesia', 'https://www.nintendo.com/id/'),
}


def published_day(value, fmt='%B %d, %Y'):
    try:
        return datetime.strptime(plain(value, 48), fmt).date().isoformat()
    except ValueError:
        return None


def material(title):
    if re.search(r'\b(?:CHMP opinion|FDA approv|EMA validates|FDA accepts|European Commission approv)', title, re.I):
        return 'regulatory'
    if re.search(r'\b(?:phase [123]|first-in-human)\b', title, re.I) and re.search(
            r'\b(?:results|met|reached|missed|data|failed)\b', title, re.I):
        return 'clinical_results'
    if re.search(r'\b(?:launches|introduces|rolls out|now available|expands access)\b', title, re.I):
        return 'product'
    return None


def entries(symbol, now, read):
    publisher, home = ARCHIVES[symbol]
    start = now - timedelta(hours=72)
    def row(title, detail, url, date, kind):
        return dict(title=title, description=detail or title, url=url, publisher=publisher, tickers=[symbol],
                    published_at=date, confirmed_event_at=date, trust='primary', issuer_catalyst=True,
                    issuer_deal=False, event_kind=kind)
    if symbol == 'NTDOY':
        # Regional releases use a dated permalink and identify their release day on the page.
        for offset in range(4):
            day = now.date() - timedelta(days=offset)
            url = f'{home}release/{day:%Y}/{day:%y%m%d}.html'
            try:
                page = read(url)
            except ResearchUnavailable:
                continue
            stamp = re.search(r'<title>News Release:\s*([^<]+)</title>', page, re.I)
            title = re.search(r'<h1\b[^>]*>(.*?)</h1>', page, re.I | re.S)
            if not stamp or not title or published_day(stamp[1], '%d %B, %Y') != day.isoformat():
                continue
            headline = plain(title[1], 300)
            launch = re.fullmatch(r'(.+?) Kini Tersedia di Peritel Utama di Seluruh Indonesia', headline, re.I)
            if launch and in_window(day.isoformat(), start, now):
                product = re.sub(r'\bdan\b', 'and', launch[1])
                yield row(product + ' now available at major retailers across Indonesia', headline, url, day.isoformat(), 'product')
        return
    page = read(home)
    if symbol == 'MRNA':
        # Only the entries in the issuer's presentation archive carry the scientific meeting date.
        archive = re.search(r'const dlist\s*=\s*\[(.*?)\]\s*;', page, re.S)
        if not archive:
            return
        for date, title, pdf in re.findall(r'\{\s*date:\s*"([^"]+)",\s*title:\s*"([^"]+)",\s*docURL:\s*"([^"]+)"', archive[1]):
            stamp = published_day(date)
            title = plain(title, 400)
            # Standardize the identifier only when the issuer's linked slide deck corroborates the spelling.
            title = re.sub(r'\bmRNA(\d{3,5})\b', lambda m: 'mRNA-' + m[1] if 'mrna-'+m[1] in pdf.lower() else m[0], title)
            if (in_window(stamp, start, now) and material(title) == 'clinical_results' and https_link(pdf)
                    and urlsplit(pdf).hostname == 'irp.cdn-website.com' and urlsplit(pdf).path.lower().endswith('.pdf')):
                record = row(publisher + ' presents ' + title, title, pdf, stamp, 'clinical_results')
                record['corroboration'] = dict(title=title, description=title, url=home, publisher=publisher,
                                              tickers=[symbol], published_at=stamp, trust='primary')
                yield record
        return
    if symbol == 'MRK':
        for card in page.split('<div class="d8-result-item">')[1:31]:
            date = re.search(r'class="d8-result-item-date">\s*<a[^>]*>(.*?)</a>', card, re.S)
            link = re.search(r'class="d8-result-item-headline"><a href="(https://www\.merck\.com/news/[\w-]+/)"><p>(.*?)</p>', card, re.S)
            if date and link:
                title, stamp = plain(link[2], 300), published_day(date[1])
                if (kind := material(title)) and in_window(stamp, start, now):
                    if stamp == now.astimezone(EASTERN).date().isoformat():
                        try:
                            article = read(link[1])
                        except ResearchUnavailable:
                            continue
                        dates = re.findall(r'"datePublished"\s*:\s*"([^"]+)"', article)
                        times = {timestamp(d) for d in dates if timestamp(d)}
                        if len(times) != 1:
                            continue
                        published = times.pop()
                        if published.astimezone(EASTERN).date().isoformat() != stamp or published > now:
                            continue
                        stamp = published.isoformat()
                    yield row(title, title, link[1], stamp, kind)
        return
    paths = dict.fromkeys(re.findall(r'href="(?:https://www\.americanexpress\.com)?(/en-us/newsroom/[\w-]+/[\w-]+/)"', page))
    for path in list(paths)[:12]:
        url = urljoin(home, path)
        try:
            article = read(url)
        except ResearchUnavailable:
            continue
        title = re.search(r'<h1\b[^>]*id="article-hero-title"[^>]*>(.*?)</h1>', article, re.S)
        date = re.search(r'name="publishDate" content="([^"]+)"', article, re.I)
        if title and date:
            headline, stamp = plain(title[1], 300), published_day(date[1], '%m-%d-%Y')
            if (kind := material(headline)) and in_window(stamp, start, now):
                yield row(headline, headline, url, stamp, kind)


def archive_news(symbols, now, read):
    def collect(symbol):
        try:
            return symbol, list(entries(symbol, now, read))
        except ResearchUnavailable:
            return symbol, None
    with ThreadPoolExecutor(max_workers=4) as pool:
        pages = list(pool.map(collect, sorted(set(symbols) & ARCHIVES.keys())))
    return [r for _, rows in pages if rows for r in rows], {symbol for symbol, rows in pages if rows}
