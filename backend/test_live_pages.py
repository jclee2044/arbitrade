"""A prefix is valid only when every row already held by the client still matches."""
from copy import deepcopy
import unittest

from backend.chart_pages import compact_page, compact_update, live_page, older_page


class PageFixture:
    def setUp(self):
        self.rows = [dict(timestamp=f'{i:04}', close=i) for i in range(600)]
        study = dict(id='curve', rows=[dict(timestamp=r['timestamp'], value=r['close']) for r in self.rows])
        self.snapshot = dict(type='snapshot', source='fixture', symbol='AAPL', interval='1m',
                             candles=self.rows, coverage=[dict(timestamp=r['timestamp'], ended=True) for r in self.rows],
                             feed=dict(recording={'receipt_id': 600}), moving_averages=deepcopy(study),
                             indicators=[deepcopy(study)], presets=[deepcopy(study)])
        self.initial = live_page(self.snapshot)
        self.expanded = live_page(self.snapshot, self.initial['candles'][0]['timestamp'], extend=True)


class LivePageTests(PageFixture, unittest.TestCase):
    def test_prefix_and_prior_rows_reconstitute_the_full_page(self):
        prefix = older_page(self.expanded, self.initial)
        self.assertEqual((prefix['type'],len(prefix['candles']),prefix['before']), ('older',256,'0344'))
        self.assertTrue(prefix['has_older'])
        for field in ('candles','coverage'):
            self.assertEqual(prefix[field] + self.initial[field], self.expanded[field])
        for get in (lambda page: page['moving_averages'], lambda page: page['indicators'][0],
                    lambda page: page['presets'][0]):
            self.assertEqual(get(prefix)['rows'] + get(self.initial)['rows'], get(self.expanded)['rows'])

    def test_changes_to_the_existing_page_force_resend(self):
        for key, change in (
            ('candles', lambda v: v[-1].update(close=123)),
            ('coverage', lambda v: v[-1].update(ended=False)),
            ('moving_averages', lambda v: v.update(short_window=30)),
            ('presets', lambda v: v[0]['rows'][-1].update(value=None)),
            ('indicators', lambda v: v.clear()),
            ('feed', lambda v: v.update(recording={'receipt_id': 601})),
        ):
            with self.subTest(key=key):
                updated = deepcopy(self.expanded)
                change(updated[key])
                self.assertIs(older_page(updated, self.initial), updated)


class CompactPageTests(PageFixture, unittest.TestCase):
    def test_fresh_feed_and_clock_do_not_require_chart_retransmission(self):
        page = compact_page(self.initial)
        later = compact_page(dict(self.initial, as_of='next', feed=dict(status='disconnected')))
        packet = compact_update(later, page, False, True)
        self.assertEqual(packet['type'], 'status')
        self.assertEqual(packet['feed'], {'status': 'disconnected'})
        self.assertEqual(packet['as_of'], 'next')
        self.assertNotIn('candles', packet)
        self.assertEqual(later['revision'], page['revision'])

    def test_historical_corrections_and_study_metadata_require_replacement(self):
        page = compact_page(self.initial)
        for key, update in [
            ('candles', lambda arr: arr[4].update(close=0)),
            ('coverage', lambda arr: arr[4].update(ended=False)),
            ('presets', lambda arr: arr[0]['rows'][4].update(value=None)),
            ('moving_averages', lambda avg: avg.update(short_window=17)),
            ('indicators', lambda arr: arr[0].update(name='Renamed')),
        ]:
            with self.subTest(key=key):
                changed = deepcopy(self.initial)
                update(changed[key])
                result = compact_page(changed)
                self.assertNotEqual(result['revision'], page['revision'])
                self.assertIs(compact_update(result, page, False, True), result)

    def test_last_coverage_and_zero_changes_send_aligned_study_suffix(self):
        page = compact_page(self.initial)
        changed = deepcopy(self.initial)
        changed['coverage'][-1]['ended'] = False
        changed['candles'][-1]['volume'] = 0
        changed['moving_averages']['rows'][-1]['value'] = None
        packet = compact_update(compact_page(changed), page, False, True)
        self.assertEqual(packet['type'], 'tail')
        self.assertEqual(packet['base_revision'], page['revision'])
        self.assertEqual(packet['replace_from'], 255)
        for key in ('candles', 'coverage'):
            self.assertEqual(packet[key], changed[key][-1:])
        for key in ('presets', 'indicators'):
            self.assertEqual(packet[key][0]['rows'], changed[key][0]['rows'][-1:])
        self.assertEqual(packet['moving_averages']['rows'], changed['moving_averages']['rows'][-1:])

    def test_exact_scope_and_bounds_are_part_of_the_revision(self):
        page = compact_page(self.initial)
        for overrides in (dict(interval='1d'), dict(symbol='MSFT'), dict(has_older=False)):
            self.assertNotEqual(page['revision'], compact_page(dict(self.initial, **overrides))['revision'])
        self.assertNotEqual(compact_page(self.expanded)['revision'], page['revision'])
        raw = dict(self.initial, excluded_out_of_session_minutes=['a','b'], unbucketed_observation_ids=[13])
        compact = compact_page(raw)
        self.assertEqual(compact['unbucketed_observation_ids_count'], 1)
        self.assertEqual(compact['excluded_out_of_session_minutes_count'], 2)
        self.assertNotIn('excluded_out_of_session_minutes', compact)
        self.assertEqual(raw['excluded_out_of_session_minutes'], ['a','b'])
