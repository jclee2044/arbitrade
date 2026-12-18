"""Research the watchlist against issuers, regulators and accountable reporting."""

from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from datetime import datetime, timedelta, UTC
import logging
import re
from threading import Lock
from time import monotonic
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from backend.company_news import company_news, in_window, source_day, words
from backend.watchlist_public_sources import PROXIES, filing_evidence, reporting
from backend.watchlist_work_cache import fingerprint
from backend.stock_research_data import ResearchUnavailable, https_link, short_text
from backend.watchlist_disclosures import disclosure_scan
from backend.watchlist_issuer_news import issuer_news, wire_earnings
from backend.watchlist_sector_news import search_sector
from backend.watchlist_symbols import ROSTER_NAMES, TECH_AI

RESEARCH_TTL = 60 * 60
REGULATORS = {'sec.gov', 'justice.gov', 'ftc.gov', 'fda.gov', 'cms.gov', 'federalreserve.gov', 'fcc.gov',
              'faa.gov', 'ntsb.gov', 'cisa.gov', 'bis.gov', 'ec.europa.eu', 'ema.europa.eu'}
REPORTING = {'reuters.com', 'apnews.com', 'wsj.com', 'bloomberg.com', 'ft.com', 'cnbc.com', 'axios.com',
             'arstechnica.com', 'techcrunch.com', 'fiercepharma.com', 'fiercebiotech.com', 'aviationweek.com'}
WIRE_NAMES = {'AVGO': 'Broadcom Inc.'}
QUARTERLY_RESULTS = re.compile(r'\b(?:quarterly|[1-4]q|q[1-4]|(?:first|second|third|fourth)[ -]quarter)\b', re.I)


def domain_match(host, domains):
    return any(host == domain or host.endswith('.' + domain) for domain in domains)


def source_link(value):
    if not https_link(value):
        return None
    parts = urlsplit(value)
    if parts.path in ('', '/'):
        return None
    query = [(key, val) for key, val in parse_qsl(parts.query) if not key.startswith('utm_') and key not in {'trk', 'sref', 'source'}]
    return urlunsplit(('https', parts.netloc.lower(), parts.path.rstrip('/'), urlencode(sorted(query)), ''))


def same_filing(left, right):
    left, right = urlsplit(left), urlsplit(right)
    # EDGAR exhibits share the issuer and accession directory with the main document.
    pattern = r'^(/Archives/edgar/data/\d+/\d{18})/'
    original, exhibit = re.match(pattern, left.path), re.match(pattern, right.path)
    return (left.hostname == right.hostname == 'www.sec.gov' and original is not None and exhibit is not None
            and original[1] == exhibit[1])


def supports_filing(detail, row):
    if not set(row['tickers']).intersection(detail['tickers']):
        return False
    return (source_link(detail['url']) == source_link(row['url']) or same_filing(row['url'], detail['url'])
            or ('2.02' in row['filing_items'] and detail.get('issuer_wire')
                and source_day(detail['confirmed_event_at']) == source_day(row['confirmed_event_at'])))


def evidence_excerpt(value, limit=500):
    text = short_text(value, limit + 1)
    if len(text) <= limit:
        return text
    prefix = text[:limit]
    boundaries = list(re.finditer(r'[.!?](?=\s+[A-Z])', prefix))
    return prefix[:boundaries[-1].end()] if boundaries else prefix[:limit - 1].rsplit(' ', 1)[0] + '…'


def quarterly_results_dated(source, filings):
    # Submission metadata can corroborate an earnings exhibit whose dateline came from web research.
    if (not urlsplit(source['url']).path.casefold().endswith('.pdf')
            or source.get('event_kind') not in {'results', 'guidance'}
            or not QUARTERLY_RESULTS.search(source['title'] + ' ' + source['description'])):
        return True
    return any('2.02' in row.get('filing_items', ()) and set(source['tickers']).intersection(row['tickers'])
               and source_day(source['confirmed_event_at']) == source_day(row['confirmed_event_at']) for row in filings)


