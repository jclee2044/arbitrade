"""Bind a visible, dated chart to the same investor rules as Market Analysis."""
import asyncio
from contextlib import closing
from datetime import datetime
import json
import logging
import math
from pathlib import Path
import re
import sqlite3

from backend.chart_freshness import closed_chart_status
from backend.chart_inspection import visible_cutoff
from backend.investor import week_key
from backend.market_analysis_guidance import PLAN_GUIDANCE, assessment_evidence
from backend.provider_history import MARKET_ZONE
from backend.weinstein import GROUPS

GUIDANCE = (
    'Require the measured base or continuation. Watch means Wait. A new high alone cannot authorize entry. '
    'sector_comparison gives 13-week ratio changes. A sector can rise while lagging SPY. '
    'Distinguish stock versus sector from sector versus SPY. Neither changes a saved decision or grade. '
    'retest_review tracks an earlier Watch. Use the original date and level. Even a quiet retest alone means Wait. '
    'A failed retest ends that Watch. Never infer an exit from it. '
    'opening_hour is first-hour price context only. Never use it to change entry, grade or exit. '
    + PLAN_GUIDANCE +
    'warning_context dates the completed weekly close, 30-week SMA, its four-week change and 13-week strength vs SPY. '
    'Keep these separate from the daily signal. Weakening relative strength alone cannot authorize a sale. '
    'position.opening_signal describes the simulated entry on signal_date, separate from the current grade. '
    'position.sma20_comparison shows a hypothetical sale at the open after the first close through SMA 20. '
    'It never changes the position action or records a fill. '
    'position.profit_review describes a rapid advance. In v20 and v21, speed or extension alone does not call for a trim. '
    'position.after_extension dates the rise preceding this first 20-day warning, not a sale. '
    'Use the investor plan when supplied. entry.choice is for someone flat. A Long is an entry only '
    'inside its price and risk limits. A daily breakout and a weekly setup have separate volume baselines. '
    'Use the saved grade and quality_note. For Long* repeat the measured caveat. Distinguish early trader entries or alternate stops from investor rules. An SMA crossover alone cannot qualify a trade. '
    'position.action manages only the stated entry. Give its date and stop with Hold or Sell. Source example '
    'is a simulated position, never the user’s holding. Source paper means a paper holding at the cutoff. '
    'Do not infer a sale from an entry Wait, suggest a short, assume execution, or impose a time exit. '
    'A raised stop takes effect the next session. State any disagreement with the original model vote explicitly. '
)
DIRECTION = re.compile(r'\b(?:buy|buying|repurchase|rebuy|restore|trim|entry|enter|(?<!how )long|sell|selling|exit|stop(?:s|ped)?|hold|holding|wait|'
                       r'recommend(?:ation|ations)?|get (?:in|out)|take profits?)\b', re.I)


def direct_action(question, ticker):
    """Narrow routing for single-ticker actions. Leave comparisons and hypotheticals to the desk."""
    symbol = r'\$?' + re.escape(ticker)
    verb = r'(?:buy back|buy|repurchase|rebuy|restore|trim|sell|hold|exit|enter|go long|wait|take profits?|get out)'
    return bool(re.fullmatch(
        rf'(?:(?:when )?(?:should|do|can|would) (?:i|we|you) )?{verb}'
        rf'(?:(?:,?\s+(?:or |and )?|,\s*){verb})*(?: (?:{symbol}|this|it|here))?(?: (?:now|today|here))?[?.! ]*'
        rf'|(?:what(?: is|’s|\'s)|where(?: is|’s|\'s)) (?:my |the )?(?:protective |trailing )?stop'
        rf'(?: price)?(?: (?:on|for) {symbol})?[?.! ]*', question.strip(), re.I))


def assessment_text(ticker, facts, decision=None):
    plan = facts['investor']
    text = f"**{ticker} · {plan['as_of']}**  \n{plan['summary']}"
    if plan['entry'].get('setup') == 'daily':
        text += ' Weekly check: ' + plan['weekly']['reason']
    if decision:
        vote = decision.get('answer') or {}
        if vote.get('choice'):
            probability = next((x['probability'] for x in vote.get('probabilities', [])
                                if x['value'] == vote['choice']), None)
            label = f" ({probability:.0%})" if probability is not None else ''
            text += f"\n\nChart model entry vote · {vote['choice'].title()}{label}."
            if decision.get('model_agrees') is False:
                text += ' The measured entry rules take precedence.'
        elif decision['status'] != 'valid':
            text += f"\n\nChart model unavailable ({decision['status']})."
    return text


def sector_option(path, ticker):
    if path and Path(path).is_file():
        with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='analysis_list'").fetchone():
                row = db.execute("SELECT tickers FROM analysis_list WHERE id=1").fetchone()
                if row:
                    return next((s for s in json.loads(row[0]) if s.startswith(ticker + '/')), ticker)
    return ticker


async def chart_evidence(research, path, capture):
    """Never use a later session, a backtest, or a different instrument to complete a chart."""
    if (not research or not getattr(research, 'enabled', False) or not hasattr(research, 'cached_rows')
            or capture.data_mode == 'replay' or capture.interval not in ('1d', '1w')
            or capture.ticker.startswith('^')):
        return None
    from backend.market_analysis import build_report
    try:
        cutoff = visible_cutoff(capture.captured_at, capture.candle_timestamp, capture.interval)
        if closed_chart_status(capture.captured_at, capture.candle_timestamp, capture.interval) == 'closed_older_chart':
            return None
        selection = await asyncio.to_thread(sector_option, path, capture.ticker)
        if '/' not in selection and selection not in GROUPS:
            return None
        report = await asyncio.wait_for(build_report(
            research, [selection], cutoff.astimezone(MARKET_ZONE), paper_path=path,
            fetch_minutes=lambda _: {}), timeout=14)
        row = report['entries'][0]
        day = capture.candle_timestamp.astimezone(MARKET_ZONE).date().isoformat()
        if not row.get('quote') or not row['daily_evidence'].get('close'):
            return None
        if capture.interval == '1d':
            if report['session'] != day:
                return None
        else:
            latest = capture.weekly_readings and capture.weekly_readings.latest
            if not latest or week_key(report['session']) != week_key(day):
                return None
            if latest.complete:
                last = row.get('weekly_evidence') or {}
                if (week_key(report['week']) != week_key(day) or not last.get('close')
                        or not math.isclose(latest.close, last['close'], rel_tol=.00001)
                        or not latest.volume or not last.get('bar_volume')
                        or not math.isclose(latest.volume, last['bar_volume'], rel_tol=.001)):
                    return None
            elif week_key(report['week']) == week_key(day):
                return None
        return assessment_evidence(report, row)
    except (OSError, TimeoutError, sqlite3.Error, ValueError, KeyError, IndexError, RuntimeError) as exc:
        logging.getLogger(__name__).warning('Investor context unavailable (%s)', type(exc).__name__)
        return None
