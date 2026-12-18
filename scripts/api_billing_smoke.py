"""Check OpenAI billing notices in Chromium with disposable services."""
import argparse
from collections import Counter
from pathlib import Path

from scripts.openai_usage import events, summarize
from scripts.watchlist_news_smoke import verify


def verify_usage(lines):
    rows = list(events(lines))
    counts = Counter((row['stage'], row['outcome']) for row in rows)
    for stage in ('planner', 'company_reporter', 'ticker_summary', 'report_chat',
                  'market_analysis_session', 'story_chat'):
        assert counts[stage, 'quota_rejected'] >= 2, counts
    assert counts['overview', 'quota_rejected'] >= 1, counts
    assert counts['planner', 'rate_limited'] >= 2, counts
    assert counts['report_chat', 'completed'] >= 2, counts
    recovered = [row for row in rows if row['stage'] == 'report_chat' and row['outcome'] == 'completed']
    for row in recovered:
        assert row['input_tokens'] == 50 and row['cached_input_tokens'] == 12, row
        assert row['output_tokens'] == 9 and row['reasoning_tokens'] == 2, row
        assert row['provider_request_id'] == 'req_fixture' and row['provider_response_id'] == 'resp_fixture', row
        assert row['model'] == 'gpt-fixture' and row['trigger'] == 'market_analysis_chat', row
    retries = [row for row in rows if row['stage'] == 'planner' and row['retry'] == 1]
    assert retries and all(any(other['retry'] == 0 and other['trace_id'] == row['trace_id'] for other in rows)
                           for row in retries), rows
    for row in rows:
        if row['outcome'] != 'completed':
            assert 'input_tokens' not in row and 'output_tokens' not in row, row
        assert not any(value in str(row) for value in ('Fixture-only provider message', 'offline-placeholder',
                       'What does this report show?', 'Explain the recent filings.', 'The controlled provider answered.'))
    totals = dict(summarize(rows))['market_analysis_chat', 'market_analysis', 'report_chat', 'gpt-fixture']
    assert totals['input_tokens'] == 50 * len(recovered), totals
    print(f'Private usage journal passed with {len(rows)} attempts and {len(retries)} planner retries.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend', type=Path)
    parser.add_argument('--api-root', type=Path, default=Path.cwd())
    args = parser.parse_args()
    verify(args.frontend.resolve() if args.frontend else None, args.api_root.resolve(),
           'scripts/api_billing_smoke.mjs', fixture='scripts.api_billing_fixture:app', verify_log=verify_usage)
