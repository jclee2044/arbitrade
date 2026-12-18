import unittest

from backend.exit_timing import attach_review, exit_review


def bar(i, close, opening=None, low=None):
    opening = opening or close
    return dict(date=f'{i:04d}', open=opening, close=close,
                low=low or min(opening, close) - 1)


class ExitTimingTests(unittest.TestCase):
    def setUp(self):
        self.entry = '0200'
        self.bars = [bar(i, 100 if i < 145 else 115 if i < 157 else 90 if i < 175 else 110)
                     for i in range(201)]

    def review(self, *extra, **kwargs):
        kwargs.setdefault('rule', 'trend')
        return exit_review(self.bars + list(extra), self.entry, **kwargs)

    def test_completed_close_queues_one_sale_for_next_open(self):
        signal = bar(201, 108)
        pending = self.review(signal)
        self.assertEqual((pending['action'], pending['remaining'], pending['fills']),
                         ('reduce', 1, []))
        self.assertEqual(pending['pending']['reason'], '20')
        self.assertEqual(pending['trend'], 'down')
        self.assertEqual(pending['pending']['delay_sessions'], 0)
        after = self.review(signal, bar(202, 107, 106), bar(203, 107))
        self.assertEqual(after['action'], 'hold')
        self.assertEqual(after['remaining'], .5)
        self.assertEqual([f['price'] for f in after['fills']], [106])
        self.assertEqual(after['fills'][0]['signal'], pending['pending'])

    def test_stop_priority_at_open_and_later_in_the_session(self):
        bars = [bar(201, 108), bar(202, 102, 107)]
        gap = self.review(*bars, stop_date='0202', stop_price=107)
        self.assertEqual([(v['reason'], v['fraction']) for v in gap['fills']], [('stop', 1.)])
        intraday = self.review(*bars, stop_date='0202', stop_price=103)
        self.assertEqual([(v['reason'], v['fraction']) for v in intraday['fills']],
                         [('20', .5), ('stop', .5)])
        stopped = self.review(*bars, stop_date='0201', stop_price=107)
        self.assertEqual(stopped['first'], {})
        self.assertEqual(stopped['action'], 'closed')

    def test_deeper_break_takes_priority(self):
        both = self.review(bar(201, 103))
        self.assertEqual((both['pending']['reason'], both['pending']['fraction']), ('50', 1))
        all_three = self.review(bar(201, 90), rule='thirds')
        self.assertEqual((all_three['pending']['reason'], all_three['pending']['fraction']),
                         ('200', 1))

    def test_cross_in_an_uptrend_is_only_a_warning(self):
        self.bars = [bar(i, 100 if i < 180 else 110) for i in range(201)]
        for price, crosses in [(108, ['20']), (103, ['50', '20'])]:
            with self.subTest(price=price):
                signal = bar(201, price)
                held = dict(action='hold', entry_date=self.entry, stop=97)
                attach_review(held, self.bars + [signal], rule='trend')
                plan = held['trader']
                self.assertEqual((plan['rule'], plan['action'], plan['trend']), ('trend', 'hold', 'up'))
                self.assertEqual(plan['fresh'], crosses)
                self.assertEqual(plan['below_since'], {k: '0201' for k in crosses})
                self.assertIn('Hold.', plan['summary'])
                self.assertIsNone(plan['pending'])
                self.assertFalse(plan['fills'])
                self.assertIsNotNone(self.review(signal, rule='half')['pending'])
        safety = self.review(bar(201, 100))
        self.assertEqual(safety['pending']['reason'], '200')
        self.assertEqual(safety['action'], 'exit')
        self.assertNotEqual(safety['trend'], 'down')

    def test_delayed_confirmation_and_reclaim(self):
        self.bars = [bar(i, 100 if i < 152 else 115 if i < 165 else 90 if i < 175 else 110)
                     for i in range(201)]
        pullback = [bar(201, 108), bar(202, 107), bar(203, 107), bar(204, 107)]
        for n in (1, 2, 3):
            review = self.review(*pullback[:n])
            self.assertEqual((review['trend'], review['action']), ('mixed', 'hold'))
            self.assertFalse(review['fills'])
            self.assertIsNone(review['pending'])
        self.assertIn('50', self.review(*pullback[:2])['below_since'])
        self.assertNotIn('50', self.review(*pullback[:3])['below_since'])
        held = dict(action='hold', entry_date=self.entry, stop=90)
        attach_review(held, self.bars + pullback, rule='trend')
        plan = held['trader']
        pending = plan['pending']
        self.assertEqual((plan['fresh'], plan['action']), (['20'], 'reduce'))
        self.assertEqual((pending['crossed_on'], pending['confirmed_on'], pending['delay_sessions']),
                         ('0201', '0204', 3))
        self.assertIn('0201', plan['summary'])
        self.assertIn('0204', plan['summary'])
        later = self.review(*pullback, bar(205, 107, 108), bar(206, 107), bar(207, 103))
        self.assertEqual(later['fills'][0]['signal'], pending)
        self.assertEqual(later['fills'][0]['price'], 108)
        self.assertEqual(later['pending']['reason'], '50')
        self.assertEqual(later['pending']['crossed_on'], '0207')
        self.assertEqual(later['pending']['fraction'], .5)
        self.assertEqual(later['action'], 'exit')

    def test_pending_cross_clears_on_recovery_then_rearms(self):
        self.bars = [bar(i, 100 if i < 145 else 115 if i < 157 else 90 if i < 180 else 110)
                     for i in range(201)]
        bars = [bar(201, 108), bar(202, 110)]
        self.assertEqual(self.review(*bars)['below_since'], {})
        again = self.review(*bars, bar(203, 107), bar(204, 106))
        self.assertEqual(again['first']['20']['day'], '0201')
        self.assertEqual(again['pending']['crossed_on'], '0203')
        self.assertEqual(again['pending']['confirmed_on'], '0204')
        self.assertEqual(again['pending']['delay_sessions'], 1)

    def test_insufficient_history_and_no_in_position_cross(self):
        short = self.bars[-53:] + [bar(201, 108)]
        few = exit_review(short, self.entry)
        self.assertEqual((few['trend'], few['action']), ('unavailable', 'hold'))
        self.assertIsNone(few['pending'])
        already_below = exit_review(self.bars + [bar(201, 108), bar(202, 107)], '0202')
        self.assertEqual((already_below['trend'], already_below['action']), ('down', 'hold'))
        self.assertFalse(already_below['below_since'])

    def test_intraday_warning_does_not_move_unconfirmed_cross_to_a_sale(self):
        bars = [bar(i, 100 if i < 180 else 110) for i in range(201)]
        held = dict(action='hold', entry_date=self.entry, stop=90)
        attach_review(held, bars + [bar(201, 108)], '0202')
        self.assertEqual(held['trader']['action'], 'hold')
        self.assertNotIn('open', held['trader']['summary'])
        attach_review(held, self.bars + [bar(201, 108)], '0202')
        self.assertEqual(held['trader']['action'], 'review')
        self.assertIn('0202 open', held['trader']['summary'])
        self.assertFalse(held['trader']['fills'])

    def test_swing_confirmation_and_subsequent_close(self):
        self.bars[199]['low'] = 106
        self.assertIsNone(self.review(rule='swing')['last']['swing'])
        first = self.review(bar(201, 108), rule='swing')
        self.assertEqual(first['last']['swing']['confirmed_on'], '0201')
        self.assertIsNone(first['pending'])
        broken = self.review(bar(201, 108), bar(202, 105), rule='swing')
        self.assertEqual(broken['pending']['low_date'], '0199')
        self.assertEqual(broken['pending']['reason'], 'swing')
        self.assertEqual(broken['pending']['fraction'], .5)

    def test_two_closes_below_pivot_only_within_first_ten_sessions(self):
        self.bars.extend(bar(i, 110) for i in range(201, 208))
        breach = self.review(bar(208, 104), bar(209, 103), pivot=105, rule='failure')
        self.assertEqual(breach['action'], 'exit')
        late = self.review(bar(208, 105), bar(209, 103), bar(210, 103), pivot=105, rule='failure')
        self.assertEqual(late['action'], 'hold')

    def test_missing_or_bad_bars_are_unavailable(self):
        self.assertEqual(exit_review(self.bars[:-1], self.entry)['action'], 'unavailable')
        self.assertEqual(self.review(bar(200, 111))['action'], 'unavailable')
        self.assertEqual(self.review(bar(201, float('nan')))['action'], 'unavailable')

    def test_review_is_advisory_and_preserves_weekly_protection(self):
        held = dict(action='hold', entry_date=self.entry, stop=98, source='paper')
        attach_review(held, self.bars + [bar(201, 108)])
        self.assertEqual((held['action'], held['stop']), ('hold', 98))
        self.assertEqual(held['trader']['action'], 'reduce')
        self.assertEqual(held['trader']['fresh'], ['20'])
        self.assertIsNone(held.get('opening_signal'))
        sold = dict(action='exit', entry_date=self.entry, stop=98)
        attach_review(sold, self.bars + [bar(201, 90)])
        self.assertNotIn('trader', sold)


