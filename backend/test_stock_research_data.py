from datetime import datetime, timedelta, UTC
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from backend import check_earnings_skill
from backend.stock_filings import StockFilings, period_metric
from backend.stock_news import StockNews
from backend.stock_research_data import ResearchUnavailable, read_json


NOW = datetime(2026, 12, 7, 18, tzinfo=UTC)


def news_row(**overrides):
    return dict(id='a', title='AAPL example', published_utc='2026-12-07T17:00:00Z',
                article_url='https://example.com/a', publisher={'name': 'Example'}, tickers=['AAPL']) | overrides


class NewsTests(unittest.TestCase):
    def setUp(self):
        self.clock = Mock(return_value=0)
        self.read = Mock(return_value={'status': 'OK', 'results': [news_row()]})
        self.news = StockNews(key=lambda: 'fixture', read=self.read, now=lambda: NOW, clock=self.clock)

    def test_normalizes_and_deduplicates_with_ticker_and_time_bounds(self):
        self.read.return_value['results'] += [
            news_row(id='b', article_url='https://example.com/a?duplicate=true'),
            news_row(id='c', article_url='https://example.com/b', tickers=['MSFT']),
            news_row(id='d', article_url='https://example.com/c', published_utc='2026-12-08T00:00:00Z'),
            news_row(id='e', article_url='javascript:alert(1)'),
        ]
        result = self.news.get('aapl')
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['sources'], [dict(title='AAPL example', publisher='Example',
                                                url='https://example.com/a', published_at='2026-12-07T17:00:00+00:00')])
        self.assertEqual(self.news.get('AAPL'), result)
        self.read.assert_called_once()
        url, headers = self.read.call_args.args
        self.assertIn('ticker=AAPL', url)
        self.assertIn('published_utc.lte=', url)
        self.assertEqual(headers['Authorization'], 'Bearer fixture')
        self.assertNotIn('fixture', url)

    def test_reports_empty_malformed_and_unconfigured_separately(self):
        self.read.return_value = dict(status='OK', count=0)
        self.assertEqual(self.news.get('AAPL')['status'], 'empty')
        self.read.return_value = dict(status='OK', results={})
        self.assertEqual(self.news.get('MSFT')['error_code'], 'invalid_news_response')
        self.news.key = lambda: ''
        self.assertEqual(self.news.get('AAPL')['error_code'], 'massive_key_not_configured')

    def test_watchlist_candidates_cover_the_last_72_hours(self):
        cutoff = NOW - timedelta(hours=72)
        older = cutoff - timedelta(seconds=1)
        self.read.return_value['results'] = [
            news_row(id=ident, article_url=f'https://example.com/{ident}', published_utc=when.isoformat())
            for ident, when in (
                ('within', NOW - timedelta(hours=60)),
                ('boundary', cutoff),
                ('before', older),
            )
        ]
        candidates, partial = self.news.watchlist_candidates({'AAPL'})
        query = parse_qs(urlsplit(self.read.call_args.args[0]).query)
        self.assertEqual(query['published_utc.gte'], [cutoff.isoformat()])
        self.assertEqual(query['published_utc.lte'], [NOW.isoformat()])
        self.assertEqual([item['url'] for item in candidates], [
            'https://example.com/within', 'https://example.com/boundary',
        ])
        self.assertFalse(partial)

    def test_request_budget_and_stale_fallback(self):
        self.news.get('AAPL')
        self.read.return_value = dict(status='OK', results=[])
        for symbol in ('MSFT', 'AMD', 'NVDA', 'F'):
            self.assertEqual(self.news.get(symbol)['status'], 'empty')
        self.assertEqual(self.news.get('IBM')['error_code'], 'rate_limited')
        self.assertEqual(self.read.call_count, 5)
        self.clock.return_value = 310
        self.read.side_effect = ResearchUnavailable('provider_unreachable')
        self.assertEqual(self.news.get('AAPL')['status'], 'stale')
        self.read.side_effect = ResearchUnavailable('access_denied')
        self.assertEqual(self.news.get('AAPL')['status'], 'unavailable')

    def test_http_error_is_sanitized_without_reading_body(self):
        with patch('backend.stock_research_data.build_opener') as opener:
            for status, expected in ((401, 'access_denied'), (429, 'rate_limited'), (302, 'provider_http_error')):
                opener.return_value.open.side_effect = HTTPError('https://example.com', status, 'provider message', {}, None)
                with self.assertRaisesRegex(ResearchUnavailable, f'^{expected}$'):
                    read_json('https://example.com', {})

    def test_cik_resolution_shares_news_budget_and_caches_verified_reference_rows(self):
        for ticker in ('AAPL', 'MSFT', 'NVDA', 'GOOG'):
            self.news.get(ticker)
        row = dict(ticker='COST', cik='0000909832', locale='us', market='stocks')
        self.read.return_value = dict(status='OK', results=row)
        self.assertEqual(self.news.resolve_cik('COST'), 909832)
        self.assertEqual(self.news.resolve_cik('cost'), 909832)
        self.assertEqual(self.news.get('IBM')['error_code'], 'rate_limited')
        self.assertEqual(self.read.call_count, 5)
        self.assertTrue(self.read.call_args.args[0].endswith('/COST'))
        self.clock.return_value = 60
        with self.assertRaisesRegex(ResearchUnavailable, 'invalid_ticker_reference'):
            self.news.resolve_cik('IBM')


def filing(accession, form, end, filed):
    return dict(accession=accession, form=form, period_end=end, filed_on=filed, kind='periodic',
                url=f'https://www.sec.gov/{accession}')


