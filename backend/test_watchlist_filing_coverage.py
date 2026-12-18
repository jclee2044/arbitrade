"""Filing attribution and material issuer news at historical cutoffs."""
from datetime import UTC, datetime
from unittest import TestCase

from backend.stock_research_data import ResearchUnavailable
from backend.watchlist_filing_text import filing_fact, filing_reader
from backend.watchlist_issuer_archives import entries
from backend.watchlist_news import selected_stories

NOW = datetime(2026, 11, 10, 14, tzinfo=UTC)
FOLDER = 'https://www.sec.gov/Archives/edgar/data/123/000000012326000045/'
MAIN, EXHIBIT = FOLDER + 'amend.htm', FOLDER + 'release.htm'
FILING = dict(url=MAIN, tickers=['TEST'], filing_items=['5.02'], filing_form='8-K/A',
              confirmed_event_at=NOW.isoformat())
LIST = ('<article><span class="feed-card-kind">Form 8-K/A</span><time datetime="' + NOW.isoformat()
        + '"></time><a class="feed-link" href="/sec-filings/TEST/test.html">Editor headline</a></article>')
MIRROR = ('Mirror headline outside document<div class="wrapper" id="filing-content-wrapper">Filed body'
          '<!-- BEGIN EXHIBIT: EX-99.1 -->Filed exhibit<!-- END EXHIBIT: EX-99.1 --></div>'
          '<div class="filing-source-link"><a class="filing-external-link" href="' + MAIN
          + '">Original</a><a class="exhibit-link" href="' + EXHIBIT + '" title="EX-99.1">Exhibit</a></div>')


def mirrored(listing=LIST, page=MIRROR):
    def read(url):
        if url == MAIN:
            raise ResearchUnavailable('blocked')
        if url == 'https://www.stocktitan.net/sec-filings/TEST/':
            return listing
        if url == 'https://www.stocktitan.net/sec-filings/TEST/test.html':
            return page
        raise AssertionError(url)
    return dict(filing_reader(read)(FILING))


