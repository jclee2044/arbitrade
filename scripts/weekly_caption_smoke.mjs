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
    assert.equal(await stock.getByText(/^60 daily candles through /).isVisible(), false)
    await stock.locator('summary').click()
    const chart = stock.locator('.analysis-detail-chart')
    const date = row.chart_views['1d'].through
    assert.equal(date, '2026-12-01')
    assert.equal(row.chart_views['1d'].count, 60)
    assert.equal(row.preview.at(-1).time, '2026-11-27')
    assert.equal(row.daily_evidence.as_of.slice(0, 10), '2026-12-01')
    assert(await stock.getByText('Daily studies through', { exact: true }).isVisible())
    for (const [name, description] of [['Daily', '60 candles through Dec 1, 2026'], ['Weekly', '26 candles through Nov 27, 2026']]) {
      const button = chart.getByRole('button', {name, exact:true})
      assert.equal(await button.innerText(), name[0])
      await button.click()
      const selectedFill = await button.evaluate(el => getComputedStyle(el).backgroundColor)
      const headerFill = await page.locator('.analysis-header:visible').evaluate(el => getComputedStyle(el).backgroundColor)
      assert.equal(selectedFill, headerFill, 'Selected timeframe uses the Market Analysis header blue')
      const other = chart.locator('.analysis-frame-switch button[aria-pressed="false"]')
      assert.equal(await other.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
      const image = chart.getByRole('img')
      assert.equal(await image.getAttribute('aria-description'), description)
      const plot = await image.boundingBox()
      const selector = await chart.getByRole('group', { name: 'Chart timeframe for MSFT' }).boundingBox()
      const centerOffset = selector.x + selector.width / 2 - (plot.x + plot.width / 2)
      assert(Math.abs(centerOffset) < 1 && selector.y >= plot.y + plot.height,
        name + ' selector should be centered below the chart at ' + width + ' px')
      assert.doesNotMatch(await chart.innerText(), /candles? through|50-day SMA|200-day SMA/)
      const duration = await chart.locator('.analysis-chart-track').evaluate(el => getComputedStyle(el).transitionDuration)
      assert.equal(duration, '0s')
    }
    checks.push({ width, sessionThrough: report.quote.as_of, lastWeeklyClose: row.preview.at(-1).time, chartThrough: date, dailyThrough: row.daily_evidence.as_of })
    await page.close()
  }
  console.log(JSON.stringify({ checks }))
} finally {
  await browser.close()
}
