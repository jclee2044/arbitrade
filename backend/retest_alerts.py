"""Validated breakout-retest watches and their deterministic candle transitions."""
from decimal import Decimal
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.candles import utc_datetime
from backend.timeframes import Frame
from backend.watchlist_symbols import valid_chart_symbol


Price = Annotated[Decimal, Field(gt=0, max_digits=15, decimal_places=8)]


ALERT_CAPABILITIES = (
    'I can prepare a one-time device notification for a **zone hold** or a **confirmed breakout retest**. '
    'A zone hold checks the close of the candle that touches the zone. A reclaim waits for a later close above '
    'the pullback high on stronger volume. Tap **Enable retest alert** in my reply. Arbitrade then monitors '
    'completed candles on the server and sends the push to this device.\n\n'
    'In the **chart bell**, you can also set a price close crossing above or below a level, or across an SMA or EMA. '
    '**Market Analysis settings** offers strong-setup and report-summary notifications.'
)

_HELP_QUESTION = re.compile(
    r"(?:what (?:kinds?|types?) of (?:alerts?|notifications?) (?:can you (?:do|set(?: up)?|create|monitor)|"
    r"do you support)(?: for me)?|(?:can you|does arbitrade) (?:send|create|support) "
    r"(?:device |push )?notifications?)[?.! ]*", re.I)


def asks_alert_capabilities(question):
    return _HELP_QUESTION.fullmatch(' '.join(question.split())) is not None


_ALERT_REQUEST = re.compile(
    r"(?:(?:(?:please|can you|could you) )?(?:(?:notify|alert|ping) me\b|let me know (?:if|when)\b|"
    r"set up a verification so I know when\b)|"
    r"(?:(?:please|can you|could you) )?(?:set(?: up)?|create|arm|enable) (?:a |an |that |this )?"
    r"(?:[\w-]+ ){0,3}(?:alert|notification)\b|(?:a|an) (?:device |push )?(?:notification|alert)[.!? ]*$)", re.I)


def requests_alert(question):
    return _ALERT_REQUEST.match(' '.join(question.split())) is not None


Trigger = Literal['reclaim', 'next_reclaim', 'zone_hold']
VolumePolicy = Literal['lighter_prior', 'lighter_breakout', 'record_breakout', 'none']


class Retest(BaseModel):
    trigger: Trigger = 'reclaim'
    volume_policy: VolumePolicy = 'lighter_prior'
    model_config = ConfigDict(extra='forbid')
    lower: Price
    upper: Price
    floor: Price

    @model_validator(mode='after')
    def ordered(self):
        if not self.floor <= self.lower <= self.upper:
            raise ValueError('Use an invalidation at or below the retest zone and put the lower price first')
        return self


class PlannedRetest(BaseModel):
    """Router output uses strings so price precision survives the model interface."""
    trigger: Trigger
    volume_policy: VolumePolicy
    ticker: str
    timeframe: Frame
    lower: str
    upper: str
    floor: str


def dollars(value):
    amount = format(Decimal(str(value)), 'f')
    whole, _, cents = amount.partition('.')
    return f'${whole}.{cents.rstrip("0").ljust(2, "0")}'


def propose(plan, question, history):
    ticker = plan.ticker.upper()
    if not valid_chart_symbol(ticker):
        raise ValueError('Which chart ticker should I watch?')
    rule = Retest.model_validate(plan.model_dump(exclude={'ticker', 'timeframe'}))
    conversation = '\n'.join([*(turn['content'] for turn in history), question])
    prices = {Decimal(token.replace(',', '')) for token in re.findall(
        r'(?<![\w.])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\w])', conversation)}
    if not {rule.lower, rule.upper, rule.floor} <= prices:
        raise ValueError('Specify the breakout zone and invalidation price')
    frame = plan.timeframe
    zone = f'**{dollars(rule.lower)}–{dollars(rule.upper)}**'
    if rule.trigger == 'zone_hold':
        trigger = (f'notify when a completed candle trades into {zone} and that same candle closes '
                   f'at or above **{dollars(rule.lower)}**.')
    else:
        timing = 'The next' if rule.trigger == 'next_reclaim' else 'A later'
        trigger = (f'watch for a pullback from above into {zone}. {timing} completed candle must close above both '
                   'the zone and the pullback high on more volume than the pullback.')
    volume = {
        'lighter_prior': ' The pullback must have less volume than the preceding candle.',
        'lighter_breakout': ' The pullback must have less volume than the breakout candle.',
        'record_breakout': ' The alert reports how pullback volume compares with breakout volume, including when the comparison is unavailable.',
        'none': '',
    }[rule.volume_policy]
    if rule.volume_policy.endswith('breakout'):
        volume += ' The breakout candle is the most recent completed close crossing above the zone top before the touch.'
    answer = (f'For **{ticker} · {frame.upper()}**, {trigger}{volume} '
              f'A close below **{dollars(rule.floor)}** ends the watch. '
              'Tap **Enable retest alert** to start device notifications for this setup.')
    return dict(ticker=ticker, frame=frame, rule=rule.model_dump(mode='json', exclude_defaults=True)), answer


