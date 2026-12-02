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
async function until(test) {
  for(let index=0;index<150;index++) {
    if(await test()) return
    await new Promise(done=>setTimeout(done,100))
  }
  throw new Error('Timed out waiting for paper UI')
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
  const wordmark = page.getByRole('img', { name: 'Arbitrade', exact: true })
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
  await page.locator('.study-rail #voice-title').waitFor()
  await button('Trade').click()
  await until(async () => (await chart.boundingBox()).width < fullWidth - 100)
  assert((await page.locator('#paper-workspace').boundingBox()).x > (await chart.boundingBox()).x)
  await button('Trade').click()
  await until(async () => (await chart.boundingBox()).width === fullWidth)
  await page.getByRole('tab', { name: 'Indicators' }).click()
  await page.getByRole('button', { name: 'Trade', exact: true }).click()
  await page.getByText('Paper order history', {exact:true}).click()
  await balances('$1,000.00',0)
  await button('Wait').click()
  assert.equal(await page.locator('.paper-history tbody tr').count(),0)
  await page.locator('#paper-quantity').fill('4')
  await button('Buy shares').click(); await pending()
  await balances('$1,000.00',0)
  await sqlCheck('buy-pending',1000,0,0)
  await request('price',{price:100,phase:'supply-100'})
  await balances('$600.00',4)
  const first = await sqlCheck('buy-filled',600,4,1)
  await button('Retry last request').click()
  await page.locator('#paper-result').filter({hasText:'filled'}).waitFor()
  const retried=await sqlCheck('retry-buy',600,4,1)
  assert.equal(retried.orders.length,1); assert.equal(retried.orders[0].id,first.orders[0].id)
  await button('Hold').click()
  assert.equal(await page.locator('.paper-history tbody tr').count(),1)
  checks.push('Wait/hold create no order; buy 4 waits, fills at next observed $100, shows $600/4; same request retry adds no order/fill')
  await page.locator('#paper-quantity').fill('1')
  await button('Sell shares').click(); await pending()
  await request('price',{price:110,phase:'supply-110'})
  await balances('$710.00',3); await sqlCheck('sell-filled',710,3,2)
  await button('Close position').click(); await pending()
  await request('price',{price:105,phase:'supply-105'})
  await balances('$1,025.00',0); await sqlCheck('close-filled',1025,0,3)
  checks.push('Sell 1 at $110 gives $710/3; close remaining 3 at $105 gives $1,025/0')
  await button('Sell shares').click()
  await page.locator('#paper-result').filter({hasText:'Cannot sell more shares than held'}).waitFor()
  const rejected=await sqlCheck('sell-empty-rejected',1025,0,3)
  assert.equal(rejected.orders.length,4); assert.equal(rejected.orders.at(-1).status,'rejected')
  await page.locator('.paper-trading').screenshot({path:resolve(output,'three-fills.png')})
  await request('restart',{phase:'after-backend-restart'})
  await page.reload({waitUntil:'networkidle'})
  await page.getByRole('button', { name: 'Trade', exact: true }).click()
  await page.getByText('Paper order history', {exact:true}).click()
  await balances('$1,025.00',0)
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
