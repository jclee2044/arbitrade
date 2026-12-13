"""Read compact precomputed outcomes. History downloads only run in the worker."""
import asyncio
from contextlib import closing, contextmanager
from datetime import UTC, date, datetime
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response

from backend.backtest_results import compact
from backend.backtest_window import window_start
from backend.candles import utc_label
from backend.provider_history import MARKET_ZONE

router = APIRouter(prefix='/api/backtests')


async def update_loop(database, config):
    while True:
        process = await asyncio.create_subprocess_exec(sys.executable, '-m', 'backend.backtest_refresh',
            str(database.resolve()), str(config.resolve()), '--watch', cwd=Path(__file__).resolve().parents[1])
        try:
            await process.wait()
        finally:
            if process.returncode is None:
                process.terminate()
                await process.wait()
        await asyncio.sleep(60)


@contextmanager
def snapshot(request, cutoff):
    now = datetime.now(UTC)
    floor = window_start(now.astimezone(MARKET_ZONE).date()).isoformat()
    if cutoff is not None:
        if cutoff.tzinfo is None or cutoff > now or cutoff.astimezone(MARKET_ZONE).date().isoformat() < floor:
            raise HTTPException(422,'Choose a cutoff inside the current 30-month window.')
    path = request.app.state.feed.database.with_suffix('.backtest.sqlite3')
    if not path.exists():
        raise HTTPException(503,'Preparing Backtest history. Try again shortly.')
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
        db.row_factory = sqlite3.Row
        meta = db.execute('SELECT * FROM metadata').fetchone()
        if meta['floor'] != floor:
            raise HTTPException(503,'Updating the rolling Backtest window. Try again shortly.')
        end = db.execute('SELECT max(day) FROM session WHERE close_at<=?',(utc_label((cutoff or now).astimezone(UTC).replace(microsecond=0)),)).fetchone()[0]
        yield db, meta, end or ''


def reply(request, payload):
    body = compact(payload).encode()
    tag = '"'+sha256(body).hexdigest()+'"'
    headers = {'ETag':tag, 'Cache-Control':'private, no-cache'}
    if request.headers.get('If-None-Match') == tag:
        return Response(status_code=304,headers=headers)
    return Response(body,media_type='application/json',headers=headers)


@router.get('/outcomes')
def outcomes(request: Request, symbol: str | None = None, cutoff: datetime | None = None,
             strategy: Literal['weekly','daily'] = 'weekly'):
    with snapshot(request,cutoff) as (db,meta,end):
        roster = [dict(row) for row in db.execute('SELECT ticker,name,sector,kind FROM symbol ORDER BY ticker')]
        if symbol and not any(s['ticker']==symbol for s in roster):
            raise HTTPException(404,'Ticker is outside the current Backtest roster.')
        where = 's.ticker=?' if symbol else "s.kind='stock'"
        params = (symbol,end) if symbol else (end,)
        response = dict(floor=meta['floor'],through=end,revision=meta['built'],tickers=roster)
        if strategy=='daily':
            data = db.execute(f"""SELECT s.ticker,b.day,d.start,d.results FROM symbol s LEFT JOIN bar b ON
                b.ticker=s.ticker AND b.day=(SELECT max(day) FROM bar WHERE ticker=s.ticker AND day<=:end)
                LEFT JOIN daily d ON d.ticker=b.ticker AND d.day=b.day
                WHERE {('s.ticker=:symbol' if symbol else "s.kind='stock'")} ORDER BY s.ticker""",
                dict(end=end,symbol=symbol))
            response['accounts'] = [dict(ticker=r[0],day=r[1],start=r[2],runs=json.loads(r[3]) if r[3] else None) for r in data]
        else:
            sql = f' FROM symbol s JOIN event e ON e.ticker=s.ticker WHERE {where} AND e.end<=?'
            counts = [[0,0,0] for _ in range(4)]
            for level,n,gained,beat in db.execute('SELECT level,count(*),sum(gain>0),sum(gain>spy)'+sql+' GROUP BY level',params):
                for v in range(level+1):
                    for j,x in enumerate((n,gained,beat)):
                        counts[v][j]+=x
            coverage=db.execute('SELECT count(DISTINCT e.ticker),min(e.end),max(e.end)'+sql,params).fetchone()
            signals = []
            for row in db.execute('SELECT s.ticker,e.signal,e.end,e.gain,e.spy,e.replay'+sql+
                                  ' AND level=3 ORDER BY e.signal DESC,s.ticker',params):
                signal = dict(row)
                detail = json.loads(signal.pop('replay'))
                signal['path'] = [detail['entry'], *(bar[4] for bar in detail['candles'][-4:])]
                signals.append(signal)
            response.update(counts=counts,tested=coverage[0],first_outcome=coverage[1],
                            last_outcome=coverage[2],signals=signals)
        return reply(request,response)


@router.get('/signal/{symbol}/{day}')
def signal(request: Request, symbol: str, day: date, revision: str, cutoff: datetime | None = None):
    with snapshot(request,cutoff) as (db,meta,end):
        if meta['built']!=revision:
            raise HTTPException(409,'Backtest results were refreshed. Reopen the signal.')
        r=db.execute('''SELECT e.*,s.sector FROM event e JOIN symbol s USING(ticker)
                       WHERE ticker=? AND signal=? AND end<=? AND level=3''',(symbol,str(day),end)).fetchone()
        if r is None:
            raise HTTPException(404,'No completed signal at this cutoff.')
        return reply(request,dict(ticker=symbol,sector=r['sector'],signal=r['signal'],end=r['end'],
                                  gain=r['gain'],spy=r['spy'],**json.loads(r['replay'])))
