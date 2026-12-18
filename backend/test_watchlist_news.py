"""Editorial limits, grounded source selection and briefing availability."""
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from backend.chat_voice import voice_evidence_json
from backend.stock_research_data import ResearchUnavailable
from backend.watchlist_news import STALE_BRIEFING_SECONDS, StoryConversation, WatchlistNews, selected_stories

NOW = datetime(2026, 12, 9, 16, tzinfo=UTC)


def candidate(index, ticker='AAPL', description='The company confirmed the event on Dec. 8.'):
    return dict(title=f'Source {index}', publisher='Fixture', url=f'https://example.com/{index}',
                published_at='2026-12-08T15:00:00+00:00', tickers=[ticker], description=description, trust='reporting')


def story(index, ticker='AAPL', quote='The company confirmed the event on Dec. 8.'):
    return dict(source_ids=[index], event_source_id=index, event_quote=quote, event_key=f'event {index}',
                tickers=[ticker], headline=f'Event {index}',
                summary='A reported event.', why='Possible operating impact.', watch='Company guidance.')


def launch_evidence():
    return [dict(candidate(20, 'GOOG', 'Google introduced its new image model.'), official=True, lab='Google',
                 title='Nano Banana 3 brings precise creative control to your images', publisher='Google'),
            dict(candidate(21, 'GOOG'), official=True, lab='Google', release_note=True, published_at='2026-12-08',
                 title='Gemini Nano Banana 3 (gemini-nano-banana-3) generally available (GA)', publisher='Gemini API')]


