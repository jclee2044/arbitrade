import { openCrossovers } from './chart-browser.mjs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { createInterface } from 'node:readline'
const output=process.argv[2],base='http://127.0.0.1:15173'
const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]()
async function host(action){console.log(JSON.stringify({action}));const {value,done}=await lines.next();if(done)throw Error('Runner closed');return JSON.parse(value)}
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,chromiumSandbox:true})
const page=await browser.newPage({viewport:{width:1380,height:900}}),errors=[],checks=[]
page.on('pageerror',e=>errors.push(e.message))
const button=name=>page.getByRole('button',{name,exact:true})
async function api(path,body){const url=(path.startsWith('/fixture/')?'http://127.0.0.1:18000':base)+path;const r=body===undefined?await page.request.get(url):await page.request.post(url,{data:body});assert(r.ok(),await r.text());return r.json()}
async function until(fn){for(let i=0;i<250;i++){if(await fn())return;await new Promise(done=>setTimeout(done,100))}throw Error('Timed out')}
async function advance(now,price){await api('/fixture/advance',{now,...(price===undefined?{}:{price})})}
async function state(){return api('/api/paper/automation')}

async function configureMinuteChart() {
  const minute = page.locator('[data-frame="1m"]')
  await minute.click()
  await openCrossovers(page)
  await page.getByText('Crossover windows', {exact:true}).click()
  await page.locator('#sma-short').fill('2')
  await page.locator('#sma-long').fill('3')
  await button('Apply SMA windows').click()
  await until(async () => (await minute.getAttribute('aria-pressed')) === 'true' &&
    await page.locator('.market-column').evaluate(el => {
      const market = el.__vueParentComponent.props.market
      return market.chartVerified && market.completed.length > 0 &&
        market.timeframe === '1m' && market.appliedShort === 2 && market.appliedLong === 3
    }))
}

