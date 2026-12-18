"""Compare distinct source-backed events in saved briefs. Reads JSON only."""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit


def source_key(url):
    parts = urlsplit(url)
    return parts.hostname, parts.path.rstrip('/')


def score(reference, briefing):
    stories = [*briefing['items'], *briefing['more_items']]
    available = set(range(len(stories)))
    found = []
    for event in reference['events']:
        links = {source_key(url) for url in event['urls']}
        for i in sorted(available):
            story = stories[i]
            sources = [s for s in story['sources'] if source_key(s['url']) in links]
            evidence = ' '.join([story['headline'], *(s.get('description', '') for s in sources)]).lower()
            if sources and all(term in evidence for term in event['terms']):
                available.remove(i)
                found.append(event['event'])
                break
    broad = [e for e in reference['events'] if e['broad']]
    return dict(broad_found=sum(e['event'] in found for e in broad), broad_total=len(broad),
                pooled_found=len(found), pooled_total=len(reference['events']), shown=len(stories),
                missing=[e['event'] for e in reference['events'] if e['event'] not in found])


def refresh_cost(receipts):
    """Estimate a standard-tier Luna refresh at the recorded rates. Reject unsupported receipts."""
    total = 0
    for row in receipts:
        if (row.get('model'), row.get('service_tier'), row.get('outcome')) != ('gpt-5.6-luna', 'default', 'completed'):
            raise ValueError('Pricing requires completed standard-tier GPT-5.6 Luna receipts.')
        counts = [row.get(k) for k in ('input_tokens', 'cached_input_tokens', 'output_tokens', 'billable_web_searches')]
        if any(type(value) is not int or value < 0 for value in counts) or counts[1] > counts[0]:
            raise ValueError('Incomplete or invalid token and billable search counts.')
        inputs, cached, outputs, searches = counts
        total += (inputs - cached) * 0.20 + cached * 0.02 + outputs * 1.20 + searches * 10_000
    return total / 1_000_000


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('briefing', type=Path)
    parser.add_argument('--receipts', type=Path, help='JSON array of every usage receipt for this refresh')
    args = parser.parse_args()
    reference = json.loads(args.reference.read_text())
    result = score(reference, json.loads(args.briefing.read_text()))
    if args.receipts:
        amount = refresh_cost(json.loads(args.receipts.read_text()))
        result.update(estimated_usd=round(amount, 8), percent_of_broad_cost=round(100 * amount / reference['broad_usd'], 3),
                      meets_targets=(result['pooled_found'] > 0.8 * result['pooled_total']
                                     and amount <= reference['broad_usd'] * 0.05))
    print(json.dumps(result, indent=2))
    raise SystemExit(1 if result.get('meets_targets') is False else 0)
