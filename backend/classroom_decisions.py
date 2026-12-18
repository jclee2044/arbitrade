"""Read-only trade assessments of captured charts."""
import asyncio
from contextlib import closing
from datetime import UTC, datetime
import json
import math
import sqlite3
import uuid

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator
from typing import Literal

from backend.chart_decisions import decode_png
from backend.chart_freshness import CLOSED_CHART_GUIDANCE, closed_chart_status
from backend.daily_strategy import RULES, VERSION, capture_facts
from backend.decision_provider import MODEL, OpenAIDecisions, ProviderFailure
from backend.market_analysis_guidance import CHART_INSTRUCTIONS, directional_wait_reason
from backend.report_image_retention import CAPTURE_STAMP, image_deadline
from backend.weekly_capture import WeeklyReadings
from backend.timeframes import Frame
from backend.trading_guidance import TRADING_GUIDANCE

CHOICES = ('long', 'short', 'wait')
QUESTION = 'chart_action'


class ChartCapture(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    ticker: str = Field(min_length=1, max_length=16, pattern=r'^(?:[A-Z][A-Z0-9.\-^=]*|\^(?:GSPC|DJI|NDX|RUT))$')
    interval: Frame
    captured_at: AwareDatetime
    candle_timestamp: AwareDatetime
    image: str = Field(max_length=8_000_000)
    visible_candles: int = Field(ge=1, le=100_000)
    last_quote_at: AwareDatetime | None = None
    last_source_at: AwareDatetime | None = None
    is_stale: bool
    data_mode: Literal['live', 'replay'] | None = None
    volume_status: Literal['visible', 'loading', 'unavailable']
    weekly_readings: WeeklyReadings | None = None

    @field_validator('captured_at', 'candle_timestamp', 'last_quote_at', 'last_source_at', mode='before')
    @classmethod
    def timestamp(cls, value):
        # HTTP JSON timestamps, also used by model_validate for the legacy envelope.
        if isinstance(value, str):
            return datetime.fromisoformat(value.replace('Z', '+00:00'))
        return value

    @model_validator(mode='after')
    def chronological(self):
        if self.candle_timestamp > self.captured_at:
            raise ValueError('Candle timestamp must not follow capture time')
        if self.weekly_readings:
            latest, prior = self.weekly_readings.latest, self.weekly_readings.previous
            if self.interval != '1w' or latest.timestamp != self.candle_timestamp:
                raise ValueError('Weekly readings must match the captured interval and candle')
            if self.weekly_readings.bars and len(self.weekly_readings.bars) > self.visible_candles:
                raise ValueError('Dated weeks exceed the visible chart')
            if (prior and (prior.timestamp >= latest.timestamp or self.visible_candles < 2)
                    or latest.prior_high is not None and self.visible_candles < 13
                    or prior and prior.prior_high is not None and self.visible_candles < 14):
                raise ValueError('Weekly readings must fit the visible history')
        return self


def chart_context(capture, *, data_mode=None, exclude_none=False):
    context = capture.model_dump(mode='json', exclude={'image', 'data_mode'}, exclude_none=exclude_none)
    if capture.weekly_readings:
        # Dated comparisons read the bounded history locally only when requested.
        context['weekly_readings'].pop('bars', None)
        context['visible_price_volume'] = capture.weekly_readings.structure()
    else:
        context.pop('weekly_readings', None)
    if data_mode == 'live':
        status = closed_chart_status(capture.captured_at, capture.candle_timestamp, capture.interval)
        if status:
            context.update(market_status=status, is_stale=status == 'closed_older_chart')
    return context


def payload(capture, *, data_mode=None, market_evidence=None, chart_views=None):
    context = chart_context(capture, data_mode=data_mode if not chart_views else None, exclude_none=True)
    if chart_views:
        # The saved thumbnail's volume status belongs to the user-facing image.
        # Each model chart carries its own measured volume coverage.
        context.pop('volume_status')
    description = ('Assess the weekly setup at the report cutoff. The weekly chart uses completed regular-session weeks. '
                   'Use the timeframe, close and volume measurements provided with each chart, along with the daily '
                   'studies and comparative strength in the report evidence.'
                   if chart_views else
                   'The chart may include a forming candle. Provider volume can lag or be unavailable. '
                   'If present, last_source_at is inferred from the provider time field and is not independently verified.')
    body = dict(model=MODEL, input=[dict(role='user', content=[
        dict(type='input_text', text='Evaluate this captured chart using the supplied context. ' + description),
        dict(type='input_json', data=context),
        *(chart_views or [dict(type='input_image', image_url=capture.image)]),
    ])], questions=[dict(type='choice', name=QUESTION,
        instructions='Assess the actual trade setup for this ticker and timeframe as of the chart capture. '
        'Classify the technical setup visible at the right edge. Long and short describe evidence already '
        'on the chart. Neither requires a forecast, an order, exact axis measurements, a second confirmation '
        'after a completed break, or another instrument absent from a stock-only image. Compare the close '
        'with the preceding shelf, the distance from its boundary, trend direction and the volume bars '
        'vertically aligned with those candles. When a visible weekly-bar legend is present, use the printed '
        'high, low, close, prior range and comparable volume readings in preference to pixel estimates. '
        'Use the weekly participation rule: latest volume at least twice the preceding four-week mean OR '
        'the prior three-week mean at least twice the earlier eight-week mean with latest volume higher '
        'than the previous week. For upside breaks, also accept the prior four-week mean at least twice '
        'its own preceding eight-week mean with the same further increase. '
        'For a retest compare the latest low and close with the range ceiling preceding the breakout bar. '
        'Use the price axis to estimate the shelf high or low before '
        'the break and the last CLOSE (edge of the candle body). Entry extension is the percentage distance '
        'from the broken shelf, not the distance from a moving average or the size of the candle on screen. '
        'For weekly setups a break within about 5% of the pivot qualifies on confirming volume; a move well beyond 5% is late '
        'even on exceptional volume. Read the caption: a chart explicitly labeled completed bars already '
        'supplies closing confirmation. For a pullback use the original ceiling before the breakout, '
        'not the high of the breakout candle. A blank volume slot is unknown even when earlier bars are '
        'visible. Test for two separate long entries: the original breakout, and the later retest. '
        'On a retest, a red candle may touch or dip through the old ceiling and CLOSE back above it on '
        'lighter volume than the breakout week. That close confirms the hold. It need not exceed the '
        'breakout candle high or be followed by another green candle. '
        'Choose wait when evidence is insufficient, unclear, or stale. Use only the supplied evidence; '
        'the assessment is read-only. ' + TRADING_GUIDANCE,
        choices=[dict(value='long', description='A completed upside break near the prior ceiling in an uptrend '
                     'on a volume surge or sustained buildup, or a quieter pullback that holds the breakout pivot on the close.'),
                 dict(value='short', description='A completed downside break near the prior floor in a downtrend '
                     'with selling participation, or a failed rally back to broken support.'),
                 dict(value='wait', description='No supported entry now: range, wick-only probe, overextended entry, '
                     'conflicting trend, missing confirmation, forming signal or stale evidence.')])])
    if market_evidence is not None:
        body['input'][0]['content'].insert(2, dict(type='input_json', data=market_evidence))
        question = body['questions'][0]
        question['instructions'] = CHART_INSTRUCTIONS
        if reading := market_evidence.get('entry_reading'):
            parts = body['input'][0]['content']
            parts[0]['text'] += (' The measured entry classification is ' + reading['side'] + '. ' + reading['reason']
                                 + ' A qualifying retest is an independent entry even when the fresh-break screen says wait.')
        question['choices'] = [
            dict(value='long', description='A qualifying daily or weekly breakout or a quiet long retest within the entry limits.'),
            dict(value='wait', description='No long qualifies at the cutoff, or a specific chart conflict invalidates it.'),
        ]
    elif capture.weekly_readings:
        body['input'][0]['content'][0]['text'] += (
            ' The visible weekly-bar measurements are also printed under the screenshot. '
            + context['visible_price_volume'] + ' Use the visible trend to check the measured setup. '
            'The absence of market and sector data in a stock-only assessment limits scope, not entry classification.')
    if 'market_status' in context:
        body['questions'][0]['instructions'] += ' ' + CLOSED_CHART_GUIDANCE
    return body


STRATEGY_QUESTION = 'daily_strategy_action'
STRATEGY_CHOICES = {'buy': 'Signal a one-share entry.', 'close': 'Signal exit of the open share.',
                    'hold': 'Keep the simulated share.', 'wait': 'Stay flat.'}


def strategy_payload(capture, facts):
    body = payload(capture)
    parts = body['input'][0]['content']
    parts[0]['text'] = ('Assess the selected daily simulation at the evidence cutoff, using the '
                        'bound chart and frozen strategy facts. The chart may use a different interval. '
                        'State your own assessment of the rule action. Future fills are unknown.')
    parts.insert(2, dict(type='input_json', data=facts))
    body['questions'] = [dict(type='choice', name=STRATEGY_QUESTION,
        instructions=RULES + ' ' + TRADING_GUIDANCE + ' Judge the configured rule action from the frozen facts. '
        'The book checks describe setup quality. Apply the selected simulation’s entry and exit rules as written.',
        choices=[dict(value=value, description=description) for value, description in STRATEGY_CHOICES.items()])]
    return body


def assessment_scope(mode, selection=None):
    return f'{mode}/{VERSION}/{selection.variant}' if selection else mode


def validate_historical_image(facts, binding):
    expected = {key: facts[key] for key in ('ticker', 'variant', 'dataset_id', 'cutoff', 'rule_version')}
    if binding != dict(expected, kind='daily_strategy'):
        raise ProviderFailure('invalid_image', 'historical_chart_binding_mismatch')


def normalize(response, question=QUESTION, choices=CHOICES):
    if not isinstance(response, dict) or response.get('model') != MODEL:
        raise ProviderFailure('malformed_answer', 'provider_model_mismatch')
    answers = response.get('answers')
    if not isinstance(answers, list) or len(answers) != 1 or not isinstance(answers[0], dict):
        raise ProviderFailure('malformed_answer', 'expected_one_named_answer')
    answer = answers[0]
    if answer.get('name') != question:
        raise ProviderFailure('malformed_answer', 'wrong_question_name')
    if answer.get('type') == 'refusal':
        raise ProviderFailure('refused', 'provider_refusal')
    if answer.get('type') != 'choice' or answer.get('choice') not in choices:
        raise ProviderFailure('malformed_answer', 'invalid_chart_choice')
    result = dict(name=question, type='choice', choice=answer['choice'])
    def probability(v):
        return type(v) in (int, float) and math.isfinite(v) and 0 <= v <= 1
    if 'confidence' in answer:
        if not probability(answer['confidence']):
            raise ProviderFailure('malformed_answer', 'invalid_probability_metadata')
        result['confidence'] = answer['confidence']
    if 'probabilities' in answer:
        values = answer['probabilities']; seen = set(); cleaned = []
        if not isinstance(values, list):
            raise ProviderFailure('malformed_answer', 'invalid_probability_metadata')
        for item in values:
            if (not isinstance(item, dict) or not isinstance(item.get('value'), str)
                    or item['value'] not in choices or item['value'] in seen or not probability(item.get('probability'))):
                raise ProviderFailure('malformed_answer', 'invalid_probability_metadata')
            seen.add(item['value']); cleaned.append(dict(value=item['value'], probability=item['probability']))
        result['probabilities'] = cleaned
    return result


class ClassroomDecisions:
    def __init__(self, path, provider=None, *, clock=None):
        self.path = path
        self.clock = clock or (lambda: datetime.now(UTC))
        self.provider = provider or OpenAIDecisions()
        with closing(sqlite3.connect(path)) as c, c:
            c.execute('BEGIN IMMEDIATE')
            c.execute('''CREATE TABLE IF NOT EXISTS classroom_decisions (
                id TEXT PRIMARY KEY, result_json TEXT NOT NULL, png BLOB NOT NULL)''')
            c.execute('''CREATE TABLE IF NOT EXISTS desk_assessments (
                decision_id TEXT PRIMARY KEY REFERENCES classroom_decisions(id),
                conversation_id TEXT NOT NULL, ticker TEXT NOT NULL, data_mode TEXT NOT NULL)''')
            c.execute('''CREATE INDEX IF NOT EXISTS desk_assessment_scope
                ON desk_assessments(conversation_id, ticker, data_mode)''')
            c.execute('''CREATE TABLE IF NOT EXISTS desk_chat_turns (
                scope TEXT NOT NULL, chart_time TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL)''')
            c.execute('CREATE INDEX IF NOT EXISTS desk_chat_scope ON desk_chat_turns(scope, chart_time)')
            if 'expires_at' not in {row[1] for row in c.execute('PRAGMA table_info(desk_chat_turns)')}:
                c.execute('ALTER TABLE desk_chat_turns ADD COLUMN expires_at INTEGER')
            c.execute('CREATE INDEX IF NOT EXISTS desk_chat_expiry ON desk_chat_turns(expires_at) WHERE expires_at IS NOT NULL')
            c.execute('DELETE FROM desk_chat_turns WHERE expires_at <= unixepoch()')

    def recent_chat_messages(self, scope, chart_time):
        with closing(sqlite3.connect(self.path)) as c:
            turns = c.execute('''SELECT chart_time, question, answer FROM desk_chat_turns
                WHERE scope = ? AND chart_time <= ? AND (expires_at IS NULL OR expires_at > unixepoch())
                ORDER BY rowid DESC LIMIT 12''',
                (scope, chart_time)).fetchall()
        messages = []
        for stamp, question, answer in reversed(turns):
            messages.append(dict(role='user', content=f'[Chart {stamp}] {question}' if stamp else question))
            messages.append(dict(role='assistant', content=answer))
        return messages

    def save_chat_turn(self, scope, chart_time, question, answer, *, live_chat=False):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.execute('DELETE FROM desk_chat_turns WHERE expires_at <= unixepoch()')
            c.execute('''INSERT INTO desk_chat_turns(scope, chart_time, question, answer, expires_at)
                VALUES (?,?,?,?,CASE WHEN ? THEN unixepoch('now','+7 days') END)''',
                      (scope, chart_time, question, answer, live_chat))

    def previous_assessment(self, conversation_id, ticker, data_mode, *, facts=None, chart_time=None):
        with closing(sqlite3.connect(self.path)) as c:
            row = c.execute('''SELECT d.result_json FROM desk_assessments AS h
                JOIN classroom_decisions AS d ON d.id = h.decision_id
                WHERE h.conversation_id = ? AND h.ticker = ? AND h.data_mode = ?
                  AND (? IS NULL OR (json_extract(d.result_json, '$.strategy_facts.cutoff') <= ?
                       AND json_extract(d.result_json, '$.strategy_facts.dataset_id') = ?))
                  AND (? IS NULL OR julianday(json_extract(d.result_json, '$.context.candle_timestamp')) <= julianday(?))
                ORDER BY h.rowid DESC LIMIT 1''', (conversation_id, ticker, data_mode,
                    facts and facts['cutoff'], facts and facts['cutoff'], facts and facts['dataset_id'], chart_time, chart_time)).fetchone()
        return json.loads(row[0]) if row else None

    def get(self, identifier):
        with closing(sqlite3.connect(self.path)) as c:
            row = c.execute('SELECT result_json FROM classroom_decisions WHERE id=?', (identifier,)).fetchone()
        if row is None:
            raise ValueError('Decision does not exist')
        return json.loads(row[0])

    def image(self, identifier):
        with closing(sqlite3.connect(self.path)) as c:
            row = c.execute(f'''SELECT png, CASE WHEN json_type(result_json, '$.market_evidence') = 'object'
                THEN {CAPTURE_STAMP} END FROM classroom_decisions WHERE id=?''', (identifier,)).fetchone()
        if not row or not row[0] or (row[1] and self.clock() >= image_deadline(row[1])):
            raise ValueError('Decision image unavailable')
        return row[0]

    async def decide(self, capture, *, conversation_id=None, data_mode=None, strategy=None, market_evidence=None,
                     chart_views=None, investor_context=None):
        # Validate pixels before any outbound request; never accept embedded snapshot data.
        raw, binding, metadata = await asyncio.to_thread(decode_png, capture.image)
        if binding is not None and not (strategy and data_mode == 'backtest'):
            raise ProviderFailure('invalid_image', 'use_visible_chart_capture')
        facts = await asyncio.to_thread(capture_facts, capture, strategy, data_mode) if strategy else None
        if strategy and data_mode == 'backtest':
            validate_historical_image(facts, binding)
        # A live chart and a report can share a timestamped strategy reading. Keep their
        # image retention, provenance and provider answers distinct.
        evidence = market_evidence or investor_context
        body = strategy_payload(capture, facts) if strategy else await asyncio.to_thread(
            payload, capture, data_mode=data_mode or capture.data_mode,
            market_evidence=evidence, chart_views=chart_views)
        if not strategy and evidence is None and capture.interval == '1w' and not capture.weekly_readings:
            from backend.weekly_image import weekly_image_reading
            measured = await asyncio.to_thread(weekly_image_reading, raw, capture)
            if measured:
                parts = body['input'][0]['content']
                parts[1]['data']['weekly_pixel_estimate'] = measured
                parts[0]['text'] += ' ' + measured
                body['questions'][0]['instructions'] += (
                    ' The calibrated pixel comparisons already allow for rounding and image uncertainty. '
                    'When they establish a qualifying entry and the visible trend aligns, choose its direction. '
                    'Either participation test qualifies independently. Classify both longs and shorts using the '
                    'stock alone. Other market, sector, relative-strength or borrow data are outside the scope of '
                    'this stock-only technical setup and cannot veto an otherwise qualifying short. '
                    'Quote approximate levels as estimates.')
        identifier = str(uuid.uuid4())
        result = dict(id=identifier, kind='classroom_chart', created_at=datetime.now(UTC).isoformat(),
            provider=self.provider.name, model=self.provider.model, model_call_kind=self.provider.mode,
            context=body['input'][0]['content'][1]['data'], questions=body['questions'],
            status='pending', choice=None, answer=None, error_code=None,
            paper_order_eligible=False, image_url=f'/api/decisions/{identifier}/image', image=metadata)
        if strategy:
            result.update(kind='daily_strategy', strategy_facts=facts, agrees_with_strategy=None)
        if market_evidence is not None:
            result.update(market_evidence=market_evidence, wait_reason=None)
            if chart_views:
                result['chart_readings'] = [json.loads(part['text']) for part in chart_views if part['type'] == 'input_text']
            if reading := market_evidence.get('entry_reading'):
                result['entry_reading'] = reading
        if investor_context:
            result.update(investor_context=investor_context, entry_reading=investor_context['entry_reading'])
        # Reuse post-review validation to resolve unsupported setups locally.
        if market_evidence is not None and directional_wait_reason('long', market_evidence):
            result.update(status='valid', choice='wait', provider='arbitrade', model=None,
                          model_call_kind='entry_rules', questions=[])
        else:
            try:
                response = await asyncio.wait_for(asyncio.to_thread(self.provider.post, body), self.provider.timeout + 1)
                result['answer'] = normalize(response, STRATEGY_QUESTION, STRATEGY_CHOICES) if strategy else normalize(response)
                result.update(status='valid', choice=result['answer']['choice'])
                if strategy:
                    result['agrees_with_strategy'] = result['choice'] == facts['verdict']
                if market_evidence is not None:
                    reason = directional_wait_reason(result['choice'], market_evidence)
                    if reason:
                        result.update(choice='wait', wait_reason=reason)
            except ProviderFailure as error:
                result.update(status=error.status, error_code=error.code)
            except TimeoutError:
                result.update(status='timeout', error_code='provider_timeout')
            except Exception:
                result.update(status='provider_error', error_code='provider_failed')
        if evidence and (plan := evidence.get('investor')):
            # Preserve the unmodified answer and probabilities. A model vote cannot change
            # measured price/volume, the risk budget or the protective stop.
            result['decision_source'] = plan['version']
            if result['status'] == 'valid':
                result['choice'] = plan['entry']['choice']
                result['wait_reason'] = None
                if result['answer']:
                    result['model_agrees'] = result['answer']['choice'] == result['choice']
        with closing(sqlite3.connect(self.path)) as c, c:
            c.execute('BEGIN IMMEDIATE')
            if market_evidence is not None and self.clock() >= image_deadline(
                    market_evidence.get('cutoff') or capture.captured_at.isoformat()):
                raw = b''
            c.execute('INSERT INTO classroom_decisions VALUES (?,?,?)', (identifier, json.dumps(result), raw))
            if conversation_id and data_mode and result['status'] == 'valid':
                c.execute('INSERT INTO desk_assessments VALUES (?,?,?,?)',
                          (identifier, conversation_id, capture.ticker, assessment_scope(data_mode, strategy)))
        return result
