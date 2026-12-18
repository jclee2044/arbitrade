"""Share official AI sources with Company Reporter and Watchlist News."""

from datetime import date, datetime, timedelta, UTC
import re
from zoneinfo import ZoneInfo

from backend.official_ai_news import PUBLICATIONS, official_ai_news
from backend.stock_news import stock_news
from backend.stock_research_data import ResearchUnavailable, short_text, timestamp

EASTERN = ZoneInfo('America/New_York')
LABS = {
    'Google': ('google', 'alphabet', 'google deepmind', 'deepmind', 'gemini', 'nano banana', 'veo', 'lyria', 'antigravity'),
    'OpenAI': ('openai', 'chatgpt', 'gpt', 'codex', 'sora'),
    'Anthropic': ('anthropic', 'claude'),
}
LAB_TICKERS = {'GOOG': 'Google', 'GOOGL': 'Google'}
WATCHLIST_LABS = {**LAB_TICKERS, 'ANT': 'Anthropic', 'AMZN': 'Amazon'}
WATCHED_CONNECTIONS = {
    'AMZN': ('amazon', 'aws', 'bedrock'), 'MSFT': ('microsoft', 'azure'),
    'GOOG': ('google cloud',), 'GOOGL': ('google cloud',), 'NVDA': ('nvidia',),
    'AMD': ('amd',), 'AAPL': ('apple',), 'ORCL': ('oracle',),
}
RELATIONSHIP = re.compile(r'\b(?:partner\w*|collaborat\w*|integrat\w*|available on|brings? .*? to|'
                          r'invest\w*|powered by|deploy\w*|customer\w*|cloud|supplier\w*|agreement\w*)\b', re.I)


def words(value):
    return ' '.join(re.findall(r'[a-z0-9]+', value.casefold()))


def has_phrase(text, phrase):
    return f' {phrase} ' in f' {text} '


def source_day(value):
    stamp = timestamp(value)
    if stamp:
        return stamp.astimezone(EASTERN).date()
    try:
        return date.fromisoformat(value) if isinstance(value, str) and len(value) == 10 else None
    except ValueError:
        return None


def in_window(value, start, end):
    stamp = timestamp(value)
    if stamp:
        return start <= stamp <= end
    day = source_day(value)
    # A date on the oldest, partly covered day needs a timestamp to establish freshness.
    return day is not None and start.astimezone(EASTERN).date() < day <= end.astimezone(EASTERN).date()


def mentions(row, topic):
    return any(has_phrase(words(row.get(field, '')), topic) for field in ('title', 'description'))


class CompanyNews:
    def __init__(self, *, official=official_ai_news, massive=stock_news, now=lambda: datetime.now(UTC)):
        self.official, self.massive, self.now = official, massive, now

    def get(self, ticker, days=7, query=None):
        topic = words(short_text(query, 140))
        named_lab = next((lab for lab, aliases in LABS.items() if any(has_phrase(topic, alias) for alias in aliases)), None)
        lab = named_lab if topic else LAB_TICKERS.get(ticker)
        if not topic and not lab:
            return self.massive.get(ticker, days) if days != 7 else self.massive.get(ticker)
        if type(days) is not int or not 1 <= days <= 30:
            return dict(status='unavailable', ticker=ticker, error_code='invalid_news_window', sources=[])
        now = self.now()
        rows, failures = self.official.snapshot((lab,) if lab else LABS)
        company_query = topic in {'google', 'alphabet', 'deepmind', 'google deepmind', 'openai', 'anthropic'}
        direct = [row for row in rows if in_window(row['published_at'], now - timedelta(days=days), now)
                  and (not topic or company_query or mentions(row, topic))]
        matching_labs = {row['lab'] for row in direct}
        if topic and not lab and len(matching_labs) == 1:
            lab = matching_labs.pop()
        direct.sort(key=lambda row: (mentions(dict(title=row['title']), topic) if topic else False,
                                     row['published_at']), reverse=True)
        symbol = (ticker if ticker in LAB_TICKERS else 'GOOG') if lab == 'Google' else ticker
        if not topic or lab == 'Google' or (not lab and not direct):
            market = self.massive.get(symbol, days)
            headlines = [row for row in market['sources'] if not topic or company_query or mentions(row, topic)]
            failures += market['status'] not in {'ok', 'empty'}
        else:
            headlines = []
        seen = set()
        sources = []
        for row in [*direct, *headlines]:
            if row['url'] not in seen:
                sources.append(row)
                seen.add(row['url'])
            if len(sources) == 6:
                break
        status = ('partial' if sources else 'unavailable') if failures else ('ok' if sources else 'empty')
        subject = lab if lab in {'OpenAI', 'Anthropic'} else query if direct and not lab else symbol
        return dict(status=status, ticker=subject,
                    fetched_at=now.isoformat(), sources=sources)

    def watchlist_candidates(self, symbols):
        now = self.now()
        labs = set(LABS)
        if 'AMZN' in symbols:
            labs.add('Amazon')
        rows, failures = self.official.snapshot(labs, recheck=True)
        official = []
        for row in rows:
            if not in_window(row['published_at'], now - timedelta(hours=72), now):
                continue
            linked = set()
            if RELATIONSHIP.search(row['title'] + ' ' + row['description']):
                linked = {ticker for ticker, names in WATCHED_CONNECTIONS.items() if ticker in symbols
                          and any(mentions(row, name) for name in names)}
            linked.update(ticker for ticker in symbols if WATCHLIST_LABS.get(ticker) == row['lab'])
            if row['lab'] == 'OpenAI' and row.get('official') and row.get('product_release'):
                official.append(dict(row, subject='OpenAI', tickers=sorted(linked), confirmed_event_at=row['published_at']))
            elif linked and row.get('official') and (row.get('model_release') or row.get('platform_release')):
                official.append(dict(row, tickers=sorted(linked), confirmed_event_at=row['published_at']))
            elif linked:
                official.append(dict(row, tickers=sorted(linked)))
        try:
            market, partial = self.massive.watchlist_candidates(symbols)
        except ResearchUnavailable:
            if failures == sum(source.lab in labs for source in PUBLICATIONS) and not official:
                raise
            market, partial = [], True
        # Official entries retain input space even when syndicated coverage fills the candidate limit.
        return official + market, partial or bool(failures)


company_news = CompanyNews()