async function verifyAutomatedMarker(snapshot, attempt) {
  const order = snapshot.orders.find(row => row.id === attempt.order_id)
  const fill = snapshot.fills.find(row => row.id === attempt.fill_id)
  assert.equal(order.origin, 'automated')
  assert.equal(order.status, 'filled')
  assert.equal(fill.order_id, order.id)
  assert.equal(fill.quantity, 4)
  const account = snapshot.account.id
  const minute = Math.floor(Date.parse(fill.executed_at)/60000)*60
  assert(account.startsWith('test-'))
  // The normal Automation view selects the run's ledger for fill overlays.
  await page.waitForFunction(time => {
    const rows = document.querySelectorAll('tr[data-execution-time]')
    return rows.length === 1 && Number(rows[0].dataset.executionTime) === time &&
      rows[0].cells[1].textContent === '1' && rows[0].cells[2].textContent === '0'
  }, minute)
  const chart = page.locator('.chart')
  await chart.scrollIntoViewIfNeeded()
  const point = await page.locator('.market-column').evaluate(async (el, time) => {
    const m = el.__vueParentComponent.props.market
    const { prices, scale } = m.drawingAxes()
    const i = m.candles.findIndex(bar => bar.time === time)
    scale.setVisibleLogicalRange({ from: i - 14, to: i + 8 })
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    return { x: scale.timeToCoordinate(time), low: prices.priceToCoordinate(m.candles[i].low) }
  }, minute)
  const png = await chart.screenshot({ path: resolve(output, 'approved-execution-marker.png'), scale: 'css' })
  const ink = await page.evaluate(async ({ image, point }) => {
    const bytes = Uint8Array.from(atob(image), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    // A gray tip near the wick, two outward arms, then the outer shaft.
    function hasGray(dx, dist) {
      const data = ctx.getImageData(Math.round(point.x+dx)-1, Math.round(point.low+dist)-1, 3, 3).data
      for (let i=0; i<data.length; i+=4) {
        if (data[i]>=110 && data[i]<=150 && Math.abs(data[i]-data[i+1])<=4 && Math.abs(data[i]-data[i+2])<=6) return true
      }
      return false
    }
    const colors = [hasGray(0,6), hasGray(-5,10), hasGray(5,10), hasGray(0,16)]
    bitmap.close()
    return colors
  }, { image: png.toString('base64'), point })
  assert.deepEqual(ink,[true,true,true,true], 'Missing gray buy arrow at approved fill candle')
  return { account, order_id: order.id, fill_id: fill.id, minute, buy: 1, sell: 0, origin: order.origin }
}

const automation = page.locator('.automation-panel')
const outcome = page.locator('#paper-outcome:visible')
const chat = automation.getByRole('region', { name: 'Desk Assistant', exact: true })

async function ask(question, decision, expectedAnswer, httpStatus = 200) {
  const voice = chat.getByRole('button', { name: 'Voice', exact: true })
  const send = chat.getByRole('button', { name: 'Send', exact: true })
  const voiceBox = await voice.boundingBox()
  assert.equal(await send.count(), 0)
  await chat.getByRole('textbox').fill(question)
  assert.equal(await voice.count(), 0)
  const sendBox = await send.boundingBox()
  assert.equal(sendBox.x, voiceBox.x)
  const composerBox = await chat.locator('form.chat-composer').boundingBox()
  assert(composerBox.x + composerBox.width - sendBox.x - sendBox.width <= 6)
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api/desk-agent')
  await send.click()
  const response = await pending
  assert.equal(response.status(), httpStatus)
  const request = response.request().postDataJSON()
  assert.equal(request.decision_id, decision)
  assert(request.conversation_id)
  assert.deepEqual(Object.keys(request).sort(), ['conversation_id', 'decision_id', 'question'])
  const result = await response.json()
  assert.deepEqual(result.tool_results, [])
  if (httpStatus === 200) {
    assert.match(result.answer, expectedAnswer)
    await chat.locator('.desk-chat-turn').last().getByText(result.answer, { exact: true }).waitFor()
  } else {
    assert.equal(result.answer, null)
    assert.equal(result.error_code, 'agent_run_failed')
    assert(!JSON.stringify(result).includes('Private fixture failure detail'))
    await chat.getByRole('alert').last().waitFor()
  }
  assert.equal(await voice.count(), 1)
  assert.equal(await send.count(), 0)
  return request.conversation_id
}

async function selected(attempt, status) {
  await until(async () =>
    await outcome.getAttribute('data-attempt-id') === attempt.id &&
    await outcome.getByText(status, { exact: true }).isVisible()
  )
}

async function completedAttempt(minute, status) {
  let snapshot, attempt
  try {
    await until(async () => {
      snapshot = await state()
      attempt = snapshot.attempts.find(row => row.candle_timestamp === `2026-11-10T15:${minute}:00+00:00`)
      return attempt?.status === status
    })
  } catch (error) {
    throw Error(`15:${minute} expected ${status}, got ${attempt?.status ?? 'no attempt'} (${attempt?.decision?.error_code ?? snapshot?.run?.interval})`, { cause: error })
  }
  return { attempt, ledger: snapshot.state }
}

function assertLedger(ledger, cash, shares, trades) {
  assert.equal(ledger.account.cash, cash)
  assert.equal(ledger.positions.find(p => p.symbol === 'AAPL')?.shares ?? 0, shares)
  assert.equal(ledger.orders.length, trades)
  assert.equal(ledger.fills.length, trades)
}

async function checkAbstention(attempt, action, signal, cash, shares) {
  assert.equal(attempt.signal, signal)
  assert.equal(attempt.decision.proposal, action.toLowerCase())
  assert.equal(attempt.decision.image_analysis.comparison, 'insufficient')
  assert.equal(attempt.decision.review.final_check.passed, true)
  assert.equal(attempt.decision.review.final_check.trade_supported, false)
  assert.equal(attempt.order_id, null)
  assert.equal(attempt.fill_id, null)
  await selected(attempt, 'No order')
  const table = outcome.getByRole('table')
  assert.equal(await table.locator('[headers="outcome-AI"]').textContent(), action)
  assert.match(await table.locator('[headers="outcome-Cash"]').textContent(), new RegExp(cash))
  assert.equal(await table.locator('[headers="outcome-Shares"]').textContent(), String(shares))
  const details = outcome.getByRole('button', { name: 'Paper outcome details' })
  await details.click()
  assert.match(await outcome.innerText(), /too little evidence to support a trade/)
  await outcome.screenshot({ path: resolve(output, action.toLowerCase() + '-uncertain.png') })
  await details.click()
  if (await automation.locator('.automation-history').getAttribute('open') === null) {
    await automation.getByText('Decision history', { exact: true }).click()
  }
  await automation.getByRole('button', { name: 'Follow latest decision' }).click()
}

async function checkChatFrame(layout) {
  const colors = await chat.evaluate(el => [
    getComputedStyle(el).backgroundColor, getComputedStyle(el).borderTopStyle,
    getComputedStyle(el.querySelector('.desk-chat-answer')).color,
    getComputedStyle(el.querySelector('.chat-composer')).backgroundColor,
  ])
  assert.deepEqual(colors, ['rgb(250, 248, 242)', 'solid', 'rgb(32, 35, 31)', 'rgb(255, 255, 255)'])
  await chat.screenshot({path: resolve(output, layout + '-chat-frame.png')})
}

async function mobileCapture(attempt, conversation) {
  await page.setViewportSize({ width: 390, height: 844 })
  const sheet = page.locator('#paper-workspace')
  await sheet.getByRole('button', { name: 'Automation', exact: true }).waitFor()
  await sheet.getByRole('button', { name: 'Close paper trading' }).click()
  await button('Trade').click()
  await sheet.getByRole('button', { name: 'Automation', exact: true }).click()
  await chat.getByRole('textbox').waitFor()
  await selected(attempt, 'Filled')
  assert.equal(await ask('Is that still the same fill?', attempt.decision_id, /4 shares at \$20.*\$920/), conversation)
  await checkChatFrame('phone')
  const latestAnswer = chat.locator('.desk-chat-answer').last()
  await latestAnswer.scrollIntoViewIfNeeded()
  assert(await latestAnswer.evaluate(answer => {
    const bounds = answer.getBoundingClientRect()
    const log = answer.closest('[role=log]').getBoundingClientRect()
    return bounds.top >= Math.max(0, log.top) - 1 && bounds.bottom <= Math.min(innerHeight, log.bottom) + 1
  }), 'The full phone reply must fit inside the visible transcript')
  assert.equal(await sheet.locator('.outcome-table tr').count(), 3)
  assert(await sheet.locator('.outcome-table td').evaluateAll(cells => cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1)))
  assert((await chat.locator('.desk-chat-log').boundingBox()).height > 155)
  const box = await chat.getByRole('button', { name: 'Voice', exact: true }).boundingBox()
  assert(box && box.x >= 0 && box.x + box.width <= 390, 'Voice control clipped at phone width')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: resolve(output, 'automation-mobile.png') })
  await sheet.evaluate(el => { el.scrollTop = 0 })
  await page.screenshot({ path: resolve(output, 'mobile-outcome-table.png') })
  await page.setViewportSize({ width: 320, height: 750 })
  assert(await sheet.locator('.outcome-table').evaluate(el => el.getBoundingClientRect().right <= el.closest('aside').getBoundingClientRect().right))
  assert(await sheet.locator('.outcome-strip').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1380, height: 900 })
}

