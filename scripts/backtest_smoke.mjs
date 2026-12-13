import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const base=process.env.ARBITRADE_SMOKE_ORIGIN || 'http://127.0.0.1:'+process.env.ARBITRADE_FRONTEND_PORT
const hosted=Boolean(process.env.ARBITRADE_SMOKE_ORIGIN)
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true})
const samples=[]
try {
  for (const width of [390,320,1280]) {
    const page=await browser.newPage({viewport:{width,height:840},hasTouch:width<700})
    const errors=[],requests=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',r=>{if(r.url().includes('/api/backtests/'))requests.push(r.url())})
    await page.goto(base)
    const nav=page.getByRole('button',{name:'Backtest',exact:true})
    const root=page.locator('.bt-page')
    const http=page.waitForResponse(r=>r.url().includes('/api/backtests/outcomes?'))
    await nav.click()
    const start=performance.now()
    await root.locator('.bt-score').waitFor()
    const elapsed=performance.now()-start
    const response=await http, body=await response.body(), overview=JSON.parse(body)
    assert.equal(requests.some(p=>p.includes('/signal/')),false)
    assert.equal(await root.locator('.bt-signal').count(),overview.signals.length)
    assert.equal(await root.locator('textarea,[id^=backtest-decision]').count(),0)
    const row=overview.signals[0]
    if (!hosted) {
      const file=process.env.ARBITRADE_DATABASE.replace(/\.sqlite3$/,'.backtest.sqlite3')
      const db=new DatabaseSync(file,{readOnly:true})
      try{
        const actual=db.prepare('SELECT ticker,signal,gain,spy FROM event WHERE level=3').all()
        assert.equal(actual.length,1)
        assert.equal(actual[0].ticker,'IBM');assert.equal(actual[0].gain,row.gain)
        assert.equal(actual[0].spy,row.spy)
      }finally{db.close()}
    }
    await root.getByRole('button',{name:'Compare filters'}).click()
    assert((await root.locator('.bt-rule').last().innerText()).includes(overview.counts[3][2]+' of '+overview.counts[3][0]))
    await root.getByRole('button',{name:'Gained',exact:true}).click()
    assert((await root.locator('.bt-rule').last().innerText()).includes(overview.counts[3][1]+' of '+overview.counts[3][0]))
    await root.getByRole('button',{name:'Outcomes',exact:true}).click()
    let replayMs=null
    if(row) {
      const tick=performance.now()
      await root.locator('.bt-signal').first().click()
      await root.getByRole('button',{name:'Reveal next 4 weeks'}).waitFor()
      replayMs=performance.now()-tick
      assert.equal(await root.locator('.bt-candles g').count(),13)
      await root.getByRole('button',{name:'Reveal next 4 weeks'}).click()
      assert.equal(await root.locator('.bt-candles g').count(),17)
      await root.getByRole('heading',{name:'Four weeks later'}).waitFor()
      await root.getByRole('button',{name:'‹ Signal returns'}).click()
    }
    await root.getByLabel('Ticker',{exact:true}).selectOption('SPY')
    await root.getByRole('heading',{name:'Weekly benchmark'}).waitFor()
    assert.equal(await root.getByRole('button',{name:'Compare filters'}).count(),0)
    await root.getByLabel('Ticker',{exact:true}).selectOption('AAPL')
    await root.locator('.bt-score').waitFor()
    const [dailyResponse] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/backtests/outcomes?') && r.url().includes('strategy=daily')),
      root.getByLabel('Strategy',{exact:true}).selectOption('daily'),
    ])
    await root.getByText('Simulated account',{exact:false}).waitFor()
    const [account] = (await dailyResponse.json()).accounts
    for (const [i, label] of ['20/50 baseline', 'Close above SMA 200', 'Close above EMA 200'].entries()) {
      const filter = root.getByRole('button',{name:new RegExp(label)})
      await filter.click()
      assert.equal(await filter.getAttribute('aria-pressed'),'true')
      const equity = account.runs[i][0].toLocaleString('en-US',{style:'currency',currency:'USD'})
      assert((await root.locator('.bt-score').innerText()).includes(equity+' ending equity'))
    }
    if(!hosted){
      await root.getByLabel('Ticker',{exact:true}).selectOption('IPO')
      await root.getByRole('heading',{name:'Insufficient daily history'}).waitFor()
      await root.getByLabel('Strategy',{exact:true}).selectOption('weekly')
      await root.getByRole('heading',{name:'Insufficient history'}).waitFor()
    }
    assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(errors,[])
    samples.push({width,overviewBytes:body.length,readyMs:Math.round(elapsed),replayMs:Math.round(replayMs??0),signals:overview.signals.length})
    if(process.argv[2]&&width===390){
      await root.getByLabel('Ticker',{exact:true}).selectOption('')
      await root.getByLabel('Strategy',{exact:true}).selectOption('weekly')
      await root.locator('.bt-score').waitFor()
      await page.screenshot({path:join(process.argv[2],'backtest-mobile.png')})
    }
    await page.close()
  }
  console.log(JSON.stringify({samples}))
}finally{await browser.close()}
