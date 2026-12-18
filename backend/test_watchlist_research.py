"""Primary-source coverage, freshness and research evidence validation."""

from datetime import datetime, UTC
from unittest import TestCase
from unittest.mock import Mock, patch

from backend.watchlist_disclosures import DisclosureScan, disclosures
from backend.watchlist_issuer_news import cards, issuer_news, wire_earnings
from backend.watchlist_news import selected_stories
from backend.watchlist_research import WatchlistResearch, evidence_excerpt, quarterly_results_dated, same_filing
from backend.watchlist_digest import CLOSER, digest_reports
from backend.watchlist_public_sources import PUBLISHERS, filing_evidence, reporting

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

    def test_public_reporting_requires_a_current_publisher_link_and_names_the_stock(self):
        def item(host, path, title, day):
            return (f'<item><link>https://{host}/{path}</link><title>{title}</title>'
                    f'<pubDate>{day} Dec 2026 12:00:00 GMT</pubDate></item>')

        body = '<rss><channel>' + ''.join([item('www.axios.com', 'story', 'Apple announces a launch', 9),
            item('example.net', 'foreign', 'Apple rose', 9), item('www.axios.com', 'stale', 'Apple agrees', 1),
            item('www.axios.com', 'unrelated', 'Nintendo shares', 9)]) + '</channel></rss>'
        rows, tickers = reporting(('AAPL', 'AMD'), NOW, read=lambda url: body if url == PUBLISHERS[0][2] else '<rss/>')
        self.assertEqual(tickers, {'AAPL'})
        self.assertEqual([r['url'] for r in rows], ['https://www.axios.com/story'])
        self.assertNotIn('confirmed_event_at', rows[0])
        self.assertIsNone(reporting(('AAPL',), NOW, read=lambda _: '<!DOCTYPE rss><rss/>'))

    def test_digest_requires_matching_original_date_url_and_article_text(self):
        link = 'https://www.axios.com/2026/12/09/acme-launch'
        issue = CLOSER + '-12345678-1234-1234-1234-123456789abc'
        lead = 'Acme is launching a satellite.'
        page = ('"publishedDate":"2026-12-09T22:00:00Z","permalink":"' + issue
                + f'"<p>{lead} (<a href="{link}">Axios</a>)</p>')
        source = ('<script type="application/ld+json">{"@type":"NewsArticle","headline":"Acme launch",'
                  '"datePublished":"2026-12-09T21:00:00Z","url":"' + link + '"}</script><p>' + lead + '</p>')
        def run(digest, article):
            return digest_reports({'ACME': {'acme'}}, NOW, {CLOSER: digest, link: article}.__getitem__)
        row, = run(page, source)
        self.assertEqual((row['url'], row['corroboration']['url']), (link, issue))
        self.assertEqual(row['confirmed_event_at'], '2026-12-09T21:00:00Z')
        for wrong in (source.replace(lead, 'Different event'), source.replace(link, link + 's'),
                      source.replace('21:00', '23:00'), source.replace('12-09', '11-01')):
            self.assertEqual(run(page, wrong), [])
        self.assertEqual(run(page.replace('22:00:00Z', 'bad'), source), [])
        self.assertEqual(run(page.replace('www.axios.com/2026/', 'example.com/2026/'), source), [])

    def test_capital_evidence_matches_the_exact_primary_document_and_form(self):
        folder = 'https://www.sec.gov/Archives/edgar/data/123/000000012326000045/'
        filing = dict(tickers=['AMD'], url=folder + 'proxy.htm', filing_form='PRE 14A', confirmed_event_at=NOW.isoformat())
        hit = {'_id': '0000000123-26-000045:proxy.htm', '_source': {'form': 'PRE 14A'}}
        request = Mock(return_value={'hits': {'hits': [hit]}})
        filings = [filing, dict(filing, url=folder + 'exhibit.htm'), dict(filing, filing_form='DEF 14A'),
                   dict(filing, tickers=['NVDA'])]
        rows, tickers = filing_evidence({'AMD'}, NOW, filings, request=request)
        self.assertEqual([r['url'] for r in rows], [filing['url']])
        self.assertEqual(tickers, {'AMD'})
        self.assertIn('increasing authorized common shares', rows[0]['title'])
        self.assertIn('ciks=0000000123', request.call_args.args[0])

    def test_figma_groups_releases_using_the_per_article_publication_date(self):
        def article(tag, title, date):
            return f'<article><time dateTime="{date}"></time><span>{tag}</span><h2>{title}</h2><p>Details</p></article>'
        page = (article('New release', 'Canvas tools', 'Dec 9, 2026') + article('New release', 'Mobile tools', 'Dec 9, 2026')
                + article('Webinar', 'Tips and tricks', 'Dec 9, 2026') + article('New release', 'Old tools', 'Nov 5, 2026'))
        first, old = cards('FIG', 'https://www.figma.com/release-notes/', page)
        self.assertEqual((first[0], first[3]), ('Figma releases Canvas tools and Mobile tools', '2026-12-09'))
        self.assertEqual(old[3], '2026-11-05')

    def test_verified_exhibit_must_share_original_sec_accession(self):
        filing = 'https://www.sec.gov/Archives/edgar/data/1730168/000173016826000089/avgo-20261209.htm'
        exhibit = 'https://www.sec.gov/Archives/edgar/data/1730168/000173016826000089/avgo-11012026x8kxex99.htm'
        self.assertTrue(same_filing(filing, exhibit))
        self.assertFalse(same_filing(filing, exhibit.replace('000089', '000090')))
        self.assertFalse(same_filing(filing, exhibit.replace('www.sec.gov', 'example.com')))

    def test_research_quarterly_pdf_requires_a_same_day_issuer_earnings_filing(self):
        source = dict(url='https://www.cvshealth.com/earnings.pdf', tickers=['CVS'], event_kind='guidance',
                      title='CVS raises adjusted EPS guidance', description='The third quarter results included an updated outlook.',
                      confirmed_event_at='2026-12-11')
        filing = dict(tickers=['CVS'], filing_items=['2.02'], confirmed_event_at='2026-11-04T12:00:00Z')
        self.assertFalse(quarterly_results_dated(source, [filing]))
        current = dict(filing, confirmed_event_at='2026-12-11T12:00:00Z')
        self.assertFalse(quarterly_results_dated(source, [dict(current, tickers=['GE'])]))
        self.assertFalse(quarterly_results_dated(source, [dict(current, filing_items=['8.01'])]))
        self.assertTrue(quarterly_results_dated(source, [current]))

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
        self.assertEqual(service.candidates({'AVGO', 'NTDOY'}, starred={'NTDOY'})[1:],
                         (True, dict(watched=2, filings_checked=1, researched=0, issuer_checked=0, unchecked=['NTDOY'])))
        service.candidates({'AVGO', 'NTDOY'}, starred={'NTDOY'})
        self.assertEqual(len(attempts), 1)
        clock[0] += 181
        self.assertEqual(service.candidates({'AVGO', 'NTDOY'}, starred={'NTDOY'})[1:],
                         (True, dict(watched=2, filings_checked=1, researched=1, issuer_checked=0, unchecked=[])))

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