class HybridExitTests(unittest.TestCase):
    @staticmethod
    def candle(i, close, opening=None):
        return dict(bar(i, close, opening), high=max(opening or close, close)+1)

    def setUp(self):
        self.bars = [self.candle(i, 90 if i < 140 else 110) for i in range(201)]
        self.rally = [self.candle(i, p) for i, p in enumerate([108, 108, 110, 111, 111, 114], 201)]

    def review(self, *extra, **kwargs):
        return exit_review(self.bars + list(extra), '0200', **kwargs)

    def test_half_even_when_both_break_and_no_second_trim(self):
        signal = self.review(*self.rally[:1])
        self.assertEqual((signal['rule'], signal['action'], signal['pending']['reason']),
                         ('hybrid', 'reduce', '50'))
        self.assertEqual(signal['pending']['fraction'], .5)
        self.assertFalse(signal['fills'])
        later = self.review(*self.rally[:2], self.candle(203, 105))
        self.assertEqual(later['fills'][0]['signal'], signal['pending'])
        self.assertEqual((later['action'], later['remaining']), ('hold', .5))
        self.assertIsNone(later['pending'])

    def test_recovery_uses_net_proceeds_and_caps_original_shares(self):
        signal = self.review(*self.rally)
        self.assertEqual(signal['action'], 'restore')
        self.assertEqual(signal['pending']['level'], 112)
        self.assertEqual(signal['pending']['budget'], 54*.999)
        self.assertEqual(signal['remaining'], .5)
        fill = self.review(*self.rally, self.candle(207, 114, 115), self.candle(208, 105))
        self.assertEqual([v['side'] for v in fill['fills']], ['sell', 'buy'])
        self.assertEqual(fill['fills'][1]['signal'], signal['pending'])
        self.assertAlmostEqual(fill['remaining'], .5+54*.999/(115*1.001))
        self.assertAlmostEqual(fill['cash'], 0.)
        self.assertIsNone(fill['pending'])
        higher = [*self.rally]
        higher[1] = self.candle(202, 108, 125)
        higher.extend(self.candle(i, p) for i, p in enumerate([112, 116, 116], 207))
        capped = self.review(*higher)
        self.assertTrue(capped['restored'])
        self.assertEqual(capped['remaining'], 1.)
        self.assertGreater(capped['cash'], 0.)

    def test_recovery_requires_a_real_high_and_a_valid_open(self):
        bars = [*self.rally]
        bars[2] = dict(bars[2], high=None)
        self.assertIsNone(self.review(*bars)['pending'])
        for bad in [111, 120]:
            gap = self.review(*self.rally, self.candle(207, 114, bad))
            self.assertEqual(gap['remaining'], .5)
            self.assertEqual(gap['canceled']['price'], bad)
            self.assertFalse(gap['restored'])

    def test_recovery_cannot_override_gap_stop_or_escape_intraday_stop(self):
        bars = [*self.rally, self.candle(207, 110, 114)]
        for price, sides in [(114, ['sell', 'sell']), (110, ['sell', 'buy', 'sell'])]:
            closed = self.review(*bars, stop_date='0207', stop_price=price)
            self.assertEqual([f['side'] for f in closed['fills']], sides)
            self.assertEqual(closed['remaining'], 0.)
            self.assertEqual(closed['fills'][-1]['reason'], 'stop')
            self.assertEqual(closed['action'], 'closed')
            self.assertIsNone(closed['pending'])

    def test_sma200_exits_core_and_blocks_all_later_actions(self):
        bars = [*self.rally[:2], self.candle(203, 89)]
        signal = self.review(*bars)
        self.assertEqual((signal['action'], signal['pending']['fraction']), ('exit', .5))
        later = self.review(*bars, self.candle(204, 89), self.candle(205, 125))
        self.assertEqual([f['reason'] for f in later['fills']], ['50', '200'])
        self.assertFalse(later['fresh'])
        self.assertEqual(later['action'], 'closed')
        self.assertFalse(later['remaining'])

    def test_paper_plan_never_assumes_a_trim_was_executed(self):
        for source, action in [('paper', 'review'), ('simulated', 'restore')]:
            position = dict(source=source, action='hold', entry_date='0200', stop=87)
            attach_review(position, self.bars + self.rally)
            self.assertEqual(position['trader']['action'], action)
            self.assertEqual(position['stop'], 87)
            self.assertIn('$112.00', position['trader']['summary'])
            if source == 'paper':
                self.assertIn('Verify an actual prior trim', position['trader']['summary'])
                self.assertNotIn('Restore', position['trader']['summary'])

    def test_lost_higher_low_is_a_warning_during_a_mixed_trend(self):
        self.bars = [self.candle(i, 90 if i < 170 else 110) for i in range(201)]
        self.bars[190]['low'] = 102
        self.bars[196]['low'] = 106
        position = dict(action='hold', entry_date='0200')
        attach_review(position, self.bars + [self.candle(201, 105)])
        plan = position['trader']
        self.assertEqual((plan['action'], plan['trend']), ('hold', 'mixed'))
        self.assertEqual(plan['structure']['lost_low']['confirmed_on'], '0198')
        self.assertIn('CHoCH', plan['summary'])
        self.assertIn('$106.00', plan['summary'])
        self.assertIsNone(plan['pending'])
        reclaim = self.review(self.candle(201, 105), self.candle(202, 110))
        self.assertIsNone(reclaim['structure']['lost_low'])

    def test_lower_high_and_low_require_two_subsequent_candles(self):
        self.bars[190]['high'] = 120
        self.bars[194]['low'] = 107
        self.bars[198]['high'] = 117
        self.bars[200]['low'] = 105
        first = self.review(self.candle(201, 110))
        self.assertFalse(first['structure']['falling'])
        second = self.review(self.candle(201, 110), self.candle(202, 110))
        self.assertEqual(second['structure']['event'], 'LH/LL')
        self.assertEqual(second['structure']['low']['confirmed_on'], '0202')
        self.assertEqual(second['action'], 'hold')
        self.assertEqual(second['fresh'], ['structure'])


if __name__ == '__main__':
    unittest.main()