class FilingCoverageTests(TestCase):
    def test_exact_mirror_identity_and_filed_sections(self):
        self.assertEqual(mirrored(), {MAIN: 'Filed body', EXHIBIT: 'Filed exhibit'})
        self.assertEqual(mirrored(page=MIRROR.replace(MAIN, FOLDER + 'wrong.htm')), {})
        self.assertEqual(mirrored(listing=LIST.replace('14:00', '13:59')), {})
        self.assertEqual(mirrored(listing=LIST.replace('8-K/A', '8-K')), {})
        self.assertEqual(mirrored(listing=LIST.replace('/TEST/', '/OTHER/')), {})
        self.assertEqual(mirrored(page=MIRROR.replace(EXHIBIT, EXHIBIT.replace('000045', '000046'))),
                         {MAIN: 'Filed body'})

    def test_primary_exhibit_links_require_same_accession(self):
        content = '<a href="release.htm">99.1</a><a href="../other/news.htm">Press release</a>'
        self.assertEqual(dict(filing_reader({MAIN: content, EXHIBIT: 'Exhibit'}.__getitem__)(FILING))[EXHIBIT], 'Exhibit')

    def test_share_receipt_requires_completed_issuance_and_amount_confirmation(self):
        conditional = ('Receipt of Additional Example Holdings Ordinary Shares Pursuant to Agreement. '
                       'Subject to a maximum issuance of an additional 23,456 shares. ')
        self.assertIsNone(filing_fact(FILING, conditional))
        received = 'Accordingly, on November 10, Example received such Additional Issuance Shares from Pubco.'
        self.assertNotIn('23,456', filing_fact(FILING, conditional + received)[0])
        self.assertIn('23,456', filing_fact(FILING, conditional + 'The full amount of the Additional Issuance Shares '
                                            'was issuable. ' + received)[0])

    def test_compensation_has_no_unverified_role_and_guidance_requires_a_range(self):
        text = 'Mr. Stone’s annual base salary will be $1.24 million.'
        self.assertNotIn('CEO', filing_fact(FILING, text)[0])
        self.assertIsNone(filing_fact(dict(FILING, filing_items=[]), text))
        self.assertIsNone(filing_fact(FILING, 'See the risks described in the 2027 financial guidance.'))
        self.assertIn('3%-5%', filing_fact(FILING, 'Our 2027 financial guidance includes operational sales growth '
                                           'in the range of 3%-5%.')[0])

    def test_merck_rejects_release_published_one_minute_after_cutoff(self):
        link = 'https://www.merck.com/news/company-release/'
        card = ('<div class="d8-result-item"><div class="d8-result-item-date"><a href="' + link
                + '"><p>November 10, 2026</p></a></div><div class="d8-result-item-headline"><a href="'
                + link + '"><p>FDA Accepts New Application</p></a>')
        def read(published):
            return lambda url: card if url.endswith('/media/news/') else '{"datePublished":"' + published + '"}'
        self.assertEqual(list(entries('MRK', NOW, read('2026-11-10T14:01:00Z'))), [])
        row, = entries('MRK', NOW, read('2026-11-10T13:59:00Z'))
        self.assertEqual(row['title'], 'FDA Accepts New Application')

    def test_judged_approval_precedes_readout_for_same_issuer_even_if_editor_prefers_readout(self):
        records = [dict(title=title, event_kind=kind, description=title, trust='primary', url=FOLDER + str(i),
                        publisher='Example', tickers=['TEST'], issuer_catalyst=True, published_at=NOW.isoformat(),
                        confirmed_event_at=NOW.isoformat()) for i, (title, kind) in enumerate([
                            ('Example announces initial trial results', 'clinical_results'),
                            ('Example receives FDA approval for new treatment', 'regulatory'),
                            ('Example announces Phase 3 study results', 'clinical_results')])]
        selected = selected_stories([], records, NOW)
        self.assertEqual([r['headline'] for r in selected], [records[i]['title'] for i in (1, 2, 0)])

    def test_gemini_changelog_requires_an_explicit_release_of_the_named_model(self):
        from backend.official_ai_news import parse_changelog, PUBLICATIONS
        source = next(p for p in PUBLICATIONS if p.lab == 'Google' and p.format == 'notes')
        def parse(action):
            row, = parse_changelog(source, '## November 10, 2026\n* **Gemini Example 4 (gemini-example-4)**: ' + action)
            return row
        self.assertTrue(parse('Released Gemini Example 4 on the Live API.')['product_release'])
        self.assertNotIn('product_release', parse('Released Gemini Other 4 on the Live API.'))
        self.assertNotIn('product_release', parse('Updated pricing on the Live API.'))

    def test_only_honor_list_on_full_day_can_skip_starred_editor_review(self):
        from unittest.mock import patch
        from backend.watchlist_news import WatchlistNews
        def candidate(i, ticker='AAPL'):
            return dict(title=f'Event {i}', description='Company announcement Nov. 10.', tickers=[ticker],
                        publisher='Company', trust='primary', url=f'https://example.com/news/{i}',
                        published_at=NOW.isoformat(), confirmed_event_at=NOW.isoformat())

        rows = [dict(candidate(i), issuer_catalyst=True,
                     event_kind='product') for i in range(14)]
        rows.append(dict(candidate(99, 'NVDA'), recognition_list=True))
        service = WatchlistNews(provider=lambda _: (rows, False), now=lambda: NOW)
        with patch('backend.watchlist_news.model_reply', return_value='{"stories":[]}') as editor:
            service.briefing({'NVDA'}, manual=True)
            editor.assert_not_called()
            del rows[-1]['recognition_list']
            service = WatchlistNews(provider=lambda _: (rows, False), now=lambda: NOW)
            service.briefing({'NVDA'}, manual=True)
            editor.assert_called_once()

    def test_issuer_release_date_is_eligible_without_an_editor(self):
        from backend.watchlist_issuer_news import issuer_news
        feed = ('<items><item><date_released>2026.11.10</date_released>'
                '<name_main>New console edition to be released on March 18, 2027</name_main>'
                '<url>/corporate/release/en/2026/261110.html</url></item></items>')
        rows, _ = issuer_news({'NTDOY'}, NOW, read=lambda _: feed)
        row, = rows
        self.assertEqual(row['event_kind'], 'product')
        story, = selected_stories([], rows, NOW, {'NTDOY'})
        self.assertIn('March 18, 2027', story['headline'])
