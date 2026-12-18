"""Reuse completed Watchlist News work across API restarts, with its original expiry."""

from contextlib import closing
from hashlib import sha256
import json
import logging
import sqlite3


def fingerprint(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


class NewsWorkCache:
    def __init__(self, database, now):
        self.database = database
        self.now = now
        try:
            from agents.models import get_default_model
            model = get_default_model()
        except ImportError:
            model = 'unavailable'
        # Increment when the research prompt, source policy or cached data format changes.
        self.namespace = 'v4-filing-archives/' + model

    def read(self, kind, key):
        now = self.now().timestamp()
        try:
            with closing(sqlite3.connect(self.database, timeout=1)) as db:
                if not db.execute("SELECT 1 FROM sqlite_master WHERE name='watchlist_news_work'").fetchone():
                    return None
                row = db.execute('''SELECT expires, payload FROM watchlist_news_work
                    WHERE namespace=? AND kind=? AND key=? AND created<=? AND expires>?''',
                    (self.namespace, kind, key, now, now)).fetchone()
                if row:
                    value = json.loads(row[1])
                    if isinstance(value, list):
                        logging.getLogger('uvicorn.error').info('Watchlist News reused %s', kind)
                        return row[0] - now, value
        except (sqlite3.Error, ValueError) as error:
            logging.getLogger(__name__).warning('Watchlist work cache read failed (%s)', type(error).__name__)
        return None

    def save(self, kind, key, value, ttl):
        now = self.now().timestamp()
        try:
            with closing(sqlite3.connect(self.database, timeout=1)) as db, db:
                db.execute('''CREATE TABLE IF NOT EXISTS watchlist_news_work (
                    namespace TEXT, kind TEXT, key TEXT, created REAL, expires REAL, payload TEXT,
                    PRIMARY KEY(namespace, kind, key))''')
                db.execute('DELETE FROM watchlist_news_work WHERE expires<=?', (now,))
                db.execute('''INSERT INTO watchlist_news_work VALUES (?,?,?,?,?,?)
                    ON CONFLICT(namespace,kind,key) DO UPDATE SET created=excluded.created,
                        expires=excluded.expires, payload=excluded.payload
                    WHERE excluded.created >= watchlist_news_work.created''',
                    (self.namespace, kind, key, now, now + ttl, json.dumps(value)))
        except (sqlite3.Error, ValueError) as error:
            logging.getLogger(__name__).warning('Watchlist work cache write failed (%s)', type(error).__name__)
