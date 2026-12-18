"""Read accession-bound SEC documents and extract specific, attributable filing facts."""
from functools import lru_cache
import re
from urllib.parse import urljoin

from backend.official_ai_news import plain
from backend.watchlist_symbols import ROSTER_NAMES
from backend.stock_research_data import ResearchUnavailable, timestamp

EXHIBIT = re.compile(r'<!-- BEGIN EXHIBIT: (EX-99[.\d]*) -->(.*?)<!-- END EXHIBIT: \1 -->', re.S)
LINK = re.compile(r'<a\b[^>]*>', re.I)


def attr(tag, name):
    match = re.search(r'\s' + name + r'\s*=\s*["\']([^"\']*)["\']', tag, re.I)
    return match[1] if match else ''


def body_text(html):
    html = re.sub(r'<(script|style)\b[^>]*>.*?</\1>|<!--.*?-->', ' ', html, flags=re.I | re.S)
    return plain(html, 600_000)


def same_directory(main, link):
    return re.fullmatch(re.escape(main.rsplit('/', 1)[0]) + r'/[\w.-]+\.html?', link, re.ASCII)


def documents(filing, read, listing):
    main = filing['url']
    try:
        page = read(main)
    except ResearchUnavailable:
        page = ''
    if page:
        yield main, body_text(page)
        # Filed current reports usually link their earnings or guidance release as Exhibit 99.
        links = [urljoin(main, href) for href, label in re.findall(
            r'<a\b[^>]*?href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', page, re.S | re.I)
            if re.search(r'\b(?:99\.\d|press release)\b', plain(label, 160), re.I)]
        for link in list(dict.fromkeys(u for u in links if u != main and same_directory(main, u)))[:3]:
            try:
                yield link, body_text(read(link))
            except ResearchUnavailable:
                continue
        return

    symbol = filing['tickers'][0]
    if not re.fullmatch(r'[A-Z][A-Z0-9.-]{0,10}', symbol):
        return
    path = f'/sec-filings/{symbol}/'
    origin = 'https://www.stocktitan.net'
    for card in re.findall(r'<article\b[^>]*>(.*?)</article>', listing(origin + path), re.S):
        date = re.search(r'<time datetime="([^"]+)"', card)
        form = re.search(r'class="feed-card-kind">Form ([^<]+)<', card)
        if not (date and form and form[1] == filing['filing_form'] and timestamp(date[1])
                and timestamp(date[1]) == timestamp(filing['confirmed_event_at'])):
            continue
        href = next((attr(tag, 'href') for tag in LINK.findall(card) if attr(tag, 'class') == 'feed-link'), '')
        if not re.fullmatch(re.escape(path) + r'[\w-]+\.html', href):
            continue
        try:
            mirror = read(origin + href)
        except ResearchUnavailable:
            continue
        before, marker, after = mirror.partition('<div class="filing-source-link">')
        if not marker or not any(attr(tag, 'class') == 'filing-external-link' and attr(tag, 'href') == main
                                 for tag in LINK.findall(after)):
            continue
        _, marker, original = before.partition('id="filing-content-wrapper"')
        if not marker:
            continue
        yield main, body_text(EXHIBIT.sub('', original.partition('>')[2]))
        for kind, exhibit in EXHIBIT.findall(original):
            urls = {attr(tag, 'href') for tag in LINK.findall(after) if attr(tag, 'title') == kind
                    and attr(tag, 'class') == 'exhibit-link' and same_directory(main, attr(tag, 'href'))}
            if len(urls) == 1:
                yield urls.pop(), body_text(exhibit)
        return


def filing_reader(read):
    @lru_cache(maxsize=12)
    def listing(url):
        try:
            return read(url)
        except ResearchUnavailable:
            return ''
    return lambda filing: documents(filing, read, listing)


def filing_fact(filing, body):
    symbol = filing['tickers'][0]
    issuer = ROSTER_NAMES.get(symbol) or filing.get('issuer_name') or symbol
    shares = re.search(r'\bReceipt of Additional ([\w .&-]{2,90}? (?:Ordinary|Common) Shares)\b', body, re.I)
    received = re.search(r'\bAccordingly, [^;]{0,95}?\breceived (?:such |the )?Additional [^.;]{0,60}?Shares[^.;]{0,50}\.', body, re.I)
    if shares and received:
        maximum = re.search(r'maximum issuance of an additional ([\d,]+) shares', body, re.I)
        full = re.search(r'full amount of the Additional Issuance Shares (?:was|were) issuable', body, re.I)
        amount = maximum[1] + ' ' if maximum and full else ''
        return f'{issuer} receives {amount}additional {shares[1]}', received[0], 'capital'
    pay = re.search(r"\b((?:Mr|Ms|Mrs|Dr)\. [\w-]+)[’']s annual base salary (?:will be|is|was set at) (\$[\d,.]+(?: million)?)", body)
    if pay and '5.02' in filing['filing_items']:
        surname = re.escape(pay[1].split()[-1])
        role = re.search(r'\b(?:Mr|Ms|Mrs|Dr)\. ([A-Z][\w. -]{0,55}?\b' + surname
                         + r')(?:, Jr\.)?, [^.;]{0,100}?will be named [^.;]{0,65}?Chief Executive Officer', body)
        person = 'incoming CEO ' + role[1] if role else pay[1]
        return f'{issuer} discloses {person}’s annual base salary of {pay[2]}', pay[0] + '.', 'leadership'
    guidance = re.search(r'\b(20\d\d) financial guidance\b.{0,350}?\b((?:operational |net )?sales growth in the range of [\d.]+%\s*[-–]\s*[\d.]+%)', body, re.I)
    if guidance:
        return f'{issuer} issues {guidance[1]} guidance for {guidance[2].lower()}', guidance[0], 'guidance'
    return None
