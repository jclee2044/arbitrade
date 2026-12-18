"""Controlled strategist model and searchable sample for the browser SmokeTest."""
from contextlib import asynccontextmanager, closing
import base64
import os
from pathlib import Path
import sqlite3
from types import SimpleNamespace

import cairo
from unittest.mock import patch

from backend.market_analysis import MarketAnalysis
from backend.trade_strategist import AnswerPart, StrategyAnswer, generate as provider_generate, retrieve, render
from backend.voice import configuration
from scripts.history_fixture import app, lifespan
from scripts.index_trade_strategist import index_book


def write_sample_pdf(path):
    surface = cairo.PDFSurface(str(path), 612, 792)
    draw = cairo.Context(surface)
    draw.show_page()
    draw.set_font_size(12)
    for y, line in ((80, 'Stage analysis starts with the weekly trend.'),
                    (96, 'Check the market, the industry group, and then the stock.')):
        draw.move_to(54, y)
        draw.show_text(line)
    draw.show_page()
    draw.move_to(54, 100)
    draw.show_text('Chart 3-3')
    draw.move_to(54, 290)
    for x, y in ((130, 245), (190, 263), (275, 175)):
        draw.line_to(x, y)
    draw.set_line_width(5)
    draw.stroke()
    surface.finish()


async def generate(question, history, evidence, *, reply_style):
    if evidence[0].image:
        # Exercise the production request builder and intercept only the provider transport.
        @asynccontextmanager
        async def client(*args, **kwargs):
            async def parse(**request):
                content = request['input'][0]['content']
                image, = [entry for entry in content if entry['type'] == 'input_image']
                assert base64.b64decode(image['image_url'].split(',', 1)[1]) == evidence[0].image
                assert image['detail'] == 'high' and evidence[0].image.startswith(b'\xff\xd8\xff')
                assert evidence[0].locator == 'Synthetic smoke copy · PDF p. 3 · Original page · Chart 3-3'
                answer = StrategyAnswer(parts=[AnswerPart(text='The line rises after a pullback.', source_ids=[1])],
                                        coverage_gap=None)
                return SimpleNamespace(status='completed', output_parsed=answer)
            yield SimpleNamespace(responses=SimpleNamespace(parse=parse))
        with patch('backend.trade_strategist.async_client', client):
            return await provider_generate(question, history, evidence, reply_style=reply_style)
    assert not any(source.image for source in evidence)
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
    assert index_book(path, 'weinstein', pdf, 'Synthetic smoke copy') == (2, 2)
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
