"""Summarize OpenAI usage events from the private service journal on stdin."""

import argparse
from collections import Counter, defaultdict
import json
import sys

from backend.openai_usage import PREFIX


def events(lines):
    for line in lines:
        message = line.removeprefix('INFO:').lstrip()
        if message.startswith(PREFIX + '{'):
            try:
                row = json.loads(message.removeprefix(PREFIX))
            except ValueError:
                continue
            if isinstance(row, dict) and row.get('version') == 1:
                yield row


def summarize(rows):
    groups = defaultdict(Counter)
    for row in rows:
        key = (row['trigger'], row['feature'], row['stage'], row.get('model') or row.get('requested_model') or '?')
        totals = groups[key]
        totals['attempts'] += 1
        totals['retries'] += (row.get('retry') or 0) > 0
        totals['attempts_with_usage'] += 'input_tokens' in row or 'output_tokens' in row
        totals['outcome:' + row['outcome']] += 1
        for field in ('input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_tokens', 'web_search_calls', 'billable_web_searches'):
            if field in row:
                totals[field] += row[field]
    return sorted(groups.items(), key=lambda item: (-item[1]['attempts'], item[0]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', help='Show the recorded events for one operation trace ID')
    args = parser.parse_args()
    rows = events(sys.stdin)
    if args.trace:
        for row in rows:
            if row['trace_id'] == args.trace:
                print(json.dumps(row, sort_keys=True))
        return

    fields = ('attempts', 'retries', 'attempts_with_usage', 'input_tokens', 'cached_input_tokens',
              'output_tokens', 'reasoning_tokens', 'web_search_calls', 'billable_web_searches')
    print('\t'.join(('trigger', 'feature', 'stage', 'model', *fields, 'outcomes')))
    for key, totals in summarize(rows):
        outcomes = ','.join(f'{name.removeprefix("outcome:")}={count}' for name, count in sorted(totals.items())
                            if name.startswith('outcome:'))
        print('\t'.join((*key, *(str(totals.get(field, '-')) for field in fields), outcomes)))


if __name__ == '__main__':
    main()
