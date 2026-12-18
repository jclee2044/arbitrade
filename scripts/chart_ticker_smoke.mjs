import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const port = process.env.ARBITRADE_FRONTEND_PORT
const sites = port ? ['http://127.0.0.1:' + port] : process.argv.slice(2)
assert(sites.length, 'Supply a dashboard URL or use the disposable SmokeTest runner')
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const checks = []
try {
  for (const site of sites) {
    for (const width of [390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true,
        reducedMotion: 'reduce' })
      await page.goto(site)
      await page.locator('#arbitrade-opening').waitFor({ state: 'hidden' })
      const chartTab = page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Chart', exact: true })
      if (await chartTab.getAttribute('aria-current') !== 'page') await chartTab.tap()
      const canvas = page.locator('.market-desk .chart canvas').first()
      const ticker = page.getByRole('textbox', { name: 'Ticker', exact: true })
      const crosshair = page.locator('.market-desk .touch-crosshair')
      await page.waitForFunction(() => document.querySelector('.chart canvas') && !document.querySelector('.chart-empty'))
      const bounds = await canvas.boundingBox()
      const x = Math.round(bounds.x + bounds.width / 2), y = Math.round(bounds.y + bounds.height / 2)
      await page.waitForFunction(([x, y]) => document.elementFromPoint(x, y)?.closest('.chart'), [x, y])
      const session = await page.context().newCDPSession(page)
      const touch = (type, points = []) => session.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y]) => ({ x, y })),
      })
      const start = (at = x) => touch('touchStart', [[at, y]])
      const end = () => touch('touchEnd')
      async function tap(at) {
        await start(at)
        await end()
      }
      const selection = () => ticker.evaluate(field => ({
        focused: document.activeElement === field,
        start: field.selectionStart, end: field.selectionEnd,
      }))
      const rest = () => page.waitForTimeout(475)
      await tap()
      assert.equal((await selection()).focused, false, 'One tap should leave the ticker alone')
      await start()
      await crosshair.waitFor({ state: 'visible' })
      await page.waitForTimeout(300)
      await end()
      await crosshair.waitFor({ state: 'hidden' })
      assert.equal((await selection()).focused, false, 'Holding the second tap should inspect the chart')

      await tap()
      await start()
      await touch('touchMove', [[x + 24, y]])
      await touch('touchMove', [[x, y]])
      await end()
      assert.equal((await selection()).focused, false, 'Dragging the second touch should leave the ticker alone')
      await tap()
      await start()
      await touch('touchCancel')
      assert.equal((await selection()).focused, false, 'Cancelling the second touch should leave the ticker alone')
      await tap()
      await tap(x + 65)
      assert.equal((await selection()).focused, false, 'Taps far apart should leave the ticker alone')
      await tap()
      await rest()
      await tap()
      assert.equal((await selection()).focused, false, 'Taps separated by a pause should leave the ticker alone')
      await rest()

      const current = await ticker.inputValue()
      assert(current.length > 0)
      await tap()
      await page.waitForTimeout(100)
      await tap(x + 3)
      assert.deepEqual(await selection(), { focused: true, start: 0, end: current.length },
        'The second quick tap should focus and select the whole ticker')
      assert.match(await page.locator('.market-desk .chart').getAttribute('aria-label'), /Double-tap the candlesticks/)
      await crosshair.waitFor({ state: 'hidden' })
      await ticker.tap()
      assert.equal((await selection()).focused, true, 'Tapping inside the ticker should keep it focused')
      await start()
      await touch('touchMove', [[x + 35, y]])
      await end()
      assert.equal((await selection()).focused, true, 'Panning the plot should leave the ticker focused')

      const waitForBlur = () => page.waitForFunction(() =>
        document.activeElement !== document.querySelector('.ticker-form input[aria-label="Ticker"]'),
      undefined, { timeout: 2500 })
      await tap()
      await waitForBlur()
      assert.equal(await ticker.inputValue(), current, 'Tapping the plot should exit without changing an untouched ticker')
      await rest()

      const next = current === 'MSFT' ? 'AAPL' : 'MSFT'
      await ticker.tap()
      await page.keyboard.type(next.toLowerCase())
      assert.equal(await ticker.inputValue(), next, 'Typing should replace the ticker')
      await tap()
      await waitForBlur()
      await page.getByRole('heading', { name: new RegExp('^' + next + ' ·') }).waitFor()
      assert.equal(await page.evaluate(() => localStorage.getItem('arbitrade.lastLiveSymbol')), next)

      await ticker.tap()
      await page.locator('.app-brand img').tap()
      await waitForBlur()
      await ticker.tap()
      await page.getByRole('button', { name: 'Indicators', exact: true }).tap()
      await waitForBlur()
      await page.locator('#mobile-close-tools').waitFor({ state: 'visible' })
      await page.locator('#mobile-close-tools').tap()

      await ticker.tap()
      await page.keyboard.type(current.toLowerCase())
      await ticker.press('Enter')
      await waitForBlur()
      await page.getByRole('heading', { name: new RegExp('^' + current + ' ·') }).waitFor()
      checks.push(width + ' px touch, outside dismissal, and ticker replacement')
      await page.close()
    }
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await desktop.goto(site)
    await desktop.locator('#arbitrade-opening').waitFor({ state: 'hidden' })
    const ticker = desktop.getByRole('textbox', { name: 'Ticker', exact: true })
    const bounds = await desktop.locator('.market-desk .chart canvas').first().boundingBox()
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
    await desktop.waitForFunction(([x, y]) => document.elementFromPoint(x, y)?.closest('.chart'), [x, y])
    await desktop.mouse.dblclick(x, y)
    assert.equal(await ticker.evaluate(field => document.activeElement === field), false,
      'A desktop chart double-click should leave the ticker alone')
    await desktop.keyboard.press('/')
    assert(await ticker.evaluate(field =>
      document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length))
    checks.push('1440 px desktop double-click and slash')
    await desktop.close()
  }
  console.log(JSON.stringify({ checks }))
} finally {
  await browser.close()
}
