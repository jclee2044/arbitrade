"""Frozen report views and configurable chart images for the calling model."""
import asyncio
from datetime import UTC, datetime, timedelta
import json
from statistics import fmean

from backend.chart_commands import (BENCHMARK, MAX_CHART_BARS, ChartRequest, ChartWindowTooWide, chart_calendar,
                                    live_source, make_view, unpack_source)
from backend.command_chart_image import render_chart

from backend.chart_images import chart_url
from backend.provider_history import MARKET_ZONE
from backend.timeframes import TIMEFRAMES
from backend.weekly_comparisons import volume_window
from backend.report_chart_studies import chart_study_readings


def inspect_tool():
    schema = ChartRequest.model_json_schema()
    schema['required'] = list(schema['properties'])
    for prop in schema['properties'].values():
        prop.pop('default', None)
    return dict(type='function', name='inspect_chart',
                description='Retrieve a recent or historical chart image with price, volume and requested studies.',
                parameters=schema, strict=True)


INSPECT_TOOL = inspect_tool()
INSPECT_GUIDANCE = (
    'Use inspect_chart to obtain actual chart pictures, then interpret the returned images yourself. '
    'Choose any supported chart interval, including minutes or hours to inspect smaller-scale price action. '
    'The attached picture is only the visible viewport. For a historical date or wider range, call inspect_chart '
    'with inclusive start_date and end_date (YYYY-MM-DD, Eastern time). For a date with surrounding context, '
    'put the date inside a short range. Use end_date alone to see the run-up into that date, or set bar_count '
    'to widen the latest view. Carry forward relevant dates in follow-ups. Check actual first and through dates '
    'and report partial coverage or unavailable data from the tool. Use weekly candles or narrower windows '
    'if a date range exceeds the tool limit. A weekend or holiday has no daily candle; label nearby sessions '
    'with their own dates. Explicit start_date windows include dated OHLC. Find the exact session in those '
    'readings before quoting its prices. If the session is outside the returned readings, request it with '
    'start_date and end_date set to the same date. '
    'For a specific setup or continuation, check a complementary timeframe. Follow explicit chart and indicator '
    'requests exactly. Indicator timeframe is independent of candle timeframe: for a 30-minute chart with a '
    '200-day SMA and relative strength request timeframe 30m with sma/1d/200 and relative_strength/chart/null. '
    'Relative strength means the Mansfield comparison with the S&P 100 Equal Weight index. '
    'Report gaps in a requested study and use the labeled date and volume baseline. '
    'When asked whether a pivot held, compare the completed close to the original pivot. A low below resistance '
    'followed by a close back above it can be a successful breakout retest, with lighter pullback volume supportive. '
    'For a proposed ordinary impulse, compare the wave-two extreme with the wave-one origin first. A full retracement '
    'invalidates that labeling. Lead with the verdict implied by those measurements, even if a different count is possible.'
)


def visible_cutoff(captured, stamp, interval):
    local = stamp.astimezone(MARKET_ZONE)
    if TIMEFRAMES[interval]:
        end = stamp + timedelta(minutes=TIMEFRAMES[interval])
    else:
        day = local.date()
        if interval == '1w':
            day += timedelta(days=6 - day.weekday())
        end = datetime.combine(day + timedelta(days=1), datetime.min.time(), MARKET_ZONE)
    return min(captured, end, datetime.now(UTC))


def report_bars(row, timeframe):
    if timeframe == '1d':
        return row.get('daily_chart', [])
    bars = row.get('preview') or []
    # Older reports kept the final week's measured volume separately from the preview.
    weekly = row.get('weekly_evidence') or {}
    return [dict(bar, volume=weekly.get('bar_volume')) if 'volume' not in bar and bar['time'] == weekly.get('week')
            else bar for bar in bars]


