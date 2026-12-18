import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { renderChatMarkdown } from '../frontend/src/chat-markdown.js'
import { expect } from '../frontend/node_modules/@playwright/test/index.mjs'
import { chromium, devices } from '../frontend/node_modules/playwright-core/index.mjs'
import { checkReportChartPanes, reportChartColors } from './report_chart_panes.mjs'
import { seedOpeningChart } from './chart-browser.mjs'
import { checkChartSwipe } from './decision_chart_swipe.mjs'

const markers = renderChatMarkdown('If flat · Long*. Long* needs *review* and **volume**.')[0].children
assert.equal(markers.map(node => typeof node === 'string' ? node : node.children).join(''),
  'If flat · Long*. Long* needs review and volume.')
assert.deepEqual(markers.filter(node => typeof node !== 'string').map(node => node.type), ['em', 'strong'])

const root = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const fixture = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT + '/fixture/market-analysis'
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const checks = []

async function imageHash(image) {
  await checkReportChartPanes(image)
  const shades = await image.evaluate(reportChartColors)
  assert(shades.sma50 > 4 && shades.sma200 > 4, 'Both SMA strokes have antialiased edges')
  return image.evaluate(async img => {
    const response = await fetch(img.currentSrc, { cache: 'force-cache' })
    const bytes = await response.arrayBuffer()
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
  })
}

// Exercise all three labels with controlled plans, without changing any stored decisions.
async function checkGrades(width, state) {
  const mobile = width <= 700
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: mobile, isMobile: mobile,
    reducedMotion: width === 390 ? 'no-preference' : 'reduce', serviceWorkers: 'block' })
  await seedOpeningChart(page)
  await page.route('**/api/watchlist/news**', route => route.fulfill({ json: { stories: [] } }))
  const entries = state.report.entries.slice(0, 10)
  const first = entries[0].investor
  for (const [index, grade] of ['exceptional', 'ordinary', 'qualified'].entries()) {
    const entry = { ...first.entry, choice: 'long', grade, quality_note: grade === 'qualified'
      ? 'Long* needs attention because volume did not exceed 2×.' : '' }
    Object.assign(entries[index], { investor: { ...first, entry, position: null },
      summary: entry.quality_note || 'Long', entry_brief: null })
  }
  entries[3].investor = { ...first, entry: { ...first.entry, grade: 'exceptional' },
    position: { ...first.position, source: 'example', action: 'sell', breached_on: '2026-12-01' } }
  entries[4].investor = { ...first, entry: { ...first.entry, grade: 'exceptional' },
    position: { ...first.position, source: 'example', action: 'hold',
      close_signal: { date: '2026-12-01', fast: 20, slow: 50 } } }
  entries[5].investor = { ...first, position: { ...first.position, source: 'example', action: 'hold',
    close_signal: { date: '2026-12-01', kind: 'price', slow: 20, close: 99, average: 100 } } }
  await page.route(url => url.pathname === '/api/market-analysis', route =>
    route.fulfill({ json: { ...state, report: { ...state.report, entries } } }))
  await page.goto(root, { waitUntil: 'domcontentloaded' })
  await page.getByRole(mobile ? 'button' : 'tab', { name: 'AI', exact: true }).click()
  await page.getByRole('button', { name: 'Market analysis', exact: true }).locator('.market-preview-summary').click()
  const list = page.locator('.analysis-list')
  const rows = list.locator('.analysis-stock')
  await expect(rows).toHaveCount(10)
  await expect(rows.locator('.analysis-recommendation').nth(2)).toHaveText('Long*')
  assert.deepEqual((await rows.locator('.analysis-recommendation').allTextContents()).slice(0, 5),
    ['Long', 'Long', 'Long*', 'Sim sell', 'Sim alert'])
  await expect(rows.nth(4).locator('.analysis-recommendation')).toHaveAttribute('aria-label', /Trader SMA exit warning.*holds at \$[0-9]/)
  await expect(page.locator('.analysis-overview')).toContainText('Trader exit warning. Stop plan still holds at $')
  await expect(page.locator('.analysis-overview')).toContainText('SMA 20 crossed below SMA 50')
  await expect(page.locator('.analysis-overview')).toContainText('crossed below SMA 20 ($100')
  for (const index of [4, 5]) {
    await expect(rows.nth(index).locator('.investor-plan')).toContainText('HOLD · SMA alert')
    await expect(rows.nth(index).locator('.analysis-priority')).toHaveCount(0)
  }
  assert.equal(await list.locator('.analysis-exceptional').count(), 1)
  assert.equal(await list.locator('.analysis-rank, .analysis-expand, summary time').count(), 0)
  const gold = rows.first().locator('summary')
  assert.match(await gold.evaluate(el => getComputedStyle(el).backgroundImage), /linear-gradient/)
  assert.equal(await gold.evaluate(el => getComputedStyle(el).animationName), width === 390 ? 'analysis-gold' : 'none')
  const height = Math.round((await list.boundingBox()).height)
  if (mobile) {
    assert(height <= 590, 'Ten mobile rows use ' + height + 'px')
    assert(await rows.evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth + 1)))
    await list.screenshot({ path: resolve(process.argv[2], 'quality-' + width + '.png'), animations: 'disabled' })
  }
  const caution = rows.nth(2)
  const toggle = caution.locator('summary')
  if (mobile) await toggle.tap()
  else await toggle.press('Enter')
  await expect(caution.locator('.analysis-ticker-summary')).toContainText('did not exceed 2×')
  await expect(caution.locator('.analysis-chart-decision')).toContainText('Long*')
  await expect(caution.locator('details[data-animating]')).toHaveCount(0)
  if (mobile) await toggle.tap()
  else await toggle.press('Space')
  await expect(caution.locator('details[open]')).toHaveCount(0)
  checks.push({ width, height, rows: 10, grades: true, exitOverridesGold: true })
  await page.close()
}

