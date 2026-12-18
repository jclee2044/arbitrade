"""Read-only voice context distinguishes proposals, orders and recorded fills."""
from contextlib import closing
import io
import json
import os
import sqlite3
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from pydantic import ValidationError
from fastapi.testclient import TestClient

from backend import test_automation as fixture
from backend.chart_decisions import decide_image
from backend.market_analysis_chat import report_voice_evidence, voice_report_json
from backend.stock_research_voice import ResearchCalls, ResearchVoiceContext, ResearchVoiceLookup
from backend.voice import summary,records,configuration,LiveVoice,VoiceOffer
from backend.decision_provider import ProviderFailure
from backend.trading_guidance import TRADING_GUIDANCE


def http_reply(payload):
    response = io.BytesIO(json.dumps(payload).encode())
    response.status = 200
    response.headers = {}
    return response


class VoiceTests(unittest.IsolatedAsyncioTestCase):
    setUp=fixture.AutomationTests.setUp
    quote=fixture.AutomationTests.quote
    claim=fixture.AutomationTests.claim
    capture=fixture.AutomationTests.capture
    approved=fixture.AutomationTests.approved

    def stored(self):
        with closing(sqlite3.connect(self.state)) as c:
            tables=[r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
            return {t:c.execute('SELECT * FROM '+t+' ORDER BY rowid').fetchall() for t in tables}

    async def test_manual_no_trade_summary_read_only_and_missing_review(self):
        claim=self.claim();decision=await decide_image(self.ds,claim['snapshot']['snapshot']['snapshot_id'],self.capture(claim))
        before=self.stored();r=summary(self.state,decision['id'])
        self.assertEqual(r['analyst']['proposal'], 'buy')
        self.assertEqual(r['reviewer']['verdict'], 'support_buy')
        self.assertEqual(r['symbol'],'AAPL');self.assertEqual(r['indicators']['crossover'],'up')
        self.assertFalse(r['paper_outcome']['trade_recorded']);self.assertIsNone(r['paper_outcome']['order'])
        self.assertEqual(r['chart_evidence'],dict(missing_inputs=[], image_saved=True, capture_error=None))
        self.assertEqual(r['current_recorded_account']['cash'],'1000');self.assertEqual(before,self.stored())
        self.assertIn(decision['id'],[d['id'] for d in records(self.state)])
        with closing(sqlite3.connect(self.state)) as c,c:c.execute('DELETE FROM decision_reviews WHERE decision_id=?',(decision['id'],))
        self.assertIsNone(summary(self.state,decision['id'])['reviewer'])
        with self.assertRaisesRegex(ValueError,'not found'):summary(self.state,'unknown')

    async def test_pending_and_filled_outcomes_match_fill_pnl_and_frozen_balances(self):
        a=await self.approved();r=summary(self.state,a['decision_id'])
        self.assertEqual(r['paper_outcome']['order']['status'],'pending');self.assertFalse(r['paper_outcome']['trade_recorded'])
        self.quote('2026-11-10T15:09:10Z',20);before=self.stored();r=summary(self.state,a['decision_id'])
        self.assertTrue(r['paper_outcome']['trade_recorded'])
        self.assertEqual(r['paper_outcome']['fill']['quantity'],4);self.assertEqual(r['paper_outcome']['fill']['price'],'20')
        self.assertEqual(r['paper_outcome']['fill_account']['cash'],'920');self.assertEqual(r['paper_outcome']['fill_account']['shares'],4)
        self.assertEqual(r['frozen_account']['cash'],'1000');self.assertEqual(r['current_recorded_account']['cash'],'920')
        self.assertEqual(before,self.stored())
        self.assertNotIn('source_database',json.dumps(r));self.assertNotIn('payload_json',json.dumps(r))

    async def test_provider_body_private_key_and_typed_webrtc_answer(self):
        claim=self.claim();d=await decide_image(self.ds,claim['snapshot']['snapshot']['snapshot_id'],self.capture(claim));r=summary(self.state,d['id'])
        config=configuration(r);self.assertEqual(config['model'],'gpt-live-1');self.assertFalse(config['store'])
        self.assertNotIn('tools',config);self.assertIn('No trading',config['instructions'])
        self.assertIn(TRADING_GUIDANCE, config['instructions'])
        self.assertEqual(json.loads(config['input'][0]['content'][0]['text'].split('\n',1)[1])['decision_id'],d['id'])
        reply={'session':{'id':'live_keep_opaque'},'transport':{'type':'webrtc','sdp':'v=0\r\nanswer'},'unexpected':'must_not_return'}
        with patch.dict(os.environ,{'OPENAI_API_KEY':'unit-placeholder-only'}),patch('backend.voice.urlopen',return_value=http_reply(reply)) as post:
            result=LiveVoice().create('v=0\r\nm=audio 9 RTP/AVP 0',r)
        self.assertEqual(result['session']['id'],'live_keep_opaque');self.assertNotIn('unexpected',result)
        body=json.loads(post.call_args.args[0].data);self.assertEqual(body['session'],config);self.assertEqual(body['transport']['type'],'webrtc')
        self.assertNotIn('unit-placeholder-only',json.dumps(body))

    async def test_chart_offer_seeds_only_the_validated_chart(self):
        stamp='2026-11-10T15:04:00Z'
        prices=dict(open=20,high=22,low=19,close=21)
        chart=dict(ticker='META',interval='5m',mode='replay',captured_at='2026-11-10T15:05:00Z',
            last_source_at=None,feed_status='historical',start=stamp,visible_candles=1,range=prices,
            recent_candles=[dict(prices,timestamp=stamp,volume=None,ended=False)],study_at=stamp,
            studies=[dict(name='SMA 20',value=None)])
        offer=VoiceOffer.model_validate(dict(sdp='v=0',chart=chart))
        config=configuration(None,chart=offer.chart)
        evidence=json.loads(config['input'][0]['content'][0]['text'].split('\n',1)[1])
        self.assertEqual(evidence,chart)
        self.assertIn('chart snapshot',config['instructions'])
        self.assertIn(TRADING_GUIDANCE, config['instructions'])
        self.assertNotIn('current_recorded_account',json.dumps(config))
        self.assertNotIn('tools',config)
        for fields in ({}, {'chart':chart,'decision_id':'other'}, {'chart':dict(chart,interval='invalid')},
                       {'chart':dict(chart,orders=[])}, {'chart':dict(chart,recent_candles=chart['recent_candles']*13)}):
            with self.assertRaises(ValidationError):
                VoiceOffer.model_validate(dict(sdp='v=0',**fields))

    def test_live_chart_voice_uses_session_context_after_close(self):
        stamp = '2026-11-12T20:59:00Z'
        prices = dict(open=20, high=22, low=19, close=21)
        chart = dict(ticker='META', interval='1m', mode='live', captured_at='2026-11-12T21:15:00Z',
                     last_source_at=stamp, feed_status='delayed_or_unavailable', start=stamp,
                     visible_candles=1, range=prices, recent_candles=[dict(prices, timestamp=stamp, volume=None,
                     ended=True)], study_at=None, studies=[])
        config = configuration(None, chart=VoiceOffer.model_validate(dict(sdp='v=0', chart=chart)).chart)
        evidence = json.loads(config['input'][0]['content'][0]['text'].split('\n', 1)[1])
        self.assertEqual(evidence['market_status'], 'closed')
        self.assertNotIn('feed_status', evidence)
        self.assertIn('Mention the closure only if relevant', config['instructions'])

    async def test_provider_failures_are_sanitized_and_do_not_write_records(self):
        before=self.stored()
        with patch.dict(os.environ,{},clear=True):
            with self.assertRaises(ProviderFailure) as e:LiveVoice().create('v=0',{})
            self.assertEqual(e.exception.status,'missing_credentials')
        for failure,code in [(TimeoutError('private error'),'voice_provider_timeout'),
            (HTTPError('https://api.openai.com/v1/live/sessions',401,'secret echo',{},None),'voice_http_401')]:
            with patch.dict(os.environ,{'OPENAI_API_KEY':'unit-placeholder-only'}),patch('backend.voice.urlopen',side_effect=failure):
                with self.assertRaises(ProviderFailure) as e:LiveVoice().create('v=0',{})
                self.assertEqual(str(e.exception),code)
        with patch.dict(os.environ,{'OPENAI_API_KEY':'unit-placeholder-only'}),patch('backend.voice.urlopen',return_value=http_reply({})):
            with self.assertRaises(ProviderFailure) as e:LiveVoice().create('v=0',{})
            self.assertEqual(e.exception.status,'malformed_answer')
        self.assertEqual(before,self.stored())

    async def test_report_voice_stays_within_live_input_budget(self):
        stamp = '2026-12-07T21:00:00Z'
        setup = dict(status='retested', pivot=124.74, invalidation=118.26)
        report = dict(slot=stamp, generated_at=stamp, analysis=dict(summary='Market summary'),
                      entries=[dict(ticker=f'TST{index}', status='breakout', chart_decision={'choice': 'long'},
                                    weekly_setups={'long': setup}, quote={'change_pct': 3.14})
                               for index in range(50)])
        history = [dict(role='user', content='🎙️' * 2000)] * 12
        captions = [dict(speaker='Assistant', text='é' * 2000)] * 12
        evidence = report_voice_evidence(report, history, captions)
        rows = evidence['findings']['ranked_tickers']
        self.assertEqual(len(rows), 50)
        self.assertEqual(rows[0]['weekly_setups']['long'], setup)
        self.assertTrue(evidence['typed_history'])
        self.assertTrue(evidence['voice_captions'])
        self.assertLessEqual(len(voice_report_json(evidence).encode()), 7600)
        self.assertEqual(configuration(None, report=evidence)['input'][0]['content'][0]['text'].split('\n', 1)[1],
                         voice_report_json(evidence))

    def test_research_voice_only_registers_read_only_tools(self):
        offer = VoiceOffer(sdp='v=0', research={'ticker': ' msft '})
        config = configuration(None, research=offer.research)
        self.assertEqual(offer.research.ticker, 'MSFT')
        self.assertEqual({tool['name'] for tool in config['delegation']['responses']['tools']},
                         {'get_company_news', 'get_reported_earnings'})
        self.assertIn('MSFT', config['input'][0]['content'][0]['text'])
        self.assertNotIn(TRADING_GUIDANCE, config['instructions'])
        with self.assertRaises(ValidationError):
            VoiceOffer(sdp='v=0', research={'ticker': 'MSFT'}, decision_id='another-context')

    def test_research_voice_call_default_override_expiry_and_budget(self):
        now = [100]
        calls = ResearchCalls(clock=lambda: now[0])
        token = calls.open(ResearchVoiceContext(ticker='AAPL'))
        news = ResearchVoiceLookup(name='get_company_news')
        earnings = ResearchVoiceLookup(name='get_reported_earnings', ticker='MSFT')
        with patch('backend.stock_research_voice.company_news.get', side_effect=lambda ticker, **_: ticker) as provider, \
                patch('backend.stock_research_voice.stock_filings.get', side_effect=lambda ticker: ticker):
            self.assertIsNone(calls.lookup('unknown', news))
            self.assertEqual(calls.lookup(token, earnings), 'MSFT')
            for _ in range(23):
                self.assertEqual(calls.lookup(token, news), 'AAPL')
            self.assertEqual(calls.lookup(token, news)['error_code'], 'tool_budget_exhausted')
            self.assertEqual(provider.call_count, 23)
            calls.close(token)
            self.assertIsNone(calls.lookup(token, news))
            token = calls.open(ResearchVoiceContext(ticker='MSFT'))
            now[0] += 3600
            self.assertIsNone(calls.lookup(token, news))

    def test_research_voice_api_mints_and_revokes_session(self):
        from backend.main import app

        result = dict(session={'id': 'test-session'}, transport={'type': 'webrtc', 'sdp': 'v=0'})
        client = TestClient(app)
        with patch.object(LiveVoice, 'create', return_value=result), \
                patch('backend.stock_research_voice.company_news.get', return_value={'ticker': 'AAPL'}) as provider:
            response = client.post('/api/voice/sessions', json={'sdp': 'v=0\r\nm=audio 9 RTP/AVP 0', 'research': {'ticker': 'AAPL'}})
            self.assertEqual(response.status_code, 201)
            self.assertEqual(response.headers['cache-control'], 'no-store')
            headers = {'X-Research-Session': response.json()['research_session']}
            self.assertEqual(client.post('/api/voice/research', headers=headers, json={'name': 'inspect_chart'}).status_code, 422)
            payload = {'name': 'get_company_news', 'query': 'Nano Banana'}
            self.assertEqual(client.post('/api/voice/research', headers=headers, json=payload).json(), {'ticker': 'AAPL'})
            self.assertEqual(client.delete('/api/voice/research', headers=headers).status_code, 204)
            self.assertEqual(client.post('/api/voice/research', headers=headers, json=payload).status_code, 404)
            provider.assert_called_once_with('AAPL', query='Nano Banana')
