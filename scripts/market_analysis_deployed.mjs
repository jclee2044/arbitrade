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
  const watchlist = page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Watchlist' })
  await watchlist.tap()
  const button = page.getByRole('button', { name: 'Market analysis', exact: true })
  if (priorHtml) {
    const oldEntry = await page.locator('script[type=module][src]').getAttribute('src')
    const touch = await page.context().newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:160,y:22}]})
    await touch.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:160,y:130}]})
    await page.getByText('Release to refresh').waitFor()
    await touch.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]})
    await page.waitForFunction(old => document.querySelector('script[type=module][src]')?.getAttribute('src') !== old, oldEntry)
    await page.waitForLoadState('domcontentloaded')
  }
  await button.waitFor()
  const background = await button.evaluate(el => getComputedStyle(el).backgroundColor)
  assert.equal(background, await page.locator('.masthead').evaluate(el => getComputedStyle(el).backgroundColor))
  assert.equal(await button.evaluate(el => getComputedStyle(el).color), 'rgb(250, 248, 242)')
  assert.equal(await watchlist.getAttribute('aria-current'), 'page')
  const top = await button.boundingBox()
  const table = await page.getByRole('heading', { name:'Market', exact:true }).boundingBox()
  assert(top.y >= 0 && top.y + top.height <= table.y && table.y < page.viewportSize().height)
  await button.tap()
  const report = page.getByRole('region', { name:'Market analysis' })
  await report.locator('.analysis-stock').first().waitFor()
  const response = await page.request.get(new URL('/api/market-analysis', url).href)
  assert(response.ok())
  const { report: stored } = await response.json()
  assert.equal(await report.locator('.analysis-stock').count(), stored.entries.length)
  await report.getByRole('button', { name:'Edit tickers' }).tap()
  assert(await report.getByRole('textbox', { name:'Tickers to include' }).isVisible())
  console.log(JSON.stringify({entry:await page.locator('script[type=module][src]').getAttribute('src'), slot:stored.slot, tickers:stored.entries.length, background, upgraded:Boolean(priorHtml)}))
} finally {
  await browser.close()
}
