"""Serve the real news routes with synthetic provider and model responses."""
from datetime import UTC, datetime, timedelta
from functools import partial
from threading import Lock
import sqlite3

from backend import watchlist_news
from backend.company_news import CompanyNews
from backend.official_ai_news import OfficialAINews
from backend.stock_news import StockNews
from backend.stock_research_data import ResearchUnavailable
from backend.watchlist_issuer_news import issuer_news
from backend.watchlist_research import WatchlistResearch
from backend.watchlist_sector_news import search_sector
from backend.voice import configuration
from scripts.history_fixture import app

NOW = datetime(2026, 12, 8, 16, tzinfo=UTC)
WEEKEND = datetime(2026, 12, 13, 9, 55, 38, tzinfo=UTC)
NVIDIA_PATH = '/2026/12/10/nvidia-jensen-huang-congress-chip-diversion'
JNJ_PATH = '/media-center/press-releases/monumental-6-fixture'
CVS_RESULT = dict(
    title='CVS reports third-quarter results and raises its annual outlook', tickers=['CVS'], publisher='CVS Health',
    description='Adjusted EPS guidance rose to at least $8.20 in the third quarter results.',
    url='https://www.cvshealth.com/content/dam/enterprise/cvs-enterprise/pdfs/2026/Q3-2026-EarningsRelease.pdf',
    confirmed_event_at='2026-12-11', published_at='2026-12-11', event_kind='results', trust='primary',
)
rows = [
    dict(id=ident, article_url=f'https://example.com/news/{ident}',
         published_utc=(NOW - timedelta(hours=60)).isoformat(),
         title=title, publisher={'name': 'Fixture Wire'}, tickers=tickers, description=description)
    for ident, title, tickers, description in [
        ('merger', 'Apple announces an acquisition', ['AAPL'], 'Today Apple agreed to acquire a supplier.'),
        ('followup', 'Transaction filing details', ['AAPL'], 'The transaction requires regulatory approval.'),
        ('market', 'Technology shares trade sideways', ['AAPL', 'NVDA'], 'Routine market commentary.'),
        ('outside', 'A company outside the watchlist announces a deal', ['OUTSIDE'], 'Outside the roster.'),
    ]
]
limit_tickers = {1: ['NVDA'], 7: ['AMD'], 9: ['MSFT'], 12: ['TSLA']}
limit_rows = [
    dict(rows[0], id=f'material-{index}', article_url=f'https://example.com/news/material-{index}',
         title=f'Material event {index}', tickers=['AAPL', *limit_tickers.get(index, [])])
    for index in range(1, 15)
]
mode = 'selected'
clock = 1000
settings_lock = Lock()
voice_offers = []
chat_turns = []