def chart_parts(ticker, timeframe, cutoff, bars, *, baseline=None, history=False, resistance=None):
    count = 4 if timeframe == '1w' else 20
    volumes = [bar.get('volume') for bar in bars[-count-1:-1]]
    if len(volumes) == count and all(v is not None and v > 0 for v in volumes):
        baseline = fmean(volumes)
    last = bars[-1]
    volume = last.get('volume') or None
    facts = dict(ticker=ticker, timeframe=timeframe, cutoff=cutoff, completed_bars=len(bars),
                 first=bars[0].get('time') or bars[0]['date'], through=last.get('time') or last['date'],
                 close=last['close'], latest_volume_shares=volume, baseline_periods=count,
                 prior_mean_volume_shares=baseline, volume_multiple=volume / baseline if volume and baseline else None,
                 volume_coverage=sum(bool(bar.get('volume')) for bar in bars),
                 price_overlays='sma50 and sma200, when present, are 50- and 200-session DAILY SMAs, sampled at each bar close.',
                 source='Completed Yahoo regular-session bars. Lower pane shows downloaded shares per bar. Gaps are unknown.')
    if 'mansfield_rs' in last:
        facts['studies'] = chart_study_readings(bars)
        facts['study_legend'] = ('Solid blue 50-day SMA and thicker dark blue 200-day SMA. Between price and volume, '
            'the green line is 52-week Mansfield relative strength vs the S&P 100 Equal Weight index, '
            'in percent around the zero guide. Gaps are unavailable. The separate 13-week comparisons '
            'against SPY and sector are in the report evidence.')
    if history:
        # Yahoo can encode absent bar volume as zero. Preserve the source rows and
        # give the analyst the same missing values used by the pane and baseline.
        facts['bars'] = [dict(bar, volume=bar.get('volume') or None) for bar in bars]
    return [dict(type='input_text', text=json.dumps(facts, separators=(',', ':'), allow_nan=False)),
            dict(type='input_image', image_url=chart_url(bars, resistance, volume=True))]


def saved_parts(report, row, frame, *, history=False):
    bars = report_bars(row, frame)
    weekly = row.get('weekly_evidence') or {}
    baseline = weekly.get('prior_4_week_mean_volume') if frame == '1w' and bars and bars[-1]['time'] == weekly.get('week') else None
    return chart_parts(row['ticker'], frame, report['slot'], bars, baseline=baseline, history=history,
                       resistance=row.get('resistance') if frame == '1w' else None) if bars else []


def report_chart_parts(report, row):
    return [part for frame in ('1w', '1d') for part in saved_parts(report, row, frame)]


def model_output(result):
    """Responses accepts text and image parts in the same function tool result."""
    facts = {k: v for k,v in result.items() if k != 'image_url'}
    output = [dict(type='input_text', text=json.dumps(facts, separators=(',', ':'), allow_nan=False))]
    if result.get('image_url'):
        output.append(dict(type='input_image', image_url=result['image_url']))
    return output


