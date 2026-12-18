"""Official source retrieval, topic matching and graceful partial coverage."""

from datetime import UTC, datetime
from unittest import TestCase
from unittest.mock import Mock

from backend.company_news import CompanyNews
from backend.official_ai_news import OfficialAINews, PUBLICATIONS, parse_changelog, parse_rss
from backend.stock_research_data import ResearchUnavailable


NOW = datetime(2026, 12, 9, 23, tzinfo=UTC)
GOOGLE = PUBLICATIONS[0]
RSS = '''<rss><channel>
<item><title>Introducing Nano Banana 3</title><description>Our new AI image model.</description>
<link>https://blog.google/nano-banana-3/</link><pubDate>Tue, 08 Dec 2026 17:00:00 +0000</pubDate></item>
<item><title>Untrusted link</title><link>https://example.com/false</link>
<pubDate>Tue, 08 Dec 2026 17:00:00 +0000</pubDate></item></channel></rss>'''


class Provider:
    def __init__(self):
        self.calls = []

    def get(self, ticker, days=7):
        self.calls.append((ticker, days))
        return dict(status='ok', sources=[dict(title='General market roundup', url='https://example.com/routine')])

    def watchlist_candidates(self, symbols):
        raise ResearchUnavailable('rate_limited')


class CompanyNewsTests(TestCase):
    def test_topic_overrides_chart_and_filters_unrelated_massive_sources(self):
        provider = Provider()
        official = OfficialAINews(read=lambda _url: RSS)
        result = CompanyNews(official=official, massive=provider, now=lambda: NOW).get('IBM', query='Nano Banana')
        self.assertEqual(result['ticker'], 'GOOG')
        self.assertEqual(provider.calls, [('GOOG', 7)])
        self.assertEqual(result['status'], 'partial')  # RSS fixture intentionally has no release notes.
        self.assertEqual([row['title'] for row in result['sources']], ['Introducing Nano Banana 3'])

    def test_private_lab_uses_no_ticker_feed_and_requires_watched_relationship_for_briefing(self):
        publication = dict(lab='Anthropic', official=True, title='Claude 9', description='A new model.',
                           published_at='2026-12-08T17:00:00+00:00', publisher='Anthropic',
                           url='https://www.anthropic.com/news/claude-9')

        class Official:
            def snapshot(self, labs, *, recheck=False):
                assert 'Anthropic' in labs
                return [publication], 0

        provider = Provider()
        service = CompanyNews(official=Official(), massive=provider, now=lambda: NOW)
        self.assertEqual(service.get('IBM', query='Claude 9')['sources'], [publication])
        publication['description'] = 'We are releasing a tool called Project Orchard.'
        self.assertEqual(service.get('GOOG', query='Project Orchard')['ticker'], 'Anthropic')
        self.assertEqual(provider.calls, [])
        self.assertEqual(service.watchlist_candidates({'AMZN'}), ([], True))
        publication['description'] = 'Anthropic is bringing the model to Amazon Bedrock in a new partnership.'
        candidates, partial = service.watchlist_candidates({'AMZN'})
        self.assertEqual(candidates[0]['tickers'], ['AMZN'])
        self.assertTrue(partial)

    def test_official_entries_survive_massive_failure_and_cache_retry(self):
        clock = [100]
        calls = []

        def read(url):
            calls.append(url)
            if clock[0] > 100:
                raise ResearchUnavailable('fixture_offline')
            return RSS

        official = OfficialAINews(read=read, clock=lambda: clock[0])
        rows, failures = official.snapshot(['Google'])
        self.assertEqual(len(rows), 1)
        self.assertEqual(failures, 1)
        self.assertEqual(official.snapshot(['Google']), (rows, failures))
        self.assertEqual(len(calls), 3)
        clock[0] += 901
        self.assertEqual(official.snapshot(['Google']), (rows, 3))
        clock[0] += 121
        self.assertEqual(official.snapshot(['Google']), ([], 3))

    def test_standalone_openai_releases_require_dated_product_evidence(self):
        rss = '''<rss><channel><item><title>Meet Orchard</title><description>A new tool.</description>
            <category>Product</category><link>https://openai.com/index/orchard</link>
            <pubDate>Tue, 08 Dec 2026 17:00:00 GMT</pubDate></item></channel></rss>'''
        notes = '''<h1>December 8, 2026</h1><h2>Shared workspace</h2><p>One view for work.</p>
            <p>It is rolling out today.</p><h2>Orchard in ChatGPT</h2><p>Now available to subscribers.</p>
            <h2>Bug fixes</h2><p>Now available.</p><h1>December 1, 2026</h1>
            <h2>Old launch</h2><p>Now available everywhere.</p>'''
        def read(url):
            if url.startswith('https://help.openai.com/'):
                return notes
            if url == 'https://openai.com/news/rss.xml':
                return rss.replace('</channel>', rss[rss.index('<item>'):rss.index('</channel>')]
                                   .replace('Product', 'Research').replace('Orchard', 'Paper') + '</channel>')
            raise ResearchUnavailable('fixture')
        service = CompanyNews(official=OfficialAINews(read=read), massive=Provider(), now=lambda: NOW)
        rows, _ = service.watchlist_candidates({'MSFT'})
        self.assertEqual([r['title'] for r in rows], ['Meet Orchard', 'Shared workspace', 'Orchard in ChatGPT'])
        self.assertTrue(all(r['subject'] == 'OpenAI' and r['tickers'] == [] for r in rows))
        self.assertEqual(len({r['url'] for r in rows}), 3)

    def test_amazon_catalog_checks_new_cards_and_ages_launches_by_the_model_date(self):
        from backend.watchlist_news import selected_stories
        index = next(s.url for s in PUBLICATIONS if s.lab == 'Amazon')
        catalog = ['| [Amazon Ergo-1.0](model-card-amazon-ergo-1-0.md) | Open-weight reasoning model. |',
                   '| [Old model](model-card-amazon-old.md) | Old model with an updated description. |',
                   '| [Unknown](model-card-amazon-unknown.md) | No launch date. |',
                   '| [Outside](https://example.com/model-card-amazon-fake.md) | Unverified model. |']
        calls = []
        def read(url):
            if url == index:
                return '\n'.join(catalog)
            calls.append(url)
            if url.endswith('ergo-1-0.md'):
                return '+ **Model launch date:** December 1, 2026'
            if url.endswith('old.md'):
                return '+ **Model launch date:** Oct 5, 2025'
            if url.endswith('unknown.md'):
                return '+ **Last updated:** December 2, 2026'
            raise ResearchUnavailable('offline')
        clock = [datetime(2026, 12, 2, 12, tzinfo=UTC)]
        source = OfficialAINews(read=read)
        market = Mock()
        market.watchlist_candidates.return_value = ([], False)
        service = CompanyNews(official=source, massive=market, now=lambda: clock[0])
        rows, _ = service.watchlist_candidates({'AMZN'})
        [story] = selected_stories([], rows, clock[0])
        self.assertEqual((story['headline'], story['tickers'], story['event_at']),
                         ('Amazon introduces Ergo-1.0', ['AMZN'], '2026-12-01'))
        self.assertFalse(any('example.com' in call for call in calls))
        calls.clear()
        catalog.append('| [New model](model-card-amazon-next.md) | New catalog entry. |')
        # A failed card marks partial coverage and the known launch remains available.
        retained, failed = source.snapshot(['Amazon'], recheck=True)
        self.assertEqual(failed, 1)
        self.assertEqual([url.rsplit('/', 1)[-1] for url in calls], ['model-card-amazon-next.md'])
        self.assertIn('Amazon Ergo-1.0', [r['title'] for r in retained])
        clock[0] = datetime(2026, 12, 15, 12, tzinfo=UTC)
        self.assertEqual(service.watchlist_candidates({'AMZN'})[0], [])
        clock[0] = datetime(2026, 12, 2, 12, tzinfo=UTC)
        self.assertEqual(service.watchlist_candidates({'MSFT'})[0], [])

    def test_named_model_introduction_requires_newsroom_evidence(self):
        source = next(s for s in PUBLICATIONS if s.lab == 'OpenAI' and s.format == 'rss')
        rss = '''<rss><channel><item><title>Introducing GPT‑6.3 Astra</title><category>Product</category>
            <link>https://openai.com/index/introducing-gpt-6-3-astra</link>
            <pubDate>Fri, 11 Dec 2026 19:00:00 GMT</pubDate></item></channel></rss>'''
        self.assertTrue(next(parse_rss(source, rss))['model_release'])
        self.assertNotIn('model_release', next(parse_rss(source, rss.replace('Product', 'Research'))))
        self.assertNotIn('model_release', next(parse_rss(source, rss.replace('Astra</title>', 'Astra SDK</title>'))))

    def test_manual_official_feed_recheck_surfaces_a_new_title_inside_the_cache_window(self):
        body = [RSS]
        official = OfficialAINews(read=lambda _: body[0], clock=lambda: 100)
        saved, _ = official.snapshot(['Google'])
        body[0] = body[0].replace(saved[0]['title'], 'New release from Google')
        self.assertEqual(official.snapshot(['Google'])[0], saved)
        updated, _ = official.snapshot(['Google'], recheck=True)
        self.assertEqual(updated[0]['title'], 'New release from Google')

    def test_rss_rejects_entities_and_changelog_retains_event_date_and_body(self):
        with self.assertRaises(ResearchUnavailable):
            list(parse_rss(GOOGLE, '<!DOCTYPE rss [<!ENTITY unsafe SYSTEM "file:///tmp/example">]><rss/>'))
        sources = [source for source in PUBLICATIONS if source.name == 'Gemini API']
        rows = list(parse_changelog(sources[0], '''## December 8, 2026  {% id="12-08-2026" %}
*   **Gemini Nano Banana 3**: Released on the API with support for
    transparent image backgrounds.
'''))
        self.assertEqual(rows[0]['title'], 'Gemini Nano Banana 3')
        self.assertEqual(rows[0]['published_at'], '2026-12-08')
        self.assertIn('transparent image backgrounds', rows[0]['description'])
