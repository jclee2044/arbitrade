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

async function checkSingleLineCells() {
  // Use a separate page so wide sample values never replace quotes in screenshots or data checks.
  const sample = await browser.newPage({viewport: {width: 1560, height: 900}, reducedMotion: 'reduce'})
  try {
    await sample.route('**/api/watchlist/quotes?**', route => {
      const symbols = new URL(route.request().url()).searchParams.get('symbols').split(',')
      const quotes = Object.fromEntries(symbols.map(symbol => [symbol, {
        price: symbol.startsWith('^') ? 51082.95 : symbol === 'NVDA' ? 1728.24 : 155.79,
        openChange: 123.45, previousChange: -99.99, volume: 583600000, rvol: 19.71,
      }]))
      return route.fulfill({json: {status: 'ready', quotes}})
    })
    await sample.goto(page.url())
    await sample.getByText('1,728.24', {exact: true}).waitFor()
    for (const name of Object.keys(rosters)) {
      const expand = sample.getByRole('button', {name: 'Expand ' + name, exact: true})
      if (await expand.isVisible()) await expand.click()
    }
    const expectedStocks = Object.values(rosters).flatMap(list => list.split(' '))
    const stocks = sample.locator('.watch-child')
    assert.deepEqual(await stocks.evaluateAll(rows => rows.map(row => row.dataset.symbol)), expectedStocks)
    await sample.waitForFunction(() => [...document.querySelectorAll('.watch-child td:first-of-type')].every(cell => cell.textContent !== '—'))
    for (const width of [1560, 1471, 1200, 768, 390, 320]) {
      await sample.setViewportSize({width, height: 900})
      await sample.evaluate(() => document.fonts.ready)
      const issues = await sample.locator('.watch-group table').evaluateAll(tables => {
        const result = []
        for (const table of tables) {
          const group = table.parentElement
          const frame = group.getBoundingClientRect()
          if (group.scrollWidth > group.clientWidth + 1) result.push('Table requires horizontal scrolling')
          for (const row of table.rows) {
            if (row.cells.length !== 6) result.push('Missing column')
            for (const cell of row.cells) {
              // Measure glyphs, including button text and any separate lines around a break.
              const bounds = cell.getBoundingClientRect()
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
              const range = document.createRange()
              const ink = []
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.textContent.trim()) continue
                range.selectNodeContents(node)
                ink.push(...Array.from(range.getClientRects()).filter(rect => rect.width > 0))
              }
              if (!ink.length || Math.min(...ink.map(rect => rect.bottom)) <= Math.max(...ink.map(rect => rect.top))
                || ink.some(rect => rect.left < Math.max(bounds.left, frame.left) - 1
                  || rect.right > Math.min(bounds.right, frame.right) + 1)
                || cell.scrollWidth > cell.clientWidth + 1) {
                result.push(cell.textContent)
              }
            }
          }
        }
        return result
      })
      assert.deepEqual(issues, [], 'Wrapped or clipped watchlist cell at ' + width + 'px')
    }
    checks.push(`All five sectors expanded together: ${expectedStocks.length} ticker rows, sector summaries, Market and Benchmark ETFs fit all six columns on one line without horizontal scrolling at six widths from 320 to 1560 px`)
  } finally {
    await sample.close()
  }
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

async function checkLiveTicks() {
  const endpoint = '/api/watchlist/quotes?'
  const amd = row('AMD')
  const cells = amd.locator('td')
  const changeCell = cells.nth(2)
  const color = () => changeCell.evaluate(el => getComputedStyle(el).backgroundColor)
  const requests = []
  page.on('request', request => {
    if (request.url().includes(endpoint)) requests.push(request)
  })
  await amd.getByText('105.00', {exact: true}).waitFor()
  for (const [move, price, open, prev, volume, colorClass] of [
    ['up', '111.10', '+11.10%', '+1.00%', '120K', 'watch-gain-3'],
    ['down', '98.90', '-1.10%', '-10.09%', '140K', 'watch-loss-4'],
  ]) {
    const before = await color()
    const sent = await page.request.post(new URL('/api/fixture/watchlist/tick/' + move, page.url()).href)
    assert(sent.ok())
    await amd.getByText(price, {exact: true}).waitFor({timeout: 5000})
    assert.deepEqual((await cells.allTextContents()).slice(0,4), [price, open, prev, volume])
    assert.equal(await changeCell.getAttribute('class'), colorClass)
    assert.notEqual(await color(), before)
  }
  checks.push('Two injected Yahoo-format AMD updates reached the watchlist through the quote endpoint and automatically changed displayed price, both returns, cumulative volume and cell shading')

  async function expectPollingPaused() {
    const before = requests.length
    await page.waitForTimeout(1800)
    assert.equal(requests.length, before, 'Inactive watchlist should stop requesting open-session quotes')
  }
  await page.getByRole('tab', {name: 'Indicators', exact: true}).click()
  await expectPollingPaused()
  await page.getByRole('tab', {name: 'Watchlist', exact: true}).click()
  await page.locator('#mode').selectOption('replay')
  await page.waitForFunction(() => [...document.querySelector('tr[data-symbol="AMD"]').querySelectorAll('td')].every(td => td.textContent === '—'))
  await expectPollingPaused()
  const resumed = page.waitForResponse(response => response.url().includes(endpoint) && response.ok())
  await page.locator('#mode').selectOption('live')
  await resumed
  await amd.getByText('98.90', {exact: true}).waitFor()
  checks.push('Open-session quote requests pause outside Watchlist and in Replay, then resume in Live mode')
}

try {
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  if (stage === 'live') await checkLiveTicks()
  else {
    await checkLayout()
    await checkSingleLineCells()
  }
  if (stage === 'chart' || stage === 'quotes') {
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
