import assert from 'node:assert/strict'
import { expect } from '../frontend/node_modules/@playwright/test/index.mjs'
import { chromium, devices } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const root = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const fixture = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT + '/fixture/market-analysis'
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
try {
  const page = await browser.newPage({ ...devices['iPhone 13'], reducedMotion: 'reduce' })
  const { request } = page
  const json = async url => (await request.get(url)).json()
  assert((await request.post(fixture + '/release')).ok())
  assert((await request.post(fixture + '/release-ticker')).ok())
  await expect.poll(async () => (await json(root + '/api/market-analysis')).report?.analysis.status,
    { timeout: 20000 }).toMatch(/ready|partial/)
  const initial = await json(root + '/api/market-analysis')
  const msft = initial.report.entries.find(row => row.ticker === 'MSFT')
  const chart = frame => request.get(root + msft.chart_views[frame].url)
  const thumbnail = () => request.get(root + msft.chart_decision.image_url)
  for (const frame of ['1d', '1w']) {
    const image = await chart(frame)
    assert.equal(image.status(), 200)
    assert.match(image.headers()['cache-control'], /no-store/)
  }
  assert.equal((await thumbnail()).status(), 200)
  const before = await json(fixture + '/image-storage')
  assert(before.reports > 0 && before.captures > 0)
  await page.clock.install()
  await seedOpeningChart(page)
  await page.goto(root)
  await page.getByRole('button', {name:'AI',exact:true}).tap()
  await page.getByRole('button', {name:'Market analysis',exact:true}).locator('.market-preview-summary').tap()
  const card = page.locator('[data-analysis-ticker="MSFT"]')
  await card.locator('summary').tap()
  await card.getByRole('button',{name:'Weekly',exact:true}).tap()
  await card.getByRole('img',{name:/weekly candlestick/}).evaluate(img => img.decode())
  const paragraph = card.locator('.analysis-ticker-summary')
  await expect(paragraph).toContainText('50-day SMA')
  const savedText = await paragraph.innerText()
  // Keep the drawer open to check the running timer independently of report polling.
  await page.route('**/api/market-analysis', route => route.abort())
  assert((await request.post(fixture + '/image-deadline')).ok())
  await page.clock.fastForward(Math.ceil(initial.chart_image_ttl * 1000) + 1000)
  await expect(card.getByText('Chart expired after 5 days')).toBeVisible()
  assert.equal(await card.getByRole('img').count(), 0)
  assert.equal(await card.getByRole('button',{name:'Weekly',exact:true}).count(), 0)
  assert.equal(await paragraph.innerText(), savedText)
  for (const frame of ['1d','1w']) assert.equal((await chart(frame)).status(), 410)
  assert.equal((await thumbnail()).status(), 404)
  const after = await json(root + '/api/market-analysis?' + new URLSearchParams({revision:initial.revision,slot:initial.report.slot}))
  assert.equal(after.chart_image_ttl, 0)
  const old = after.report.entries.find(row => row.ticker === 'MSFT')
  assert.deepEqual(old.chart_views, {})
  assert.equal(old.chart_decision.choice, msft.chart_decision.choice)
  assert.deepEqual(old.daily_evidence, msft.daily_evidence)
  await expect.poll(() => json(fixture + '/image-storage'), {timeout:70000, intervals:[500,1000]}).toEqual({reports:0,captures:0})
  console.log(JSON.stringify({ before, after: await json(fixture + '/image-storage'), decision: old.chart_decision.choice,
    dailyAndWeekly:410, thumbnail:404, openChartExpired:true }))
} finally { await browser.close() }