class WatchlistResearch:
    def __init__(self, *, broad=company_news.watchlist_candidates, filings=disclosure_scan.get,
                 search=reporting, focused=filing_evidence, issuer=issuer_news, scout=None,
                 clock=monotonic, now=lambda: datetime.now(UTC)):
        self.broad, self.filings, self.search, self.focused, self.issuer = broad, filings, search, focused, issuer
        self.scout = scout
        self.clock, self.now = clock, now
        self.lock = Lock()
        self.cache = {}
        self.filing_coverage = {}
        self.cache_scope = None

    def filing_details(self, pending, now):
        details = {}
        # Resolve earnings directly before bundling the remaining filings.
        with ThreadPoolExecutor(max_workers=4) as pool:
            wires = [(row, pool.submit(wire_earnings, row['tickers'][0], row['issuer_name'], set(), now))
                     for row in pending if '2.02' in row['filing_items']]
            for row, task in wires:
                release = task.result()
                if release and source_day(release['published_at']) == source_day(row['confirmed_event_at']):
                    details[row['url']] = [release]
        unresolved = [row for row in pending if row['url'] not in details]
        if unresolved:
            symbols = sorted({symbol for row in unresolved for symbol in row['tickers']})
            context = [{key: row.get(key) for key in ('tickers', 'url', 'title', 'confirmed_event_at', 'filing_items', 'filing_form', 'issuer_name')}
                       for row in unresolved]
            result = self.focused(symbols, now, context)
            if result is not None:
                for row in unresolved:
                    details[row['url']] = [detail for detail in result[0] if supports_filing(detail, row)]
        return details

    def recent_filings(self, symbols, now, research_symbols, work_cache=None):
        rows, checked = self.filings(symbols, now)
        def disclosure_detail(row):
            items = row.get('filing_items', ())
            return ('7.01' in items or (row.get('filing_form') == '8-K/A' and '5.02' in items))

        leads = [row for row in rows if row['tickers'] and (disclosure_detail(row) or
                 (row.get('mandatory') or row.get('filing_form') in PROXIES | {'6-K'})
                 and research_symbols.issuperset(row['tickers']))]
        leads.sort(key=lambda row: (not row.get('mandatory'), not research_symbols.issuperset(row['tickers']),
                                    not disclosure_detail(row)))
        leads = leads[:12]
        keys = {row['url']: fingerprint([row['tickers'], row['url'], row['title'], row['confirmed_event_at'],
                                        row['filing_items']]) for row in leads}
        current = set(keys.values())
        self.filing_coverage = {key: value for key, value in self.filing_coverage.items() if key in current}
        if work_cache:
            for key in current:
                if self.filing_coverage.get(key, (0, []))[0] <= self.clock():
                    if hit := work_cache.read('filing', key):
                        remaining, details = hit
                        self.filing_coverage[key] = self.clock() + remaining, details
        pending = [row for row in leads if self.filing_coverage.get(keys[row['url']], (0, []))[0] <= self.clock()]
        results = self.filing_details(pending, now)
        for row in pending:
            key = keys[row['url']]
            details = results.get(row['url'])
            ttl = RESEARCH_TTL if details is not None else 180
            self.filing_coverage[key] = self.clock() + ttl, details or []
            if work_cache and details is not None:
                work_cache.save('filing', key, details, ttl)
        extra = []
        for row in leads:
            details = self.filing_coverage[keys[row['url']]][1]
            exact = [detail for detail in details if supports_filing(detail, row)]
            if exact:
                if row.get('filing_form') in PROXIES:
                    row.update(title=exact[0]['title'], event_kind='capital', issuer_catalyst=True, trust='primary')
                if wire := next((d for d in exact if d.get('issuer_wire')), None):
                    row.update(title=wire['title'], filing_headline=True)
                if fact := next((d for d in exact if d.get('document_headline')), None):
                    row.update(title=fact['title'], event_kind=fact['event_kind'], issuer_catalyst=True, filing_headline=True)
                    if fact['url'] != row['url']:
                        row['corroboration'] = fact
                row['verified_facts'] = evidence_excerpt(' '.join(dict.fromkeys(detail['description'] for detail in exact)), 600)
                row['description'] += ' ' + row['verified_facts']
                if exhibit := next((detail for detail in exact if detail['url'] != row['url']), None):
                    row['support_url'] = exhibit['url']
            extra.extend(detail for detail in details if detail['url'] != row['url'] and not detail.get('document_headline'))
        return rows, checked, extra, any(not results for _, results in self.filing_coverage.values())

    def recover_earnings(self, symbols, now):
        names = [(symbol, WIRE_NAMES.get(symbol, ROSTER_NAMES.get(symbol))) for symbol in sorted(symbols)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            tasks = [pool.submit(wire_earnings, symbol, name, set(), now) for symbol, name in names if name][:8]
            releases = [task.result() for task in tasks]
        return [dict(row, mandatory=True, verified_facts=row['description']) for row in releases if row]

    def candidates(self, symbols, *, starred=(), work_cache=None):
        since = self.now()
        tech = TECH_AI.intersection(symbols)
        extra = set(starred).intersection(symbols) - tech
        # Keep full Tech/AI groups reusable when an unrelated star changes.
        names = sorted(tech) + sorted(extra)
        research_symbols = tech | extra
        groups = [tuple(names[start:start + 6]) for start in range(0, len(names), 6)]
        with self.lock, ThreadPoolExecutor(max_workers=11) as pool:
            scope = (work_cache.database, work_cache.namespace) if work_cache else None
            if scope != self.cache_scope:
                self.cache.clear()
                self.filing_coverage.clear()
                self.cache_scope = scope
            for group in list(self.cache):
                if group not in groups:
                    del self.cache[group]
            if work_cache:
                for group in groups:
                    if self.cache.get(group, (0, None))[0] > self.clock():
                        continue
                    hit = work_cache.read('group_research', fingerprint(group))
                    if hit:
                        remaining, result = hit
                        if len(result) == 2 and all(isinstance(part, list) for part in result):
                            self.cache[group] = self.clock() + remaining, (result[0], set(result[1]))
            pending = [group for group in groups if group not in self.cache or self.cache[group][0] <= self.clock()]
            reused = sum(group not in pending and self.cache[group][1] is not None for group in groups)
            logging.getLogger('uvicorn.error').info(
                'Watchlist News company lookup requested=%d reused_groups=%d in_retry_cooldown=%d eligible=%d watched=%d',
                int(bool(pending)), reused, len(groups) - len(pending) - reused, len(research_symbols), len(symbols))
            scout_task = pool.submit(self.scout, symbols, since) if self.scout else None
            broad_task = pool.submit(self.broad, symbols)
            filing_task = pool.submit(copy_context().run, self.recent_filings, symbols, since, research_symbols, work_cache)
            issuer_task = pool.submit(self.issuer, symbols, since)
            if pending:
                result = self.search(tuple(symbol for group in pending for symbol in group), since)
                for group in pending:
                    if result is None:
                        self.cache[group] = (self.clock() + 180, None)
                        continue
                    rows = [row for row in result[0] if set(group).intersection(row['tickers'])]
                    checked = set(group).intersection(result[1])
                    self.cache[group] = (self.clock() + RESEARCH_TTL, (rows, checked))
                    if work_cache:
                        work_cache.save('group_research', fingerprint(group), [rows, sorted(checked)], RESEARCH_TTL)
            scanned = [self.cache[group][1] for group in groups if self.cache[group][1] is not None]
            # An event covering several cache groups is one source for the editor.
            researched = {(row['url'], row['title']): dict(row, tickers=sorted(research_symbols.intersection(row['tickers'])))
                          for rows, _ in scanned for row in rows
                          if in_window(row.get('confirmed_event_at') or row['published_at'], since - timedelta(hours=72), since)}
            searched = set().union(*(checked for _, checked in scanned))
            filings, checked_filings, filing_details, filing_limited = filing_task.result()
            direct, checked_direct = issuer_task.result()
            scout = scout_task.result() if scout_task else ([], set())
            scouted = [row for row in (scout[0] if scout else [])
                       if set(row['tickers']).issubset(symbols)
                       and in_window(row.get('confirmed_event_at') or row['published_at'], since - timedelta(hours=72), since)]
            dated_research = []
            for row in (*researched.values(), *scouted, *filing_details):
                if quarterly_results_dated(row, filings):
                    dated_research.append(row)
                else:
                    logging.getLogger('uvicorn.error').info(
                        'Watchlist News rejected uncorroborated quarterly PDF date: %s %s',
                        ','.join(row['tickers']), row['confirmed_event_at'])
            recovered = self.recover_earnings(symbols - checked_filings, since)
            foreign_reports = {(row['tickers'][0], source_day(row['confirmed_event_at'])): row
                               for row in filings if row['filing_form'] == '6-K'}
            for row in direct:
                filing = foreign_reports.get((row['tickers'][0], source_day(row['confirmed_event_at'])))
                if row['issuer_deal'] and filing:
                    row['mandatory'] = True
                    overlap = set(words(row['title']).split()) & set(words(filing.get('verified_facts', '')).split())
                    if len([word for word in overlap if len(word) >= 5]) >= 4:
                        row['support_url'] = filing['url']
                        row['verified_facts'] = filing['verified_facts']
            try:
                broad, limited = broad_task.result()
            except ResearchUnavailable:
                broad, limited = [], True
            confirmed = checked_filings | searched | checked_direct | {row['tickers'][0] for row in recovered}
            coverage = dict(watched=len(symbols), filings_checked=len(checked_filings), researched=len(searched),
                            issuer_checked=len(checked_direct), unchecked=sorted(symbols - confirmed))
            if not broad and not confirmed and not scanned:
                raise ResearchUnavailable('watchlist_coverage_unavailable')
            return (filings + recovered + direct + dated_research + broad,
                    limited or filing_limited or bool(recovered) or bool(symbols - confirmed)
                    or bool(research_symbols - searched) or len(scanned) != len(groups) or scout is None, coverage)


watchlist_research = WatchlistResearch(scout=search_sector)
