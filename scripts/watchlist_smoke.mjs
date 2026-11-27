import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const output = process.argv[2]
const stage = process.env.ARBITRADE_WATCHLIST_SMOKE_STAGE
const checks = []
const errors = []
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1560, height: 1024 } })
page.setDefaultTimeout(10000)
page.on('pageerror', err => errors.push(err.message))
const exactButton = name => page.getByRole('button', {name, exact: true})
const groups = page.locator('section.watch-group')
const sector = groups.nth(1)
const row = symbol => page.locator(`tr[data-symbol="${symbol}"]`)

const rosters = {
  'Technology/AI': 'AAPL AMD AMZN ANT AVGO CBRS CRWV FIG GOOG IBM META MSFT MU NFLX NVDA SMCI SPCX SYM TSLA UBER',
  Industrials: 'BA CAT DE EOSE GE LMT UPS WM',
  Energy: 'COP CVX MPC OXY VLO XOM',
  Financials: 'AXP BAC GS JPM MA V WFC',
  Healthcare: 'CVS JNJ LLY MRK MRNA PFE UNH',
}

async function checkLayout() {
  const watchTab = page.getByRole('tab', { name: 'Watchlist', exact: true })
  assert.equal(await page.getByRole('tab').first().getAttribute('aria-label'), 'Watchlist')
  await watchTab.click()
  await page.getByRole('heading', { name: 'Watchlist', exact: true }).waitFor()
  assert.equal(await groups.count(), 3)
  const columns = async group => (await group.getByRole('columnheader').allTextContents()).map(s => s.replace(/\s/g, ''))
  assert.deepEqual(await columns(groups.first()), ['Index','Level','ΔOpen','ΔPrev','Vol','RVOL'])
  assert.deepEqual(await columns(sector), ['Name','Price','ΔOpen','ΔPrev','Vol','RVOL'])
  assert.deepEqual(await columns(groups.last()), ['Ticker','Price','ΔOpen','ΔPrev','Vol','RVOL'])
  const names = group => group.locator('tbody tr').evaluateAll(rows => rows.map(tr => tr.cells[0].innerText.trim()))
  assert.deepEqual(await names(groups.first()), ['SPX','DJI','NDX','RUT'])
  assert.deepEqual(await names(groups.last()), ['SGOV','SPY'])
  for (const [name, roster] of Object.entries(rosters)) {
    const open = exactButton('Expand ' + name)
    if (await open.isVisible()) await open.click()
    const expected = roster.split(' ')
    const shown = await sector.locator('tr[data-symbol]').evaluateAll(rows => rows.map(tr => tr.dataset.symbol))
    assert.deepEqual(shown.slice(shown.indexOf(expected[0]), shown.indexOf(expected[0]) + expected.length), expected, name)
    await exactButton('Collapse ' + name).click()
    assert.equal(await row(expected[0]).count(), 0)
  }
  const energyPrice = row('XLE').locator('td').first()
  const originalChart = await page.locator('#chart-title').textContent()
  await energyPrice.click()
  assert.equal(await row('XOM').count(), 1)
  assert.equal(await page.locator('#chart-title').textContent(), originalChart)
  await row('XLE').locator('td').last().click()
  assert.equal(await row('XOM').count(), 0)
  await exactButton('Expand Technology/AI').click()
  const width = await page.locator('.study-rail').evaluate(el => el.getBoundingClientRect().width)
  assert(width < 470, `Rail too wide: ${width}px`)
  const fits = await groups.evaluateAll(items => items.every(el => el.querySelector('table').getBoundingClientRect().right <= el.getBoundingClientRect().right + 1))
  assert(fits, 'All six columns must fit')
  await page.screenshot({ path: resolve(output, 'watchlist-desktop.png') })
  checks.push(`Eye tab, headers, index and ETF order, five complete alphabetical rosters and six-column layout (${width}px)`)
}

async function checkChart(label, symbol, close) {
  await exactButton('Open ' + label + ' chart').click()
  await page.locator('#chart-title').filter({ hasText: symbol + ' · ' }).waitFor({ state: 'attached' })
  await page.waitForFunction(({ symbol, close }) => {
    const market = document.querySelector('.market-column')?.__vueParentComponent?.props.market
    return market?.symbol === symbol && market.latest?.close === close
  }, {symbol, close})
  assert.equal(await page.getByRole('textbox', { name: 'Ticker', exact: true }).inputValue(), symbol === '^GSPC' ? 'SPX' : symbol)
  checks.push(`${label} opened ${symbol} with its own recorded candle (${close})`)
}

async function checkFit(width, height) {
  await page.setViewportSize({width, height})
  await page.getByRole('tab', {name: 'Watchlist', exact: true}).click()
  const rail = page.locator('.study-rail')
  const sharedWidth = (await rail.boundingBox()).width
  const icons = page.locator('.rail-tabs button > :first-child')
  const positions = () => icons.evaluateAll(items => items.map(el => el.getBoundingClientRect().x))
  const initialPositions = await positions()
  for (const name of ['Indicators', 'Signals', 'Drawing Tools', 'AI', 'Watchlist']) {
    await page.getByRole('tab', {name, exact: true}).click()
    assert.equal((await rail.boundingBox()).width, sharedWidth)
    assert.deepEqual(await positions(), initialPositions)
  }
  const handle = await exactButton('Collapse sidebar').boundingBox()
  const panel = await rail.boundingBox()
  assert(width <= 700 ? handle.y >= panel.y + panel.height - 2 : handle.x >= panel.x + panel.width - 2)
  await exactButton('Collapse sidebar').click()
  await page.waitForFunction(() => {
    const panel = document.querySelector('.study-rail').getBoundingClientRect()
    const thickness = innerWidth <= 700 ? panel.height : panel.width
    return Math.abs(thickness - 4.6) < 0.02
  })
  assert.equal(await page.getByRole('tab', {name: 'Watchlist'}).count(), 0)
  const closedHandle = await exactButton('Expand sidebar').boundingBox()
  assert.equal(closedHandle.width, handle.width)
  assert.equal(closedHandle.height, handle.height)
  await exactButton('Expand sidebar').focus()
  await page.keyboard.press('Enter')
  await exactButton('Collapse sidebar').waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.watch-group')].every(group =>
    group.clientWidth > 0 && group.scrollWidth <= group.clientWidth + 1))
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  checks.push(`All five menus share a width and all table columns fit at viewport width ${width}px`)
}