def volume_basis(bar, status):
    if not status.get('volume_known') or not (bar.get('volume') and bar['volume'] > 0):
        return None
    source = status.get('volume_provenance') or status.get('provenance')
    if source in ('yahoo_quote_counter', 'yahoo_daily_and_observations', 'yahoo_daily', 'yahoo_intraday'):
        return source
    return None


def breakout_bar(bars, index, rule, frame, adjacent):
    # Identify the latest actual cross before the touch within uninterrupted, valid price history.
    for pos in range(index - 1, 0, -1):
        bar, status = bars[pos]
        previous, before = bars[pos - 1]
        if (not status['complete'] or not before['complete'] or Decimal(str(bar['close'])) < rule.floor
                or not adjacent(status, bars[pos + 1][1], frame) or not adjacent(before, status, frame)):
            break
        if Decimal(str(previous['close'])) <= rule.upper < Decimal(str(bar['close'])):
            return bar, status
    return {}, {}


def pullback_evidence(rule, bars, index, frame, adjacent, contiguous):
    bar, status = bars[index]
    basis = volume_basis(bar, status)
    if rule.volume_policy == 'none':
        return {}
    if rule.volume_policy == 'lighter_prior':
        if contiguous:
            previous, before = bars[index - 1]
            if basis and basis == volume_basis(previous, before) and bar['volume'] < previous['volume']:
                return {}
        return None
    anchor, anchor_status = breakout_bar(bars, index, rule, frame, adjacent)
    comparison = 'unavailable'
    if basis and basis == volume_basis(anchor, anchor_status):
        if bar['volume'] < anchor['volume']:
            comparison = 'lighter'
        elif bar['volume'] > anchor['volume']:
            comparison = 'heavier'
        else:
            comparison = 'equal'
    if rule.volume_policy == 'lighter_breakout' and comparison != 'lighter':
        return None
    return dict(comparison=comparison, breakout_end=anchor_status.get('interval_end'),
                breakout_volume=anchor.get('volume') if volume_basis(anchor, anchor_status) else None)


def notice_body(rule, state, frame):
    close = f"{frame.upper()} close {dollars(state['close'])}"
    if rule.trigger == 'zone_hold':
        body = f"{close} held the {dollars(rule.lower)}–{dollars(rule.upper)} zone."
    else:
        body = f"{close} reclaimed the pullback high {dollars(state['high'])} on higher volume."
    if 'comparison' in state:
        body += ' Pullback vs. breakout volume: ' + state['comparison'] + '.'
    return body


def advance(rule, state, bars, frame, armed, adjacent):
    """Only complete bars advance the durable cursor. A coverage gap breaks a pending pattern."""
    state = dict(state)
    start = len(bars)
    while start:
        end = bars[start - 1][1]['interval_end']
        if (state.get('last') and end <= state['last']) or utc_datetime(end).timestamp() <= armed:
            break
        start -= 1
    for index in range(start, len(bars)):
        bar, status = bars[index]
        if not status['complete']:
            continue
        end = status['interval_end']
        if Decimal(str(bar['close'])) < rule.floor:
            return dict(phase='invalidated', last=end)
        # A one-bar comparison requires adjacent, complete regular-session observations.
        previous, before = bars[index - 1] if index else ({}, {})
        contiguous = bool(before.get('complete')) and adjacent(before, status, frame)
        if state['phase'] == 'reclaim' and (
                not contiguous or before['interval_end'] != state['last']):
            state = dict(phase='watching')
        basis = volume_basis(bar, status)
        if state['phase'] == 'reclaim':
            if (basis and basis == state['basis'] and bar['volume'] > state['volume']
                    and Decimal(str(bar['close'])) > max(rule.upper, Decimal(str(state['high'])))):
                return dict(state, phase='confirmed', last=end, close=bar['close'])
            if rule.trigger == 'next_reclaim':
                state = dict(phase='watching')
            else:
                state['last'] = end
                continue
        touches = Decimal(str(bar['low'])) <= rule.upper and Decimal(str(bar['high'])) >= rule.lower
        eligible = (Decimal(str(bar['close'])) >= rule.lower if rule.trigger == 'zone_hold'
                    else contiguous and Decimal(str(previous['close'])) > rule.upper)
        if state['phase'] == 'watching' and touches and eligible:
            evidence = pullback_evidence(rule, bars, index, frame, adjacent, contiguous)
            if evidence is not None:
                state = dict(phase='reclaim', high=bar['high'], volume=bar.get('volume'), basis=basis, touched=end,
                             **evidence)
                if rule.trigger == 'zone_hold':
                    return dict(state, phase='confirmed', last=end, close=bar['close'])
        state['last'] = end
    return state
