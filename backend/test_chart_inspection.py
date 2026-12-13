"""Checks for the chart analyst's time, volume and image boundaries."""
from datetime import timedelta
import json
import struct
import unittest
import zlib

from backend.chart_inspection import ChartRequest, chart_parts, inspect_chart, saved_parts, visible_cutoff
from backend.chart_images import chart_png
from backend.decision_research import schedule
from backend.test_market_analysis import et


class ChartInspectionTests(unittest.IsolatedAsyncioTestCase):
    def test_allowed_candles_and_study_intervals_match_the_dashboard(self):
        from backend.chart_commands import WindowStudy
        from backend.timeframes import TIMEFRAMES
        frames = ['1m', '5m', '15m', '30m', '1h', '1d', '1w']
        self.assertEqual(list(TIMEFRAMES), frames)
        self.assertEqual(ChartRequest.model_json_schema()['properties']['timeframe']['enum'], frames)
        self.assertEqual(WindowStudy.model_json_schema()['properties']['timeframe']['enum'], ['chart', *frames])

    async def test_overview_can_request_one_picture_before_its_final_answer(self):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock, patch
        from backend.chart_inspection import report_response
        call = SimpleNamespace(type='function_call', name='inspect_chart', call_id='chart-1',
                               arguments=json.dumps(dict(ticker='TTWO', timeframe='1w', focus='Confirm structure')))
        final = SimpleNamespace(output=[])
        create = AsyncMock(side_effect=[SimpleNamespace(output=[call]), final])
        with patch('backend.chart_inspection.inspect_chart', new_callable=AsyncMock,
                   return_value=dict(status='ok', image_url='data:image/png;base64,AA==')) as reader:
            response = await report_response(create, {}, input=[], max_chart_calls=1)
        self.assertIs(response, final)
        reader.assert_awaited_once()
        self.assertEqual(create.await_count, 2)
        last = create.await_args.kwargs
        self.assertEqual(last['tool_choice'], 'none')
        self.assertEqual(last['input'][-1]['output'][-1]['type'], 'input_image')

    def test_retry_keeps_first_archived_bars_and_fills_missing_timestamps(self):
        from backend.chart_commands import merge_archives, pack_source, unpack_source
        def bar(price):
            return dict(open=price, low=price, high=price, close=price, volume=10)
        before = {'TTWO': pack_source({'1m': {60: bar(2)}}), 'SPY': pack_source({'1m': {60: bar(7)}})}
        after = {'TTWO': pack_source({'1m': {60: bar(4), 120: bar(3)}, '1d': {}})}
        merged = merge_archives(before, after)
        self.assertEqual(merged['SPY'], before['SPY'])
        self.assertEqual(unpack_source(merged['TTWO'])['1m'], {60: bar(2), 120: bar(3)})
        self.assertEqual(merge_archives(merged, after), merged)

    async def test_alternate_chart_ends_at_last_completed_period(self):
        import asyncio
        cutoff = et('2026-12-02', 13)
        calendar = schedule(cutoff.date() + timedelta(days=7))
        rows = [dict(date=label, open=10, high=13, low=9, close=12, volume=100) for label, _, _ in calendar]
        class Research:
            enabled = True
            history_slots = asyncio.Semaphore(1)

            def clock(self):
                return cutoff

            def cached_rows(self, symbol, now):
                self.symbol = symbol
                return rows, cutoff

        research = Research()
        query = ChartRequest(ticker='ttwo', timeframe='1w', focus='Larger structure')
        facts = await inspect_chart(query, research=research, cutoff=cutoff)
        self.assertEqual((research.symbol, facts['through'], facts['latest_volume_shares']), ('TTWO', '2026-11-27', 400))
        self.assertEqual((facts['prior_mean_volume_shares'], facts['volume_multiple']), (500, .8))
        days = await inspect_chart(query.model_copy(update={'timeframe':'1d'}), research=research, cutoff=cutoff)
        self.assertEqual(days['through'], '2026-12-01')
        self.assertEqual(visible_cutoff(cutoff, et('2026-11-24', 9), '1d'), et('2026-11-25', 0))
        self.assertEqual(visible_cutoff(cutoff, et('2026-11-23', 9), '1w'), et('2026-11-30', 0))

    def test_downloaded_volume_pixels_gaps_and_legacy_reports(self):
        bars = [dict(time=f'2026-11-{d:02}', open=10, high=12, low=8, close=11, volume=v)
                for d,v in enumerate((100, None, 100, 100, 400), 1)]
        png = chart_png(bars, volume=True)
        width,height = struct.unpack('>II', png[16:24])
        self.assertEqual((width,height), (384,280))
        image = zlib.decompress(png[png.index(b'IDAT')+4:-16])
        def histogram(x):
            return sum(image[y*(width*3+1)+x*3+1:y*(width*3+1)+x*3+4] == bytes.fromhex('608b78')
                       for y in range(217,height))
        self.assertEqual([histogram(x) for x in (48,120,192,264,336)], [13,0,13,13,52])
        facts = json.loads(chart_parts('TTWO','1w','cutoff',bars)[0]['text'])
        self.assertIsNone(facts['volume_multiple'])
        bars[1]['volume'] = 0
        raw = json.loads(chart_parts('TTWO','1d','cutoff',bars,history=True)[0]['text'])
        self.assertIsNone(raw['bars'][1]['volume'])
        self.assertEqual(bars[1]['volume'], 0)
        for bar in bars:
            bar.pop('volume')
        row = dict(ticker='TTWO', preview=bars, weekly_evidence=dict(week=bars[-1]['time'],
                   bar_volume=400, prior_4_week_mean_volume=100))
        report = dict(slot='saved cutoff')
        prior = json.loads(saved_parts(report,row,'1w')[0]['text'])
        self.assertEqual((prior['volume_coverage'],prior['volume_multiple']), (1,4))
        self.assertEqual(saved_parts(report,row,'1d'), [])
        self.assertNotIn('volume', bars[-1])

    async def test_requested_thirty_minute_chart_aligns_daily_sma_and_mansfield(self):
        from backend.chart_commands import BENCHMARK, chart_calendar, pack_source
        from backend.chart_inspection import model_output
        cutoff = et('2026-12-02', 11)
        sessions = chart_calendar(cutoff)
        daily = {}
        for i,(label,_,closed) in enumerate(sessions):
            if closed > cutoff:
                break
            daily[label] = dict(open=i+1, low=i+1, high=i+1, close=i+1, volume=10)
        opened = int(et('2026-12-02',9,30).timestamp())
        def minute_data(price):
            return {opened+i*60:dict(open=price,close=price,low=price,high=price,volume=3)
                    for i in range(100)}
        index = {day:dict(b, close=b['close']/2) for day,b in daily.items()}
        source = {'1m':minute_data(150), '1d':daily}
        reference = {'1m':minute_data(50), '1d':index}
        report = dict(slot=cutoff.isoformat(),entries=[dict(ticker='TTWO')],chart_archive={
            'TTWO':pack_source(source),BENCHMARK:pack_source(reference)})
        spec = ChartRequest(ticker='TTWO',timeframe='30m',focus='Show price and both studies',indicators=[
            dict(kind='sma',timeframe='1d',window=200),dict(kind='relative_strength',timeframe='chart',window=None)])
        r = await inspect_chart(spec, report=report)
        self.assertEqual(r['completed_bars'],3)
        self.assertEqual(r['latest_volume_shares'],90)
        self.assertAlmostEqual(r['indicators'][0]['latest'], sum(b['close'] for b in list(daily.values())[-200:])/200)
        self.assertAlmostEqual(r['indicators'][1]['latest'], 100*(52*3/(51*2+3)-1))
        self.assertEqual([p['type'] for p in model_output(r)], ['input_text','input_image'])
        self.assertNotIn('base64',model_output(r)[0]['text'])
        report['chart_archive']['SPY'] = pack_source(source)
        market = await inspect_chart(spec.model_copy(update={'ticker':'SPY'}), report=report)
        self.assertEqual((market['status'],market['completed_bars']), ('ok',3))
        del reference['1m'][opened+75*60]
        report['chart_archive'][BENCHMARK] = pack_source(reference)
        gapped = await inspect_chart(spec, report=report)
        self.assertIsNone(gapped['indicators'][1]['latest'])
        self.assertEqual(gapped['indicators'][1]['available_points'],2)
        for frame in ('1m','5m','15m','1h','1d','1w'):
            answer = await inspect_chart(spec.model_copy(update={'timeframe':frame,'indicators':[]}), report=report)
            self.assertEqual(answer['status'],'ok',frame)
            self.assertEqual(answer['indicators'],[])
        del report['chart_archive']
        self.assertEqual((await inspect_chart(spec,report=report))['status'],'unavailable')

    async def test_historical_window_reports_days_prices_and_missing_evidence(self):
        from backend.chart_commands import chart_calendar, pack_source
        from pydantic import ValidationError

        cutoff = et('2026-12-09', 17)
        daily = {label: dict(open=300, high=305 if label == '2026-07-07' else 302,
                             low=299, close=301, volume=100)
                 for label, _, closed in chart_calendar(cutoff) if closed <= cutoff and label != '2026-07-08'}
        report = dict(slot=cutoff.isoformat(), entries=[], chart_archive={'IBM':pack_source({'1d':daily})})
        spec = dict(ticker='IBM', timeframe='1d', focus='Check the historical level',
                    indicators=[dict(kind='sma', timeframe='1d', window=3)])

        async def lookup(**options):
            return await inspect_chart(ChartRequest(**(spec | options)), report=report)

        narrow = await lookup(start_date='2026-07-07', end_date='2026-07-09')
        self.assertEqual((narrow['first'], narrow['through']), ('2026-07-07', '2026-07-09'))
        self.assertEqual((narrow['completed_bars'], narrow['expected_bars'], narrow['coverage']), (2, 3, 'partial'))
        self.assertEqual(narrow['range_high'], dict(time='2026-07-07', price=305))
        self.assertEqual([bar['time'] for bar in narrow['bars']], ['2026-07-07', '2026-07-09'])
        self.assertEqual(narrow['indicators'][0]['available_points'], 1)  # Warmup, then a missing close.
        self.assertTrue(narrow['image_url'].startswith('data:image/png;base64,'))

        default = await lookup()
        self.assertEqual(default['completed_bars'], 60)
        wide = await lookup(end_date='2026-12-09', bar_count=150)
        self.assertEqual(wide['completed_bars'], 150)
        self.assertLessEqual(wide['first'], '2026-05-22')
        self.assertEqual(wide['through'], '2026-12-09')
        anchored = await lookup(end_date='2026-07-07')
        self.assertEqual(anchored['through'], '2026-07-07')
        dated = await lookup(start_date='2026-05-23', end_date='2026-07-07')
        self.assertGreater(dated['completed_bars'], 10)
        self.assertEqual(dated['bars'][-1], dict(time='2026-07-07', **daily['2026-07-07']))

        closed = await lookup(start_date='2026-05-23', end_date='2026-05-23')
        self.assertEqual(closed['status'], 'unavailable')
        self.assertIn('No completed exchange periods', closed['reason'])
        missing = await lookup(timeframe='30m', start_date='2026-07-07', end_date='2026-07-07')
        self.assertEqual((missing['status'], missing['expected_bars']), ('unavailable', 13))
        self.assertNotIn('image_url', missing)
        clipped = await lookup(start_date='2026-12-08', end_date='2026-12-31')
        self.assertEqual((clipped['through'], clipped['coverage']), ('2026-12-09', 'partial'))
        oversized = await lookup(start_date='2025-01-01')
        self.assertEqual(oversized['status'], 'unavailable')
        self.assertIn('240', oversized['reason'])
        for options in (dict(bar_count=241), dict(start_date='2026-07-08', end_date='2026-07-07')):
            with self.assertRaises(ValidationError):
                ChartRequest(**spec, **options)