async function checkQuotes() {
  const cells = symbol => row(symbol).locator('td').allTextContents()
  const format = (await cells('AMD')).map(value => value.trim())
  assert.deepEqual(format.slice(0, 3), ['105.00','+5.00%','-4.55%'])
  assert.equal(Number.parseFloat(format[3]), 1.5)
  assert(format[3].endsWith('M'))
  assert.equal(Number.parseFloat(format[4]), 1.5)
  assert.deepEqual(await cells('XLK'), format)
  assert.deepEqual((await cells('^GSPC')).slice(3), ['—','—'])
  assert.deepEqual(await cells('ANT'), Array(5).fill('—'))
  const cellColor = (symbol, i) => row(symbol).locator('td').nth(i).evaluate(el => getComputedStyle(el).backgroundColor)
  assert.notEqual(await cellColor('AMD', 1), await cellColor('AMD', 2))
  const request = '**/api/watchlist/quotes?**'
  const failed = page.waitForResponse(response => response.url().includes('/api/watchlist/quotes?') && response.status() === 503)
  await page.route(request, route => route.fulfill({status: 503}), {times: 1})
  await page.getByRole('tab', {name: 'Indicators', exact: true}).click()
  await page.getByRole('tab', {name: 'Watchlist', exact: true}).click()
  await failed
  assert.equal(await page.getByText(/Refresh delayed|^As of /).count(), 0)
  assert.deepEqual(await cells('AMD'), format)
  await page.waitForResponse(response => response.url().includes('/api/watchlist/quotes?') && response.ok(), {timeout: 20000})
  checks.push('A failed refresh preserved the quote cells, omitted the timestamp banner and recovered on retry')
  checks.push('Per-symbol price, both signed returns, 1.5M volume and 1.5× ten-session RVOL match fixture bars; index volume and unavailable stock are blank')
  await page.locator('#mode').selectOption('replay')
  await page.waitForFunction(() => [...document.querySelector('tr[data-symbol="AMD"]').querySelectorAll('td')].every(td => td.textContent === '—'))
  await page.locator('#mode').selectOption('live')
  await row('AMD').getByText('105.00', {exact: true}).waitFor()
  checks.push('Replay hides current-day watchlist quotes; Live restores them')
}

try {
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  await checkLayout()
  if (stage !== 'layout') {
    await checkChart('AMD', 'AMD', 151)
    await checkChart('SPX', '^GSPC', 5010)
    await checkChart('Energy', 'XLE', 57)
    await page.locator('.overlay-legend').getByText('30-week average', {exact: true}).waitFor()
    await page.locator('.overlay-legend').getByText('Relative strength · XLE / S&P 500', {exact: true}).waitFor()
    assert.equal(await page.locator('#chart-title').textContent(), 'XLE · 1w candles')
    // Nov 16 is the most recent completed fixture week. Its sector close is 56.75,
    // its 30 closes average 53.125 and the corresponding index close is 5010.
    await page.locator('.market-column').evaluate(el => {
      const market = el.__vueParentComponent.props.market
      market.pin(Date.parse('2026-11-16T14:30:00Z') / 1000)
    })
    await page.waitForFunction(() => {
      const studies = document.querySelector('.market-column').__vueParentComponent.props.market.chartStudies
      return studies.find(item => item.name === '30-week average')?.value === 53.125
        && studies.find(item => item.type === 'ratio')?.value === 56.75 / 5010
    })
    checks.push('Sector opens weekly and plotted 30-week mean and S&P 500 relative strength match completed fixture closes')
    await checkChart('SGOV', 'SGOV', 101)
  }
  if (stage === 'quotes') {
    await row('AMD').getByText('105.00', {exact: true}).waitFor()
    await checkQuotes()
    await checkChart('Energy', 'XLE', 57)
    await page.setViewportSize({width: 1560, height: 1120})
    await page.locator('#rail-content').evaluate(el => el.scrollTop = 0)
    await page.getByRole('heading', {name: 'Watchlist', exact: true}).scrollIntoViewIfNeeded()
    await page.screenshot({path: resolve(output, 'watchlist-desktop.png')})
    await checkFit(1200, 900)
    await checkFit(390, 844)
    await page.screenshot({path: resolve(output, 'watchlist-phone.png')})
    await checkChart('AMD', 'AMD', 151)
    await page.waitForFunction(() => {
      const rect = document.querySelector('.chart').getBoundingClientRect()
      return rect.height > 50 && rect.top < innerHeight && rect.bottom > 0
    })
    checks.push('Phone ticker selection brings the main chart into view')
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({stage, checks}))
} catch (error) {
  await page.screenshot({path: resolve(output, 'failure.png')}).catch(() => {})
  throw error
} finally {
  await browser.close()
}
