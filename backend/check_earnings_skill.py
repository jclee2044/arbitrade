"""Read-only /check-earnings workflow shared by typed chats."""

from urllib.parse import quote

from backend.desk_activity import measured_lookup
from backend.stock_filings import stock_filings
from backend.stock_research_data import ResearchUnavailable, stock_symbol

COMMAND = '/check-earnings'
DESCRIPTION = 'Check reported earnings, prior-year figures, SEC filings and Earnings Hub.'
PROMPT = (
    'Send /check-earnings TICKER to look up reported earnings in SEC EDGAR. The command uses a chart or '
    'story ticker when one is available. It shows the latest fiscal quarter, prior-year revenue and diluted EPS '
    'when comparable figures are available, and the related filings. Derived and missing values are labeled. '
    'For Nintendo (NTDOY), the reply links to Nintendo Investor Relations when SEC quarterly figures are unavailable. '
    'The reply also links to the company’s Earnings tab on Earnings Hub. The SEC lookup does not supply an '
    'upcoming earnings date.'
)


def matches(question):
    parts = question.split(maxsplit=1)
    return bool(parts and parts[0].lower() == COMMAND)


def metric_text(metric):
    if metric is None:
        return 'unavailable'
    value = metric['value']
    sign = '−' if value < 0 else ''
    if metric['unit'] == 'USD/shares':
        return f'{sign}${abs(value):,.2f}'
    suffix = ' (derived from fiscal year minus nine months)' if metric['basis'] != 'reported' else ''
    return f'{sign}${abs(value):,.0f}{suffix}'


def run(question, default_ticker=None, *, activity_calls=None):
    parts = question.split(maxsplit=1)
    raw_ticker = parts[1].lstrip('$') if len(parts) > 1 else default_ticker
    if not raw_ticker:
        return 'Which ticker should I check? Try `/check-earnings AAPL`.', None
    try:
        ticker = stock_symbol(raw_ticker)
    except ResearchUnavailable:
        return 'Enter one supported stock ticker, for example `/check-earnings AAPL`.', None

    with measured_lookup(activity_calls, 'get_reported_earnings', ticker) as call:
        result = stock_filings.get(ticker)
        call.finish(result['status'])
    quarter = result.get('quarter')
    prior = result.get('prior_year_quarter')
    sources = result.get('earnings_sources', result.get('sources', []))
    filings = [source for source in sources if source.get('kind') != 'issuer_earnings']
    if quarter:
        lines = [f"**{ticker}** · Fiscal quarter ended {quarter['period_end']} · Filed {quarter['filing_date']}."]
        for key, label in (('revenue', 'Revenue'), ('diluted_eps', 'Diluted EPS')):
            comparison = f"{metric_text(prior[key])} (ended {prior['period_end']})" if prior and prior[key] else 'unavailable'
            lines.append(f'- {label} · {metric_text(quarter[key])} · Prior year {comparison}')
    elif result.get('coverage_note'):
        lines = [f"**{ticker}** · {result['coverage_note']}"]
    elif result['status'] == 'empty':
        lines = [f'**{ticker}** · SEC EDGAR returned no reported quarterly results.']
    elif filings:
        lines = [f'**{ticker}** · Quarterly figures are unavailable. Related SEC filings are below.']
    else:
        lines = [f'**{ticker}** · Reported earnings are currently unavailable from SEC EDGAR.']
    if quarter:
        lines.append('Next earnings date · unavailable from SEC EDGAR.')
    if filings:
        links = ' · '.join(f"[{source['title']}]({source['url']})" for source in filings)
        lines.extend(['', 'SEC EDGAR · ' + links])
    for source in sources:
        if source.get('kind') == 'issuer_earnings':
            lines.extend(['', f"[{source['title']}]({source['url']})"])
    hub = dict(title=f'{ticker} earnings on Earnings Hub', publisher='Earnings Hub',
               url=f'https://earningshub.com/quote/{quote(ticker, safe="")}/earnings')
    lines.extend(['', f"[{hub['title']}]({hub['url']})"])
    return '\n'.join(lines), {**result, 'sources': [*sources, hub]}
