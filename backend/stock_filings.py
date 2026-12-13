"""Reported results and filing citations from the SEC's public EDGAR APIs."""

from datetime import date
from functools import lru_cache
from math import isfinite
import os
import re
from time import time

from backend.stock_news import stock_news
from backend.stock_research_data import ResearchUnavailable, read_json, short_text, stock_symbol

SEC = 'https://data.sec.gov'
TICKERS = 'https://www.sec.gov/files/company_tickers.json'
# The public ticker index can be unavailable independently of data.sec.gov.
# SEC submissions must still confirm the ticker belongs to the returned issuer.
KNOWN_ISSUERS = {'AAPL': 320193, 'MSFT': 789019, 'NVDA': 1045810, 'AMZN': 1018724,
                 'GOOG': 1652044, 'GOOGL': 1652044, 'META': 1326801, 'TSLA': 1318605,
                 'AAP': 1158449, 'NWL': 814453, 'TTWO': 946581, 'IBM': 51143}
PERIODIC_FORMS = {'10-Q', '10-Q/A', '10-K', '10-K/A', '20-F', '20-F/A', '40-F', '40-F/A'}
REVENUE_TAGS = ('RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet')


def filing_records(data, cik):
    recent = data.get('filings', {}).get('recent', {})
    columns = [recent.get(key, []) for key in ('form', 'reportDate', 'filingDate', 'accessionNumber',
                                             'primaryDocument', 'items')]
    records = []
    for form, end, filed, accession, document, items in zip(*columns):
        if not re.fullmatch(r'\d{10}-\d{2}-\d{6}', accession) or not re.fullmatch(r'[\w.-]+\.html?', document, re.ASCII):
            continue
        kind = 'periodic' if form in PERIODIC_FORMS else 'earnings_release' if form in ('8-K', '8-K/A') and '2.02' in items.split(',') else None
        if kind:
            url = f'https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace("-", "")}/{document}'
            records.append(dict(form=form, kind=kind, period_end=end, filed_on=filed, accession=accession,
                                title=f'{form} · {filed}', publisher='SEC EDGAR', url=url))
    return sorted(records, key=lambda row: (row['filed_on'], row['accession']), reverse=True)


def duration(row):
    try:
        return (date.fromisoformat(row['end']) - date.fromisoformat(row['start'])).days + 1
    except (KeyError, TypeError, ValueError):
        return 0


def observations(facts, tags, unit):
    for tag in tags:
        for row in facts.get(tag, {}).get('units', {}).get(unit, []):
            value = row.get('val')
            if type(value) in (int, float) and isfinite(value) and row.get('form') in PERIODIC_FORMS:
                yield tag, row


def period_metric(facts, tags, unit, filing, filings, *, allow_derived=False):
    end = filing['period_end']
    matching = {row['accession']: row for row in filings if row['period_end'] == end and row['kind'] == 'periodic'}
    rows = list(observations(facts, tags, unit))
    direct = [(tag, row) for tag, row in rows if row.get('end') == end and row.get('accn') in matching
              and 70 <= duration(row) <= 115]
    if direct:
        tag, row = max(direct, key=lambda pair: (matching[pair[1]['accn']]['filed_on'],
                                                 pair[1]['accn'], -tags.index(pair[0])))
        return dict(value=row['val'], unit=unit, basis='reported', source=matching[row['accn']]['url'])
    if allow_derived and filing['form'].removesuffix('/A') == '10-K':
        annual = [(tag, row) for tag, row in rows if row.get('accn') in matching and row.get('end') == end
                  and 350 <= duration(row) <= 380]
        annual.sort(key=lambda pair: (matching[pair[1]['accn']]['filed_on'], pair[1]['accn'], -tags.index(pair[0])), reverse=True)
        quarterly_filings = {row['accession']: row for row in filings if row['form'] in ('10-Q', '10-Q/A')}
        for tag, year in annual:
            prior = [row for candidate_tag, row in rows if candidate_tag == tag and row.get('start') == year['start']
                     and row.get('accn') in quarterly_filings and quarterly_filings[row['accn']]['period_end'] == row.get('end')
                     and 250 <= duration(row) <= 295 and 70 <= duration(year) - duration(row) <= 115]
            if prior:
                nine_months = max(prior, key=lambda row: (row['end'], quarterly_filings[row['accn']]['filed_on'], row['accn']))
                return dict(value=year['val'] - nine_months['val'], unit=unit, basis='fiscal_year_minus_nine_months',
                            source=matching[year['accn']]['url'], comparison_source=quarterly_filings[nine_months['accn']]['url'])
    return None