try{
 await page.goto(base,{waitUntil:'networkidle'})
 await configureMinuteChart()
 await button('Collapse sidebar').click()
 await page.getByRole('button', { name: 'Trade', exact: true }).click()
 await page.getByRole('button', { name: 'Automation', exact: true }).click()
 const startButton = automation.getByRole('button', {name:'Start paper automation', exact:true})
 let releaseStart
 const startGate = new Promise(resolve => { releaseStart = resolve })
 await page.route('**/api/paper/automation/start', async route => {
   await startGate
   await route.continue()
 }, { times: 1 })
 await startButton.click()
 await until(async() => (await page.locator('#automation-status').textContent()) === 'Starting…' && await startButton.isDisabled())
 releaseStart()
 await until(async()=>(await page.locator('#automation-status').textContent()).includes('Running'))
 const initial=await state();assert(initial.run.account_id.startsWith('test-'));assert.equal(initial.state.account.cash,'1000');assert.equal(initial.state.fills.length,0)
 const opening = await completedAttempt('06', 'no_order')
 assert.equal(opening.attempt.initial, 1)
 assert.equal(opening.attempt.reason, 'startup_review_only')
 assert.equal(opening.attempt.decision.proposal, 'wait')
 assertLedger(opening.ledger, '1000', 0, 0)
 await selected(opening.attempt, 'No order')
 await outcome.getByText('Wait', { exact: true }).waitFor()
 checks.push('Play shows Starting during the pending request, then reviews the already closed chart without advancing the fixture clock. Reviewed Wait leaves cash, shares, orders and fills unchanged.')
 await advance('2026-11-10T15:07:10Z',13);await advance('2026-11-10T15:08:10Z',19);await advance('2026-11-10T15:09:00Z')
 // 15:07 also completes after Start: it has no crossover and remains a recorded skip.
 // The first analyzed candle can be that no-signal candle; fixture/model selects buy and Python vetoes it.
 await until(async()=>(await state()).attempts.some(a=>a.candle_timestamp==='2026-11-10T15:08:00+00:00'&&a.status==='pending'))
 let s=await state();const a=s.attempts.find(a=>a.status==='pending');assert.equal(a.signal,'up')
 assert.equal(a.decision.review.reviewer.verdict,'support_buy')
 assert.equal(a.decision.review.final_check.trade_supported,true)
 await selected(a, 'Pending')
 await page.emulateMedia({ reducedMotion: 'no-preference' })
 await chat.evaluate(el => {
   el.dataset.arrivals = ''
   el.addEventListener('animationstart', event => {
     if(event.animationName === 'chat-arrival') el.dataset.arrivals += event.target.dataset.speaker + ' '
   })
 })
 const conversation = await ask('Has it filled yet?', a.decision_id, /pending.*No fill/i)
 await until(async () => (await chat.getAttribute('data-arrivals')) === 'You Assistant ')
 await page.emulateMedia({ reducedMotion: 'reduce' })
 await outcome.getByRole('button', {name:'Paper outcome details'}).click()
 await outcome.getByText(new RegExp(a.decision_id)).waitFor()
 await until(async () => outcome.locator('#automation-preview').evaluate(img => img.complete && img.naturalWidth > 100))
 await outcome.getByRole('button', {name:'Paper outcome details'}).click()
 await api('/api/paper/automation/attempts/'+a.id+'/apply',{});await advance('2026-11-10T15:09:10Z',20)
 await until(async()=>(await state()).attempts.find(x=>x.id===a.id)?.status==='filled')
 await until(async()=>(await page.locator('#automation-balances').textContent()).includes('920'))
 s=await state();assert.equal(s.state.account.cash,'920');assert.equal(s.state.positions[0].shares,4);assert.equal(s.state.fills.length,1)
 await api('/api/paper/automation/attempts/'+a.id+'/apply',{});assert.equal((await state()).state.fills.length,1)
 await selected(a, 'Filled')
 await outcome.getByRole('button', {name:'Paper outcome details'}).click()
 assert.match(await outcome.innerText(), /4 shares.*20/)
 await outcome.getByRole('button', {name:'Paper outcome details'}).click()
 assert.match(await outcome.innerText(), /920/)
 assert.match(await outcome.innerText(), /\$0\.00/)
 assert.equal(await ask('Why did this fill?', a.decision_id, /4 shares at \$20.*\$920/), conversation)
 assert.equal(await chat.getAttribute('data-arrivals'), 'You Assistant ', 'Reduced motion should skip new bubble animations')
 const marker = await verifyAutomatedMarker(s.state, s.attempts.find(row => row.id === a.id))
 await checkChatFrame('desktop')
 await page.screenshot({path:resolve(output,'approved-fill.png')})
 checks.push('Start uses $1000 disposable test account; up crossover gets fresh chart/analyst/review, duplicate approved application yields exactly one 4x20 fill, cash920/shares4 and linked P&L')
 await advance('2026-11-10T15:09:50Z',1);await advance('2026-11-10T15:10:00Z')
 await until(async()=>(await state()).attempts.some(x=>x.candle_timestamp==='2026-11-10T15:09:00+00:00'&&x.status==='skipped'))
 s=await state();const veto=s.attempts.find(x=>x.candle_timestamp==='2026-11-10T15:09:00+00:00')
 assert.equal(veto.decision.review.reviewer.verdict,'reject_unsupported_signal');assert.equal(s.state.account.cash,'920');assert.equal(s.state.fills.length,1)
 await selected(a, 'Filled')
 await mobileCapture(a, conversation)
 await automation.getByText('Decision history', {exact:true}).click()
 await automation.locator(`#automation-history [data-attempt-id="${veto.id}"] button`).click()
 await selected(veto, 'Skipped')
 await ask('Why was this skipped?', veto.decision_id, /No fill.*reject_unsupported_signal/)
 assert(!(await chat.innerText()).includes('Is that still the same fill?'))
 await page.screenshot({path:resolve(output,'reviewer-veto.png')})
 await ask('Exercise the provider failure.', veto.decision_id, null, 502)
 const missing = await page.request.post(base + '/api/desk-agent', { data: {
   question:'Why?', decision_id:'00000000-0000-4000-8000-000000000001',
 }})
 assert.equal(missing.status(),404)
 assert.equal((await missing.json()).error_code,'paper_decision_not_found')
 await chat.getByRole('button', {name:'Voice', exact:true}).click()
 await until(async()=>await page.locator('#voice-selected').isVisible() &&
   await page.locator('#voice-selected').getAttribute('data-decision-id') === veto.decision_id)
 await automation.getByRole('button', {name:'Stop paper automation', exact:true}).click()
 await until(async()=>(await state()).run.enabled===0)
 checks.push('Controlled SDK chat used the selected record across pending, fill, follow-up after another candle, and reviewer veto. Voice selected the same decision. Missing record and provider failure remained read-only.')
 checks.push('The normal Automation view rendered one gray entry arrow on the execution candle. The desktop and 390px Trade sheet were exercised and captured.')
 await host('audit')
 await host('restart');await page.reload({waitUntil:'networkidle'})
 await configureMinuteChart()
 await page.getByRole('button', { name: 'Trade', exact: true }).click()
 await page.getByRole('button', { name: 'Automation', exact: true }).click()
 await until(async()=>(await page.locator('#automation-status').textContent()).includes('Stopped'))
 const restored=await state();assert.equal(restored.state.account.cash,'920');assert.equal(restored.state.fills.length,1)
 const start=await api('/api/paper/automation/start',{account_id:'live',symbol:'AAPL',interval:'1m',short_window:2,long_window:3})
 const duplicate=await api('/api/paper/automation/claim',{run_id:start.run.id,candle_timestamp:a.candle_timestamp})
 assert.equal(duplicate.claimed,false);assert.equal(duplicate.attempt.id,a.id)
 await api('/api/paper/automation/'+start.run.id+'/stop',{})
 checks.push('Actual backend restart keeps decision/fill/P&L/cash; automation stopped, same candle deduplicates under a new Start')

 await advance('2026-11-10T15:10:00Z')
 await automation.getByRole('button', {name:'Start paper automation', exact:true}).click()
 await until(async() => (await state()).run.enabled === 1)
 const restartedRun=(await state()).run
 assert.deepEqual([restartedRun.interval,restartedRun.short_window,restartedRun.long_window],['1m',2,3])
 for (const [minute, price] of [[10,13],[11,19],[12,1],[13,13],[14,19],[15,1]]) {
   await advance(`2026-11-10T15:${minute}:10Z`, price)
   await advance(`2026-11-10T15:${minute+1}:00Z`)
   const { attempt, ledger } = await completedAttempt(minute, {
     11:'skipped', 13:'skipped', 14:'skipped', 15:'pending',
   }[minute] ?? 'no_order')
   if (minute === 11 || minute === 14) {
     assert.equal(attempt.decision.status, minute === 11 ? 'malformed_answer' : 'provider_error')
     assert.equal(attempt.decision.proposal, null)
     assert.equal(attempt.signal, 'up')
     assertLedger(ledger, '920', 4, 1)
     await selected(attempt, 'Skipped')
     await outcome.getByText('Unavailable', {exact:true}).waitFor()
   }
   if (minute === 12) {
     assertLedger(ledger, '920', 4, 1)
     await checkAbstention(attempt, 'Hold', 'down', '920', 4)
   }
   if (minute === 13) {
     assert.equal(attempt.decision.status, 'timeout')
     assert.equal(attempt.decision.error_code, 'provider_timeout')
     assertLedger(ledger, '920', 4, 1)
     await selected(attempt, 'Skipped')
     await outcome.getByText('Chart analysis timed out. No paper order was sent.', { exact: true }).waitFor()
   }
   if (minute === 15) {
     assert.equal(attempt.signal, 'down')
     assert.equal(attempt.decision.review.reviewer.verdict, 'support_close')
     assert.equal(attempt.decision.review.final_check.trade_supported, true)
   }
 }
 await advance('2026-11-10T15:16:10Z',10)
 const closed = await completedAttempt(15,'filled')
 await selected(closed.attempt, 'Filled')
 assertLedger(closed.ledger, '960', 0, 2)
 await advance('2026-11-10T15:16:40Z',13)
 await advance('2026-11-10T15:17:00Z')
 await completedAttempt(16,'no_order')
 await advance('2026-11-10T15:17:10Z',19)
 await advance('2026-11-10T15:18:00Z')
 const waited = await completedAttempt(17,'no_order')
 assertLedger(waited.ledger, '960', 0, 2)
 await checkAbstention(waited.attempt, 'Wait', 'up', '960', 0)
 await advance('2026-11-10T15:18:10Z',20)
 assertLedger((await state()).state, '960', 0, 2)
 await automation.getByRole('button', {name:'Stop paper automation', exact:true}).click()
 await until(async() => (await state()).run.enabled === 0)
 checks.push('Browser showed HOLD on an uncertain down crossover at $920/4 shares and WAIT on an uncertain up crossover at $960/0 shares, both with a concise reason and no order. Malformed and failed provider outputs showed Skipped. The supported close filled 4 at $10.')
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({action:'done',checks,decision_id:a.decision_id,attempt_id:a.id,veto_id:veto.decision_id,marker}))
}catch(error){await page.screenshot({path:resolve(output,'failure.png'),fullPage:true}).catch(()=>{});console.log(JSON.stringify({action:'failed',reason:error.stack}));process.exitCode=1}
finally{await browser.close();process.stdin.destroy()}
