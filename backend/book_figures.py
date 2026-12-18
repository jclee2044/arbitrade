"""Select a cited original PDF page for a visual question about the strategy library."""

from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
import re
import sqlite3
import subprocess


FIGURE = re.compile(r'\b(chart|fig(?:ure)?\.?|table|diagram)\s*#?\s*([A-Z\d]+)[.\-–‑](\d+[a-z]?)\b', re.I)
PDF_PAGE = re.compile(r'\b(?:PDF\s*(?:p(?:age)?\.?)?|page|p\.)\s*#?\s*(\d{1,5})\b', re.I)
VISUAL = re.compile(
    r'\b(?:original|annotated|pictured|illustrated|book)\s+(?:chart|figure|example|diagram|table)s?\b|'
    r'\b(?:on|in|from|at|read|interpret|explain|describe)\s+(?:the|this|that|his|her)\s+'
    r'(?:example\s+)?(?:chart|figure|diagram|illustration|table)\b|'
    r'\bshow me (?:an?|the) (?:worked |book )?example of\b|'
    r'\b(?:show|find|walk me through|look at|pull up|see|compare)\b.{0,80}'
    r'\b(?:chart|figure|diagram|illustration|table|visual example)s?\b|'
    r'\b(?:what|where|which)\b.{0,65}\b(?:chart|figure|diagram|illustration)\s+(?:show|label|mark|look like)', re.I)
FOLLOWUP = re.compile(r'\b(?:on it|that (?:line|point|arrow|label)|point [a-z]\b|the (?:arrow|dashed line))', re.I)
FILLER = set('original annotated pictured illustrated visual chart figure fig diagram picture illustration table '
             'page pdf point label showing marked seen seeing read look find walk through book please pull up worked pictured'.split())


@dataclass(frozen=True)
class BookPage:
    book: str
    locator: str
    text: str
    jpeg: bytes


def figure_id(match):
    kind, major, minor = match.groups()
    kind = 'figure' if kind.lower().startswith('fig') else kind.lower()
    return f'{kind}:{major.lower()}:{minor.lower()}'


def visual_request(question, previous=''):
    if FIGURE.search(question) or PDF_PAGE.search(question) or VISUAL.search(question):
        return question
    if previous and FOLLOWUP.search(question) and visual_request(previous):
        return previous
    return None


def select_page(path, question, keys, terms):
    """Resolve exact locators first. An ambiguous or absent locator never selects a substitute."""
    if not path.is_file():
        return None
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='figure_pages'").fetchone():
            return None
        filters, args = [], []
        if keys:
            filters.append('p.book IN (' + ','.join('?' for _ in keys) + ')')
            args.extend(keys)
        label, page = FIGURE.search(question), PDF_PAGE.search(question)
        if page:
            filters.append('p.page=?')
            args.append(int(page[1]))
        if label:
            filters.append('EXISTS (SELECT 1 FROM figure_labels AS l WHERE l.book=p.book AND l.page=p.page AND l.label=?)')
            args.append(figure_id(label))
        exact = bool(page or label)
        order = 'p.rowid'
        if not exact:
            keywords = list(dict.fromkeys(term for term in terms if term not in FILLER))[:24]
            if not keywords:
                return None
            filters += ['p.visual=1', 'figure_pages MATCH ?']
            args.append((' AND ' if len(keywords) <= 3 else ' OR ').join(f'"{word}"' for word in keywords))
            order = 'bm25(figure_pages, 0, 0, 0, 6, 2, 0.35), p.rowid'
        where = ' AND '.join(filters)
        rows = db.execute(f'''SELECT p.book,p.page,p.caption,p.body,p.nearby,s.digest,e.edition
            FROM figure_pages AS p JOIN book_originals AS s ON p.book=s.book JOIN editions AS e ON e.book=p.book
            WHERE {where} ORDER BY {order} LIMIT 2''', args).fetchall()
    if not rows or (exact and len(rows) != 1):
        return None
    book, number, caption, body, nearby, digest, edition = rows[0]
    if not re.fullmatch(r'[0-9a-f]{64}', digest):
        return None
    pdf = path.parent / 'originals' / f'{digest}.pdf'
    jpeg = render_page(pdf, number)
    label_text = label.group(0) if label else caption.splitlines()[0][:100] if caption else ''
    locator = f'{edition} · PDF p. {number} · Original page'
    if label_text:
        locator += f' · {label_text}'
    text = (f'Original page image attached. Caption or heading: {caption[:450]}. '
            f'Text on page: {" ".join(body.split()[:200])}. '
            f'Adjacent-page context: {nearby[:700]}')
    return BookPage(book, locator, text, jpeg)


def render_page(pdf: Path, number: int):
    result = subprocess.run(['pdftoppm', '-f', str(number), '-l', str(number), '-singlefile', '-scale-to',
                             '1560', '-jpeg', '-jpegopt', 'quality=88', str(pdf.resolve())],
                            capture_output=True, timeout=20)
    if result.returncode or not result.stdout.startswith(b'\xff\xd8\xff'):
        raise ValueError('Original book page could not be rendered.')
    return result.stdout