async def inspect_chart(request, *, report=None, research=None, cutoff=None):
    """Fetch and render the requested picture. The calling model interprets it."""
    result = dict(ticker=request.ticker, timeframe=request.timeframe, **request.model_dump(
        include={'start_date', 'end_date', 'bar_count'}, exclude_none=True, mode='json'))
    unavailable = dict(result, status='unavailable', reason='No completed bars for this timeframe at this cutoff.')
    legacy = None
    needs_rs = any(s.kind == 'relative_strength' for s in request.studies())
    try:
        async with asyncio.timeout(50):
            if report is not None:
                cutoff = datetime.fromisoformat(report['slot'])
            if cutoff is None:
                return unavailable
            result['cutoff'] = unavailable['cutoff'] = cutoff.isoformat()
            cutoff_day = cutoff.astimezone(MARKET_ZONE).date()
            if request.start_date and request.start_date > cutoff_day:
                return dict(unavailable, reason='The requested dates start after the chart cutoff.')
            if report is not None:
                archive = report.get('chart_archive', {})
                row = next((r for r in report['entries'] if r['ticker']==request.ticker), None)
                if request.ticker in archive and request.ticker != BENCHMARK:
                    stock = await asyncio.to_thread(unpack_source, archive[request.ticker])
                    benchmark = await asyncio.to_thread(unpack_source, archive.get(BENCHMARK)) if needs_rs else {}
                elif row:
                    legacy = row
                    stock = {'1d': {b['date']:b for b in report_bars(row,'1d')},
                             'saved_weekly': {b['time']:b for b in report_bars(row,'1w')}}
                    benchmark = {}
                else:
                    return dict(unavailable, reason='No chart saved for this ticker in this report.')
                calendar = await asyncio.to_thread(chart_calendar, cutoff)
            else:
                if not research or not research.enabled:
                    return unavailable
                calendar = await asyncio.to_thread(chart_calendar, cutoff)
                frames = {request.timeframe, *(s.timeframe for s in request.studies() if s.timeframe != 'chart')}
                stock_frames = {f if TIMEFRAMES[f] else '1d' for f in frames}
                if needs_rs:
                    stock_frames.add('1d')
                bench_frames = {'1d', request.timeframe if TIMEFRAMES[request.timeframe] else '1d'} if needs_rs else set()
                stock, benchmark = await asyncio.gather(live_source(research,request.ticker,stock_frames,cutoff,calendar),
                                                       live_source(research,BENCHMARK,bench_frames,cutoff,calendar))
            bars, studies, mean, expected = await asyncio.to_thread(make_view,request,stock,benchmark,calendar,cutoff)
            if not bars:
                if request.start_date:
                    floor = calendar[0][0] if calendar else cutoff_day.isoformat()
                    if request.start_date.isoformat() >= floor and not expected:
                        return dict(unavailable, reason='No completed exchange periods fall within the requested dates at the cutoff.')
                    return dict(unavailable, expected_bars=expected,
                                reason='The available history has no completed candles in the requested dates.')
                return unavailable
            last = bars[-1]
            if legacy and request.timeframe == '1w' and mean is None:
                saved = legacy.get('weekly_evidence') or {}
                if saved.get('week') == last['time']:
                    mean = saved.get('prior_4_week_mean_volume')
            descriptions = [dict(label=s['label'], pane=s['pane'], latest=s['values'][-1],
                                 available_points=sum(v is not None for v in s['values'])) for s in studies]
            shares = last.get('volume') or None
            if request.timeframe == '1w' and (window := volume_window(bars)):
                result['weekly_volume_window'] = window
            if request.start_date or request.end_date or request.bar_count:
                partial = (expected > len(bars) or (request.bar_count or 0) > len(bars)
                           or (request.start_date and request.start_date.isoformat() < calendar[0][0])
                           or (request.end_date and request.end_date > cutoff_day))
                high = max(bars, key=lambda bar: bar['high'])
                low = min(bars, key=lambda bar: bar['low'])
                result.update(coverage='partial' if partial else 'complete', expected_bars=expected,
                              range_high=dict(time=high['time'], price=high['high']),
                              range_low=dict(time=low['time'], price=low['low']))
                if request.start_date or len(bars) <= 10:
                    result['bars'] = [{key: bar.get(key) for key in ('time', 'open', 'high', 'low', 'close', 'volume')}
                                      for bar in bars]
            return dict(result, status='ok', first=bars[0]['time'], through=last['time'],
                        bar_closed_at=datetime.fromtimestamp(last['closed'], UTC).isoformat(), completed_bars=len(bars), close=last['close'], latest_volume_shares=shares,
                        prior_mean_volume_shares=mean, baseline_periods=4 if request.timeframe=='1w' else 20,
                        volume_multiple=shares/mean if shares and mean else None, indicators=descriptions,
                        source='Downloaded regular-session bars', scope='saved report' if report is not None else 'live chart',
                        image_url=await asyncio.to_thread(render_chart,request.ticker,request.timeframe,bars,studies))
    except ChartWindowTooWide:
        return dict(unavailable, reason=f'The requested dates exceed {MAX_CHART_BARS} candles at this interval. '
                                        'Use a narrower date range or a longer interval.')
    except (TimeoutError, OSError, ValueError):
        return dict(unavailable, reason='Chart data could not be retrieved at the cutoff.')


async def report_response(create, report, *, max_chart_calls=3, extra_tools=(), dispatch=None, **arguments):
    """Return chart and specialist results to the Responses parent that requested them."""
    arguments.update(tools=[INSPECT_TOOL, *extra_tools], parallel_tool_calls=False)
    limits = {'inspect_chart': max_chart_calls, **{tool['name']: 1 for tool in extra_tools}}
    total_calls = sum(limits.values())
    for turn in range(total_calls + 1):
        if turn == total_calls:
            arguments['tool_choice'] = 'none'
        response = await create(**arguments)
        calls = [item for item in response.output if item.type == 'function_call']
        if not calls:
            return response
        arguments['input'].extend(response.output)
        for call in calls:
            try:
                if limits.get(call.name, 0) <= 0:
                    result = dict(status='unavailable', reason='This lookup has reached its report turn limit.')
                else:
                    limits[call.name] -= 1
                    if call.name == 'inspect_chart':
                        query = ChartRequest.model_validate_json(call.arguments)
                        result = await inspect_chart(query, report=report)
                    else:
                        result = await dispatch(call.name, json.loads(call.arguments))
            except ValueError:
                result = dict(status='unavailable', reason='Invalid lookup request.')
            arguments['input'].append(dict(type='function_call_output', call_id=call.call_id, output=model_output(result)))
    raise TimeoutError('Report lookup limit reached')
