import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const url = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const output = process.argv[2]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const checks = []
let page
try {
  for (const mobile of [true, false]) {
    page = await browser.newPage({ viewport: { width: mobile ? 393 : 1360, height: 852 },
      deviceScaleFactor: mobile ? 3 : 1, hasTouch: mobile, isMobile: mobile })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let benchmarkRequests = 0
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/relative-strength') benchmarkRequests++ })
    await page.goto(url)
    const chart = page.locator('.chart')
    const caption = page.locator('.relative-strength-caption')
    const handles = chart.locator('td[colspan="3"] > div[style*="cursor: row-resize"]:last-child')
    const marketColumn = page.locator('.market-column')
    const geometry = () => marketColumn.evaluate(el => {
      const { scale, prices } = el.__vueParentComponent.props.market.drawingAxes()
      return { time: scale.getVisibleLogicalRange(), price: prices.priceScale().getVisibleRange() }
    })
    await page.waitForFunction(() => document.querySelector('.market-column')?.__vueParentComponent.props.market.chartVerified)
    assert.equal(await handles.count(), 1)
    assert.equal(await caption.count(), 0)
    assert.equal(benchmarkRequests, 0)
    const indicators = mobile ? page.getByRole('button', { name: 'Indicators', exact: true }) : page.getByRole('tab', { name: 'Indicators', exact: true })
    const toggle = page.getByRole('button', { name: 'Relative Strength', exact: true })
    async function dismiss() {
      const backdrop = page.getByRole('button', { name: 'Dismiss panel' })
      await backdrop.tap({ position: { x: 12, y: 75 } })
      await backdrop.waitFor({ state: 'hidden' })
    }
    await indicators.click()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    // Simulate a cold provider once, then use the fixture's real API response.
    await page.route('**/api/relative-strength?*', route => route.fulfill({
      json: { status: 'loading', rows: [] },
    }), { times: 1 })
    const firstResponse = page.waitForResponse(response => response.url().includes('/api/relative-strength?'))
    const benchmarkPromise = page.waitForResponse(async response =>
      response.url().includes('/api/relative-strength?') && (await response.json()).status === 'ready',
    { timeout: 3500 })
    const start = Date.now()
    await toggle.click()
    await firstResponse
    assert.equal(await caption.count(), 0)
    if (mobile) await dismiss()
    const response = await benchmarkPromise
    assert(response.ok())
    const reference = await response.json()
    assert.equal(reference.benchmark, '^SPOEXEUP')
    assert(reference.rows.length > 40)
    const last = reference.rows.at(-1)
    assert.equal(last.close, 100)
    const chartDates = await marketColumn.evaluate(el => el.__vueParentComponent.props.market.candles.slice(-28).map(row => row.timestamp))
    const referenceDates = new Set(reference.rows.map(row => row.timestamp))
    assert.equal(chartDates.filter(timestamp => !referenceDates.has(timestamp)).length, 1)
    const expected = 100 * (52 * 1.1 / (last.prior_sum + 1.1) - 1)
    assert.equal(await handles.count(), 2)
    const panel = handles.first().locator('xpath=../../following-sibling::tr[1]')
    const plot = panel.locator('canvas').first()
    const layer = page.locator('.relative-strength-layer')
    const curve = layer.locator('polyline').last()
    await curve.waitFor({ state: 'visible' })
    assert.equal(await caption.count(), 0)
    assert((await curve.getAttribute('points')).split(' ').length > 3, 'The curve must have several plotted candles')
    const plotted = await marketColumn.evaluate((el, stamp) => {
      const market = el.__vueParentComponent.props.market
      const candle = market.candles.find(row => row.timestamp === stamp)
      return market.relativeFrame().rows.find(row => row.time === candle.time)?.value
    }, last.timestamp)
    assert(Math.abs(plotted - expected) < 1e-10)
    checks.push(`${mobile ? 'mobile' : 'desktop'} recovered from loading and plotted in ${Date.now() - start} ms without a caption`)
    async function expectCenteredZero() {
      const box = await plot.boundingBox()
      const zero = await layer.locator('[data-relative-zero] line').boundingBox()
      assert(Math.abs(zero.y - (box.y + box.height / 2)) < 1, 'The zero line must bisect the plotted pane')
    }
    await expectCenteredZero()
    await page.screenshot({ path: resolve(output, mobile ? 'mobile.png' : 'desktop.png') })

    const session = mobile ? await page.context().newCDPSession(page) : null
    const touch = (type, x, y) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
    })
    async function drag(x, y, dy) {
      if (mobile) {
        await touch('touchStart', x, y)
        await touch('touchMove', x, y + dy / 2)
        await touch('touchMove', x, y + dy)
        await touch('touchEnd', x, y + dy)
      } else {
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x, y + dy, { steps: 6 })
        await page.mouse.up()
      }
    }
    if (mobile) {
      const before = await geometry()
      const oldPoints = await curve.getAttribute('points')
      const box = await plot.boundingBox()
      await drag(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), 27)
      await page.waitForFunction(({ row, points }) => row.getAttribute('points') !== points,
        { row: await curve.elementHandle(), points: oldPoints })
      assert.deepEqual(await geometry(), before, 'The drag should scale only the Relative Strength axis')
      await expectCenteredZero()
      const contracted = await curve.getAttribute('points')
      await drag(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), -27)
      await page.waitForFunction(({ row, points }) => row.getAttribute('points') !== points,
        { row: await curve.elementHandle(), points: contracted })
      assert.deepEqual(await geometry(), before, 'Reverse drag should keep the price and time scales fixed')
      await expectCenteredZero()
      checks.push('one-finger mobile scale keeps time and price scales fixed')
    }
    for (const [index, dy] of [[0, -25], [1, 22]]) {
      const handle = handles.nth(index)
      const edge = await handle.boundingBox()
      const before = (await plot.boundingBox()).height
      await drag(Math.round(edge.x + edge.width / 2), Math.round(edge.y + edge.height / 2), dy)
      await page.waitForFunction(({ row, before }) => row.clientHeight > before + 10,
        { row: await plot.elementHandle(), before })
      await expectCenteredZero()
    }
    if (mobile) {
      for (const [name, sheet] of [['Indicators', '.study-rail'], ['Draw', '.study-rail'], ['Trade', '#paper-workspace']]) {
        await page.getByRole('button', { name, exact: true }).tap()
        const backdrop = page.getByRole('button', { name: 'Dismiss panel' })
        await backdrop.waitFor()
        const menu = page.locator(sheet)
        await menu.evaluate(async el => {
          el.style.setProperty('--sheet-height', '70dvh')
          await Promise.all(el.getAnimations().map(animation => animation.finished))
        })
        const edges = await handles.evaluateAll(elements => elements.map(el => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return [x + width / 2, y + height / 2]
        }))
        for (const [x, y] of edges) {
          const menuReceivesTouch = await page.evaluate(({ x, y, sheet }) =>
            Boolean(document.elementFromPoint(x, y)?.closest(sheet)), { x, y, sheet })
          assert(menuReceivesTouch, `${name} must receive touches above the chart divider`)
        }
        await dismiss()
      }
      checks.push('Indicators, Draw and Trade receive touches over the chart dividers')
    }
    const dividersArePlain = await handles.evaluateAll(elements => elements.every(el =>
      getComputedStyle(el, '::after').content === 'none' && getComputedStyle(el.previousElementSibling).pointerEvents === 'none'))
    assert(dividersArePlain, 'Dividers must have no grip or full-screen touch target')
    if (!mobile) {
      let releaseSnapshot
      const holdSnapshot = new Promise(resolve => { releaseSnapshot = resolve })
      await page.routeWebSocket(url => url.pathname === '/api/live' && url.searchParams.get('timeframe') === '1w', ws => {
        const server = ws.connectToServer()
        server.onMessage(async message => {
          await holdSnapshot
          ws.send(message)
        })
      })
      const weeklyReference = page.waitForRequest(request => {
        const url = new URL(request.url())
        return url.pathname === '/api/relative-strength' && url.searchParams.get('timeframe') === '1w'
      }, { timeout: 3500 })
      await page.getByRole('button', { name: 'W', exact: true }).click()
      await weeklyReference
      assert.equal(await marketColumn.evaluate(el => el.__vueParentComponent.props.market.chartVerified), false)
      assert.equal(await caption.count(), 0)
      releaseSnapshot()
      await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.chartVerified)
      await layer.locator('polyline').first().waitFor({ state: 'attached' })
      checks.push('weekly benchmark requested before the chart socket delivered candles')
    }
    if (mobile) await indicators.click()
    await toggle.click()
    if (mobile) await dismiss()
    await layer.waitFor({ state: 'detached' })
    await handles.nth(1).waitFor({ state: 'detached' })
    assert.equal(await handles.count(), 1)
    assert.deepEqual(errors, [])
    checks.push(`${mobile ? 'mobile' : 'desktop'} opt-in, official benchmark calculation, zero line, both dividers and toggle off`)
    await page.close()
  }
  console.log(JSON.stringify({ checks }))
} catch (error) {
  await page?.screenshot({ path: resolve(output, 'failure.png') })
  throw error
} finally {
  await browser.close()
}
