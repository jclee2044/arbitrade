"""Offline regression checks for original-page selection and edition replacement."""

from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.trade_strategist import retrieve
from scripts.index_trade_strategist import index_book
from scripts.trade_strategist_fixture import write_sample_pdf


class StrategyFiguresTest(unittest.TestCase):
    def test_legacy_index_and_atomic_replacement(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            pdf, index = folder / 'supplied.pdf', folder / 'strategy.sqlite3'
            with closing(sqlite3.connect(index)) as db, db:
                db.execute('CREATE TABLE editions (book TEXT PRIMARY KEY, edition TEXT NOT NULL)')
                db.execute('CREATE VIRTUAL TABLE passages USING fts5(book UNINDEXED,page UNINDEXED,passage)')
                db.execute("INSERT INTO editions VALUES ('weinstein','Legacy')")
                db.execute("INSERT INTO passages VALUES ('weinstein',2,'Weekly trend and volume.')")
            old, coverage = retrieve('Explain Weinstein weekly volume.', index)
            self.assertIn('Legacy', old[0].locator)
            self.assertNotIn('original_page', coverage)
            self.assertEqual(retrieve('Explain Weinstein Chart 3-3.', index)[1]['original_page'], 'unavailable')
            write_sample_pdf(pdf)
            for name in ('weinstein', 'grimes'):
                index_book(index, name, pdf, 'Test edition')
            pdf.unlink()
            self.assertEqual(retrieve('Explain Chart 3-3.', index)[1]['original_page'], 'unavailable')
            self.assertEqual(retrieve('Explain Weinstein Chart 9-9.', index)[1]['original_page'], 'unavailable')
            with patch('backend.book_figures.render_page', side_effect=AssertionError('Text rendered a page')):
                retrieve('What is Weinstein’s Stage 2?', index)
            sources, _ = retrieve('Where is point A?', index, 'Explain Weinstein Chart 3-3.')
            self.assertTrue(sources[0].image.startswith(b'\xff\xd8\xff'))
            self.assertIn('PDF p. 3', sources[0].locator)
            self.assertNotIn('image', sources[0].citation(1))
            write_sample_pdf(pdf)
            with patch('scripts.index_trade_strategist.store_catalogue', side_effect=RuntimeError):
                with self.assertRaises(RuntimeError):
                    index_book(index, 'weinstein', pdf, 'Bad replacement')
            self.assertIn('Test edition', retrieve('Explain Weinstein Chart 3-3.', index)[0][0].locator)
            index_book(index, 'weinstein', pdf, 'Replacement')
            hits, _ = retrieve('What is on Weinstein PDF p. 3?', index)
            self.assertIn('Replacement', hits[0].locator)
            self.assertIn('Test edition', retrieve('Explain Grimes Chart 3-3.', index)[0][0].locator)


if __name__ == '__main__':
    unittest.main()
