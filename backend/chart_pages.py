"""Live chart page negotiation. Revisions describe the exact visible market data."""
from bisect import bisect_left, bisect_right
from hashlib import sha256
import json


def chart_rows(snapshot, section):
    def study_rows(study):
        return dict(study, rows=study['rows'][section])
    return dict(candles=snapshot['candles'][section], coverage=snapshot['coverage'][section],
                moving_averages=study_rows(snapshot['moving_averages']),
                indicators=[study_rows(item) for item in snapshot['indicators']],
                presets=[study_rows(item) for item in snapshot['presets']])


def live_page(snapshot, oldest=None, extend=False):
    candles = snapshot['candles']
    start = len(candles) if oldest is None else bisect_left(candles, oldest, key=lambda row: row['timestamp'])
    if oldest is None or extend:
        start = max(0, start - 256)
    if oldest is None:
        since = (snapshot.get('historical') or {}).get('initial_page_since')
        if since:
            recent = bisect_right(snapshot['coverage'], since, key=lambda row: row['interval_end'])
            if recent < len(candles):
                start = max(start, recent)
    return {**snapshot, **chart_rows(snapshot, slice(start, None)), 'has_older': start > 0}


def older_page(current, previous):
    """Only prepend when the client's entire existing page still equals the same suffix."""
    count = len(current['candles']) - len(previous['candles'])
    if not previous['candles'] or count <= 0 or count > 256:
        return current
    if (current['source'] != previous['source']
            or current['feed'].get('recording') != previous['feed'].get('recording')
            or current.get('historical') != previous.get('historical')):
        return current
    suffix = chart_rows(current, slice(count, None))
    if any(value != previous[key] for key, value in suffix.items()):
        return current
    return dict(type='older', symbol=current['symbol'], interval=current['interval'], source=current['source'],
                feed=current['feed'], before=previous['candles'][0]['timestamp'], has_older=current['has_older'],
                **chart_rows(current, slice(0, count)))


def compact_page(snapshot, revision=None):
    page = dict(snapshot)
    for key in ('excluded_out_of_session_minutes', 'unbucketed_observation_ids'):
        page[key + '_count'] = len(page.pop(key, []))
    # Fresh feed status and evaluation time accompany every response. All other
    # fields, including scope, coverage and study metadata, identify the page.
    if revision is None:
        data = {key: value for key, value in page.items() if key not in ('feed', 'as_of')}
        revision = sha256(json.dumps(data, sort_keys=True, separators=(',', ':'),
                                     allow_nan=False).encode()).hexdigest()
    page['revision'] = revision
    return page


def page_status(page, kind):
    return dict(type=kind, symbol=page['symbol'], interval=page['interval'], source=page['source'],
                feed=page['feed'], as_of=page.get('as_of'), revision=page['revision'],
                has_older=page['has_older'])


def compact_update(current, previous, extend, incremental):
    if current['revision'] == previous['revision']:
        return page_status(current, 'status')
    metadata = set(current) | set(previous)
    metadata.difference_update(('candles', 'coverage', 'moving_averages', 'indicators', 'presets',
                                'as_of', 'revision', 'feed', 'has_older'))
    if any(current.get(key) != previous.get(key) for key in metadata):
        return current
    if extend:
        packet = older_page(current, previous) if incremental else current
        return dict(packet, base_revision=previous['revision'], revision=current['revision'],
                    as_of=current.get('as_of'))
    old, new = previous['candles'], current['candles']
    if not old or len(new) not in (len(old), len(old) + 1):
        return current
    end = len(old) - 1
    if old[end]['timestamp'] != new[end]['timestamp']:
        return current
    if len(new) > len(old) and new[-1]['timestamp'] <= old[-1]['timestamp']:
        return current
    # Every retained candle, status and study (including metadata) must match.
    # A correction anywhere earlier needs an authoritative replacement.
    if chart_rows(current, slice(end)) != chart_rows(previous, slice(end)):
        return current
    if len(new) > len(old) and chart_rows(current, slice(end, end + 1)) == chart_rows(previous, slice(end, None)):
        end += 1
    return dict(page_status(current, 'tail'), base_revision=previous['revision'], replace_from=end,
                **chart_rows(current, slice(end, None)))
