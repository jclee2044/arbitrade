"""Read recent issuer disclosures directly from EDGAR submissions."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import re
from threading import Lock
from time import monotonic, sleep

from backend.company_news import in_window
from backend.watchlist_public_sources import PROXIES
from backend.stock_filings import KNOWN_ISSUERS, SEC, stock_filings
from backend.stock_research_data import ResearchUnavailable, short_text, timestamp

# When the official ticker directory is inaccessible, verify each of these issuer mappings
# against the live submissions response before accepting any disclosure.
WATCHLIST_CIKS = {**KNOWN_ISSUERS, 'AMD': 2488, 'ANT': 2130357, 'AVGO': 1730168, 'AXP': 4962,
    'BA': 12927, 'BAC': 70858, 'CAT': 18230, 'CBRS': 2021728, 'CRWV': 1769628, 'CVS': 64803,
    'DE': 315189, 'EOSE': 1805077, 'FIG': 1579878, 'GE': 40545, 'GS': 886982, 'JNJ': 200406,
    'JPM': 19617, 'LAES': 1951222, 'LMT': 936468, 'MA': 1141391, 'MRK': 310158, 'MRNA': 1682852,
    'MU': 723125, 'NFLX': 1065280, 'PFE': 78003, 'SMCI': 1375365, 'SPCX': 1181412,
    'UBER': 1543151, 'UNH': 731766, 'UPS': 1090727, 'V': 1403161, 'WFC': 72971, 'WM': 823768}

REPORTS = {'10-K', '10-Q', '20-F', '40-F'}
ITEMS = {'1.01': 'material agreement', '1.02': 'termination of a material agreement',
         '2.01': 'completed a significant acquisition or disposition', '2.02': 'financial results',
         '2.03': 'a new material financial obligation', '2.04': 'a debt acceleration or increase',
         '2.05': 'restructuring or exit costs', '2.06': 'a material impairment', '3.01': 'a listing issue',
         '3.02': 'an unregistered equity sale', '4.01': 'an auditor change', '4.02': 'non-reliance on prior statements or audit reports',
         '5.02': 'a director or executive change', '7.01': 'Regulation FD disclosure', '8.01': 'another disclosed event'}


def disclosures(recent, symbol, name, cik, now):
    columns = ('form', 'reportDate', 'acceptanceDateTime', 'accessionNumber', 'primaryDocument', 'items')
    entries = []
    for form, period, accepted, accession, document, items in zip(*(recent.get(key, []) for key in columns)):
        stamp = timestamp(accepted)
        if not stamp or not now - timedelta(days=8) <= stamp <= now:
            continue
        if not isinstance(accession, str) or not re.fullmatch(r'\d{10}-\d{2}-\d{6}', accession):
            continue
        if not isinstance(document, str) or not re.fullmatch(r'[\w.-]+\.html?', document, re.ASCII):
            continue
        entries.append((form, period, stamp, accession, document, items))

    found = []
    completed = {form: max(row[2] for row in entries if row[0] == form)
                 for form in REPORTS if any(row[0] == form for row in entries)}
    for form, period, accepted, accession, document, items in entries:
        stamp = accepted.isoformat()
        if not in_window(stamp, now - timedelta(hours=72), now):
            continue
        base_form = form.removesuffix('/A')
        codes = [key for key in re.findall(r'\d\.\d{2}', items or '') if key in ITEMS]
        results = base_form == '8-K' and '2.02' in codes
        resolved = form in REPORTS and any(row[0] == 'NT ' + form and row[2] < accepted for row in entries)
        if form.startswith('NT ') and completed.get(form[3:], accepted) > accepted:
            continue
        if not (base_form in REPORTS | PROXIES | {'6-K'} or codes or form.startswith('NT ')):
            continue
        material_items = [code for code in codes if code in {'1.01', '1.02', '2.01', '2.03', '2.04'}]
        material_filing = form in {'8-K', '8-K/A'} and bool(material_items) and not results
        if results:
            title = f'{name} filed financial results with the SEC'
        elif resolved:
            title = f'{name} filed its {form} following a late-filing notice'
        elif material_filing:
            title = f"{name} filed {form} disclosing " + ' and '.join(ITEMS[code] for code in material_items[:2])
        else:
            title = f'{name} filed Form {form} with the SEC'
        detail = f'EDGAR accepted Form {form} for {name} at {stamp}.'
        if codes:
            detail += ' Filing items cover ' + ', '.join(ITEMS[code] for code in codes) + '.'
        if period:
            label = 'Reporting period ended' if base_form in REPORTS else 'Filing report date'
            detail += f' {label} {short_text(period, 10)}.'
        if resolved:
            detail += f' The {form} is now filed. An earlier NT {form} in the same week reported a delay.'
        url = f'https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace("-", "")}/{document}'
        found.append(dict(title=title, description=detail, url=url, published_at=stamp, confirmed_event_at=stamp,
                          publisher='SEC EDGAR', issuer_name=name, tickers=[symbol], trust='primary',
                          filing_form=form, filing_items=codes, mandatory=results or resolved,
                          resolves_delay=resolved))
        if material_filing:
            found[-1].update(event_kind='filing_update', issuer_catalyst=True)
    return found


class DisclosureScan:
    def __init__(self, filings=stock_filings):
        self.filings = filings
        self.lock = Lock()
        self.last_request = 0

    def issuer(self, symbol, cik, now):
        try:
            with self.lock:
                sleep(max(0, self.last_request + .24 - monotonic()))
                self.last_request = monotonic()
            data = self.filings.request(f'{SEC}/submissions/CIK{cik:010}.json')
            if symbol not in data.get('tickers', ()):
                return None
            name = short_text(data.get('name'), 100) or symbol
            return disclosures(data['filings']['recent'], symbol, name, cik, now)
        except (ResearchUnavailable, AttributeError, KeyError, TypeError):
            return None

    def get(self, symbols, now):
        directory = self.filings.tickers(int(now.timestamp() // 3600)) or {}
        issuers = {symbol: directory.get(symbol, WATCHLIST_CIKS.get(symbol)) for symbol in sorted(symbols)}
        known = [(symbol, cik) for symbol, cik in issuers.items() if cik]
        with ThreadPoolExecutor(max_workers=6) as pool:
            tasks = [pool.submit(self.issuer, symbol, cik, now) for symbol, cik in known]
            results = {symbol: task.result() for (symbol, _), task in zip(known, tasks)}
            retries = {symbol: pool.submit(self.issuer, symbol, cik, now) for symbol, cik in known
                       if results[symbol] is None}
            results.update({symbol: task.result() for symbol, task in retries.items()})
        rows = [row for result in results.values() if result is not None for row in result]
        return rows, {symbol for symbol, result in results.items() if result is not None}


disclosure_scan = DisclosureScan()
