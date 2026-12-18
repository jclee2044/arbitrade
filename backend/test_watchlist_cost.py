"""Compare complete story output and paid-call counts on cold, repeated and restarted scans."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

import httpx2
from fastapi import HTTPException
from backend.openai_usage import sync_client
from backend.stock_research_data import ResearchUnavailable

from backend import watchlist_news
from backend.test_watchlist_news import NOW, candidate, story
from backend.watchlist_research import WatchlistResearch
from backend.watchlist_work_cache import NewsWorkCache


class WatchlistCostTests(TestCase):
    def test_foreground_checks_share_three_hours_across_clients_manual_sync_and_restart(self):
        elapsed = [0]
        scan = Mock(return_value=([], False))
        now = lambda: NOW + timedelta(seconds=elapsed[0])
        def restart():
            return watchlist_news.WatchlistNews(provider=scan, rank=lambda _: [], now=now)

        with TemporaryDirectory() as directory:
            db = Path(directory) / 'news.sqlite3'
            service = restart()
            check = lambda: service.briefing(database=db, automatic=True)
            self.assertEqual(service.briefing(database=db)['status'], 'not_checked')
            scan.assert_not_called()
            with ThreadPoolExecutor(max_workers=3) as pool:
                devices = list(pool.map(lambda _: check(), range(3)))
            self.assertEqual(devices, [devices[0]] * 3)
            scan.assert_called_once()
            elapsed[0] = 3600
            manual = service.briefing(database=db, manual=True)
            self.assertEqual(scan.call_count, 2)
            service = restart()
            elapsed[0] += 10_799.5
            self.assertEqual(check(), manual)
            self.assertEqual(watchlist_news.refresh_in_seconds(manual, now()), 1)
            self.assertEqual(scan.call_count, 2)
            elapsed[0] += .5
            scan.side_effect = ResearchUnavailable('source_unavailable')
            stale = check()
            self.assertEqual(stale['status'], 'stale')
            self.assertEqual(stale['updated_at'], manual['updated_at'])
            self.assertNotEqual(stale['checked_at'], manual['checked_at'])
            service = restart()
            self.assertEqual(check(), stale)
            self.assertEqual(scan.call_count, 3)
            elapsed[0] += 10_800
            self.assertEqual(service.briefing(database=db), stale)
            scan.side_effect = None
            self.assertEqual(check()['status'], 'ok')
            self.assertEqual(scan.call_count, 4)

    def test_crowded_refresh_bounds_entire_editor_request_and_uses_no_tools(self):
        requests = []

        def provider(request):
            requests.append(json.loads(request.content))
            self.assertLess(len(request.content), 64_000)
            return httpx2.Response(200, json={'status': 'completed', 'output': [
                {'type': 'message', 'role': 'assistant', 'content': [
                    {'type': 'output_text', 'text': '{"stories":[]}'}]}]})

        def offline_client(*args, **kwargs):
            self.assertEqual(kwargs['max_retries'], 0)
            return sync_client(*args, api_key='offline-placeholder', transport=httpx2.MockTransport(provider), **kwargs)

        rows = [dict(candidate(i), description='The company confirmed the event on Dec. 8. ' + '漢' * 160)
                for i in range(100)]
        with patch('backend.watchlist_news.sync_client', offline_client):
            self.assertEqual(watchlist_news.rank_news(rows), [])
            with self.assertRaises(ResearchUnavailable):
                watchlist_news.model_reply('x' * 65_000, [], structured=True)
        request, = requests
        self.assertNotIn('tools', request)
        self.assertEqual((request['model'], request['service_tier'], request['max_output_tokens']),
                         ('gpt-5.6-luna', 'default', 4200))
        evidence = json.loads(request['input'][0]['content'])
        self.assertGreater(len(evidence), 0)
        self.assertLess(len(evidence), len(rows))
        self.assertEqual([e['id'] for e in evidence], [i for i, _ in watchlist_news.editor_sources(rows)])

    def test_manual_refresh_rechecks_feeds_and_filings_and_reuses_reporting(self):
        clock = [0]
        stars = {'TTWO', 'NTDOY', 'LAES'}
        chart_stars = stars | {'AAPL', 'XLK', '^GSPC'}
        watched = watchlist_news.STOCKS | stars
        eligible = watchlist_news.TECH_AI | stars
        searched = set()
        counts = Counter()
        source = candidate(0)
        filing = dict(candidate(1, 'AMD'), mandatory=True, filing_form='6-K', filing_items=['1.01'],
                      issuer_name='AMD', confirmed_event_at='2026-12-08T15:00:00Z')
        noise = dict(candidate(2), trust='commentary')
        now = lambda: NOW + timedelta(seconds=clock[0])

        def search(group, _now):
            counts['group'] += 1
            searched.update(group)
            return [], set(group)

        def focused(group, _now, context):
            counts['filing'] += 1
            return [dict(filing, description='The contract value was confirmed.')], set(group)

        def edit(_prompt, messages, *, structured):
            self.assertTrue(structured)
            counts['editor'] += 1
            evidence = json.loads(messages[0]['content'])
            ident = next(row['id'] for row in evidence if row['title'] == source['title'])
            return json.dumps({'stories': [story(ident, quote=source['description'])]})

        def feeds(symbols):
            self.assertEqual(symbols, watched)
            counts['feeds'] += 1
            return [dict(source), dict(noise)], False

        def filings(symbols, _):
            self.assertEqual(symbols, watched)
            counts['filings_checked'] += 1
            return [dict(filing)], symbols

        def restart():
            research = WatchlistResearch(broad=feeds, filings=filings, search=search, focused=focused,
                issuer=lambda *_: ([], set()), scout=lambda *_: ([], set()), now=now, clock=lambda: clock[0])
            return research, watchlist_news.WatchlistNews(now=now, clock=lambda: clock[0])

        with TemporaryDirectory() as directory, \
                patch.object(watchlist_news, 'model_reply', side_effect=edit):
            db = Path(directory) / 'news.sqlite3'
            research, service = restart()

            def briefing(manual=False):
                with patch.object(watchlist_news, 'watchlist_research', research):
                    return service.briefing(chart_stars, database=db, manual=manual)

            self.assertEqual(briefing()['status'], 'not_checked')
            self.assertFalse(counts)
            cold = briefing(manual=True)
            self.assertEqual(len(cold['items']), 2)
            self.assertEqual(searched, eligible)
            self.assertEqual(counts, dict(group=1, filing=1, editor=1, feeds=1, filings_checked=1))

            clock[0] = 300
            with self.assertLogs('uvicorn.error', level='INFO') as log:
                unchanged = briefing(manual=True)
            self.assertTrue(any('requested=0 reused_groups=4 in_retry_cooldown=0' in line for line in log.output))
            self.assertEqual(unchanged['items'], cold['items'])
            self.assertEqual(counts, dict(group=1, filing=1, editor=1, feeds=2, filings_checked=2))

            # A new feed development and filing arrive while publisher evidence is still fresh.
            research, service = restart()
            clock[0] = 600
            source.update(title='Amended commercial terms', description=source['description'] + ' Amended terms.')
            filing.update(title='New contract disclosure', url=filing['url'] + '/new')
            changed = briefing(manual=True)
            self.assertNotEqual(changed['items'], cold['items'])
            self.assertTrue(any(link['title'] == source['title'] for item in changed['items'] for link in item['sources']))
            self.assertTrue(any(link['url'] == filing['url'] for item in changed['items'] for link in item['sources']))
            self.assertEqual(counts, dict(group=1, filing=2, editor=2, feeds=3, filings_checked=3))

            clock[0] = 3600
            briefing(manual=True)
            self.assertEqual(counts, dict(group=2, filing=2, editor=2, feeds=4, filings_checked=4))
            last = briefing()
            clock[0] += 4 * 86400
            research, service = restart()
            self.assertEqual(briefing(), last)
            self.assertEqual(service.detail(last['items'][0]['id'], database=db, starred=chart_stars), last['items'][0])
            self.assertEqual(counts, dict(group=2, filing=2, editor=2, feeds=4, filings_checked=4))

    def test_changing_stars_scopes_supplemental_research_and_keeps_all_filings(self):
        symbols = {'AMD', 'JPM', 'JNJ'}
        group_search = Mock(return_value=([], set()))
        filing_search = Mock(return_value=([], set()))
        rows = [dict(candidate(i, symbol), mandatory=True, filing_items=['1.01'], filing_form='8-K',
                     confirmed_event_at=NOW.isoformat()) for i, symbol in enumerate(sorted(symbols))]
        service = WatchlistResearch(broad=lambda _: ([], False), filings=lambda *_: (rows, symbols),
                                    search=group_search, focused=filing_search, issuer=lambda *_: ([], set()),
                                    now=lambda: NOW, clock=lambda: 0)
        for stars in ({'JPM'}, {'JNJ'}, set()):
            with self.subTest(stars=stars):
                group_search.reset_mock()
                filing_search.reset_mock()
                candidates, _, _ = service.candidates(symbols, starred=stars)
                self.assertEqual({row['url'] for row in candidates}, {row['url'] for row in rows})
                group, _ = group_search.call_args.args
                self.assertEqual(set(group), {'AMD'} | stars)
                focused = {ticker for call in filing_search.call_args_list for ticker in call.args[0]}
                # AMD's prior filing check is reused after the first scan.
                self.assertEqual(focused, {'AMD', 'JPM'} if stars == {'JPM'} else stars)

    def test_summary_only_on_open_with_retry_concurrent_readers_and_restart(self):
        rows = [candidate(0), candidate(1, 'AMD')]
        nominations = [{key: value for key, value in story(i, row['tickers'][0]).items()
                        if key not in watchlist_news.DETAIL_FIELDS} for i, row in enumerate(rows)]
        self.assertFalse(watchlist_news.DETAIL_FIELDS.keys() & watchlist_news.ITEM_FIELDS.keys())
        generated = {'summary': 'The event occurred.', 'why': 'It affects operations.', 'watch': ''}
        model = Mock(side_effect=[ResearchUnavailable('temporary_failure'), generated])
        def service():
            return watchlist_news.WatchlistNews(provider=lambda _: (rows, False), rank=lambda _: nominations,
                                               summarize=model, now=lambda: NOW)
        with TemporaryDirectory() as directory:
            db = Path(directory) / 'state.sqlite3'
            first = service()
            a, b = first.briefing(database=db, manual=True)['items']
            self.assertEqual(first.detail(a['id'], database=db)['summary'], '')
            model.assert_not_called()
            with self.assertRaises(HTTPException) as error:
                first.open_story(a['id'], database=db)
            self.assertEqual(error.exception.status_code, 503)
            with ThreadPoolExecutor(max_workers=4) as pool:
                results = list(pool.map(lambda _: first.open_story(a['id'], database=db), range(4)))
            self.assertTrue(all(item == {**a, **generated} for item in results))
            self.assertEqual(model.call_count, 2)
            second = service()
            self.assertEqual(second.open_story(a['id'], database=db), results[0])
            self.assertEqual(second.detail(b['id'], database=db)['summary'], '')
            self.assertEqual(model.call_count, 2)

    def test_existing_reader_keeps_its_id_and_wording_on_first_headlines_only_scan(self):
        rows = [candidate(0)]
        with TemporaryDirectory() as directory:
            db = Path(directory) / 'state.sqlite3'
            before = watchlist_news.WatchlistNews(provider=lambda _: (rows, False), rank=lambda _: [story(0)], now=lambda: NOW)
            saved, = before.briefing(database=db, manual=True)['items']
            headline = {k: v for k, v in story(0).items() if k not in watchlist_news.DETAIL_FIELDS}
            after = watchlist_news.WatchlistNews(provider=lambda _: (rows, False), rank=lambda _: [headline],
                                                 now=lambda: NOW, summarize=Mock(side_effect=AssertionError))
            self.assertEqual(after.briefing(database=db, manual=True)['items'], [saved])
            self.assertEqual(after.open_story(saved['id'], database=db), saved)

    def test_failed_search_is_retried_and_successful_empty_search_is_reused(self):
        with TemporaryDirectory() as directory:
            cache = NewsWorkCache(Path(directory) / 'news.sqlite3', lambda: NOW)
            search = Mock(side_effect=[None, ([], {'AMD'})])
            def restart():
                return WatchlistResearch(search=search, filings=lambda group, _: ([], group),
                                         issuer=lambda *_: ([], set()), broad=lambda _: ([], False))
            for _ in range(3):
                restart().candidates({'AMD'}, work_cache=cache)
            self.assertEqual(search.call_count, 2)
