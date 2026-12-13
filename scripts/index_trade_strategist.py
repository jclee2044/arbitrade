"""Load a supplied, text-searchable book PDF into Trade Strategist's local index."""

import argparse
from contextlib import closing
import os
from pathlib import Path
import re
import sqlite3
import subprocess

from backend.trade_strategist import corpus_path, library


def extract_passages(pdf):
    # Poppler separates PDF pages with form feeds, independently of printed numbering.
    result = subprocess.run(['pdftotext', '-enc', 'UTF-8', str(pdf.resolve()), '-'],
                            capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise ValueError('Could not extract text from the supplied PDF.')
    pages = result.stdout.split('\f')
    if pages and not pages[-1].strip():
        pages.pop()
    for number, page in enumerate(pages, 1):
        clean = re.sub(r'(?<=\w)-\n(?=\w)', '', page)
        words = clean.split()
        if len(words) < 12:
            continue
        for start in range(0, len(words), 160):
            chunk = words[start:start + 200]
            if len(chunk) >= 12:
                yield number, ' '.join(chunk)
            if start + 200 >= len(words):
                break


def index_book(target, book, pdf, edition):
    if book not in library()['books'] or not edition.strip() or len(edition) > 160:
        raise ValueError('Select a supported book and provide a short edition label.')
    if pdf.resolve() == target.resolve():
        raise ValueError('The source PDF and index must be different files.')
    passages = list(extract_passages(pdf))
    if not passages:
        raise ValueError('This PDF has no searchable text. Supply a searchable copy or run OCR first.')
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor = os.open(target, os.O_CREAT | os.O_WRONLY, 0o600)
    os.close(descriptor)
    with closing(sqlite3.connect(target)) as db, db:
        db.execute('CREATE TABLE IF NOT EXISTS editions (book TEXT PRIMARY KEY, edition TEXT NOT NULL)')
        db.execute("""CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
            book UNINDEXED, page UNINDEXED, passage, tokenize='porter unicode61')""")
        db.execute('DELETE FROM passages WHERE book = ?', (book,))
        db.executemany('INSERT INTO passages VALUES (?, ?, ?)', [(book, page, text) for page, text in passages])
        db.execute('INSERT OR REPLACE INTO editions VALUES (?, ?)', (book, edition.strip()))
    return len({page for page, _ in passages}), len(passages)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('book', choices=library()['books'])
    parser.add_argument('pdf', type=Path)
    parser.add_argument('--edition', required=True, help='Edition or supplied copy label shown in citations')
    args = parser.parse_args()
    try:
        pages, passages = index_book(corpus_path(), args.book, args.pdf, args.edition)
    except (OSError, ValueError, sqlite3.Error, subprocess.TimeoutExpired) as error:
        parser.exit(1, f'Indexing failed. {error}\n')
    print(f'Indexed {pages} searchable PDF pages in {passages} passages for {args.book}.')


if __name__ == '__main__':
    main()