balanced_rows = [
    dict(title=title, description=evidence, tickers=[ticker], published_at='2026-12-07T20:00:00+00:00', trust='reporting',
         publisher='Fixture Wire', url=f'https://example.com/news/coverage-{index}')
    for index, (title, evidence, ticker) in enumerate([
        ('FCC approves Starmind', 'The regulator authorized the project on November 25.', 'SPCX'),
        ('NVIDIA releases new accelerator', 'The company launched the accelerator today.', 'NVDA'),
        ('NVIDIA accelerator launch roundup', 'The company launched the accelerator today.', 'NVDA'),
        ('NVIDIA signs a supply agreement', 'The company signed the supply agreement today.', 'NVDA'),
    ])
]
verification_rows = [
    dict(title='NVIDIA was expected to file late', description='The delay was reported on December 7.', tickers=['NVDA'],
         published_at='2026-12-07T21:00:00Z', url='https://www.fool.com/fixture-late', publisher='The Motley Fool'),
    dict(title='NVIDIA filed its 10-Q', description='EDGAR accepted the 10-Q on December 8.', tickers=['NVDA'],
         published_at='2026-12-08T15:00:00Z', confirmed_event_at='2026-12-08T15:00:00Z',
         url='https://www.sec.gov/fixture-nvda', publisher='SEC EDGAR', trust='primary', mandatory=True,
         filing_items=[], resolves_delay=True),
    dict(title='Broadcom filed financial results with the SEC', description='EDGAR accepted the earnings release on December 8.',
         tickers=['AVGO'], published_at='2026-12-08T15:00:00Z', confirmed_event_at='2026-12-08T15:00:00Z',
         url='https://www.sec.gov/fixture-avgo', publisher='SEC EDGAR', trust='primary', mandatory=True, filing_items=['2.02']),
    dict(title='SEALSQ signed development agreements with Texas Instruments', description='SEALSQ disclosed the agreements on December 8.',
         tickers=['LAES'], published_at='2026-12-08T15:00:00Z', confirmed_event_at='2026-12-08T15:00:00Z',
         url='https://www.sealsq.com/fixture-deal', publisher='SEALSQ Investor Relations', trust='primary', mandatory=True),
]
priority_rows = [
    dict(title='Caterpillar announces a contract', description='The contract was announced today.',
         tickers=['CAT'], trust='primary', publisher='Fixture Wire', url='https://example.com/cat',
         published_at='2026-12-08T14:00:00Z', confirmed_event_at='2026-12-08T14:00:00Z', mandatory=True),
    dict(title='JPMorgan announces a transaction', description='The transaction was announced today.',
         tickers=['JPM'], trust='primary', publisher='Fixture Wire', url='https://example.com/jpm',
         published_at='2026-12-08T14:00:00Z', confirmed_event_at='2026-12-08T14:00:00Z', mandatory=True),
    dict(title='Introducing Nano Banana 3', description='Google released its latest image model.',
         tickers=['GOOG'], official=True, lab='Google', publisher='Google',
         url='https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/',
         published_at='2026-12-08T15:00:00Z'),
    dict(title='Gemini Nano Banana 3 (gemini-nano-banana-3) generally available (GA)', description='Released today.',
         tickers=['GOOG'], official=True, lab='Google', release_note=True, publisher='Gemini API',
         url='https://aistudio.google.com/docs/changelog#12-08-2026', published_at='2026-12-08'),
]


class FixtureOfficial:
    def snapshot(self, _labs, *, recheck=False):
        return [dict(title='Introducing Nano Banana 3', description='Google introduces Nano Banana 3 today.',
                     published_at='2026-12-08T15:00:00+00:00', publisher='Google', lab='Google', official=True,
                     url='https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/')], 1


class FixtureMassive:
    def watchlist_candidates(self, _symbols):
        return balanced_rows, False


def selection(index, candidate):
    return dict(source_ids=[index], event_source_id=index, event_key=f'event {index}',
                event_quote=candidate['description'], tickers=candidate['tickers'], headline=candidate['title'],
                summary=candidate['description'], why='The event may affect operations.')


def read_news(*args, **kwargs):
    return {'status': 'OK', 'results': limit_rows if mode == 'limit' else rows}


feed = StockNews(key=lambda: 'fixture', now=lambda: NOW, read=read_news)


def model_source(url):
    if url.endswith('/model-cards-amazon.md'):
        return '| [Amazon Ergo-1.0](model-card-amazon-ergo-1-0.md) | An Amazon reasoning model. |'
    if url.endswith('/model-card-amazon-ergo-1-0.md'):
        return '+ **Model launch date:** December 1, 2026'
    if url == 'https://openai.com/news/rss.xml':
        return '''<rss><channel><item><title>Introducing GPT‑6.3 Astra</title><category>Product</category>
            <link>https://openai.com/index/introducing-gpt-6-3-astra</link><description>A new flagship model.</description>
            <pubDate>Fri, 11 Dec 2026 19:00:00 GMT</pubDate></item></channel></rss>'''
    if url.startswith('https://help.openai.com/'):
        return '<h1>December 11, 2026</h1><h2>GPT-6.3 Astra in ChatGPT</h2><p>Now available to subscribers.</p>'
    raise ResearchUnavailable('fixture_source_unavailable')


