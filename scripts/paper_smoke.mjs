import { openCrossovers } from './chart-browser.mjs'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline/promises'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
const output = process.argv[2]
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
async function request(action, fields={}) {
  process.stdout.write(JSON.stringify({ action, ...fields })+'\n')
  const reply = await lines.next()
  assert(!reply.done)
  return JSON.parse(reply.value)
}
const browser = await chromium.launch({ executablePath:'/usr/bin/chromium', headless:true, chromiumSandbox:true })
const page = await browser.newPage({ viewport:{ width:1400,height:1100 } })
const errors=[], checks=[]
page.on('pageerror', error=>errors.push(error.message))
const button = name => page.getByRole('button',{ name,exact:true })
const removedButtons = page.locator('.paper-order-entry').getByRole('button', { name: /^(Hold|Wait|Attach to position|Retry.*)$/, includeHidden: true })
const orderError = page.getByRole('dialog')
const fillNotice = page.locator('.paper-fill-notice')
const paperActions = /\/api\/paper\/actions(?:\?|$)/
await page.addInitScript(() => {
  window.paperTones = []
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (...args) {
    if (this.context.state === 'running' && this.buffer) {
      const { duration, numberOfChannels, sampleRate } = this.buffer
      const tail = this.buffer.getChannelData(0).subarray(Math.round(1.05 * sampleRate), Math.round(1.13 * sampleRate))
      const tailPower = tail.reduce((power, value) => power + value * value, 0) / tail.length
      window.paperTones.push({ duration, channels: numberOfChannels, tailPower })
    }
    return start.apply(this, args)
  }
})
async function until(test) {
  for(let index=0;index<150;index++) {
    if(await test()) return
    await new Promise(done=>setTimeout(done,100))
  }
  throw new Error('Timed out waiting for paper UI')
}
async function checkTradeTabs(layout) {
  const panel = page.locator('#paper-workspace')
  await panel.evaluate(async el => {
    await new Promise(requestAnimationFrame)
    await Promise.all([...el.getAnimations(), ...el.closest('.workspace').getAnimations()].map(a => a.finished))
  })
  const before = await panel.boundingBox()
  for (const tab of ['Automation', 'Orders']) {
    await panel.getByRole('button', { name: tab, exact: true }).click()
    const after = await panel.boundingBox()
    for (const key of ['x', 'y', 'width', 'height']) {
      assert(Math.abs(after[key] - before[key]) < 1, layout + ' panel changed ' + key + ' from ' + before[key] + ' to ' + after[key])
    }
  }
  await panel.screenshot({path:resolve(output, layout + '-orders.png')})
  checks.push(layout + ' Orders and Automation kept the same bounds ' + JSON.stringify(before))
}
async function balances(cash,shares) {
  await until(async()=>await page.locator('#paper-cash').textContent()===cash && await page.locator('#paper-shares').textContent()===String(shares))
}
async function pending() {
  await page.locator('#paper-result').filter({hasText:'pending next eligible'}).waitFor()
  assert.match(await page.locator('.paper-history tbody tr').last().textContent(), /pending/)
}
async function sqlCheck(phase,cash,shares,fills) {
  const sql=await request('snapshot',{phase})
  assert.equal(sql.cash,String(cash)); assert.equal(sql.shares,shares); assert.equal(sql.fills.length,fills)
  return sql
}
try {
  await page.goto('http://127.0.0.1:15173',{waitUntil:'networkidle'})
  const header = page.locator('.masthead')
  const wordmark = page.getByRole('img', { name: 'arbitrade', exact: true })
  const watchlist = page.getByRole('tab', { name: 'Watchlist', exact: true })
  const checkWordmarkAlignment = async () => {
    const logo = await wordmark.boundingBox()
    const eye = await watchlist.locator('svg').boundingBox()
    assert(eye && Math.abs(logo.x - eye.x) < 0.1, 'The wordmark and Watchlist icon should share a left edge')
  }
  assert(Math.abs((await header.boundingBox()).height - 54.4) < 0.1)
  assert.equal((await wordmark.boundingBox()).width, 132)
  await checkWordmarkAlignment()
  await header.screenshot({ path: resolve(output, 'header-desktop.png') })
  const chart = page.locator('.chart')
  const fullWidth = (await chart.boundingBox()).width
  const track = page.locator('.rail-track')
  const iconPositions = () => page.locator('.rail-tabs button > :first-child').evaluateAll(
    icons => icons.map(icon => icon.getBoundingClientRect().left))
  const initialPositions = await iconPositions()
  for (const destination of ['AI', 'Indicators']) {
    const tab = page.getByRole('tab', { name: destination, exact: true })
    await tab.click()
    // The Drawing Tools heading passes through the viewport on both journeys.
    await page.waitForFunction(() => {
      const clip = document.querySelector('.rail-viewport').getBoundingClientRect()
      const title = document.querySelector('.pane-drawing h2').getBoundingClientRect()
      return Math.abs(title.left - clip.left) < clip.width / 2
    }, null, {timeout: 2000, polling: 'raf'})
    assert.deepEqual(await iconPositions(), initialPositions)
    await track.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    const offset = await page.locator('.rail-pane:not([inert])').evaluate(el =>
      el.getBoundingClientRect().left - el.closest('.rail-viewport').getBoundingClientRect().left)
    assert(Math.abs(offset) < 1)
    const style = await tab.evaluate(el => {
      const css = getComputedStyle(el)
      return [css.outlineStyle, css.backgroundColor, css.webkitTapHighlightColor]
    })
    assert.deepEqual(style, ['none', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
  }
  checks.push('The menus slide across Drawing Tools in both directions, land at the viewport edge and leave icon spacing fixed. Pointer selection has no box.')
  const drawingTab = page.getByRole('tab', { name: 'Drawing Tools' })
  const slide = await drawingTab.evaluate(async tab => {
    const content = document.querySelector('#rail-content')
    const viewport = content.querySelector('.rail-viewport')
    const track = viewport.querySelector('.rail-track')
    const indicators = track.querySelector('.pane-indicators')
    const clipBottom = () => Math.min(content.getBoundingClientRect().bottom, viewport.getBoundingClientRect().bottom)
    const before = clipBottom()
    const paneHeight = indicators.getBoundingClientRect().height
    const during = []
    tab.click()
    do {
      await new Promise(requestAnimationFrame)
      const clip = viewport.getBoundingClientRect()
      const outgoing = indicators.getBoundingClientRect()
      if (outgoing.left < clip.left && outgoing.right > clip.left) {
        during.push({ bottom: clipBottom(), height: outgoing.height })
      }
    } while (track.getAnimations().length)
    return { before, paneHeight, during, after: clipBottom() }
  })
  assert(slide.during.length > 0, 'Expected to sample the outgoing Indicators pane mid-slide')
  for (const frame of slide.during) {
    assert(frame.bottom >= slide.before - 1, 'The bottom of Indicators was clipped before the slide finished')
    assert.equal(frame.height, slide.paneHeight, 'The outgoing Indicators pane lost its height mid-slide')
  }
  assert(slide.after < slide.before, 'The sidebar should fit the shorter Drawing Tools pane after the slide')
  await page.getByRole('tab', { name: 'Indicators' }).click()
  await track.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  checks.push('Indicators keeps its visible height throughout the slide to Drawing Tools')
  await button('Collapse sidebar').click()
  await until(async () => (await chart.boundingBox()).width > fullWidth + 100)
  await button('Expand sidebar').click()
  await until(async () => (await chart.boundingBox()).width === fullWidth)
  const crossovers = await openCrossovers(page)
  for (const label of ['Crossover windows', 'Selected candle values']) {
    await crossovers.getByText(label, { exact: true }).click()
  }
  for (const destination of ['Drawing Tools', 'AI']) {
    await page.getByRole('tab', { name: destination, exact: true }).click()
    assert(await crossovers.evaluate(el => el.closest('.rail-pane').inert))
    await page.getByRole('tab', { name: 'Indicators' }).click()
    assert(await crossovers.evaluate(el => el.open && [...el.querySelectorAll('details')].every(item => item.open)))
  }
  checks.push('Crossover disclosures stay open across tab switches')
  await page.keyboard.press('End')
  assert.equal(await page.locator('#tab-ai').evaluate(el => getComputedStyle(el, '::after').height), '5px')
  await page.locator('.chart-chat form').getByRole('button', { name: 'Start voice', exact: true }).waitFor()
  await button('Trade').click()
  await until(async () => (await chart.boundingBox()).width < fullWidth - 100)
  assert((await page.locator('#paper-workspace').boundingBox()).x > (await chart.boundingBox()).x)
  await button('Trade').click()
  await until(async () => (await chart.boundingBox()).width === fullWidth)
  await page.getByRole('tab', { name: 'Indicators' }).click()
  await page.getByRole('button', { name: 'Trade', exact: true }).click()
  await checkTradeTabs('desktop')
  await page.getByText('Paper order history', {exact:true}).click()
  await balances('$1,000.00',0)
  await page.getByText('No paper orders.', { exact: true }).waitFor()
  assert.equal(await removedButtons.count(), 0)
  assert.equal(await page.locator('.paper-history tbody tr').count(),0)
  const interruptPolling = route => route.abort('internetdisconnected')
  await page.route('**/api/paper/account?*', interruptPolling)
  let releaseChime
  let heldChimeRequests = 0
  const loadingChime = new Promise(resolve => { releaseChime = resolve })
  await page.route(url => /\/order-fill-chime(?:-[\w-]+)?\.wav$/.test(url.pathname), async route => {
    if (route.request().resourceType() === 'fetch') {
      heldChimeRequests++
      await loadingChime
    }
    await route.continue()
  })
  let committedRequest
  await page.route(paperActions, async route => {
    committedRequest = route.request().postDataJSON()
    assert.equal((await route.fetch()).status(), 200)
    await route.abort('internetdisconnected')
  }, { times: 1 })
  await page.locator('#paper-quantity').fill('4')
  await button('Buy shares').click()
  await orderError.getByText('The connection ended before the paper trading server confirmed the request.').waitFor()
  await orderError.screenshot({ path: resolve(output, 'order-retry.png') })
  const retryRequest = page.waitForRequest(request => paperActions.test(request.url()) && request.method() === 'POST')
  await orderError.getByRole('button', { name: 'Retry', exact: true }).click()
  assert.deepEqual((await retryRequest).postDataJSON(), committedRequest)
  await pending()
  await page.unroute('**/api/paper/account?*', interruptPolling)
  await balances('$1,000.00',0)
  const pendingBuy = await sqlCheck('buy-pending',1000,0,0)
  assert.equal(pendingBuy.orders.length, 1)
  assert.equal(pendingBuy.orders[0].request_id, committedRequest.request_id)
  assert.equal(await fillNotice.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.paperTones), [])
  await request('price',{price:100,phase:'supply-100'})
  await balances('$600.00',4)
  const first = await sqlCheck('buy-filled',600,4,1)
  assert.equal(first.orders[0].id, pendingBuy.orders[0].id)
  await fillNotice.getByText('Bought 4 AAPL at $100 per share.').waitFor()
  assert(heldChimeRequests > 0, 'Expected the browser to fetch the selected chime')
  assert.deepEqual(await page.evaluate(() => window.paperTones), [])
  releaseChime()
  await page.waitForFunction(() => window.paperTones.length === 1)
  const [chime] = await page.evaluate(() => window.paperTones)
  assert(Math.abs(chime.duration - 1.88) < .001)
  assert.equal(chime.channels, 2)
  assert(chime.tailPower > 1e-7)
  await fillNotice.screenshot({ path: resolve(output, 'order-filled.png') })
  await fillNotice.getByRole('button', { name: 'Dismiss fill confirmation' }).click()
  assert.equal(await removedButtons.count(), 0)
  checks.push('Retry resends the same request after server commit and SQLite keeps one order. The fill shows immediately while the audio downloads, then plays the 1.88-second stereo chime with its longer tail once.')
  await page.locator('#paper-quantity').fill('1')
  await button('Sell shares').click(); await pending()
  await request('price',{price:110,phase:'supply-110'})
  await balances('$710.00',3); await sqlCheck('sell-filled',710,3,2)
  await button('Close position').click(); await pending()
  await request('price',{price:105,phase:'supply-105'})
  await balances('$1,025.00',0); await sqlCheck('close-filled',1025,0,3)
  await fillNotice.getByText('Sold 3 AAPL at $105 per share.').waitFor()
  await page.waitForFunction(() => window.paperTones.length === 3)
  checks.push('Sell 1 at $110 gives $710/3; close remaining 3 at $105 gives $1,025/0')
  await button('Sell shares').click()
  await orderError.getByText(/Cannot sell more shares than held/).waitFor()
  assert.equal(await orderError.getByRole('button', { name: 'Retry', exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await orderError.waitFor({ state: 'hidden' })
  assert.equal((await page.evaluate(() => window.paperTones)).length, 3)
  const rejected=await sqlCheck('sell-empty-rejected',1025,0,3)
  assert.equal(rejected.orders.length,4); assert.equal(rejected.orders.at(-1).status,'rejected')
  await page.locator('.paper-trading').screenshot({path:resolve(output,'three-fills.png')})
  await request('restart',{phase:'after-backend-restart'})
  await page.reload({waitUntil:'networkidle'})
  await page.getByRole('button', { name: 'Trade', exact: true }).click()
  await page.getByText('Paper order history', {exact:true}).click()
  await balances('$1,025.00',0)
  assert.deepEqual(await page.evaluate(() => window.paperTones), [])
  assert.equal(await fillNotice.count(), 0)
  await until(async()=>await page.locator('.paper-history tbody tr').count()===4)
  const restarted=await sqlCheck('dashboard-after-restart',1025,0,3)
  assert.equal(restarted.total_fills,3)
  assert.deepEqual(restarted.fills.map(fill=>[fill.quantity,fill.price]),[[4,'100'],[1,'110'],[3,'105']])
  checks.push('Empty-account sale rejected and audited; real backend process restarted; dashboard/SQLite retain exactly 3 fills and $1,025/0')
  await page.locator('.paper-trading').screenshot({path:resolve(output,'after-restart.png')})
  await button('Trade').click()
  await page.getByRole('tab', { name: 'Indicators', exact: true }).click()
  await page.locator('.feed-details summary').click()
  await page.getByText('Source: CONSTRUCTED paper fixture',{exact:false}).waitFor()
  // Saved prices exist, but replay order must remain pending until a next step.
  await page.locator('#mode').selectOption('replay')
  await button('Trade').click()
  await until(async()=>(await page.locator('.paper-trading').getAttribute('data-account-id'))?.startsWith('replay-'))
  await balances('$1,000.00',0)
  await page.locator('#paper-quantity').fill('11')
  await button('Buy shares').click(); await pending()
  await balances('$1,000.00',0)
  const account=await page.locator('.paper-trading').getAttribute('data-account-id')
  const state=await (await page.request.get(`http://127.0.0.1:15173/api/paper/account?account_id=${account}`)).json()
  assert.equal(state.fills.length,0); assert.equal(state.orders[0].status,'pending')
  await button('Trade').click()
  await button('Next observation').click()
  await orderError.getByText(/Insufficient cash at fill/).waitFor()
  await orderError.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await button('Trade').click()
  await until(async()=>/Insufficient cash at fill/.test(await page.locator('.paper-history tbody tr').last().textContent()))
  await balances('$1,000.00',0)
  const untouched=await sqlCheck('replay-no-live-leak',1025,0,3)
  assert.equal(untouched.total_fills,3)
  checks.push('Replay uses separate $1,000 account: no fill from prices already on disk; next revealed quote triggers cash recheck rejection; live account unchanged')
  await page.setViewportSize({width:390,height:844})
  const phoneHeader = await header.boundingBox()
  assert(Math.abs(phoneHeader.height - 50) < 0.1)
  assert(Math.abs((await wordmark.boundingBox()).width - 118) < 0.1)
  await header.screenshot({ path: resolve(output, 'header-phone.png') })
  await page.locator('.paper-trading').screenshot({path:resolve(output,'paper-mobile.png')})
  const box=await page.locator('.paper-trading').boundingBox()
  assert(box.x>=0 && box.x+box.width<=391)
  const drawer = await page.locator('#paper-workspace').boundingBox()
  assert(Math.abs(drawer.y + drawer.height - 844) < 1)
  await button('Close paper trading').click()
  await page.locator('#paper-workspace').waitFor({ state: 'hidden' })
  await button('Trade').click()
  await page.locator('#paper-workspace').waitFor({ state: 'visible' })
  assert(await page.locator('.paper-order-entry').getByRole('button', { name: 'Buy shares', exact: true }).isVisible())
  assert.equal(await removedButtons.count(), 0)
  await page.locator('#paper-quantity').fill('0')
  await button('Buy shares').click()
  await orderError.getByText(/Quantity must be a positive whole number/).waitFor()
  const mobileError = await orderError.boundingBox()
  assert(mobileError.x >= 0 && mobileError.x + mobileError.width <= 390)
  assert.equal(await orderError.getByRole('button', { name: 'Retry', exact: true }).count(), 0)
  await orderError.screenshot({ path: resolve(output, 'phone-order-error.png') })
  await orderError.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await checkTradeTabs('phone')
  checks.push('Phone ticket omits Hold, Wait, Attach and permanent Retry. The quantity error fits on screen and allows correction.')
  await button('Close paper trading').click()
  await button('Indicators').click()
  await crossovers.getByText('Confirmed crossovers', { exact: true }).waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await page.locator('.workspace').evaluate(el => getComputedStyle(el).transitionDuration), '0s')
  await button('Close chart tools').click()
  await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Watchlist' }).click()
  assert.equal(await track.evaluate(el => el.getAnimations().length), 0)
  checks.push('Phone wordmark and header sizing, bottom order sheet, chart tools and mobile navigation verified')
  assert.deepEqual(errors,[])
  checks.push('Desktop/mobile paper panel renders without uncaught browser errors')
  process.stdout.write(JSON.stringify({action:'done',checks})+'\n')
} catch(error) {
  await page.screenshot({path:resolve(output,'failure.png'),fullPage:true}).catch(()=>{})
  process.stdout.write(JSON.stringify({action:'failed',reason:error.stack})+'\n')
  process.exitCode=1
} finally {
  await browser.close()
  process.stdin.destroy()
}
