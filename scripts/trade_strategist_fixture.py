"""Controlled strategist model and searchable sample for the browser SmokeTest."""
from contextlib import asynccontextmanager, closing
import os
from pathlib import Path
import sqlite3
from unittest.mock import patch

from backend.market_analysis import MarketAnalysis
from backend.trade_strategist import AnswerPart, StrategyAnswer, retrieve, render
from backend.voice import configuration
from scripts.history_fixture import app, lifespan
from scripts.index_trade_strategist import index_book


def write_sample_pdf(path):
    # Synthetic text on page two verifies PDF-page provenance through Poppler.
    stream = (b'BT /F1 12 Tf 54 700 Td (Stage analysis starts with the weekly trend. '
              b'Check the market, the industry group, and then the stock.) Tj ET')
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
        (b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R '
         b'/Resources << /Font << /F1 6 0 R >> >> >>'),
        f'<< /Length {len(stream)} >>\nstream\n'.encode() + stream + b'\nendstream',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    data = bytearray(b'%PDF-1.4\n')
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data += f'{i} 0 obj\n'.encode() + obj + b'\nendobj\n'
    start = len(data)
    data += f'xref\n0 {len(offsets)}\n0000000000 65535 f \n'.encode()
    data += b''.join(f'{offset:010} 00000 n \n'.encode() for offset in offsets[1:])
    data += f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n'.encode()
    path.write_bytes(data)


async def generate(question, history, evidence, *, reply_style):
    if evidence[0].kind == 'book':
        assert evidence[0].author == 'Stan Weinstein'
        assert evidence[0].locator == 'Synthetic smoke copy · PDF p. 2'
        assert 'weekly trend' in evidence[0].text
    if question == 'What about his weekly trend?':
        assert history[-2]['content'] == "What is Weinstein's approach?"
    if question == 'What is pairs trading?':
        assert evidence[0].kind == 'supplement'
    return StrategyAnswer(parts=[AnswerPart(text='The fixture found relevant strategy evidence. [999]', source_ids=[1])],
                          coverage_gap=None)


class StrategyVoiceProvider:
    mode = 'mocked'

    def create(self, sdp, record, *, strategist, allow_handoff=False):
        assert record is None and strategist is True
        config = configuration(None, strategist=strategist, allow_handoff=allow_handoff)
        assert [tool['name'] for tool in config['delegation']['responses']['tools']] == ['ask_trade_strategist', 'ask_desk']
        assert 'Trade Strategist, a trading-education assistant' in config['instructions']
        return dict(session=dict(id='controlled-strategist-call'), transport=dict(type='webrtc', sdp='v=0'))


@asynccontextmanager
async def strategist_lifespan(application):
    path = Path(os.environ['ARBITRADE_CONFIG_DATABASE']).with_name('strategy.sqlite3')
    pdf = path.with_suffix('.pdf')
    write_sample_pdf(pdf)
    assert index_book(path, 'weinstein', pdf, 'Synthetic smoke copy') == (1, 1)
    damaged = path.with_name('bad.pdf')
    damaged.write_text('Not a PDF')
    try:
        index_book(path, 'weinstein', damaged, 'Invalid replacement')
    except ValueError:
        pass
    else:
        raise AssertionError('An unreadable PDF replaced the book')
    hits, coverage = retrieve('Compare Weinstein and Grimes on breakouts', path)
    assert coverage['indexed_books'] == 1 and {'Stan Weinstein', 'Adam Grimes'} <= {hit.author for hit in hits}
    assert render(StrategyAnswer(parts=[AnswerPart(text='Unknown reference', source_ids=[999])],
                                 coverage_gap=None), hits) is None
    from scripts.desk_chat_fixture import fixture_plan
    with patch('backend.desk_orchestrator.plan_turn', fixture_plan), patch('backend.trade_strategist.corpus_path', return_value=path), patch('backend.trade_strategist.generate', generate):
        async with lifespan(application):
            application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, None, enabled=False)
            application.state.voice_provider = StrategyVoiceProvider()
            yield


app.router.lifespan_context = strategist_lifespan


@app.get('/fixture/strategist-turns/{conversation}')
def turns(conversation: str):
    scope = f'["trade_strategist", "{conversation}"]'
    with closing(sqlite3.connect(app.state.classroom_decisions.path)) as connection:
        return [row[0] for row in connection.execute(
            'SELECT question FROM desk_chat_turns WHERE scope = ? ORDER BY rowid', (scope,))]