def provider(symbols):
    if mode == 'openai-releases':
        class Releases:
            def snapshot(self, labs, *, recheck=False):
                return [dict(title=title, description='We are rolling out this feature today.', url=url,
                             published_at='2026-12-08', official=True, lab='OpenAI', product_release=True,
                             release_name=name, release_note=not name, publisher='OpenAI')
                        for title, url, name in (
                            ('Meet Orchard', 'https://openai.com/index/orchard', 'Orchard'),
                            ('Orchard in ChatGPT', 'https://help.openai.com/notes#orchard', ''),
                            ('Shared workspace', 'https://help.openai.com/notes#workspace', ''))], 0
        return CompanyNews(official=Releases(), massive=FixtureMassive(), now=lambda: NOW).watchlist_candidates(symbols)
    if mode == 'priority-launch':
        return priority_rows, False
    if mode == 'verified':
        return [row for row in verification_rows if symbols.intersection(row['tickers'])], True, dict(
            watched=43, filings_checked=42, researched=37, issuer_checked=3, unchecked=[])
    if mode == 'balanced':
        return CompanyNews(official=FixtureOfficial(), massive=FixtureMassive(), now=lambda: NOW).watchlist_candidates(symbols)
    if mode == 'unavailable':
        raise ResearchUnavailable('fixture_unavailable')
    candidates, partial = feed.watchlist_candidates(symbols)
    candidates = [dict(row, trust='reporting') for row in candidates]
    return candidates, partial or mode == 'partial-empty'


def rank(candidates):
    if mode in ('priority-launch', 'openai-releases'):
        raise ResearchUnavailable('fixture_editor_unavailable')
    if mode == 'verified':
        return [selection(0, candidates[0])]
    if mode == 'balanced':
        ranked = [selection(index, item) for index, item in enumerate(candidates)]
        ranked[3]['event_key'] = ranked[2]['event_key']
        return [*ranked[1:], ranked[0]]
    if mode == 'limit':
        assert len(candidates) == len(limit_rows)
        ranked = [{key: value for key, value in selection(index, item).items() if key not in watchlist_news.DETAIL_FIELDS}
                  for index, item in enumerate(candidates)]
        # Four repeated nominations should leave room for four distinct reserves.
        return [*ranked[:4], *ranked[:4], *ranked[4:]]
    assert [item['title'] for item in candidates] == [row['title'] for row in rows[:3]]
    if mode in ('empty', 'partial-empty'):
        return []
    return [dict(source_ids=[0, 1], event_source_id=0, event_key='apple acquisition',
                 event_quote=candidates[0]['description'], tickers=['AAPL'], headline='Apple agrees to acquire a supplier',
                 summary='Apple agreed to acquire a supplier. The announcement identifies the agreement and describes '
                         'the scope of the proposed transaction. It leaves several ordinary closing conditions open. '
                         'The filing confirms that regulatory approval is still pending. Readers should treat the two '
                         'publisher links as accounts of the same agreement and follow subsequent filings for updates.',
                 why='The acquisition could affect sourcing costs and supplier relationships over time. The published '
                     'documents describe the proposed transaction and provide a starting point for checking the impact. '
                     'The effects on operations and the timing of any integration remain uncertain while the agreement '
                     'is subject to review.',
                 watch='Regulatory approval is still pending. Watch for a formal approval, a change in the conditions, '
                       'or a revised closing timetable. The original announcement and the transaction filing provide '
                       'separate records to compare with the next company update.')]


def weekend_read(url):
    # Reconstruct the source formats and preserve the observed publication times.
    if 'jnj.com' in url:
        return f"""<rss><channel><item>
        <title>Johnson &amp; Johnson reports new results with TECVAYLI (teclistamab) plus TALVEY versus standard of care</title>
        <pubDate>Sat, 12 Dec 2026 13:30:43 GMT</pubDate>
        <link>https://www.jnj.com{JNJ_PATH}</link>
        <description>Phase 3 myeloma data showed improved progression-free and overall survival.</description>
        </item></channel></rss>"""
    if url.endswith(NVIDIA_PATH):
        return """<script type="application/ld+json">
        {"@type":"NewsArticle","headline":"Nvidia unveils plan for regional cloud providers",
         "description":"Nvidia plans to hold ownership of some systems.","datePublished":"2026-12-10T19:17:01Z"}
        </script><p>Nvidia announced Thursday that it planned to retain ownership of systems supplied to regional cloud providers.</p>"""
    if url.endswith('/technology/2026/12/10'):
        return f'<a href="{NVIDIA_PATH}">Original reporting</a>'
    raise ResearchUnavailable('fixture_source_unavailable')