class WatchlistNewsTests(TestCase):
    def test_story_voice_bounds_context_and_preserves_selected_sources(self):
        rows = [candidate(0, description='The company confirmed the event on Dec. 8. ' + '漢' * 500)]
        service = WatchlistNews(provider=lambda _: (rows, False), rank=lambda _: [story(0)], now=lambda: NOW)
        [selected] = service.briefing(manual=True)['items']
        context = StoryConversation(id=selected['id'],
            history=[{'question': f'Question {i} ' + '\\"' * 500, 'answer': '漢' * 6000} for i in range(4)],
            voice_captions=[{'speaker': 'You', 'text': f'Caption {i} ' + '\x01' * 1900} for i in range(12)])
        evidence = service.voice_context(context)
        self.assertEqual(evidence['sources'][0]['url'], rows[0]['url'])
        self.assertEqual(evidence['story']['id'], selected['id'])
        self.assertEqual(len(evidence['typed_history']), 2)
        self.assertTrue(evidence['typed_history'][-1]['question'].startswith('Question 3 '))
        self.assertEqual(evidence['voice_captions'][-1]['text'].strip(), 'Caption 11')
        self.assertLessEqual(len(voice_evidence_json(evidence).encode()), 7600)

    def test_retains_extra_validated_stories_from_the_same_refresh(self):
        candidates = list(map(candidate, range(8)))
        self.assertEqual(selected_stories([], candidates, NOW), [])
        calls = []

        def rank(_):
            calls.append('rank')
            return [*map(story, range(7)), dict(story(7), event_key='event 0')]

        service = WatchlistNews(provider=lambda _: (candidates, False), rank=rank, now=lambda: NOW)
        results = service.briefing(manual=True)
        self.assertEqual([item['headline'] for item in results['items']], [f'Event {index}' for index in range(6)])
        [extra] = results['more_items']
        self.assertEqual(extra['headline'], 'Event 6')
        self.assertEqual(service.detail(extra['id']), extra)
        self.assertEqual(service.briefing(manual=True), results)
        self.assertEqual(calls, ['rank'])

    def test_fourteen_verified_stories_skip_editor_and_pending_star_can_still_be_reviewed(self):
        rows = [dict(candidate(i), issuer_catalyst=True, trust='primary', confirmed_event_at=NOW.isoformat(),
                     event_kind='leadership') for i in range(14)]
        service = WatchlistNews(provider=lambda _: (rows, False), now=lambda: NOW)
        with patch('backend.watchlist_news.model_reply', return_value='{"stories":[]}') as editor:
            full = service.briefing(manual=True)
            self.assertEqual(len(full['items']) + len(full['more_items']), 14)
            self.assertTrue(all(s['summary'] == '' for s in full['items'] + full['more_items']))
            editor.assert_not_called()
            rows.append(candidate(99, 'NVDA'))
            service.briefing({'NVDA'}, manual=True)
            editor.assert_called_once()
            rows[:] = rows[:13]
            service.briefing(manual=True)
            editor.assert_called_once()
            rows.append(candidate(98, 'AMD'))
            service.briefing(manual=True)
            self.assertEqual(editor.call_count, 2)

    def test_primary_research_extends_short_ranked_briefing(self):
        def research(index, ticker, **overrides):
            return {**candidate(index, ticker, 'The company completed a material acquisition.'),
                    'trust': 'primary', 'event_kind': 'transaction',
                    'confirmed_event_at': '2026-12-08T15:00:00+00:00', **overrides}

        rows = [*[candidate(index) for index in range(6)], research(6, 'AAPL'),
                research(7, 'AMZN'), research(8, 'AMZN'), research(9, 'MSFT', trust='reporting'),
                research(10, 'NVDA', confirmed_event_at='2026-12-01'), research(11, 'GOOG', event_kind='routine'),
                research(12, 'JNJ')]

        def rank(candidates):
            return [story(index) for index, row in enumerate(candidates) if row['trust'] == 'reporting'
                    and row['tickers'] == ['AAPL']]

        service = WatchlistNews(provider=lambda _: (rows, True), rank=rank, now=lambda: NOW)
        snapshot = service.briefing(manual=True)
        self.assertEqual([item['tickers'] for item in snapshot['items']], [['AAPL']] * 6)
        self.assertEqual([item['headline'] for item in snapshot['more_items']], ['Source 7', 'Source 12'])
        for item in snapshot['more_items']:
            self.assertEqual(service.detail(item['id'])['event_at'], '2026-12-08T15:00:00+00:00')

    def test_rejects_unlinked_tickers_and_reused_citations(self):
        candidates = list(map(candidate, range(3)))
        slate = [dict(story(0), tickers=['MSFT']), story(1), dict(story(1), headline='Duplicate'),
                 dict(story(2), source_ids=[99]), story(2)]
        result = selected_stories(slate, candidates, NOW)
        self.assertEqual([item['sources'] for item in result], [[candidates[1]], [candidates[2]]])
        with self.assertRaisesRegex(ResearchUnavailable, 'invalid_editor_selection'):
            selected_stories([dict(story(0), tickers=['ZZZ'])], candidates, NOW)

    def test_old_update_unknown_dates_unverified_quotes_and_duplicate_events(self):
        candidates = [candidate(0, 'SPCX', 'The FCC authorized Starmind on November 25.'),
                      candidate(1, 'NVDA', 'The timing was not reported.'), candidate(2, 'NVDA'),
                      candidate(3, 'NVDA'), candidate(4, 'NVDA'), candidate(5, 'GOOG', 'Introducing Nano Banana 3.'),
                      candidate(6, 'GOOGL')]
        candidates[5].update(official=True)
        slate = [story(0, 'SPCX', candidates[0]['description']), story(1, 'NVDA', candidates[1]['description']),
                 story(2, 'NVDA'), dict(story(3, 'NVDA'), event_key='event 2'),
                 story(4, 'NVDA', 'The company confirmed the event on Dec. 9.'),
                 story(5, 'GOOG', candidates[5]['description']), story(6, 'GOOGL')]
        result = selected_stories(slate, candidates, NOW)
        self.assertEqual([row['headline'] for row in result], ['Event 2', 'Event 5', 'Event 6'])
        self.assertEqual([row['event_at'] for row in result], ['2026-12-08', candidates[5]['published_at'], '2026-12-08'])

    def test_unused_slots_fill_after_one_pass_across_issuers(self):
        tickers = ['GOOG', 'GOOGL', 'NVDA', 'NVDA', 'MSFT', 'AAPL', 'AMZN', 'JNJ']
        ranked = [story(i, ticker) for i, ticker in enumerate(tickers)]
        candidates = [candidate(i, ticker) for i, ticker in enumerate(tickers)]
        result = selected_stories(ranked, candidates, NOW)
        self.assertEqual([row['tickers'][0] for row in result], ['GOOG', 'NVDA', 'MSFT', 'AAPL', 'AMZN', 'JNJ', 'GOOGL', 'NVDA'])
        result = selected_stories(ranked[:4], candidates, NOW)
        self.assertEqual([row['tickers'][0] for row in result], ['GOOG', 'NVDA', 'GOOGL', 'NVDA'])

    def test_same_day_rollout_of_one_model_uses_one_slot_across_surfaces(self):
        quotes = ['Introducing Nano Banana 3 in Gemini.', 'Rolling out Nano Banana 3 in Flow.']
        candidates = [dict(candidate(i, ticker, quote), official=True) for i, (ticker, quote)
                      in enumerate(zip(('GOOG', 'GOOGL'), quotes))]
        slate = [dict(story(i, item['tickers'][0], quotes[i]), rollout_product='Nano Banana 3')
                 for i, item in enumerate(candidates)]
        self.assertEqual([row['headline'] for row in selected_stories(slate, candidates, NOW)], ['Event 0'])

    def test_starred_first_then_tech_ai_then_other_material_stories(self):
        tickers = ('JNJ', 'AAPL', 'CAT', 'BA')
        candidates = [candidate(i, ticker) for i, ticker in enumerate(tickers)]
        ranked = [story(i, ticker) for i, ticker in enumerate(tickers)]
        result = selected_stories(ranked, candidates, NOW, starred={'CAT'})
        self.assertEqual([item['tickers'][0] for item in result], ['CAT', 'AAPL', 'JNJ', 'BA'])

    def test_official_launch_survives_editor_failure_without_other_disclosures(self):
        sources = launch_evidence()

        def fail(_):
            raise ResearchUnavailable('editor_unavailable')

        service = WatchlistNews(provider=lambda _: (sources, False), rank=fail, now=lambda: NOW)
        snapshot = service.briefing(manual=True)
        self.assertEqual(snapshot['status'], 'partial')
        self.assertEqual(len(snapshot['items']), 1)
        self.assertEqual(snapshot['items'][0]['headline'], 'Nano Banana 3 reaches general availability')
        self.assertEqual(snapshot['items'][0]['event_at'], '2026-12-08')
        self.assertEqual(snapshot['items'][0]['sources'], [{**row, 'starred': False, 'tech_ai': True} for row in sources])
        self.assertEqual(selected_stories([], sources[:1], NOW), [])
        self.assertEqual(selected_stories([], sources, NOW + timedelta(days=4)), [])

    def test_distinct_openai_releases_survive_editor_outage_without_stock_symbols(self):
        article = dict(candidate(30), title='Meet Orchard', release_name='Orchard', tickers=[], lab='OpenAI',
                       official=True, subject='OpenAI', product_release=True, confirmed_event_at='2026-12-08')
        note = dict(article, title='Orchard in ChatGPT for Mac', url='https://help.openai.com/notes#orchard',
                    release_note=True, release_name='')
        other = dict(note, title='Shared workspace', url='https://help.openai.com/notes#workspace')
        def offline(_):
            raise ResearchUnavailable('fixture')
        service = WatchlistNews(provider=lambda _: ([note, other, article], False), rank=offline, now=lambda: NOW)
        result = service.briefing(manual=True)
        self.assertEqual(result['status'], 'partial')
        self.assertEqual([(r['headline'], r['subject'], r['tickers'], len(r['sources'])) for r in result['items']],
                         [(note['title'], 'OpenAI', [], 2), (other['title'], 'OpenAI', [], 1)])
        self.assertEqual(selected_stories([], [note, other, article], NOW + timedelta(days=4)), [])
        # Ticker-free nominations require a confirmed first-party product release.
        with self.assertRaisesRegex(ResearchUnavailable, 'invalid_editor_selection'):
            selected_stories([dict(story(0), tickers=[])], [dict(candidate(0), tickers=[])], NOW)

    def test_launch_groups_an_editor_rollout_and_cross_confirmed_fallback(self):
        candidates = launch_evidence()
        editorial = dict(story(0, 'GOOG', 'Google introduced its new image model.'),
                         headline='Google introduces Nano Banana 3', rollout_product='Nano Banana 3')
        result = selected_stories([editorial], candidates, NOW)
        self.assertEqual([item['headline'] for item in result], ['Google introduces Nano Banana 3'])

    def test_unchanged_candidates_share_ranking_and_stale_briefing_expires(self):
        time = [100]
        available = [True]
        calls = []
        candidates = [candidate(0)]

        def provide(_symbols):
            if not available[0]:
                raise ResearchUnavailable('provider_unreachable')
            return candidates.copy(), False

        def rank(rows):
            calls.append(rows)
            return [story(0)]

        service = WatchlistNews(provider=provide, rank=rank, clock=lambda: time[0], now=lambda: NOW)
        first = service.briefing(manual=True)
        self.assertEqual(first['status'], 'ok')
        time[0] += STALE_BRIEFING_SECONDS // 2
        self.assertEqual(service.briefing(manual=True)['items'], first['items'])
        self.assertEqual(len(calls), 1)
        available[0] = False
        time[0] += STALE_BRIEFING_SECONDS // 2
        self.assertEqual(service.briefing(manual=True)['status'], 'stale')
        time[0] += STALE_BRIEFING_SECONDS // 2
        self.assertEqual(service.briefing(manual=True)['status'], 'unavailable')
        available[0] = True
        time[0] += STALE_BRIEFING_SECONDS // 2
        self.assertEqual(service.briefing(manual=True)['items'], first['items'])
        self.assertEqual(len(calls), 2)

    def test_cached_ranked_event_ages_out_without_another_model_call(self):
        clock = [100]
        now = [NOW]
        calls = []
        candidates = [candidate(0)]
        service = WatchlistNews(provider=lambda _symbols: (candidates, False),
                               rank=lambda rows: calls.append(rows) or [story(0)],
                               clock=lambda: clock[0], now=lambda: now[0])
        self.assertEqual(len(service.briefing(manual=True)['items']), 1)
        now[0] += timedelta(days=4)
        clock[0] += STALE_BRIEFING_SECONDS // 2
        self.assertEqual(service.briefing(manual=True)['items'], [])
        self.assertEqual(len(calls), 1)

    def test_partial_after_restart_carries_in_window_stories_with_reader_details(self):
        old_cutoff = datetime(2026, 12, 9, 14, tzinfo=UTC)
        old = [dict(candidate(0, 'AAPL'), confirmed_event_at='2026-12-07T17:00:00Z'),
               dict(candidate(1, 'AMD'), confirmed_event_at='2026-12-06T15:00:00Z'),
               dict(candidate(2, 'MRK'), confirmed_event_at='2026-12-08T17:00:00Z')]
        current = dict(old[0], title='Updated source', url=old[0]['url'] + '?tracking=value', trust='primary',
                       event_kind='guidance', issuer_catalyst=True)

        def unavailable(_):
            raise ResearchUnavailable('fixture_editor_unavailable')

        with TemporaryDirectory() as directory:
            database = Path(directory) / 'news.sqlite3'
            earlier = WatchlistNews(provider=lambda _: (old, False), now=lambda: old_cutoff,
                rank=lambda rows: [story(index, row['tickers'][0]) for index, row in enumerate(rows)])
            first = earlier.briefing(('AAPL',), database=database, manual=True)
            saved = next(item for item in first['items'] if item['tickers'] == ['MRK'])
            restarted = WatchlistNews(provider=lambda _: ([current], True), rank=unavailable, now=lambda: NOW)
            self.assertEqual(restarted.detail(saved['id'], database=database, starred=('AAPL',)), saved)
            self.assertEqual(restarted.briefing(('AAPL',), database=database)['status'], 'ok')
            result = restarted.briefing(('AAPL',), database=database, manual=True)
            self.assertEqual(result['status'], 'partial')
            self.assertEqual([item['tickers'] for item in result['items']], [['AAPL'], ['MRK']])
            self.assertEqual(restarted.detail(saved['id']), saved)
            changed = restarted.briefing(('NVDA',), database=database, manual=True)
            self.assertEqual([item['tickers'] for item in changed['items']], [['AAPL']])
            complete = WatchlistNews(provider=lambda _: ([], False), now=lambda: NOW + timedelta(seconds=1))
            self.assertEqual(complete.briefing(('NVDA',), database=database, manual=True)['items'], [])
            again = WatchlistNews(provider=lambda _: ([current], True), rank=unavailable, now=lambda: NOW)
            self.assertEqual(len(again.briefing(('NVDA',), database=database, manual=True)['items']), 1)

    def test_changes_to_starred_stocks_refresh_scope(self):
        scopes = []

        def provider(symbols):
            scopes.append(symbols)
            return [], False

        service = WatchlistNews(provider=provider, clock=lambda: 100)
        service.briefing(manual=True)
        service.briefing(('NEW', '^GSPC', 'XLK'), manual=True)
        service.briefing(('NEW',))
        self.assertEqual(len(scopes), 2)
        self.assertIn('AAPL', scopes[0])
        self.assertEqual(scopes[1] - scopes[0], {'NEW'})
