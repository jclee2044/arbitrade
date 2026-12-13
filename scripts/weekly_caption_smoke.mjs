import assert from 'node:assert/strict'
import { chromium, devices } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const url = `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  const checks = []
  for (const width of [320, 390, 1440]) {
    const mobile = width < 700
    const page = await browser.newPage({ ...(mobile ? devices['iPhone 13'] : {}),
      viewport: { width, height: 844 }, reducedMotion: 'reduce' })
    await seedOpeningChart(page)
    await page.goto(url)
    await page.getByRole(mobile ? 'button' : 'tab', { name: 'AI', exact: true }).click()
    const card = page.getByRole('button', { name: 'Market analysis', exact: true })
    const session = /^SPY was \$[\d.]+ \([+-][\d.]+% on the session\) on Dec 2 at 1:00 p\.m\. Eastern, with 12 up, 2 down, and 1 unavailable on the watchlist\./
    await card.locator('#market-preview-summary').filter({ hasText: session }).waitFor()
    await card.click()
    const { report } = await page.request.get(`${url}/api/market-analysis`).then(res => res.json())
    const summary = page.getByRole('region', { name: 'Market summary' }).getByText(session)
    await summary.waitFor()
    assert.match(await summary.innerText(), /SPY closed the week ending Nov 27/)
    assert.match(report.analysis.summary, session)
    const row = report.entries.find(entry => entry.ticker === 'MSFT')
    const stock = page.locator('[data-analysis-ticker="MSFT"]')
    assert.equal(await stock.getByText(/^Weekly candles through /).isVisible(), false)
    await stock.locator('summary').click()
    const caption = stock.getByText(/^Weekly candles through /)
    await caption.waitFor()
    const date = await caption.locator('time').getAttribute('datetime')
    assert.equal(date, '2026-11-27')
    assert.equal(date, row.preview.at(-1).time)
    assert.equal(row.daily_evidence.as_of.slice(0, 10), '2026-12-01')
    assert(await stock.getByText('Daily studies through', { exact: true }).isVisible())
    checks.push({ width, sessionThrough: report.quote.as_of, weeklyThrough: date, dailyThrough: row.daily_evidence.as_of })
    await page.close()
  }
  console.log(JSON.stringify({ checks }))
} finally {
  await browser.close()
}
