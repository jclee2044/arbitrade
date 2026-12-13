import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  await page.addInitScript(() => {
    // The sliding navigation captures the pointer, so its click can target the parent.
    document.addEventListener('pointerdown', event => {
      const button = event.target.closest('button')
      if (!button) return
      const openingTab = button.closest('.mobile-nav') && button.value === 'backtest'
      if (!openingTab && !button.classList.contains('bt-signal')) return

      const selector = openingTab ? '.bt-score' : '.bt-candles'
      const start = performance.now()
      window.backtestPaint = new Promise((resolve, reject) => {
        function check() {
          if (performance.now() - start > 8000) return reject(Error('Backtest did not become visible'))
          const box = document.querySelector(selector)?.getBoundingClientRect()
          if (box?.height && box.left < innerWidth && box.right > 0 && box.top < innerHeight && box.bottom > 0) {
            requestAnimationFrame(() => resolve(performance.now() - start))
          } else {
            requestAnimationFrame(check)
          }
        }
        requestAnimationFrame(check)
      })
    }, true)
  })

  await page.goto(origin)
  const tab = name => page.locator('.mobile-nav').getByRole('button', { name, exact: true })
  async function measure(button, accept) {
    const [response] = await Promise.all([
      page.waitForResponse(result => accept(new URL(result.url()).pathname)),
      button.click(),
    ])
    const elapsed = await page.evaluate(() => window.backtestPaint)
    assert(Number.isFinite(elapsed) && elapsed > 0, 'Expected a visible, measured result')
    return { elapsed, response }
  }

  const times = []
  let coldBytes = 0
  for (let i = 0; i <= 20; i++) {
    const { elapsed, response } = await measure(tab('Backtest'), path => path === '/api/backtests/outcomes')
    assert.equal(response.status(), i === 0 ? 200 : 304)
    if (!i) coldBytes = (await response.body()).length
    times.push(elapsed)
    if (i < 20) await tab('Chart').click()
  }

  let detailBytes = 0, replayMs = null
  const row = page.locator('.bt-signal').first()
  if (await row.count()) {
    const result = await measure(row, path => path.startsWith('/api/backtests/signal/'))
    assert.equal(result.response.status(), 200)
    replayMs = result.elapsed
    detailBytes = (await result.response.body()).length
  }
  const coldMs = times.shift()
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({ coldMs, p50WarmMs: times[9], p95WarmMs: times[18],
    replayMs, coldBytes, detailBytes, warm304: times.length }))
} finally {
  await browser.close()
}