try {
  const control = await browser.newPage()
  assert((await control.request.post(fixture + '/release')).ok())
  for (const width of [390, 1440]) {
    const mobile = width < 700
    const page = await browser.newPage({ ...(mobile ? devices['iPhone 13'] : {}), viewport: { width, height: 920 } })
    await seedOpeningChart(page)
    await page.route('**/api/watchlist/news**', route => route.fulfill({json:{stories:[]}}))
    let entries
    await expect.poll(async () => {
      const report = (await (await page.request.get(root + '/api/market-analysis')).json()).report
      entries = report?.entries
      return report?.analysis.status
    }, { timeout: 20000 }).toMatch(/ready|partial/)
    const [msft, amzn] = ['MSFT', 'AMZN'].map(symbol => entries.find(row => row.ticker === symbol))
    const audit = await (await control.request.get(fixture + '/audit')).json()
    assert.deepEqual(audit.decisions, ['MSFT'])
    await page.goto(root, { waitUntil: 'domcontentloaded' })
    await page.getByRole(mobile ? 'button' : 'tab', { name: 'AI', exact: true }).click()
    await page.getByRole('button', { name: 'Market analysis', exact: true }).locator('.market-preview-summary').click()
    const overview = page.locator('.analysis-overview p').first()
    await expect(overview).toHaveText(/^MSFT and AAPL led the breakout screen.*1 weekly screen incomplete.*SPY closed the week ending Nov 27/)
    await expect(page.locator('.analysis-long-watch')).toHaveText('Long watchlist · Breakouts and quiet retests first')
    assert.equal(entries[0].ticker, 'MSFT')
    assert.equal(await page.locator('.analysis-stock').first().getAttribute('data-analysis-ticker'), 'MSFT')
    for (const [row, expected, decisive] of [[msft, 'long', /retest held/], [amzn, 'wait', /fell back below/]]) {
      const card = page.locator('[data-analysis-ticker="' + row.ticker + '"]')
      const toggle = card.locator('summary')
      await toggle.click()
      const plot = card.locator('.analysis-detail-plot .analysis-chart')
      await plot.waitFor()
      assert.equal(row.chart_decision.choice, expected)
      const why = card.locator('.analysis-priority')
      await expect(why).toContainText(row.long_priority)
      if (row === msft) await expect(why).toContainText('Setup · Quiet retest held the $124.74 pivot.')
      const paragraph = card.locator('.analysis-ticker-summary')
      assert((await paragraph.innerText()).startsWith(row.entry_brief || row.summary))
      assert.match(await paragraph.innerText(), decisive)
      const frames = card.getByRole('group', { name: 'Chart timeframe for ' + row.ticker })
      const daily = frames.getByRole('button', { name: 'Daily' })
      const weekly = frames.getByRole('button', { name: 'Weekly' })
      await expect(daily).toHaveAttribute('aria-pressed', 'true')
      const chart = card.locator('.analysis-detail-chart')
      assert.deepEqual(await chart.locator('button').allTextContents(), ['D', 'W'])
      const {height: selectorHeight} = await frames.boundingBox()
      assert.equal(selectorHeight, 28)
      assert.equal(await card.locator('.analysis-chart-legend').count(), 0)
      assert.doesNotMatch(await card.locator('.analysis-detail-chart').innerText(), /candles? through|50-day SMA|200-day SMA/)
      if (mobile) await checkChartSwipe(page, card)
      for (const [frame, button, date, count, hashIndex] of [
        ['1d', daily, 'Dec 1, 2026', 60, 1], ['1w', weekly, 'Nov 27, 2026', 26, 0], ['1d', daily, 'Dec 1, 2026', 60, 1],
      ]) {
        if (await button.getAttribute('aria-pressed') !== 'true') {
          if (mobile) await button.tap()
          else { await button.focus(); await page.keyboard.press('Space') }
        }
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        const image = plot.getByRole('img')
        await expect(image).toHaveAttribute('src', row.chart_views[frame].url)
        assert.equal(await imageHash(image), audit.decision_image_hashes[row.ticker][hashIndex])
        await expect(image).toHaveAttribute('aria-description', count + ' candles through ' + date)
        assert.equal(row.chart_views[frame].count, count)
        const snapshot = await (await page.request.get(root + '/api/decisions/' + row.chart_decision.id)).json()
        const submitted = snapshot.chart_readings.find(part => part.timeframe === frame)
        assert.deepEqual(submitted, audit.decision_chart_readings[row.ticker][hashIndex])
        assert.deepEqual(row.chart_views[frame].studies, submitted.studies)
        assert.deepEqual(await chart.locator('button').allTextContents(), ['D', 'W'])
      }
      await card.getByRole('button',{name:'Decision evidence'}).click()
      await card.getByText('Weekly breakout checks').waitFor()
      const record = card.locator('.analysis-decision-record')
      const source = row === msft ? ['Agent choice', 'Long'] : ['Decision source', 'Entry rules']
      assert.equal(await record.locator('dl div').filter({hasText:source[0]}).locator('dd').innerText(),source[1])
      assert.equal(await record.locator('dl div').filter({hasText:'Final decision'}).locator('dd').innerText(),row === msft ? 'Long' : 'Wait')
      await card.getByRole('button',{name:'View saved inputs'}).click()
      const raw = JSON.parse(await record.locator('pre').innerText())
      assert.deepEqual(raw.chart_readings.map(chart => chart.timeframe), ['1w','1d'])
      assert.equal(raw.market_evidence.entry_reading.reason, row.chart_decision.entry_reading.reason)
      if (row === msft) {
        assert((await page.request.post(fixture + '/release-ticker')).ok())
        await paragraph.filter({ hasText: '50-day SMA' }).waitFor()
      }
      checks.push({ width, selectorHeight, ticker: row.ticker, decision: expected, input: mobile ? 'touch and button' : 'keyboard', identicalImages: ['1d', '1w'] })
      await toggle.click()
    }
    const after = await (await control.request.get(fixture + '/audit')).json()
    assert.deepEqual(after.decisions, audit.decisions)
    await page.close()
  }
  const saved = (await (await control.request.get(root + '/api/market-analysis')).json()).report.entries
  const result = saved.find(row => row.ticker === 'MSFT')
  assert.equal(result.investor.entry.choice, 'long')
  assert.equal(result.investor.position.action, 'hold')
  assert.match(result.summary, /^Example long .*Hold\. Protective stop .*If flat · Long\..*50-day SMA/)
  for (const width of [320, 390, 1440]) {
    await checkGrades(width, await (await control.request.get(root + '/api/market-analysis')).json())
  }
  console.log(JSON.stringify({ checks }))
} finally { await browser.close() }
