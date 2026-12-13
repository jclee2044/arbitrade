"""Primary-source coverage, freshness and research evidence validation."""

from datetime import datetime, UTC
from unittest import TestCase
from unittest.mock import patch

from backend.watchlist_disclosures import DisclosureScan, disclosures
from backend.watchlist_issuer_news import issuer_news, wire_earnings
from backend.watchlist_news import selected_stories
from backend.watchlist_research import WatchlistResearch, evidence_excerpt, same_filing, source_link, verified_results

NOW = datetime(2026, 12, 10, 2, tzinfo=UTC)


class WatchlistResearchTests(TestCase):
    def test_latest_filing_replaces_delay_and_results_are_kept_without_editor(self):
        recent = dict(form=['10-Q', 'NT 10-Q'], reportDate=['2026-10-25', '2026-12-04'],
                      acceptanceDateTime=['2026-12-09T21:41:29Z', '2026-12-04T21:45:13Z'],
                      accessionNumber=['0001045810-26-000101', '0001045810-26-000095'],
                      primaryDocument=['nvda-20261025.htm', 'q3fy27nt10-q.htm'], items=['', ''])
        nvidia = disclosures(recent, 'NVDA', 'NVIDIA', 1045810, NOW)
        self.assertEqual(len(nvidia), 1)
        self.assertTrue(nvidia[0]['resolves_delay'])
        broadcom = disclosures(dict(form=['8-K'], reportDate=['2026-12-09'],
            acceptanceDateTime=['2026-12-09T21:17:56Z'], accessionNumber=['0001730168-26-000089'],
            primaryDocument=['avgo-20261209.htm'], items=['2.02,8.01,9.01']), 'AVGO', 'Broadcom', 1730168, NOW)
        report = dict(title='NVIDIA still faces a delayed 10-Q', description='On December 8 the expected report remained unfiled.',
                      publisher='AP', tickers=['NVDA'], published_at='2026-12-08T17:00:00Z', url='https://apnews.com/article/example')
        opinion = dict(report, title='What I would do with NVIDIA stock', url='https://www.fool.com/example')
        ranked = [dict(source_ids=[i], event_source_id=i, event_quote=row['description'], event_key=row['title'],
                       headline=row['title'], summary=row['description'], why='An update.', tickers=row['tickers'])
                  for i, row in enumerate((report, opinion))]
        out = selected_stories(ranked, [report, opinion, *nvidia, *broadcom], NOW)
        self.assertEqual([row['headline'] for row in out], [nvidia[0]['title'], broadcom[0]['title']])

    def test_source_must_be_consulted_trusted_and_recent(self):
        candidate = dict(tickers=['LAES'], title='SEALSQ signed a development agreement', kind='transaction',
                         url='https://www.sealsq.com/investors/news/story?utm_source=feed',
                         event_at='2026-12-09', published_at='2026-12-09', evidence='The agreement was signed on December 9.')
        consulted = {source_link(candidate['url']), 'https://www.fool.com/story', 'https://www.apple.com/not-sealsq'}
        invented = dict(candidate, url='https://www.sealsq.com/inventors/a-guess')
        old = dict(candidate, event_at='2026-11-25')
        unrelated = dict(candidate, url='https://www.apple.com/not-sealsq')
        opinion = dict(candidate, url='https://www.fool.com/story')
        actual = verified_results([invented, old, unrelated, opinion, candidate], consulted, {'LAES'}, NOW)
        self.assertEqual(len(actual), 1)
        self.assertEqual(actual[0]['trust'], 'primary')
        self.assertEqual(actual[0]['url'], 'https://www.sealsq.com/investors/news/story')

    def test_verified_exhibit_must_share_original_sec_accession(self):
        filing = 'https://www.sec.gov/Archives/edgar/data/1730168/000173016826000089/avgo-20261209.htm'
        exhibit = 'https://www.sec.gov/Archives/edgar/data/1730168/000173016826000089/avgo-11012026x8kxex99.htm'
        self.assertTrue(same_filing(filing, exhibit))
        self.assertFalse(same_filing(filing, exhibit.replace('000089', '000090')))
        self.assertFalse(same_filing(filing, exhibit.replace('www.sec.gov', 'example.com')))

    def test_evidence_size_limit_preserves_complete_sentences(self):
        text = 'Revenue was $35.4 billion. The detailed outlook followed the quarter end.'
        self.assertEqual(evidence_excerpt(text, limit=45), 'Revenue was $35.4 billion.')

    def test_earnings_wire_requires_matching_issuer_and_ticker(self):
        url = 'https://www.prnewswire.com/news-releases/broadcom-results-123.html'
        page = '''{"datePublished":"2026-12-09T21:15:00Z"}<p>SOURCE Broadcom Inc.</p>
            <p>Broadcom Inc. (Nasdaq: AVGO) reported results.</p>
            <li>Revenue of $35.4 billion for the fourth quarter, up 97 percent year over year.</li>
            <li>GAAP diluted EPS of $3.22 for the quarter.</li>
            <li>First quarter revenue guidance of approximately $38.7 billion.</li>'''
        source = wire_earnings('AVGO', 'Broadcom Inc.', {url}, NOW, read=lambda _: page)
        self.assertIn('up 97% year over year', source['description'])
        self.assertIn('$38.7 billion', source['description'])
        self.assertIsNone(wire_earnings('NVDA', 'Broadcom Inc.', {url}, NOW, read=lambda _: page))
        listing = 'https://www.prnewswire.com/news/broadcom-inc./'
        pages = {listing: '<a href="/news-releases/broadcom-financial-results-123.html">Results</a>',
                 'https://www.prnewswire.com/news-releases/broadcom-financial-results-123.html': page}
        self.assertIn('$35.4 billion', wire_earnings('AVGO', 'Broadcom Inc.', set(), NOW, read=pages.__getitem__)['description'])

    def test_issuer_feed_skips_nintendo_schedule_and_handles_sealsq_deal(self):
        def read(url):
            if 'nintendo' in url:
                return '<items><item><date_released>2026.12.9</date_released><name_main>Nine Months Earnings Release Schedule</name_main><url>/ir/en/schedule/index.html</url></item></items>'
            if url.endswith('/example'):
                return '<meta property="og:description" content="The company signed a semiconductor development agreement.">'
            return ('<article><h2><a href="/investors/news-releases/example">SEALSQ Signs Long-Term Agreements</a></h2>'
                    '<time datetime="2026-12-09 12:00:00"></time><p class="hs-blog-post-listing__post-description">'
                    'The company signed,</p></article>')
        items, checked = issuer_news({'NTDOY', 'LAES'}, NOW, read=read)
        self.assertEqual(checked, {'NTDOY', 'LAES'})
        self.assertEqual(len(items), 1)
        self.assertTrue(items[0]['issuer_deal'])
        self.assertEqual(items[0]['description'], 'The company signed a semiconductor development agreement.')

    def test_failed_web_search_preserves_confirmed_coverage_and_retries(self):
        attempts, clock = [], [1]

        def search(group, now):
            attempts.append(group)
            return None if len(attempts) == 1 else ([], {'NTDOY'})

        service = WatchlistResearch(broad=lambda _: ([], False), filings=lambda _symbols, _now: ([], {'AVGO'}),
                                    issuer=lambda _symbols, _now: ([], set()), search=search,
                                    clock=lambda: clock[0], now=lambda: NOW)
        self.assertEqual(service.candidates({'AVGO', 'NTDOY'})[1:],
                         (True, dict(watched=2, filings_checked=1, researched=0, issuer_checked=0, unchecked=['NTDOY'])))
        service.candidates({'AVGO', 'NTDOY'})
        self.assertEqual(len(attempts), 1)
        clock[0] += 181
        self.assertEqual(service.candidates({'AVGO', 'NTDOY'})[1:],
                         (False, dict(watched=2, filings_checked=1, researched=1, issuer_checked=0, unchecked=[])))

    def test_disclosure_scan_retries_only_missing_issuers_once(self):
        class Filings:
            def tickers(self, _hour):
                return {}

        calls = []

        def issuer(symbol, _cik, _now):
            calls.append(symbol)
            return None if symbol == 'AVGO' and calls.count('AVGO') == 1 else []

        scan = DisclosureScan(Filings())
        with patch.object(scan, 'issuer', side_effect=issuer):
            self.assertEqual(scan.get({'AVGO', 'NVDA'}, NOW), ([], {'AVGO', 'NVDA'}))
        self.assertEqual(calls.count('AVGO'), 2)
        self.assertEqual(calls.count('NVDA'), 1)

    def test_verified_issuer_earnings_fill_a_gap_when_edgar_is_down(self):
        source = dict(title='Broadcom quarterly earnings', description='Quarterly revenue was $35.4 billion.',
                      tickers=['AVGO'], trust='primary', issuer_wire=True, publisher='Broadcom via PR Newswire',
                      url='https://www.prnewswire.com/news-releases/broadcom-results-123.html',
                      published_at='2026-12-09T21:15:00Z', confirmed_event_at='2026-12-09T21:15:00Z')
        service = WatchlistResearch(broad=lambda _: ([], True), filings=lambda _symbols, _now: ([], set()),
                                    issuer=lambda _symbols, _now: ([], set()), search=lambda *_: None, now=lambda: NOW)
        with patch('backend.watchlist_research.wire_earnings', return_value=source):
            candidates, partial, coverage = service.candidates({'AVGO'})
        self.assertTrue(partial)
        self.assertEqual(coverage['filings_checked'], 0)
        self.assertEqual(coverage['unchecked'], [])
        self.assertEqual(selected_stories([], candidates, NOW)[0]['summary'], source['description'])
