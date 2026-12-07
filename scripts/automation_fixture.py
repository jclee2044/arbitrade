"""Disposable automation clock/quote controls; never imported by production app."""
from contextlib import asynccontextmanager
from datetime import UTC,datetime
import json
import os
from pathlib import Path
import sqlite3
import threading
from unittest.mock import patch

from fastapi import HTTPException
from backend.main import app,setup_paper
from backend.live import LiveFeed
from backend.indicator_store import IndicatorStore
from backend.observations import ObservationStore
from backend.decision_provider import MODEL, ProviderFailure
from scripts.decision_fixture import seed,review_answer


def paper_chat_agent():
    from agents import ModelResponse, Usage
    from openai import OpenAIError
    from openai.types.responses import ResponseOutputMessage, ResponseOutputText
    from backend.desk_agent import build_paper_agent
    from backend.test_desk_agent import ControlledModel

    class PaperModel(ControlledModel):
        async def get_response(self, system_instructions, input, model_settings, tools, *args, **kwargs):
            assert not tools
            header, evidence = input[0]['content'].split('\n', 1)
            assert input[0]['role'] == 'developer' and header == 'Selected paper decision:'
            record = json.loads(evidence)
            outcome = record['paper_outcome']
            fill = outcome['fill']
            question = input[-1]['content']
            if question == 'Exercise the provider failure.':
                raise OpenAIError('Private fixture failure detail')
            if question == 'Is that still the same fill?':
                assert any(turn['role'] == 'assistant' and '4 shares at $20' in turn['content'] for turn in input)
            if fill:
                balance = outcome['fill_account']
                text = (f"The {record['indicators']['crossover']} crossover led to a reviewed "
                        f"{record['analyst']['proposal']}. The simulator filled {fill['quantity']} shares "
                        f"at ${fill['price']}, leaving ${balance['cash']} cash.")
            elif outcome['application']['status'] == 'skipped':
                text = f"No fill. The reviewer returned {record['reviewer']['verdict']}."
            else:
                text = f"Paper order {outcome['order']['status']}. No fill is recorded."
            return ModelResponse(output=[ResponseOutputMessage(
                id='msg_paper', type='message', role='assistant', status='completed',
                content=[ResponseOutputText(type='output_text', text=text, annotations=[])],
            )], usage=Usage(), response_id=None)

    return build_paper_agent(PaperModel([]))


class Provider:
    name,model,mode,timeout='controlled-automation',MODEL,'controlled',5
    def __init__(self,path):self.path=path;self.entered=threading.Event();self.release=threading.Event()
    def decide_image(self,snapshot,url,questions):
        from backend.chart_decisions import decode_png
        raw,binding,meta=decode_png(url)
        with sqlite3.connect(self.path) as c:
            c.execute('CREATE TABLE IF NOT EXISTS fixture_captures (snapshot_id TEXT,png BLOB)')
            c.execute('INSERT INTO fixture_captures VALUES (?,?)',(snapshot['snapshot_id'],raw))
        minute=datetime.fromisoformat(snapshot['candle_timestamp']).minute
        if minute==11:return dict(model=MODEL,answers=[])
        if minute==13:raise ProviderFailure('timeout','provider_timeout')
        if minute==14:raise ProviderFailure('provider_error','controlled_analyst_failure')
        if snapshot.get('account_as_of'):
            action='hold' if snapshot['account']['shares'] else 'wait'
        elif minute<10:
            action='buy' if snapshot['account']['shares']==0 else 'sell'
        else:
            action='close' if minute==15 else 'hold' if snapshot['account']['shares'] else 'wait'
        choices=dict(action=action,crossover=snapshot['indicators']['crossover'] or 'none',
                     evidence='insufficient' if minute in (12,17) else 'sufficient')
        return dict(model=MODEL,answers=[dict(type='choice',name=q['name'],choice=choices[q['name']],confidence=1,
            probabilities=[dict(value=v['value'],probability=int(v['value']==choices[q['name']])) for v in q['choices']]) for q in questions])
    def review(self,evidence,image_url,question):
        proposal=evidence['analyst']['proposal']
        return review_answer('reject_unsupported_signal' if proposal=='sell' else None,proposal=proposal)


class Feed(LiveFeed):
    def snapshot(self,timeframe='1m'):
        from backend.history import history_response
        result=history_response(source='observations',database=self.database,timeframe=timeframe,as_of=app.state.fixture_now[0])
        return dict(result,type='snapshot',interval=timeframe,source='CONSTRUCTED automation fixture',feed=self.feed_state())


@asynccontextmanager
async def lifespan(application):
    state=Path(os.environ['ARBITRADE_CONFIG_DATABASE']);market=Path(os.environ['ARBITRADE_DATABASE'])
    # Preserve actual test databases across the SmokeTest's backend restart.
    if not state.exists():seed(state,market)
    application.state.fixture_now=[datetime(2026,11,10,15,7,tzinfo=UTC)]
    application.state.indicator_store=IndicatorStore(state)
    application.state.feed=Feed(market);application.state.feed.status='disabled'
    application.state.paper_clock=lambda:application.state.fixture_now[0]
    application.state.decision_provider=Provider(state)
    setup_paper(application)
    # Exercise the real SDK runner locally with a model that reads the server record.
    agent = paper_chat_agent()
    try:
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder', 'OPENAI_BASE_URL': 'http://127.0.0.1:1/v1'}), \
                patch('backend.desk_agent.build_paper_agent', return_value=agent):
            yield
    finally:await application.state.feed.stop()


app.router.lifespan_context=lifespan


@app.post('/fixture/advance')
def advance(body:dict):
    now=datetime.fromisoformat(body['now'].replace('Z','+00:00'));app.state.fixture_now[0]=now
    if 'price' in body:
        with ObservationStore(app.state.feed.database) as store:
            store.record(dict(id='AAPL',price=body['price'],time=int(now.timestamp()*1000),day_volume=str(body.get('volume',1000)),test_data=True),now,source_time_utc=now.isoformat())
    app.state.automation.tick()
    return dict(now=now.isoformat())


@app.get('/fixture/pending')
def pending():return dict(entered=app.state.decision_provider.entered.is_set())


@app.post('/fixture/release')
def release():app.state.decision_provider.release.set();return dict(released=True)