class StockFilings:
    def __init__(self, read=read_json, resolve_cik=None):
        self.read = read
        self.resolve_cik = resolve_cik
        self.tickers = lru_cache(maxsize=1)(self.ticker_map)
        self.lookup = lru_cache(maxsize=16)(self.fetch)

    def request(self, url):
        agent = os.getenv('ARBITRADE_SEC_USER_AGENT') or 'Arbitrade/1.0 (personal research dashboard)'
        return self.read(url, {'User-Agent': agent}, max_bytes=16_000_000)

    def ticker_map(self, hour):
        try:
            rows = self.request(TICKERS).values()
        except ResearchUnavailable:
            return None
        return {row['ticker']: row['cik_str'] for row in rows if isinstance(row, dict) and isinstance(row.get('ticker'), str)
                and type(row.get('cik_str')) is int and 0 < row['cik_str'] < 10**10}

    def get(self, ticker):
        try:
            symbol = stock_symbol(ticker)
            result = self.lookup(symbol, int(time() // 3600))
        except ResearchUnavailable as error:
            result = dict(status='unavailable', ticker=ticker, error_code=str(error), sources=[])
        except (AttributeError, TypeError, ValueError, KeyError):
            result = dict(status='unavailable', ticker=ticker, error_code='invalid_sec_response', sources=[])
        if isinstance(ticker, str) and ticker.strip().upper() == 'NTDOY' and not result.get('quarter'):
            # EDGAR's Nintendo ADR record contains depositary filings. The issuer maintains its results in Japan.
            issuer_source = dict(kind='issuer_earnings', title='Nintendo earnings releases',
                                 publisher='Nintendo Investor Relations',
                                 url='https://www.nintendo.co.jp/ir/en/events/yearindex.html')
            return {**result, 'issuer': 'Nintendo Co., Ltd.',
                    'coverage_note': 'Nintendo publishes its results in Japan. Its U.S. depositary-share filings on EDGAR do not provide quarterly earnings figures.',
                    'sources': [*result['sources'], issuer_source]}
        return result

    def fetch(self, symbol, hour):
        issuers = self.tickers(hour)
        cik = (issuers if issuers is not None else KNOWN_ISSUERS).get(symbol)
        if cik is None and issuers is None:
            if self.resolve_cik is None:
                raise ResearchUnavailable('sec_symbol_directory_unavailable')
            try:
                cik = self.resolve_cik(symbol)
            except ResearchUnavailable as error:
                if str(error) != 'massive_key_not_configured':
                    raise
                raise ResearchUnavailable('sec_symbol_directory_unavailable') from None
        if cik is None:
            raise ResearchUnavailable('sec_symbol_not_found')
        data = self.request(f'{SEC}/submissions/CIK{cik:010}.json')
        if symbol not in data.get('tickers', []):
            raise ResearchUnavailable('sec_symbol_mismatch')
        records = filing_records(data, cik)
        periodic = [row for row in records if row['kind'] == 'periodic' and row['period_end']]
        newest = max(periodic, key=lambda row: (row['period_end'], row['filed_on'], row['accession']), default=None)
        result = dict(status='ok' if records else 'empty', ticker=symbol, provider='SEC EDGAR',
                      issuer=short_text(data.get('name'), 160), sources=records[:4], quarter=None)
        if not newest:
            return result
        nearby_release = next((row for row in records if row['kind'] == 'earnings_release' and
                               abs((date.fromisoformat(row['filed_on']) - date.fromisoformat(newest['filed_on'])).days) <= 7), None)
        result['sources'] = list({item['url']: item for item in [newest, *([nearby_release] if nearby_release else []), *result['sources']]}.values())[:5]
        try:
            facts = self.request(f'{SEC}/api/xbrl/companyfacts/CIK{cik:010}.json').get('facts', {}).get('us-gaap', {})
        except ResearchUnavailable as error:
            return {**result, 'status': 'partial', 'error_code': str(error)}
        result['quarter'] = dict(period_end=newest['period_end'], filing_date=newest['filed_on'],
                                 revenue=period_metric(facts, REVENUE_TAGS, 'USD', newest, records, allow_derived=True),
                                 diluted_eps=period_metric(facts, ('EarningsPerShareDiluted',), 'USD/shares', newest, records))
        source_urls = {metric.get(key) for metric in (result['quarter']['revenue'], result['quarter']['diluted_eps'])
                       if metric for key in ('source', 'comparison_source')}
        result['sources'] = list({item['url']: item for item in
                                 [*result['sources'], *(row for row in records if row['url'] in source_urls)]}.values())
        current_end = date.fromisoformat(newest['period_end'])
        prior = max((row for row in periodic
                     if row['form'].removesuffix('/A') == newest['form'].removesuffix('/A')
                     and 357 <= (current_end - date.fromisoformat(row['period_end'])).days <= 373),
                    key=lambda row: (row['period_end'], row['filed_on'], row['accession']), default=None)
        result['earnings_sources'] = [newest, *([nearby_release] if nearby_release else []),
                                      *(row for row in records if row['url'] in source_urls)]
        if prior:
            comparison = result['prior_year_quarter'] = dict(
                period_end=prior['period_end'],
                revenue=period_metric(facts, REVENUE_TAGS, 'USD', prior, records, allow_derived=True),
                diluted_eps=period_metric(facts, ('EarningsPerShareDiluted',), 'USD/shares', prior, records))
            comparison_urls = {metric.get(key) for metric in (comparison['revenue'], comparison['diluted_eps'])
                               if metric for key in ('source', 'comparison_source')}
            result['earnings_sources'].extend([prior, *(row for row in records if row['url'] in comparison_urls)])
        result['earnings_sources'] = list({row['url']: row for row in result['earnings_sources']}.values())
        return result


stock_filings = StockFilings(resolve_cik=stock_news.resolve_cik)
