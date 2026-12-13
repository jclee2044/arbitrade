"""Official source retrieval, topic matching and graceful partial coverage."""

from datetime import UTC, datetime
from unittest import TestCase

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
            def snapshot(self, labs):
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
