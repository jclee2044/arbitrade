// Read-only phone check against the published app. Optionally start with a prior release's HTML.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, devices } from '../frontend/node_modules/playwright-core/index.mjs'

const [url, priorHtml] = process.argv.slice(2)
if (!url) throw new Error('Supply the deployed dashboard URL.')
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  const page = await browser.newPage(devices['iPhone 13'])
  if (priorHtml) {
    const body = await readFile(priorHtml, 'utf8')
    await page.route(url, route => route.fulfill({ contentType: 'text/html', body }), { times: 1 })
  }
  await page.goto(url)
  const ai = page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
  await ai.tap()
  const button = page.getByRole('button', { name: 'Market analysis', exact: true })
  if (priorHtml) {
    const oldEntry = await page.locator('script[type=module][src^="/assets/index-"]').getAttribute('src')
    const touch = await page.context().newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:160,y:22}]})
    await touch.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:160,y:130}]})
    await page.getByText('Release to refresh').waitFor()
    await touch.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]})
    await page.waitForFunction(old => document.querySelector('script[type=module][src^="/assets/index-"]')?.getAttribute('src') !== old, oldEntry)
    await page.waitForLoadState('domcontentloaded')
  }
  await button.waitFor()
  const background = await page.locator('.market-analysis-card').evaluate(el => getComputedStyle(el).backgroundColor)
  assert.equal(background, 'rgb(255, 253, 248)')
  await button.locator('time').filter({ hasText: /^As of / }).waitFor()
  assert.equal(await ai.getAttribute('aria-current'), 'page')
  const top = await button.boundingBox()
  const chat = await page.getByRole('region', { name:'Desk Assistant', exact:true }).boundingBox()
  assert(top.y >= 0 && top.y + top.height <= chat.y && chat.y < page.viewportSize().height)
  await button.locator('.market-preview-summary').tap()
  const report = page.getByRole('region', { name:'Market analysis' })
  await report.locator('.analysis-stock').first().waitFor()
  const response = await page.request.get(new URL('/api/market-analysis', url).href)
  assert(response.ok())
  const { report: stored } = await response.json()
  const rows = report.locator('.analysis-stock')
  const symbols = () => rows.evaluateAll(items => items.map(item => item.dataset.analysisTicker))
  const ranked = stored.entries.map(row => row.ticker)
  const more = report.getByRole('button', { name: 'See more', exact: true })
  assert.deepEqual(await symbols(), ranked.slice(0, 10))
  if (ranked.length > 10) {
    await more.tap()
    assert.deepEqual(await symbols(), ranked)
  }
  assert.equal(await more.count(), 0)
  await report.getByRole('button', { name:'Market analysis settings' }).tap()
  await report.getByRole('textbox', { name:'Tickers to include' }).waitFor()
  await report.getByLabel('Run time 1', { exact:true }).waitFor()
  console.log(JSON.stringify({entry:await page.locator('script[type=module][src^="/assets/index-"]').getAttribute('src'), slot:stored.slot, tickers:stored.entries.length, background, upgraded:Boolean(priorHtml)}))
} finally {
  await browser.close()
}
