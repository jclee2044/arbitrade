"""Reviewed paper application: idempotence, isolation, fill/stop races and atomicity."""
import asyncio
from contextlib import closing
from datetime import UTC,datetime,timedelta
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

from backend.automation import AutomationService
from backend.decisions import DecisionService
from backend.chart_decisions import manifest,decide_image
from backend.indicator_store import IndicatorStore
from backend.observations import ObservationStore
from backend.test_chart_decisions import png
from scripts.decision_fixture import seed,review_answer
from backend.decision_provider import MODEL, ProviderFailure


class Provider:
    name,model,mode,timeout='controlled-automation',MODEL,'controlled',.5
    def __init__(self):
        self.calls=0;self.reviews=0;self.verdict=None;self.action='buy';self.entered=None;self.release=None
        self.evidence='sufficient';self.analyst_fault=None
    def decide_image(self,snapshot,url,questions):
        self.calls+=1
        if self.entered:self.entered.set();self.release.wait(3)
        if self.analyst_fault=='malformed_answer':return dict(model=MODEL,answers=[])
        if self.analyst_fault=='provider_error':raise ProviderFailure('provider_error','controlled_analyst_failure')
        choices=dict(action=self.action,crossover=snapshot['indicators']['crossover'] or 'none',evidence=self.evidence)
        return dict(model=MODEL,answers=[dict(type='choice',name=q['name'],choice=choices[q['name']],confidence=1,
            probabilities=[dict(value=v['value'],probability=int(v['value']==choices[q['name']])) for v in q['choices']]) for q in questions])
    def review(self,evidence,*args):
        self.reviews+=1
        return review_answer(self.verdict,proposal=evidence['analyst']['proposal'])


class AutomationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.state=Path(self.tmp.name)/'state.sqlite3';self.market=Path(self.tmp.name)/'market.sqlite3'
        self.broker,self.now=seed(self.state,self.market);self.broker.order_size=4
        self.provider=Provider();self.ds=DecisionService(self.state,self.market,self.broker,provider=self.provider)
        self.indicators=IndicatorStore(self.state);self.auto=AutomationService(self.broker,self.ds,self.indicators)
        self.run=self.auto.start(short_window=2,long_window=3)['run'];self.account=self.run['account_id']
        self.quote('2026-11-10T15:07:10Z',13);self.quote('2026-11-10T15:08:10Z',19)
        self.now[0]=datetime(2026,11,10,15,9,tzinfo=UTC);self.auto.tick()

    def quote(self,stamp,price,symbol='AAPL'):
        self.now[0]=datetime.fromisoformat(stamp.replace('Z','+00:00'))
        with ObservationStore(self.market) as store:
            store.record(dict(id=symbol,price=price,time=int(self.now[0].timestamp()*1000),test_data=True),self.now[0],source_time_utc=self.now[0].isoformat())
        self.auto.tick()

    def claim(self):return self.auto.claim(self.run['id'],'2026-11-10T15:08:00Z')
    def capture(self,claim):
        binding=manifest(claim['snapshot']);return dict(image_url=png(binding),manifest=binding)
    def state_now(self):return self.broker.snapshot(self.account)
    def balances(self):
        s=self.state_now();return s['account']['cash'],sum(p['shares'] for p in s['positions']),len(s['fills'])
    async def approved(self):
        claim=self.claim();return await self.auto.analyze(claim['attempt']['id'],self.capture(claim))

    async def test_msft_review_and_fill_use_msft_observations(self):
        self.quote('2026-11-10T15:10:10Z', 13, 'MSFT')
        run = self.auto.start(symbol='msft', short_window=2, long_window=3)['run']
        self.assertTrue(run['account_id'].startswith('test-'))
        for minute, price in enumerate([10, 7, 13, 19, 7, 1, 13, 19], start=11):
            self.quote(f'2026-11-10T15:{minute}:10Z', price, 'MSFT')
        self.now[0] = datetime(2026, 11, 10, 15, 19, tzinfo=UTC)
        claim = self.auto.claim(run['id'], '2026-11-10T15:18:00Z')
        self.assertEqual(claim['snapshot']['snapshot']['symbol'], 'MSFT')
        attempt = await self.auto.analyze(claim['attempt']['id'], self.capture(claim))
        self.assertEqual(attempt['status'], 'pending')
        self.quote('2026-11-10T15:19:05Z', 99)
        self.assertEqual(self.auto.attempt(attempt['id'])['status'], 'pending')
        self.quote('2026-11-10T15:19:10Z', 20, 'MSFT')
        self.assertEqual(self.auto.attempt(attempt['id'])['status'], 'filled')
        self.assertEqual(self.balances(), ('920', 4, 1))

    async def test_approved_twice_one_fill_and_pnl_decision_atomic(self):
        self.assertTrue(self.account.startswith('test-'));self.assertEqual(self.balances(),('1000',0,0))
        live_before=self.broker.snapshot('live')
        a=await self.approved();self.assertEqual(a['status'],'pending')
        self.auto.apply(a['id']);self.assertEqual(self.balances(),('1000',0,0))
        self.quote('2026-11-10T15:09:10Z',20)
        self.assertEqual(self.balances(),('920',4,1))
        self.auto.apply(a['id']);duplicate=self.claim();self.assertFalse(duplicate['claimed'])
        self.assertEqual(self.balances(),('920',4,1));self.assertEqual(self.provider.calls,1);self.assertEqual(self.provider.reviews,1)
        a=self.auto.attempt(a['id']);self.assertEqual(a['status'],'filled')
        with closing(sqlite3.connect(self.state)) as c:
            row=c.execute('''SELECT a.decision_id,f.id,p.cash,p.shares,p.total FROM automation_attempts a
                JOIN paper_fills f ON f.id=a.fill_id JOIN paper_pnl_history p ON p.fill_id=f.id WHERE a.id=?''',(a['id'],)).fetchone()
        self.assertEqual(row,(a['decision_id'],a['fill_id'],'920',4,'0'))
        self.assertEqual(len(self.broker.snapshot('live')['fills']),len(live_before['fills']))
        self.assertEqual(self.broker.snapshot('live')['account']['cash'],live_before['account']['cash'])

    async def test_opening_review_cannot_apply_an_approved_buy(self):
        self.run=self.auto.start(short_window=2,long_window=3,run_only=True)['run']
        with self.assertRaisesRegex(ValueError,'opening review'):
            self.claim()
        claim=self.auto.claim(self.run['id'],'2026-11-10T15:08:00Z',initial=True)
        snapshot=claim['snapshot']['snapshot']
        resumed=self.auto.claim(self.run['id'],'2026-11-10T15:08:00Z',initial=True)
        self.assertEqual(resumed['snapshot'],claim['snapshot'])
        self.assertEqual(resumed['attempt']['id'],claim['attempt']['id'])
        self.assertEqual(snapshot['account_as_of'],self.run['started_at'])
        self.assertFalse(snapshot['completeness']['paper_order_eligible'])
        attempt=await self.auto.analyze(claim['attempt']['id'],self.capture(claim))
        self.assertEqual((attempt['status'],attempt['reason']),('no_order','startup_review_only'))
        self.assertEqual(self.ds.get_decision(attempt['decision_id'])['proposal'],'buy')
        self.assertIsNone(self.auto.apply(attempt['id'])['order_id'])
        self.quote('2026-11-10T15:09:10Z',20)
        self.assertEqual(self.balances(),('1000',0,0))
        self.assertFalse(self.auto.claim(self.run['id'],'2026-11-10T15:08:00Z',initial=True)['claimed'])

    def test_start_retry_reuses_the_same_run_without_rearming_it(self):
        request_id='337d225d-0707-44cd-83a4-fda26bdd4e24'
        run=self.auto.start(request_id=request_id,run_only=True)['run']
        self.assertEqual(run['id'],request_id)
        same=self.auto.start(request_id=request_id,run_only=True)['run']
        self.assertEqual(same,run)
        self.auto.stop(run['id'])
        self.assertEqual(self.auto.start(request_id=request_id,run_only=True)['run']['enabled'],0)

    async def check_wait_scenarios(self, first_minute, signal, trade, abstention, next_prices):
        before=self.state_now()
        for index,(case,status,code) in enumerate([
            ('abstention','valid',None),
            ('weak_chart','insufficient_evidence','recapture_or_review_insufficient'),
            ('no_trade_support','review_rejected','trade_support_missing'),
            ('reviewer_disagreement','review_rejected','review_action_mismatch'),
            ('malformed_answer','malformed_answer','expected_three_named_answers'),
            ('provider_error','provider_error','controlled_analyst_failure'),
        ]):
            with self.subTest(case=case, signal=signal):
                minute=first_minute+index*3
                self.provider.action=abstention if case=='abstention' else trade
                self.provider.evidence='insufficient' if case in {'abstention','weak_chart'} else 'sufficient'
                self.provider.verdict={'no_trade_support':'accept','reviewer_disagreement':
                    'support_sell' if trade=='buy' else 'support_buy'}.get(case)
                self.provider.analyst_fault=case
                claim=self.auto.claim(self.run['id'],f'2026-11-10T15:{minute:02}:00Z')
                self.assertEqual(claim['snapshot']['snapshot']['indicators']['crossover'],signal)
                a=await self.auto.analyze(claim['attempt']['id'],self.capture(claim))
                d=self.ds.get_decision(a['decision_id'])
                self.assertEqual((d['status'],d['error_code']),(status,code))
                self.assertEqual(a['status'],'no_order' if case=='abstention' else 'skipped')
                self.assertFalse(d['review']['final_check']['trade_supported'])
                self.assertIsNone(a['order_id']);self.assertIsNone(a['fill_id'])
                if case=='abstention':
                    self.assertTrue(d['review']['final_check']['passed'])
                    self.assertEqual(d['proposal'],abstention)
                    self.assertIn('too little evidence',d['review']['final_check']['abstention_reason'])
                if case in {'malformed_answer','provider_error'}:
                    self.assertIsNone(d['proposal'])
                    self.assertEqual(d['review']['reviewer']['status'],'skipped')
                for offset,price in enumerate(next_prices, start=1):
                    self.quote(f'2026-11-10T15:{minute+offset:02}:10Z',price)
                self.now[0]=datetime(2026,11,10,15,minute+4,tzinfo=UTC)
                after=self.state_now()
                self.assertEqual(after['account']['cash'],before['account']['cash'])
                self.assertEqual([(p['symbol'],p['shares']) for p in after['positions']],
                                 [(p['symbol'],p['shares']) for p in before['positions']])
                self.assertEqual(after['orders'],before['orders'])
                self.assertEqual(after['fills'],before['fills'])

    async def test_uncertain_and_failed_entries_leave_flat_account_unchanged(self):
        await self.check_wait_scenarios(8,'up','buy','wait',(1,13,19))

    async def test_uncertain_and_failed_exits_keep_the_open_position(self):
        attempt=await self.approved()
        self.quote('2026-11-10T15:09:10Z',20)
        self.assertEqual(self.auto.attempt(attempt['id'])['status'],'filled')
        self.quote('2026-11-10T15:09:50Z',1)
        self.now[0]=datetime(2026,11,10,15,10,tzinfo=UTC)
        await self.check_wait_scenarios(9,'down','close','hold',(13,19,1))

    async def test_pending_trade_rechecks_saved_affirmative_support_before_fill(self):
        attempt=await self.approved()
        self.assertEqual(attempt['status'],'pending')
        with closing(sqlite3.connect(self.state)) as c,c:
            review=self.ds.get_decision(attempt['decision_id'])['review']
            del review['final_check']['trade_supported']
            c.execute('UPDATE decision_reviews SET payload_json=? WHERE decision_id=?',
                      (json.dumps(review),attempt['decision_id']))
        self.quote('2026-11-10T15:09:10Z',20)
        a=self.auto.attempt(attempt['id'])
        self.assertEqual((a['reason'],a['fill_id']),('trade_support_missing',None))
        self.assertEqual(self.balances(),('1000',0,0))

    async def test_veto_missing_image_and_manual_question_no_orders(self):
        claim=self.claim();before=self.balances()
        manual=await decide_image(self.ds,claim['snapshot']['snapshot']['snapshot_id'],self.capture(claim))
        self.assertTrue(manual['review']['final_check']['passed']);self.assertEqual(self.balances(),before)
        self.provider.verdict='reject_unsupported_signal'
        a=await self.auto.analyze(claim['attempt']['id'],self.capture(claim))
        self.assertEqual((a['status'],a['reason']),('skipped','decision_not_approved'));self.assertEqual(self.balances(),before)
        # A separate strategy key can test a failed capture without reusing the handled candle.
        self.auto.stop(self.run['id']);self.run=self.auto.start(short_window=2,long_window=4)['run']
        self.quote('2026-11-10T15:09:10Z',20);self.now[0]+=timedelta(minutes=1)
        claim=self.auto.claim(self.run['id'],'2026-11-10T15:09:00Z');calls=self.provider.calls
        a=await self.auto.analyze(claim['attempt']['id'],None,'chart_unavailable')
        self.assertEqual(a['status'],'skipped');self.assertIsNotNone(a['decision_id']);self.assertEqual(self.provider.calls,calls)
        self.assertEqual(self.ds.get_decision(a['decision_id'])['status'],'invalid_image')

    async def test_stop_during_model_reply_and_pending_order(self):
        claim=self.claim();self.provider.entered=threading.Event();self.provider.release=threading.Event()
        task=asyncio.create_task(self.auto.analyze(claim['attempt']['id'],self.capture(claim)))
        self.assertTrue(await asyncio.to_thread(self.provider.entered.wait,1))
        self.auto.stop(self.run['id']);self.provider.release.set();a=await task
        self.assertEqual((a['status'],a['reason']),('skipped','automation_stopped'));self.assertEqual(self.balances(),('1000',0,0))
        self.assertFalse(self.state_now()['orders'])

    async def test_stop_cancels_pending_and_restart_deduplicates(self):
        a=await self.approved();self.auto.stop(self.run['id']);self.quote('2026-11-10T15:09:10Z',20)
        self.assertEqual(self.balances(),('1000',0,0));self.assertEqual(self.auto.attempt(a['id'])['reason'],'automation_stopped')
        self.auto=AutomationService(self.broker,self.ds,self.indicators)
        self.run=self.auto.start(short_window=2,long_window=3)['run']
        self.assertFalse(self.claim()['claimed']);self.assertEqual(self.provider.calls,1)

    async def test_stopping_an_approved_run_preserves_deterministic_exits(self):
        attempt = await self.approved()
        self.quote('2026-11-10T15:09:10Z', 20)
        self.assertEqual(self.auto.attempt(attempt['id'])['status'], 'filled')
        self.broker.execute(self.account, request_id='protect-position', action='protect', quantity=4,
                            protection={'stop_loss': 18, 'take_profit': 24})
        self.auto.stop(self.run['id'])
        before = self.state_now()
        exits = [order for order in before['orders'] if order['origin'] == 'protective']
        self.assertEqual(len(exits), 2)
        self.assertEqual({order['status'] for order in exits}, {'pending'})
        self.quote('2026-11-10T15:09:20Z', 15)
        self.assertEqual(self.balances(), ('980', 0, 2))
        after = self.state_now()
        self.assertEqual({order['protection_role']: order['status'] for order in after['orders']
                          if order['origin'] == 'protective'}, {'stop_loss': 'filled', 'take_profit': 'cancelled'})
        self.assertEqual(self.auto.attempt(attempt['id'])['fill_id'], before['fills'][0]['id'])
        self.assertEqual((self.provider.calls, self.provider.reviews), (1, 1))

    async def test_fill_rechecks_price_cash_age_and_transaction_rollback(self):
        a=await self.approved()
        self.quote('2026-11-10T15:09:10Z',300)
        self.assertEqual(self.balances(),('1000',0,0));self.assertEqual(self.auto.attempt(a['id'])['reason'],'Insufficient cash at fill')

    async def test_stale_decision_and_fill_failure_rollback(self):
        a=await self.approved();self.now[0]+=timedelta(seconds=121)
        self.quote(self.now[0].isoformat(),20)
        self.assertEqual(self.balances(),('1000',0,0));self.assertEqual(self.auto.attempt(a['id'])['reason'],'decision_expired')

    async def test_expiry_without_a_new_quote_or_status_poll(self):
        attempt=await self.approved()
        self.now[0]+=timedelta(seconds=121)
        self.auto.tick()
        self.assertEqual(self.auto.attempt(attempt['id'])['reason'],'decision_expired')
        self.assertEqual(self.state_now()['orders'][0]['status'],'cancelled')
        self.assertEqual(self.balances(),('1000',0,0))

    async def test_fill_pnl_and_application_roll_back_together(self):
        a=await self.approved();before=self.state_now()
        from backend import pnl
        original=pnl.record_fill
        def fail(c,fill,order,cash):
            if order['account_id']==self.account:raise RuntimeError('controlled fill failure')
            return original(c,fill,order,cash)
        with patch.object(pnl,'record_fill',side_effect=fail):
            with self.assertRaisesRegex(RuntimeError,'controlled fill failure'):self.quote('2026-11-10T15:09:10Z',20)
        self.assertEqual(self.balances(),('1000',0,0));self.assertEqual(self.auto.attempt(a['id'])['status'],'pending')
        self.auto.tick();self.assertEqual(self.balances(),('920',4,1));self.assertEqual(self.auto.attempt(a['id'])['status'],'filled')

    async def test_restart_cancels_pending_before_new_receipt_and_stale_quote(self):
        a=await self.approved()
        self.auto=AutomationService(self.broker,self.ds,self.indicators)
        self.quote('2026-11-10T15:09:10Z',20)
        self.assertEqual(self.balances(),('1000',0,0));self.assertEqual(self.auto.attempt(a['id'])['reason'],'backend_restarted')

    async def test_stale_fill_quote_rejected(self):
        a=await self.approved();self.now[0]=datetime(2026,11,10,15,9,40,tzinfo=UTC)
        with ObservationStore(self.market) as store:
            store.record(dict(id='AAPL',price=20,time=1,test_data=True),self.now[0],source_time_utc='2026-11-10T15:09:01Z')
        self.auto.tick();self.assertEqual(self.auto.attempt(a['id'])['reason'],'stale_fill_quote')
        self.assertEqual(self.balances(),('1000',0,0))

    async def test_close_whole_position_and_wait_no_order(self):
        a=await self.approved();self.quote('2026-11-10T15:09:10Z',20)
        self.quote('2026-11-10T15:09:50Z',1);self.now[0]=datetime(2026,11,10,15,10,tzinfo=UTC)
        self.provider.action='close';claim=self.auto.claim(self.run['id'],'2026-11-10T15:09:00Z')
        a=await self.auto.analyze(claim['attempt']['id'],self.capture(claim));self.assertEqual(a['status'],'pending')
        self.quote('2026-11-10T15:10:10Z',10);self.assertEqual(self.balances(),('960',0,2))
        self.provider.action='wait';self.now[0]=datetime(2026,11,10,15,11,tzinfo=UTC)
        claim=self.auto.claim(self.run['id'],'2026-11-10T15:10:00Z')
        a=await self.auto.analyze(claim['attempt']['id'],self.capture(claim));self.assertEqual(a['status'],'no_order')
        self.assertEqual(len(self.state_now()['orders']),2)

    async def test_sell_rechecks_position_after_manual_order(self):
        await self.approved();self.quote('2026-11-10T15:09:10Z',20)
        self.quote('2026-11-10T15:09:50Z',1);self.now[0]=datetime(2026,11,10,15,10,tzinfo=UTC)
        # An earlier manual order consumes shares before the automated sale's FIFO turn.
        self.broker.execute(self.account,request_id='manual-close',action='close',after_receipt_id=self.broker.market_cursor())
        self.provider.action='sell';claim=self.auto.claim(self.run['id'],'2026-11-10T15:09:00Z')
        a=await self.auto.analyze(claim['attempt']['id'],self.capture(claim));self.quote('2026-11-10T15:10:10Z',10)
        self.assertEqual(self.auto.attempt(a['id'])['reason'],'Insufficient shares at fill')
        self.assertEqual(self.balances(),('960',0,2))
