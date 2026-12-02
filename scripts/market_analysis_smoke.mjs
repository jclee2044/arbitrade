import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from '../frontend/node_modules/playwright-core/index.mjs'
const base = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const browser = await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
const errors = []
page.on('pageerror', e=>errors.push(e.message))
const button = name => page.getByRole('button',{name,exact:true})
try {
  await page.goto(base)
  await page.getByRole('navigation',{name:'Mobile workspace'}).getByRole('button',{name:'Watchlist'}).tap()
  const link = button('Market analysis')
  await link.getByText('New report').waitFor()
  assert.equal(await link.evaluate(el=>getComputedStyle(el).borderTopWidth),'2px')
  const headerGreen = await page.locator('.masthead').evaluate(el => getComputedStyle(el).backgroundColor)
  assert.equal(await link.evaluate(el => getComputedStyle(el).backgroundColor), headerGreen)
  for (const part of [link, link.locator('small'), link.locator('span')]) {
    assert.equal(await part.evaluate(el => getComputedStyle(el).color), 'rgb(250, 248, 242)')
  }
  await link.tap()
  const report = page.getByRole('region',{name:'Market analysis'})
  await report.getByText('Dec 2, 2026, 1:00 PM EST',{exact:true}).waitFor()
  await report.getByText('Weekly signals through 2026-11-27.',{exact:false}).waitFor()
  assert.equal(await page.locator('.watch-group:visible').count(),0)
  await button('Edit tickers').tap()
  await page.getByLabel('Tickers to include').fill('IBM, TGT/XLP')
  await button('Save tickers').tap()
  await report.getByText('Ticker list saved.',{exact:true}).waitFor()
  await report.locator('.analysis-stock summary strong').filter({hasText:/^IBM$/}).waitFor()
  await report.locator('.analysis-stock summary').filter({hasText:'TGT'}).tap()
  await report.getByText('XLP',{exact:true}).waitFor()
  const state = await page.request.get(base+'/api/market-analysis').then(r=>r.json())
  assert.deepEqual(state.tickers,['IBM','TGT/XLP'])
  assert.equal(state.report.entries.length,2)
  assert(state.report.entries.every(row=>row.quote.price===145 && row.week==='2026-11-27'))
  assert((await report.innerText()).includes('$145.00'))
  assert.equal(state.report.slot,'2026-12-02T13:00:00-05:00')
  assert.equal((await page.request.put(base+'/api/market-analysis/tickers',{data:{tickers:['TGT/XYZ']}})).status(),422)
  await report.screenshot({path:resolve(process.argv[2],'report.png')})
  await button('‹ Watchlist').tap()
  assert.equal(await link.getByText('New report').count(),0)
  await page.reload()
  await page.getByRole('navigation',{name:'Mobile workspace'}).getByRole('button',{name:'Watchlist'}).tap()
  await link.tap()
  await page.getByText('IBM, TGT/XLP',{exact:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({saved:state.tickers,cutoff:state.report.slot,week:state.report.week,
    checked:['new report badge','mobile watchlist and back','saved list and sector override','weekly and intraday cutoff','reload persistence']}))
} finally { await browser.close() }
