"""Compare a Live chart with its sector and broad market."""
from backend.desk_activity import measured_lookup
from backend.watchlist_symbols import valid_chart_symbol

COMMAND = '/contextualize'
DESCRIPTION = 'Compare a stock chart with its sector ETF and SPY, including relative strength.'
PROMPT = (
    'Send /contextualize in Live AI to use the selected chart ticker, or send /contextualize TICKER to check '
    'another stock. Chart Evaluator reads SPY, the stock’s sector ETF, and the stock in that order. It compares '
    'their weekly trends against the 30-week moving average, checks one-session and 20-session price returns, '
    'and measures 13-week relative strength against both benchmarks. It uses completed regular-session prices '
    'through the visible chart cutoff when available and identifies missing comparisons.'
)
TOOL = 'contextualize_chart'


def trend_line(label, ticker, reading):
    if reading is None:
        return f'- **{label} · {ticker}** · 30-week trend unavailable.'
    average = reading['average']
    position = 'above' if reading['above'] else 'at' if reading['close'] == average else 'below'
    slope = reading['slope_pct']
    direction = 'flat' if abs(slope) < .005 else 'rising' if slope > 0 else 'falling'
    return (f'- **{label} · {ticker}** · Week ending {reading["through"]} closed {position} its '
            f'{direction} 30-week SMA ({average:.2f}).')


def comparison_line(ticker, benchmark, reading):
    if reading is None:
        return f'- **{ticker} vs. {benchmark}** · Benchmark comparison unavailable.'
    windows = {row['sessions']: row for row in reading['windows']}
    periods = []
    for sessions, label in ((1, 'Latest session'), (20, '20 sessions')):
        row = windows.get(sessions)
        text = (f'{row["stock_change_pct"]:+.2f}% vs. {row["benchmark_change_pct"]:+.2f}% '
                f'({row["from_session"]} to {row["through"]})' if row else 'unavailable')
        periods.append(f'**{label}** · {text}.')
    strength = reading['relative_strength']
    text = (f'{strength["change_pct"]:+.2f}% in the {ticker}/{benchmark} price ratio '
            f'({strength["from_session"]} to {strength["through"]})' if strength else 'unavailable')
    return f'- **{ticker} vs. {benchmark}** · ' + ' '.join([*periods, f'**13-week relative strength** · {text}.'])


def answer(evidence):
    ticker, market = evidence['ticker'], evidence['market']
    sector = evidence['sector']
    charts = evidence['weekly_trends']
    comparisons = evidence['comparisons']
    lines = [f'**{ticker} chart context** · Through the {evidence["through"]} regular session.', '',
             trend_line('Market', market, charts[market]),
             trend_line(sector['sector'], sector['benchmark'], charts[sector['benchmark']])
             if sector else '- **Sector** · A sector ETF could not be verified.',
             trend_line('Stock', ticker, charts[ticker]), '',
             comparison_line(ticker, market, comparisons.get(market))]
    if sector:
        benchmark = sector['benchmark']
        lines.append(comparison_line(ticker, benchmark, comparisons.get(benchmark)))
    return '\n'.join(lines)


async def run(question, default_ticker, research, *, cutoff=None, activity_calls=None):
    parts = question.split(maxsplit=1)
    ticker = parts[1].removeprefix('$').upper() if len(parts) > 1 else default_ticker
    if not ticker or not valid_chart_symbol(ticker):
        return 'Use your Live chart or enter one ticker, for example `/contextualize AAPL`.', None
    with measured_lookup(activity_calls, TOOL, ticker) as call:
        if research is None:
            call.finish('unavailable')
            return f'Chart context data is unavailable for **{ticker}**.', None
        evidence = await research.chart_context(ticker, cutoff=cutoff)
        call.finish(evidence['status'])
    return answer(evidence), evidence