def measure(record, start, value):
    return dict(accn=record['accession'], form=record['form'], end=record['period_end'], start=start, val=value)


class FilingTests(unittest.TestCase):
    def test_nintendo_issuer_releases_are_distinct_from_sec_company_facts(self):
        provider = StockFilings(read=Mock(return_value={}))
        with patch.object(check_earnings_skill, 'stock_filings', provider):
            answer, evidence = check_earnings_skill.run('/check-earnings ntdoy')
            other, _ = check_earnings_skill.run('/check-earnings UNKNOWN')
        self.assertEqual(evidence['error_code'], 'sec_symbol_not_found')
        self.assertIsNone(evidence.get('quarter'))
        self.assertIn('publishes its results in Japan', answer)
        self.assertNotIn('SEC EDGAR · [Nintendo', answer)
        issuer, hub = evidence['sources']
        self.assertEqual(issuer['publisher'], 'Nintendo Investor Relations')
        self.assertIn(issuer['url'], answer)
        self.assertEqual(hub['publisher'], 'Earnings Hub')
        self.assertNotIn('Nintendo', other)

    def test_earnings_comparison_uses_same_quarter_across_a_53_week_year(self):
        current = filing('0000320193-26-000001', '10-Q', '2026-04-04', '2026-05-01')
        preceding = filing('0000320193-26-000002', '10-Q', '2026-01-03', '2026-02-01')
        prior = filing('0000320193-25-000001', '10-Q', '2025-03-29', '2025-04-30')
        records = [current, preceding, prior]
        submissions = {'tickers': ['AAPL'], 'filings': {'recent': {
            'form': [row['form'] for row in records], 'reportDate': [row['period_end'] for row in records],
            'filingDate': [row['filed_on'] for row in records], 'accessionNumber': [row['accession'] for row in records],
            'primaryDocument': ['aapl.htm'] * 3, 'items': [''] * 3,
        }}}
        revenue = [measure(current, '2026-01-04', 100), measure(preceding, '2025-10-05', 120),
                   measure(prior, '2024-12-29', 80)]
        eps = [measure(current, '2026-01-04', 2)]
        facts = {'facts': {'us-gaap': {'Revenues': {'units': {'USD': revenue}},
                                      'EarningsPerShareDiluted': {'units': {'USD/shares': eps}}}}}
        provider = StockFilings(read=Mock(side_effect=[{'0': {'ticker': 'AAPL', 'cik_str': 320193}}, submissions, facts]))
        result = provider.get('AAPL')
        self.assertEqual(result['quarter']['revenue']['value'], 100)
        self.assertEqual(result['prior_year_quarter']['period_end'], prior['period_end'])
        self.assertEqual(result['prior_year_quarter']['revenue']['value'], 80)
        self.assertIsNone(result['prior_year_quarter']['diluted_eps'])
        self.assertEqual([row['accession'] for row in result['earnings_sources']],
                         [current['accession'], prior['accession']])

    def test_exact_quarter_and_amendment_precede_original_value(self):
        quarter = filing('original', '10-Q', '2026-06-27', '2026-07-30')
        amendment = filing('amended', '10-Q/A', '2026-06-27', '2026-08-03')
        facts = {'Revenues': {'units': {'USD': [measure(quarter, '2026-03-29', 20),
                                                 measure(amendment, '2026-03-29', 25),
                                                 measure(amendment, '2025-09-28', 100)]}}}
        value = period_metric(facts, ('Revenues',), 'USD', amendment, [amendment, quarter])
        self.assertEqual((value['value'], value['source']), (25, amendment['url']))

    def test_fiscal_year_derives_revenue_only_from_matching_nine_months(self):
        annual = filing('year', '10-K', '2026-09-26', '2026-11-03')
        quarter = filing('quarter', '10-Q', '2026-06-27', '2026-07-31')
        rows = [measure(annual, '2025-09-28', 100), measure(quarter, '2025-09-28', 71)]
        facts = {'Revenues': {'units': {'USD': rows}}, 'EarningsPerShareDiluted': {'units': {'USD/shares': rows}}}
        value = period_metric(facts, ('Revenues',), 'USD', annual, [annual, quarter], allow_derived=True)
        self.assertEqual((value['value'], value['basis'], value['comparison_source']),
                         (29, 'fiscal_year_minus_nine_months', quarter['url']))
        self.assertIsNone(period_metric(facts, ('EarningsPerShareDiluted',), 'USD/shares', annual, [annual, quarter]))
        self.assertIsNone(period_metric(facts, ('Revenues',), 'USD', annual, [annual], allow_derived=True))

    def test_directory_failure_and_submissions_mismatch_are_explicit(self):
        provider = StockFilings(read=Mock(side_effect=[ResearchUnavailable('access_denied'), {'tickers': ['OTHER']}]))
        self.assertEqual(provider.get('UNKNOWN')['error_code'], 'sec_symbol_directory_unavailable')
        self.assertEqual(provider.get('AAPL')['error_code'], 'sec_symbol_mismatch')

    def test_fallback_cik_is_checked_against_sec_submissions(self):
        read = Mock(side_effect=[ResearchUnavailable('access_denied'), {'tickers': ['COST']}, {'tickers': ['OTHER']}])
        resolve = Mock(return_value=909832)
        provider = StockFilings(read=read, resolve_cik=resolve)
        self.assertEqual(provider.get('COST')['status'], 'empty')
        resolve.assert_called_once_with('COST')
        self.assertTrue(read.call_args.args[0].endswith('/CIK0000909832.json'))
        self.assertEqual(provider.get('IBM')['error_code'], 'sec_symbol_mismatch')
