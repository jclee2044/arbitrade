import assert from 'node:assert/strict'
import {chromium} from '../frontend/node_modules/playwright-core/index.mjs'

function weeklyFixture(symbol, missing) {
  const candles = Array.from({length: 16}, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 6, 10 + 7 * index, 20)).toISOString(),
    open: 96, low: 95, high: index === 15 ? 103 : 99, close: index === 15 ? 102 : 98,
    volume: index === 15 ? (missing ? null : 260000) : 100000,
  }))
  return {type:'snapshot', symbol, interval:'1w', candles, coverage:candles.map(bar => ({
    timestamp:bar.timestamp, complete:true, ended:true, provenance:'fixture', volume_known:bar.volume !== null,
  })), indicators:[], presets:[], source:'Weekly fixture', feed:{status:'disabled'}, has_older:false}
}
const browser = await chromium.launch({executablePath:'/usr/bin/chromium'})
try {
  for (const [index, expected] of ['valid','timeout','valid','valid'].entries()) {
    const width = index < 2 ? 1440 : 390
    const page = await browser.newPage({viewport:{width,height:950},reducedMotion:'reduce'})
    const weekly = index !== 3
    await page.routeWebSocket('**/api/watchlist/stream?*', route =>
      route.send(JSON.stringify({type:'snapshot', epoch:'weekly-fixture', version:0, status:'ready', quotes:{}})))
    await page.routeWebSocket('**/api/live?*', route => {
      const params = new URL(route.url()).searchParams
      const message = weeklyFixture(params.get('symbol'), index === 2)
      if (index === 0) {
        for (const candle of message.candles.slice(-5, -1)) candle.volume = 200000
      }
      message.interval = params.get('timeframe')
      if (message.interval !== '1w') {
        message.candles = message.candles.slice(-1)
        message.coverage = message.coverage.slice(-1)
      }
      route.send(JSON.stringify(message))
    })
    await page.goto('http://127.0.0.1:'+process.env.ARBITRADE_FRONTEND_PORT, {waitUntil:'domcontentloaded'})
    if (weekly) {
      await page.locator('[data-frame="1w"]:visible').first().click()
      await page.locator('[data-frame="1w"][aria-pressed="true"]:visible').first().waitFor()
    }
    await page.locator(width === 390 ? '.mobile-nav button[value="ai"]' : '#tab-ai').click()
    const panel = page.getByRole('region',{name:'Desk Assistant'})
    await panel.getByRole('combobox',{name:'Choose agent'}).selectOption('desk')
    const wave = index === 0
    const question = wave ? '/assess-chart Is the weekly bullish count valid if wave one runs from the August 7 low to the September 4 high and wave two is the later pullback?' : '/assess-chart'
    await panel.getByRole('textbox').fill(question)
    const response = page.waitForResponse(r=>r.url().endsWith('/api/desk-agent') && r.request().method()==='POST')
    await panel.getByRole('button',{name:'Send', exact:true}).click()
    const http=await response
    const data=await http.json()
    assert.equal(data.status, 'ok')
    const capture = http.request().postDataJSON().capture
    assert(capture.image.startsWith('data:image/png;base64,'))
    if (weekly) {
      assert.equal(capture.interval, '1w')
      const {latest, previous} = capture.weekly_readings
      assert.equal(latest.timestamp, capture.candle_timestamp)
      assert.equal(latest.close, 102)
      assert.equal(latest.prior_high, 99)
      assert.equal(latest.volume_multiple, index === 2 ? null : index === 0 ? 1.3 : 2.6)
      assert.equal(latest.volume_buildup_four, index === 0 ? 2 : 1)
      assert.equal(previous.volume_buildup_four, index === 0 ? 1.75 : 1)
      if (index === 0) {
        assert(latest.volume_buildup < 2)
        assert.equal(latest.volume_increased, true)
      }
      assert.equal(latest.volume, index === 2 ? null : 260000)
      assert.equal(previous.close, 98)
      assert.equal(capture.weekly_readings.bars.at(-1).timestamp, capture.candle_timestamp)
      if (wave) {
        const check = data.tool_results.find(t => t.name === 'compare_weekly_levels').result
        assert.equal(check.source, 'visible weekly capture')
        assert.equal(check.verdict, 'invalid')
        assert.equal(check.origin, 95)
        assert.equal(check.extreme, 95)
        assert.match(data.answer, /proposed count is invalid/i)
      }
    } else assert.equal(capture.weekly_readings, undefined)
    const assessment=data.tool_results.find(t=>t.name==='assess_visible_chart').result
    assert.equal(assessment.status,expected)
    const answer=panel.locator('.desk-chat-answer').last()
    await answer.waitFor()
    const visibleAnswer = (await answer.innerText()).trim()
    if (wave) {
      assert.match(visibleAnswer, /The proposed count is invalid/)
      assert.match(visibleAnswer, /equal to the origin/)
      assert.match(visibleAnswer, /Aug 7/)
      assert.match(visibleAnswer, /Sep 4/)
      assert.match(visibleAnswer, /Long \(72% choice probability\)/)
    } else assert.equal(visibleAnswer, data.answer)
    if(expected==='valid')assert.match(data.answer,/long.*72%/i)
    else assert.match(data.answer,/timed out/)
    console.log(width,expected,'confirmed on screen')
    await page.close()
  }
} finally {await browser.close()}
