import asyncio
import base64
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import sqlite3
import unittest

from fastapi import HTTPException
from pydantic import ValidationError

from backend.market_analysis import MarketAnalysis, TickerSummaryRequest, daily_evidence, slots, weekly_bars, weekly_evidence, candle_preview, price_reading
from backend.chart_commands import chart_calendar, pack_source
from backend.chart_inspection import saved_parts
from backend.market_analysis import evidence_progress, structure_sessions
from backend.market_analysis_models import MarketAnalysisModels, MarketSummary, TickerSummary, display_market_summary
from backend.market_analysis_guidance import directional_wait_reason
from backend.provider_history import MARKET_ZONE
from backend.weinstein import relative_change


def et(day, hour, minute=0):
    return datetime.fromisoformat(day).replace(hour=hour, minute=minute, tzinfo=MARKET_ZONE)


class ScheduleTests(unittest.IsolatedAsyncioTestCase):
    async def test_manual_progress_resets_on_retry_and_finishes_only_after_save(self):
        now = et('2026-12-03', 13)
        entered, release = asyncio.Event(), asyncio.Event()
        use_failure = True

        async def build(_tickers, slot):
            evidence_progress.get()(1, 4)
            entered.set()
            await release.wait()
            if use_failure:
                raise RuntimeError('Controlled failure')
            evidence_progress.get()(4, 4)
            return dict(slot=slot.isoformat(), generated_at=slot.isoformat(), entries=[])

        with TemporaryDirectory() as directory:
            service = MarketAnalysis(Path(directory) / 'progress.sqlite3', build, clock=lambda: now)
            self.assertEqual(service.request_run()['manual_progress'], dict(phase='queued', completed=0, total=None))
            run = asyncio.create_task(service.run_manual())
            await entered.wait()
            self.assertEqual(service.request_run()['manual_progress'], dict(phase='loading_charts', completed=1, total=5))
            self.assertIsNone(service.state()['report'])
            release.set()
            self.assertIsNone(await run)
            self.assertEqual(service.state()['manual_status'], 'failed')
            self.assertEqual(service.state()['manual_progress']['completed'], 1)

            use_failure = False
            self.assertEqual(service.request_run()['manual_progress'], dict(phase='queued', completed=0, total=None))
            await service.run_manual()
            state = service.state()
            self.assertEqual(state['manual_status'], 'ready')
            self.assertEqual(state['manual_progress'], dict(phase='ready', completed=5, total=5))
            self.assertEqual(state['report']['trigger'], 'manual')

    def test_structure_uses_latest_received_close_without_crossing_a_gap(self):
        sessions = [(day, et(day, 9, 30), et(day, 16)) for day in ('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04')]
        data = {day: dict(date=day) for day in ('2026-12-01', '2026-12-03')}
        bars = structure_sessions(data, et('2026-12-04', 19), sessions)
        self.assertEqual([bar['date'] for bar in bars], ['2026-12-03'])
        self.assertEqual([bar['date'] for bar in structure_sessions(data, et('2026-12-03', 15), sessions)], ['2026-12-01'])

    def test_market_summary_requires_up_to_three_short_complete_sentences(self):
        sentences = ['SPY closed at 728.08, below its 30-week SMA.', 'Breadth weakened.', 'BRK.B held above support.']
        self.assertEqual(MarketSummary(recommendation='defensive', sentences=sentences).sentences, sentences)
        for invalid in ([], sentences + ['Volume increased.'], ['SPY weakened. Breadth fell.'],
                        ['SPY closed below'], ['Volume...'], ['.'], ['SPY ' + 'fell ' * 24 + 'again.']):
            with self.subTest(sentences=invalid), self.assertRaises(ValidationError):
                MarketSummary(recommendation='defensive', sentences=invalid)

    def test_legacy_overview_reads_complete_sentences_without_rewriting_report(self):
        now = et('2026-12-07', 13)
        complete = 'SPY closed at 728.08. Breadth weakened. Volume fell.'
        saved = complete + '\n\nMarket → sector → stock scan (completed weekly 12'
        with TemporaryDirectory() as d:
            service = MarketAnalysis(Path(d) / 'state.sqlite3', None, clock=lambda: now)
            service.store_report(dict(slot=now.isoformat(), generated_at=now.isoformat(), entries=[],
                                      analysis=dict(summary=saved)), 1, now.isoformat())
            self.assertEqual(service.state()['report']['analysis']['summary'], complete)
            self.assertEqual(service.saved_report(1, now.isoformat())['analysis']['summary'], saved)
        self.assertEqual(display_market_summary(complete + ' A fourth sentence.'), complete)
        long = 'SPY ' + 'remained ' * 22 + 'below its average.'
        self.assertEqual(display_market_summary(f'{long} {long}'), long)
        self.assertIsNone(display_market_summary('SPY closed below'))

    def test_overview_leads_with_actual_session_data_and_dated_weekly_close(self):
        now = et('2026-12-10', 14, 32)
        previous_week = dict(week='2026-12-04', close=102, sma30=105)
        analysis = dict(status='ready', summary='SPY closed the week below its average. Several setups failed.')
        entries = [dict(ticker=ticker, quote={'change_pct': change} if change is not None else None)
                   for ticker, change in zip(['IBM', 'MSFT', 'AAPL', 'PFE'], [1, -1, 0, None])]
        with TemporaryDirectory() as d:
            service = MarketAnalysis(Path(d) / 'state.sqlite3', None, clock=lambda: now)
            for day, hour, minute in [('2026-12-09', 16, 0), ('2026-12-10', 14, 30)]:
                reading = et(day, hour, minute)
                report = dict(slot=(reading + timedelta(minutes=2)).isoformat(), generated_at=now.isoformat(),
                              session=day, entries=entries, benchmark_evidence=previous_week, analysis=analysis,
                              quote=dict(price=99, change_pct=-2, as_of=reading.isoformat()))
                service.store_report(report, 1, report['slot'])
                if day == '2026-12-09':
                    historical = report['slot']
            summary = service.state()['report']['analysis']['summary']
            self.assertEqual(summary,
                             'SPY was $99.00 (-2.00% on the session) on Dec 10 at 2:30 p.m. Eastern, '
                             'with 1 up, 1 down, 1 flat, and 1 unavailable on the watchlist. '
                             'SPY closed the week ending Dec 4 at $102.00, below its 30-week SMA of $105.00. '
                             'Several setups failed.')
            saved = service.state(1, historical)['report']['analysis']['summary']
            self.assertIn('Dec 9 at 4:00 p.m. Eastern', saved)
            self.assertEqual(service.saved_report(1, historical)['analysis'], analysis)
            report.update(quote=None, analysis={})
            service.store_report(report, 1, report['slot'])
            self.assertTrue(service.state()['report']['analysis']['summary'].startswith(
                'SPY’s Dec 10 session quote was unavailable, with 1 up, 1 down'))

    def test_dst_and_weekends(self):
        for day, offset in [('2026-07-04',-4),('2026-12-05',-5)]:
            for hour in (10,13,16):
                stamp = et(day,hour)
                self.assertEqual(slots(stamp)[0],stamp)
                self.assertEqual(slots(stamp-timedelta(seconds=1))[1],stamp)
                self.assertEqual(stamp.utcoffset(),timedelta(hours=offset))
        self.assertEqual(slots(et('2026-03-08',8))[1].hour,10)
        self.assertEqual(slots(et('2026-11-01',8))[0].hour,16)
        self.assertEqual(slots(et('2026-03-08', 8), ('02:30',))[1], et('2026-03-09', 2, 30))
        repeated = et('2026-11-01', 1, 15).replace(fold=1)
        self.assertEqual(slots(repeated, ('01:30',))[0].fold, 0)
        self.assertEqual(slots(repeated, ('01:30',))[1], et('2026-11-02', 1, 30))

    async def test_three_reports_restart_and_list_revision(self):
        now = et('2026-12-02',10)
        built = []
        async def make(tickers, slot):
            built.append((slot.hour,tickers))
            return dict(slot=slot.isoformat(), market=True, quote={'price':1},
                        generated_at=now.isoformat(), entries=[])
        with TemporaryDirectory() as d:
            path = Path(d)/'state.sqlite3'
            service = MarketAnalysis(path,make,clock=lambda:now)
            for hour in (10,13,16):
                now = et('2026-12-02',hour)
                await service.run_once()
                await service.run_once()
            service = MarketAnalysis(path,make,clock=lambda:now)
            await service.run_once()
            self.assertEqual([h for h,_ in built],[10,13,16])
            self.assertEqual(service.state()['report']['slot'],now.isoformat())
            self.assertIsNone(service.save(['AMD'])['report'])
            await service.run_once()
            service.save(['AMD'])
            await service.run_once()
            self.assertEqual(len(built),4)
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute('SELECT COUNT(*) FROM market_reports').fetchone()[0],4)
            settings = service.save(['AMD'], ['12:58', '16:10'])
            self.assertIsNone(settings['report'])
            self.assertEqual(settings['due'], et('2026-12-02', 12, 58).isoformat())
            await service.run_once()
            service = MarketAnalysis(path, make, clock=lambda:now)
            self.assertEqual(service.state()['times'], ['12:58', '16:10'])
            self.assertEqual(service.state()['report']['slot'], settings['due'])
            self.assertEqual(service.save(['AMD'])['revision'], settings['revision'])

    async def test_paused_schedule_survives_restart_and_skips_missed_slots(self):
        now = et('2026-12-02', 10)
        built = []

        async def build(tickers, slot):
            built.append(slot)
            return dict(slot=slot.isoformat(), market=True, quote={'price': 1},
                        generated_at=now.isoformat(), entries=[])

        with TemporaryDirectory() as directory:
            path = Path(directory) / 'state.sqlite3'
            with closing(sqlite3.connect(path)) as db, db:
                db.execute('CREATE TABLE analysis_schedule (id INTEGER PRIMARY KEY, times TEXT)')
                db.execute('INSERT INTO analysis_schedule VALUES (1, ?)', ('["10:00", "13:00"]',))
            service = MarketAnalysis(path, build, clock=lambda: now)
            original = service.state()
            self.assertTrue(original['schedule_enabled'])
            await service.run_once()

            paused = service.save(original['tickers'], original['times'], schedule_enabled=False)
            self.assertFalse(paused['schedule_enabled'])
            self.assertIsNone(paused['due'])
            self.assertIsNone(paused['next'])
            self.assertEqual(paused['revision'], original['revision'])
            self.assertEqual(paused['report']['slot'], now.isoformat())
            self.assertEqual(paused['times'], original['times'])

            now = et('2026-12-02', 14)
            service = MarketAnalysis(path, build, clock=lambda: now)
            self.assertFalse(service.save(original['tickers'], original['times'])['schedule_enabled'])
            self.assertIsNone(await service.run_once())
            self.assertEqual(built, [et('2026-12-02', 10)])

            new_times = ['10:00', '12:30']
            edited = service.save(original['tickers'], new_times, schedule_enabled=False)
            self.assertEqual(edited['times'], new_times)
            self.assertEqual(edited['report'], paused['report'])
            self.assertEqual(edited['revision'], paused['revision'])
            resumed = service.save(original['tickers'], new_times, schedule_enabled=True)
            self.assertTrue(resumed['schedule_enabled'])
            self.assertIsNone(resumed['due'])
            self.assertEqual(resumed['next'], et('2026-12-03', 10).isoformat())
            self.assertEqual(resumed['report'], paused['report'])
            service = MarketAnalysis(path, build, clock=lambda: now)
            self.assertIsNone(await service.run_once())
            now = et('2026-12-03', 10, 5)
            service.save(original['tickers'], new_times, schedule_enabled=True)
            await service.run_once()
            self.assertEqual(service.state()['revision'], original['revision'] + 1)
            self.assertEqual(built, [et('2026-12-02', 10), et('2026-12-03', 10)])

    async def test_model_checkpoint_resumes_and_data_retry_reuses_completed_summary(self):
        now = et('2026-12-02', 10, 2)
        builds, model_calls = [], []

        async def build(tickers, slot):
            builds.append(slot)
            return dict(slot=slot.isoformat(), generated_at=now.isoformat(), market=True, quote={'price': 1},
                        entries=[dict(ticker='AMD', status='unavailable', quote=None, preview=[])])

        class Models:
            async def enrich(self, report, checkpoint):
                model_calls.append(report['analysis']['status'])
                if len(model_calls) == 1:
                    report['entries'][0]['chart_decision'] = {'status': 'no_chart'}
                    checkpoint(report)
                    raise RuntimeError('simulated interruption')
                self.saved_decision = report['entries'][0]['chart_decision']
                report['analysis'].update(status='unavailable')
                checkpoint(report)

        with TemporaryDirectory() as d:
            models = Models()
            path = Path(d) / 'state.sqlite3'
            service = MarketAnalysis(path, build, models=models, clock=lambda: now)
            with self.assertRaisesRegex(RuntimeError, 'simulated interruption'):
                await service.run_once()
            self.assertEqual(service.state()['report']['analysis']['status'], 'pending')
            service = MarketAnalysis(path, build, models=models, clock=lambda: now)
            await service.run_once()
            self.assertEqual(models.saved_decision, {'status': 'no_chart'})
            now += timedelta(seconds=70)
            await service.run_once()
            self.assertEqual(len(builds), 2)
            self.assertEqual(len(model_calls), 2)
            with closing(sqlite3.connect(path)) as db:
                body, attempts = db.execute('SELECT body,attempts FROM market_reports').fetchone()
                self.assertEqual(attempts, 2)
                self.assertEqual(json.loads(body)['analysis']['status'], 'unavailable')

    async def test_ticker_summary_is_on_demand_and_survives_restart(self):
        now = et('2026-12-07', 13)
        stamp = now.isoformat()
        candles = [dict(time='2026-12-04', open=9, low=8, high=13, close=12)]
        calls = []
        started, release = asyncio.Event(), asyncio.Event()

        class Summarizer:
            async def summarize_ticker(self, parts, report):
                facts = json.loads(parts[0]['text'])
                calls.append(facts['ticker'])
                self.cutoff = facts['cutoff']
                assert 'market_summary' not in facts and 'market_trend' not in facts['available_highlights']
                if facts['ticker'] == 'JNJ':
                    started.set()
                    await release.wait()
                    return TickerSummary(ticker='JNJ', highlights=[], possible_pattern=None)
                return TickerSummary(ticker='WRONG', highlights=[], possible_pattern=None)

        with TemporaryDirectory() as temp:
            model = Summarizer()
            path = Path(temp) / 'state.db'
            models = MarketAnalysisModels(None, model)
            service = MarketAnalysis(path, None, clock=lambda: now, models=models)
            rows = [dict(ticker=t, status='wait', chart_decision=dict(status='valid', choice='wait', id=t),
                         preview_closed_at=stamp, preview=candles) for t in ('AAPL', 'JNJ', 'CAT')]
            rows[0]['summary'] = 'Original paragraph.'
            report = dict(slot=stamp, generated_at=stamp, trigger='manual', entries=rows,
                          analysis=dict(status='partial', summary='Original market overview.'))
            service.store_report(report, 1, stamp)
            displayed = service.state()['report']['entries']
            self.assertEqual(displayed[0]['summary'], 'Wait on AAPL. Original paragraph.')
            self.assertEqual(displayed[1]['entry_brief'], 'Wait on JNJ.')
            self.assertEqual(calls, [])

            def request(ticker, generation=stamp):
                return TickerSummaryRequest(ticker=ticker, slot=stamp, revision=1, generated_at=generation)

            self.assertEqual(await service.ticker_summary(request('AAPL')), 'Wait on AAPL. Original paragraph.')
            with self.assertRaises(HTTPException) as stale:
                await service.ticker_summary(request('JNJ', '2000-01-01'))
            self.assertEqual(stale.exception.status_code, 409)
            expected = 'Wait on JNJ. A completed daily close is unavailable. The sector comparison is unavailable.'
            first = asyncio.create_task(service.ticker_summary(request('JNJ')))
            await asyncio.wait_for(started.wait(), timeout=2)
            second = asyncio.create_task(service.ticker_summary(request('JNJ')))
            first.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await first
            release.set()
            self.assertEqual(await second, expected)
            self.assertIsNone(await service.ticker_summary(request('CAT')))

            service = MarketAnalysis(path, None, clock=lambda: now, models=models)
            self.assertEqual(await service.ticker_summary(request('JNJ')), expected)
            self.assertIsNone(await service.ticker_summary(request('CAT')))
            self.assertEqual(calls, ['JNJ', 'CAT'])
            self.assertEqual(model.cutoff, stamp)
            stored = service.saved_report(1, stamp)
            self.assertEqual(stored['entries'][1].pop('summary'), expected)
            self.assertEqual(stored['entries'][2].pop('summary_status'), 'unavailable')
            self.assertEqual(stored, report)

            new_generation = (now + timedelta(seconds=1)).isoformat()
            service.store_report(dict(report, generated_at=new_generation), 1, stamp)
            self.assertNotIn('summary', service.state()['report']['entries'][1])
            self.assertEqual(await service.ticker_summary(request('JNJ', new_generation)), expected)
            self.assertEqual(calls, ['JNJ', 'CAT', 'JNJ'])

    def test_missing_day_and_early_close(self):
        days = {'2026-11-25':dict(open=101, close=102, high=103, low=100, volume=100),
                '2026-11-27':dict(open=103, close=105, high=106, low=102, volume=150)}
        sessions = [(day,et(day,9,30),et(day,hour)) for day,hour in
                    [('2026-11-24',16),('2026-11-25',16),('2026-11-27',13)]]
        friday = sessions[-1][2]
        self.assertEqual(weekly_bars(days,friday,[sessions]),[])
        self.assertEqual(weekly_bars(days,friday-timedelta(seconds=1),[sessions[1:]]),[])
        self.assertEqual(weekly_bars(days,friday,[sessions[1:]]), [
            dict(date='2026-11-27', open=101, close=105, high=106, low=100, volume=250)])
        days['2026-11-25']['volume']=0
        self.assertIsNone(weekly_bars(days,friday,[sessions[1:]])[0]['volume'])
        price=price_reading(days,friday,sessions[-1],sessions[-2],friday+timedelta(hours=3),[])
        self.assertEqual(price['price'],105)
        self.assertEqual(price['as_of'],friday.isoformat())
        intraday = [{'timestamp': et('2026-11-27', 12, minute).isoformat(), 'close': close}
                    for minute, close in [(50, 144), (55, 999)]]
        price = price_reading(days, friday, sessions[-1], sessions[-2], et('2026-11-27', 12, 58), intraday)
        self.assertEqual(price['price'], 144)
        self.assertEqual(price['as_of'], et('2026-11-27', 12, 55).isoformat())

    def test_daily_averages_need_contiguous_completed_sessions(self):
        start = et('2026-04-01', 16)
        sessions = [(stamp.date().isoformat(), stamp.replace(hour=9, minute=30), stamp)
                    for stamp in (start + timedelta(days=i) for i in range(201))]
        days = {label: dict(date=label, close=i + 1, volume=100) for i, (label, _, _) in enumerate(sessions)}
        data = daily_evidence(days, sessions[-2][2], sessions[:-1])
        self.assertEqual((data['sma50'], data['sma200'], data['bar_volume']), (175.5, 100.5, 100))
        self.assertEqual(data['as_of'], sessions[-2][2].isoformat())
        days.pop(sessions[-52][0])
        data = daily_evidence(days, sessions[-2][2], sessions[:-1])
        self.assertEqual((data['sma50'], data['sma200']), (175.5, None))
        data = daily_evidence(days, sessions[-2][2], sessions)
        self.assertEqual((data['sma50'], data['sma200'], data['bar_volume']), (None, None, None))

    def test_relative_strength_requires_aligned_weeks_and_volume_keeps_missing_baseline_unknown(self):
        stock = [dict(date=str(i), close=20 + i, volume=300 if i == 13 else 100, high=35, low=15)
                 for i in range(14)]
        spy = [dict(bar, close=20) for bar in stock]
        self.assertAlmostEqual(relative_change(stock, spy), 65)
        spy[-2]['date'] = 'missing'
        self.assertIsNone(relative_change(stock, spy))
        self.assertEqual(weekly_evidence(stock)['volume_vs_prior_4_weeks'], 3)
        stock[-3]['volume'] = None
        evidence = weekly_evidence(stock)
        self.assertEqual(evidence['bar_volume'], 300)
        self.assertIsNone(evidence['volume_vs_prior_4_weeks'])

    def test_decision_view_uses_archived_attachment_or_original_report_renderer(self):
        slot = et('2026-12-01', 16).isoformat()
        day = dict(date='2026-12-01', open=10, high=12, low=9, close=11, volume=200)
        week = dict(time='2026-11-27', open=10, high=16, low=8, close=12, volume=1000)
        row = dict(ticker='IBM', daily_chart=[day], preview=[week], resistance=14)
        report = dict(slot=slot, generated_at=slot, entries=[row])
        with TemporaryDirectory() as directory:
            service = MarketAnalysis(Path(directory)/'report.sqlite3', None, clock=lambda: datetime.fromisoformat(slot))
            service.store_report(report, 1, slot)
            for frame in ('1d', '1w'):
                image = saved_parts(report, row, frame)[1]['image_url']
                self.assertEqual(service.decision_chart(1, slot, slot, 'IBM', frame),
                                 base64.b64decode(image.split(',')[1]))
            # The archived attachment takes precedence if the renderer later changes.
            row['chart_decision'] = dict(view_images={'1d': saved_parts(report, row, '1d')[1]['image_url']})
            original = service.decision_chart(1, slot, slot, 'IBM', '1d')
            day.update(high=100, close=25)
            row['preview'] = []
            service.store_report(report, 1, slot)
            self.assertEqual(service.decision_chart(1, slot, slot, 'IBM', '1d'), original)
            shown = service.state()['report']['entries'][0]
            self.assertEqual(set(shown['chart_views']), {'1d'})
            self.assertNotIn('view_images', shown['chart_decision'])
            for stamp, ticker, frame in [(slot, 'IBM', '1w'), (slot, 'SPY', '1d'), ('stale', 'IBM', '1d')]:
                with self.assertRaises(HTTPException) as missing:
                    service.decision_chart(1, slot, stamp, ticker, frame)
                self.assertEqual(missing.exception.status_code, 404)

    def test_saved_daily_preview_ends_at_cutoff_and_keeps_full_sma_history(self):
        # On the Friday after Thanksgiving the exchange closes at 1 p.m. Eastern.
        cutoff = et('2026-11-27', 12, 59)
        labels = [label for label, _, _ in chart_calendar(cutoff)][-260:]
        bars = {day: dict(open=i, high=i+1, low=i-1, close=i, volume=100) for i, day in enumerate(labels, 10)}
        archive = pack_source({'1d': bars})
        prior = labels[-2]
        self.assertEqual(prior, '2026-11-25')
        slot = cutoff.isoformat()
        legacy = [dict(bars[day], date=day) for day in labels[-3:]]
        report = dict(slot=slot, generated_at=slot, chart_archive={'IBM': archive},
                      entries=[dict(ticker='IBM'), dict(ticker='OLD', daily_chart=legacy),
                               dict(ticker='EMPTY', preview=[dict(time=prior)])])
        with TemporaryDirectory() as directory:
            service = MarketAnalysis(Path(directory)/'report.sqlite3', None, clock=lambda: cutoff)
            service.store_report(report, 1, slot)
            ibm, old, empty = service.state()['report']['entries']
            shown = ibm['daily_preview']
            self.assertEqual([b['time'] for b in shown], labels[-51:-1])
            self.assertEqual(shown[-1]['close'], bars[prior]['close'])
            for point in (shown[0], shown[-1]):
                for window in (50, 200):
                    self.assertEqual(point[f'sma{window}'], point['close'] - (window-1)/2)
            self.assertEqual([b['time'] for b in old['daily_preview']], labels[-3:-1])
            self.assertIsNone(old['daily_preview'][-1]['sma50'])
            self.assertEqual(empty['daily_preview'], [])
            self.assertEqual(service.saved_report(1, slot), report)

    def test_weekly_preview_samples_daily_averages_at_each_close(self):
        start = et('2025-07-01', 16)
        sessions = [(day.date().isoformat(), day.replace(hour=9, minute=30), day)
                    for day in (start + timedelta(days=i) for i in range(410))]
        days = {label: dict(date=label, open=i + 1, high=i + 1, low=i + 1, close=i + 1)
                for i, (label, _, _) in enumerate(sessions)}
        days.pop(sessions[205][0])
        weeks = [days[sessions[i][0]] for i in (199, 204, 206, 255, 405)]
        preview = candle_preview(days, sessions[405][2], sessions, weeks)
        self.assertEqual([(bar['sma50'], bar['sma200']) for bar in preview], [
            (175.5, 100.5), (180.5, 105.5), (None, None), (231.5, None), (381.5, 306.5)])

    def test_confirmed_short_requires_context_support_and_a_price_still_below_the_floor(self):
        declining = dict(close=95, prior_12_week_low=100, trend=dict(slope_pct=-1, average=110))
        evidence = dict(stock_weekly=declining, benchmark_weekly=declining, sector_weekly=declining,
                        weekly_screen={'status': 'wait'}, cutoff_quote={'price': 97},
                        relative_strength={'vs_benchmark_pct': -2})
        self.assertIsNone(directional_wait_reason('short', evidence))
        evidence['benchmark_weekly'] = None
        self.assertEqual(directional_wait_reason('short', evidence), 'weekly_breakdown_unconfirmed')
        self.assertEqual(directional_wait_reason('long', evidence), 'weekly_breakout_unconfirmed')
