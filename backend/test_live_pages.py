"""A prefix is valid only when every row already held by the client still matches."""
from copy import deepcopy
import unittest

from backend.main import live_page, older_page


class LivePageTests(unittest.TestCase):
    def setUp(self):
        self.rows = [dict(timestamp=f'{i:04}', close=i) for i in range(600)]
        study = dict(id='curve', rows=[dict(timestamp=r['timestamp'], value=r['close']) for r in self.rows])
        self.snapshot = dict(type='snapshot', source='fixture', symbol='AAPL', interval='1m',
                             candles=self.rows, coverage=[dict(timestamp=r['timestamp'], ended=True) for r in self.rows],
                             feed=dict(recording={'receipt_id': 600}), moving_averages=deepcopy(study),
                             indicators=[deepcopy(study)], presets=[deepcopy(study)])
        self.initial = live_page(self.snapshot)
        self.expanded = live_page(self.snapshot, self.initial['candles'][0]['timestamp'], extend=True)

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