def weekend_provider(symbols):
    article_attempts = 0

    def intermittent_read(url):
        nonlocal article_attempts
        if url.endswith(NVIDIA_PATH):
            article_attempts += 1
            if article_attempts == 1:
                raise ResearchUnavailable('fixture_article_retry')
        return weekend_read(url)

    research = WatchlistResearch(now=lambda: WEEKEND, broad=lambda _: ([], False),
        filings=lambda requested, _: ([], requested),
        search=lambda group, _: ([CVS_RESULT] if 'CVS' in group else [], set(group)),
        issuer=partial(issuer_news, read=weekend_read),
        scout=partial(search_sector, read=intermittent_read))
    return research.candidates(symbols)


def unavailable_editor(_):
    raise ResearchUnavailable('fixture_editor_unavailable')


def reply(instructions, messages):
    assert 'Company Reporter' in instructions
    assert 'https://example.com/news/merger' in messages[0]['content']
    assert 'Routine market commentary' not in messages[0]['content']
    if len(messages) > 2:
        assert 'What was confirmed?' in messages[1]['content']
    chat_turns.append(messages)
    return 'The fixture filing says regulatory approval is pending.'


class StoryVoiceProvider:
    mode = 'mocked'

    def create(self, sdp, record, *, story):
        assert record is None
        voice_offers.append(configuration(None, story=story))
        return dict(session=dict(id='fixture-story-voice'), transport=dict(type='webrtc', sdp=sdp))


app.state.voice_provider = StoryVoiceProvider()


def reset_service():
    global feed
    feed.requests.clear()
    if mode == 'weekend-before':
        tickers = ['LAES', 'NTDOY', 'GOOG', 'MRNA', 'MRK', 'AXP', 'WM']
        sources = [dict(title=f'Earlier material update for {ticker}', description=f'{ticker} confirmed the update.',
                        tickers=[ticker], trust='primary', publisher='Earlier Fixture',
                        url=f'https://www.example.com/{ticker}', published_at='2026-12-11',
                        confirmed_event_at='2026-12-11') for ticker in tickers]
        watchlist_news.service = watchlist_news.WatchlistNews(
            provider=lambda _: (sources, False),
            rank=lambda candidates: [selection(index, item) for index, item in enumerate(candidates)],
            clock=lambda: clock, now=lambda: WEEKEND - timedelta(minutes=20))
        return
    if mode == 'weekend':
        watchlist_news.service = watchlist_news.WatchlistNews(
            provider=weekend_provider, rank=unavailable_editor, clock=lambda: clock, now=lambda: WEEKEND)
        return
    scan, editor, now = provider, rank, lambda: NOW
    if mode in ('ergo-launch', 'astra-launch'):
        stamp = datetime(2026, 12, 2 if mode == 'ergo-launch' else 12, 12, tzinfo=UTC)
        now = lambda: stamp
        scan = CompanyNews(official=OfficialAINews(read=model_source), massive=FixtureMassive(), now=now).watchlist_candidates
        editor = unavailable_editor
    watchlist_news.service = watchlist_news.WatchlistNews(
        provider=scan, rank=editor, reply=reply,
        summarize=lambda item: dict(summary=item['sources'][0]['description'], why='The event may affect operations.', watch=''),
        clock=lambda: clock, now=now)


reset_service()


@app.post('/api/fixture/watchlist-news/{setting}')
def configure(setting: str, seed: bool = True):
    global mode
    assert setting in ('selected', 'limit', 'empty', 'partial-empty', 'unavailable', 'balanced', 'verified',
                       'priority-launch', 'weekend', 'weekend-before', 'openai-releases', 'ergo-launch', 'astra-launch')
    with settings_lock:
        mode = setting
        if setting != 'weekend':
            # Each synthetic scenario begins with its own briefing and reader state.
            with sqlite3.connect(app.state.indicator_store.path) as db:
                for table in ('watchlist_story_details', 'watchlist_news_cache'):
                    if db.execute('SELECT 1 FROM sqlite_master WHERE name=?', (table,)).fetchone():
                        db.execute(f'DELETE FROM {table}')
        reset_service()
        if seed and setting != 'weekend':
            store = app.state.indicator_store
            watchlist_news.service.briefing(store.starred_charts(), database=store.path, manual=True)
        voice_offers.clear()
        chat_turns.clear()
    return {'status': setting}


@app.get('/api/fixture/watchlist-news-chat')
def chat_evidence():
    return dict(voice_offers=voice_offers, chat_turns=chat_turns)
