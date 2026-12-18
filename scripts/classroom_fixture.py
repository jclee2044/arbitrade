"""Disposable chart decision provider: captures actual outgoing body; never loads keys."""
from contextlib import asynccontextmanager
from datetime import timedelta
import json
import os
import sqlite3
from threading import Lock
from unittest.mock import patch

from backend import desk_agent
from scripts.decision_fixture import app, lifespan as paper_lifespan
from backend.classroom_decisions import ClassroomDecisions, QUESTION
from backend.decision_provider import MODEL, ProviderFailure
from backend.decision_research import DecisionResearch, schedule
from backend.test_desk_agent import ControlledModel


def research_fixture(application):
    now = application.state.paper_clock()
    sessions = [session for session in schedule(now.date()) if session[2] <= now][-250:]

    def history(path, *, symbol):
        from types import SimpleNamespace

        close = {'AAPL': 102, 'AMD': 104, 'IBM': 106, '^GSPC': 101,
                 '^DJI': 102, '^NDX': 103, '^RUT': 99}.get(symbol, 100)
        prices = [100] * len(sessions)
        if symbol in {'AAPL', 'AMD', 'IBM'}:
            prices[-2] = 99
        if symbol == 'IBM':
            prices[:-55] = [125] * (len(prices) - 55)
        prices[-1] = close
        rows = [dict(date=session[0], close=price) for session, price in zip(sessions, prices)]
        if symbol == 'MSFT':
            rows.append(dict(date=now.date().isoformat(), close=200))  # Forming, excluded.
        fetched = sessions[-1][2] - timedelta(seconds=1) if symbol == 'FIG' else now
        return SimpleNamespace(rows=rows, fetched_at=fetched, refresh=lambda _: None, state_lock=Lock())

    return DecisionResearch(application.state.feed.database, clock=lambda: now, provider_factory=history)


class Provider:
    name, model, mode, timeout = 'controlled-classroom', MODEL, 'controlled', .1
    def post(self, body):
        with sqlite3.connect(os.environ['ARBITRADE_CONFIG_DATABASE']) as c:
            c.execute('CREATE TABLE IF NOT EXISTS classroom_receipts (body TEXT)')
            c.execute('INSERT INTO classroom_receipts VALUES (?)', (json.dumps(body),))
            number = c.execute('SELECT COUNT(*) FROM classroom_receipts').fetchone()[0]
        if number == 5: raise ProviderFailure('timeout', 'controlled_timeout')
        if number == 6: raise ProviderFailure('provider_error', 'controlled_provider_error')
        choice = ['long', 'short', 'wait', 'buy'][min(number - 1, 3)]
        return dict(model=MODEL, answers=[dict(type='choice', name=QUESTION, choice=choice)])


@asynccontextmanager
async def lifespan(application):
    async with paper_lifespan(application):
        application.state.classroom_decisions = ClassroomDecisions(application.state.paper.path, Provider())
        application.state.decision_research = research_fixture(application)
        build = desk_agent.build_desk_agent
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch.object(
                desk_agent, 'build_desk_agent',
                side_effect=lambda: build(ControlledModel([('assess_visible_chart', {})]))):
            yield


app.router.lifespan_context = lifespan
