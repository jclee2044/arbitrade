"""Recover an event date from an exact quotation or a dated primary release note."""

from calendar import month_abbr, day_name
from datetime import date, timedelta
import re

from backend.company_news import in_window, source_day

MONTHS = {name.lower(): index for index, name in enumerate(month_abbr) if name}
MONTH_DATE = re.compile(
    r'\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|'
    r'Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})'
    r'(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b', re.I,
)
EXPLICIT_ISO = re.compile(r'\b\d{4}-\d{2}-\d{2}\b')
WEEKDAYS = {name.lower(): index for index, name in enumerate(day_name)}
WEEKDAY = re.compile(r'\b(?:on|last) (' + '|'.join(WEEKDAYS) + r')\b', re.I)
RELEASE = re.compile(r'\b(?:announc\w*|introduc\w*|launch\w*|releas\w*|roll(?:ing|s|ed)? out|'
                     r'now available|generally available|debut\w*|unveil\w*)\b', re.I)
RELATIVE = re.compile(r'\b(?:yesterday|today|this morning|this afternoon|this evening)\b', re.I)


def may_date_event(source):
    title, description = source['title'], source.get('description', '')
    text = title + ' ' + description
    if source.get('confirmed_event_at') or source.get('release_note') or (source.get('official') and RELEASE.search(text)):
        return True
    return any(pattern.search(text) for pattern in (EXPLICIT_ISO, MONTH_DATE, WEEKDAY, RELATIVE))


def event_date(source, quote):
    if not isinstance(quote, str) or not 5 <= len(quote) <= 480:
        return None
    if not any(quote in source.get(field, '') for field in ('title', 'description')):
        return None
    if confirmed := source.get('confirmed_event_at'):
        return confirmed
    published = source['published_at']
    publication_day = source_day(published)
    if publication_day is None:
        return None
    days = set()
    try:
        days.update(date.fromisoformat(value) for value in EXPLICIT_ISO.findall(quote))
        for month, day, year in MONTH_DATE.findall(quote):
            candidate = date(int(year) if year else publication_day.year, MONTHS[month[:3].lower()], int(day))
            if not year and candidate > publication_day and publication_day.month == 1 and candidate.month == 12:
                candidate = candidate.replace(year=candidate.year - 1)
            days.add(candidate)
    except ValueError:
        return None
    if len(days) == 1:
        return days.pop().isoformat()
    if days:
        return None
    if re.search(r'\byesterday\b', quote, re.I):
        return (publication_day - timedelta(days=1)).isoformat()
    if re.search(r'\b(?:today|this morning|this afternoon|this evening)\b', quote, re.I):
        return published
    if match := WEEKDAY.search(quote):
        delta = (publication_day.weekday() - WEEKDAYS[match[1].lower()]) % 7
        if re.match(r'last ', match[0], re.I) and delta == 0:
            delta = 7
        return (publication_day - timedelta(days=delta)).isoformat()
    if source.get('release_note') or (source.get('official') and RELEASE.search(quote)):
        return published
    return None


def verified_event(source, quote, start, end):
    event = event_date(source, quote)
    return event if event and in_window(event, start, end) else None
