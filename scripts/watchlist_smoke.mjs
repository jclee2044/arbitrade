import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const output = process.argv[2]
const stage = process.env.ARBITRADE_WATCHLIST_SMOKE_STAGE
const servedRowActions = process.env.ARBITRADE_WATCHLIST_SERVED_ROW_ACTIONS === '1'
const checks = []
const errors = []
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1560, height: 1024 } })
page.setDefaultTimeout(10000)
page.on('pageerror', err => errors.push(err.message))
const exactButton = name => page.getByRole('button', {name, exact: true})
const groups = page.locator('section.watch-group')
const rosterGroups = groups.filter({ hasNot: page.getByRole('heading', { name: 'Starred', exact: true }) })
const sector = page.getByRole('region', { name: 'Sector', exact: true })
const row = symbol => rosterGroups.locator(`tr[data-symbol="${symbol}"]`)

const rosters = {
  'Tech/AI': 'AAPL AMD AMZN ANT AVGO CBRS CRWV FIG GOOG IBM META MSFT MU NFLX NVDA SMCI SPCX TSLA UBER',
  Industrials: 'BA CAT DE EOSE GE LMT UPS WM',
  Financials: 'AXP BAC GS JPM MA V WFC',
  Healthcare: 'CVS JNJ MRK MRNA PFE UNH',
}

async function checkSectorToggleAlignment(toggle, expands) {
  const geometry = await toggle.evaluate(button => {
    const rect = el => el.getBoundingClientRect().toJSON()
    return {
      button: rect(button),
      header: rect(button.parentElement),
      frame: rect(button.closest('.watch-group')),
      icon: rect(button.querySelector('svg')),
      path: button.querySelector('path').getAttribute('d'),
      isPhone: matchMedia('(max-width: 700px)').matches,
      color: getComputedStyle(button).color,
      headingColor: getComputedStyle(button.parentElement.querySelector('h3')).color,
    }
  })
  const {button, header, frame, icon, path, isPhone, color, headingColor} = geometry
  const centerX = rect => rect.x + rect.width / 2
  const centerY = rect => rect.y + rect.height / 2
  assert.deepEqual([button.width, button.height], isPhone ? [44, 36] : [18, 18])
  assert(Math.abs(centerY(button) - centerY(header)) < 0.02, 'Center the button in the header row')
  assert.equal(frame.right - button.right, isPhone ? 4 : 5)
  if (isPhone) assert.equal(color, headingColor, 'Use the Sector heading color on the phone background')
  assert.deepEqual([icon.width, icon.height], [14, 14])
  assert.equal(path, expands ? 'm7 10 5-5 5 5m-10 4 5 5 5-5' : 'm7 4 5 5 5-5m-10 16 5-5 5 5')
  assert(Math.abs(centerX(icon) - centerX(button)) < 0.02, 'Center the icon horizontally')
  assert(Math.abs(centerY(icon) - centerY(button)) < 0.02, 'Center the icon vertically')
}

async function checkMobileSectorToggle() {
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
  })
  try {
    await phone.goto(page.url())
    await phone.getByRole('navigation', { name: 'Mobile workspace' })
      .getByRole('button', { name: 'Watchlist', exact: true }).tap()
    await phone.getByRole('heading', { name: 'Market', exact: true }).waitFor()
    assert.equal(await phone.getByRole('heading', { name: 'Watchlist', exact: true }).count(), 0)
    checks.push('Phone Watchlist starts with Market and desktop keeps the Watchlist heading')
    const sectors = phone.getByRole('region', { name: 'Sector', exact: true })
    const expand = sectors.getByRole('button', { name: 'Expand all sectors', exact: true })
    const collapse = sectors.getByRole('button', { name: 'Collapse all sectors', exact: true })
    await checkSectorToggleAlignment(expand, true)
    await expand.tap()
    await checkSectorToggleAlignment(collapse, false)
    assert.equal(await sectors.locator('.watch-child').count(), Object.values(rosters).join(' ').split(' ').length)
    await collapse.tap()
    await checkSectorToggleAlignment(expand, true)
    assert.equal(await sectors.locator('.watch-child').count(), 0)
    checks.push('Touch Watchlist shows outward and inward chevrons and taps expand and collapse all sector rows')
    await sectors.getByRole('button', { name: 'Expand Tech/AI', exact: true }).tap()
    await phone.getByRole('button', { name: 'Open AMD chart', exact: true }).tap()
    await phone.locator('#chart-title').filter({ hasText: 'AMD · ' }).waitFor()
    assert.equal(await phone.getByRole('navigation', { name: 'Mobile workspace' })
      .getByRole('button', { name: 'Chart', exact: true }).getAttribute('aria-current'), 'page')
    checks.push('Phone ticker selection opens the Chart tab for AMD')
  } finally {
    await phone.close()
  }
}

async function checkLayout() {
  const watchTab = page.getByRole('tab', { name: 'Watchlist', exact: true })
  assert.equal(await page.getByRole('tab').first().getAttribute('aria-label'), 'Watchlist')
  await watchTab.click()
  await page.getByRole('heading', { name: 'Watchlist', exact: true }).waitFor()
  assert.deepEqual(await groups.evaluateAll(items => items.map(group => group.getAttribute('aria-label'))),
    ['Market', 'Starred', 'Sector', 'Benchmark ETFs'])
  const columns = async group => (await group.getByRole('columnheader').allTextContents()).map(s => s.replace(/\s/g, ''))
  assert.deepEqual(await columns(groups.first()), ['Index','Level','ΔOpen','ΔPrev','Vol','RVOL'])
  assert.deepEqual(await columns(sector), ['Name','Price','ΔOpen','ΔPrev','Vol','RVOL'])
  assert.deepEqual(await columns(groups.last()), ['Ticker','Price','ΔOpen','ΔPrev','Vol','RVOL'])
  const names = group => group.locator('tbody tr').evaluateAll(rows => rows.map(tr => tr.cells[0].innerText.trim()))
  assert.deepEqual(await names(groups.first()), ['SPX','DJI','NDX','RUT'])
  assert.deepEqual(await names(groups.last()), ['SGOV','SPY'])
  const expandAll = sector.getByRole('button', {name: 'Expand all sectors', exact: true})
  const collapseAll = sector.getByRole('button', {name: 'Collapse all sectors', exact: true})
  const sectorArrows = sector.locator('.watch-arrow')
  const states = () => sectorArrows.evaluateAll(arrows => arrows.map(arrow => arrow.getAttribute('aria-expanded')))
  assert((await states()).includes('true') && (await states()).includes('false'))
  await checkSectorToggleAlignment(expandAll, true)
  await expandAll.click()
  await checkSectorToggleAlignment(collapseAll, false)
  assert.deepEqual(await states(), Object.keys(rosters).map(() => 'true'))
  assert.equal(await sector.locator('.watch-child').count(), Object.values(rosters).join(' ').split(' ').length)
  for (const symbol of ['SYM', 'LLY', 'XLE', 'COP', 'CVX', 'MPC', 'OXY', 'VLO', 'XOM']) {
    assert.equal(await row(symbol).count(), 0, `${symbol} should be absent with every sector expanded`)
  }
  checks.push('Nine removed symbols are absent with all four sectors expanded')
  await exactButton('Collapse Industrials').click()
  await expandAll.waitFor()
  await exactButton('Expand Industrials').click()
  await collapseAll.waitFor()
  await collapseAll.press('Enter')
  await expandAll.waitFor()
  assert.deepEqual(await states(), Object.keys(rosters).map(() => 'false'))
  assert.equal(await sector.locator('.watch-child').count(), 0)
  await expandAll.click()
  assert.deepEqual(await states(), Object.keys(rosters).map(() => 'true'))
  await collapseAll.click()
  checks.push('Sector bulk toggle expands all from mixed and collapsed states, collapses all by keyboard, and follows individual arrows')
  for (const [name, roster] of Object.entries(rosters)) {
    assert.equal(await sector.getByRole('button', { name: 'Open ' + name + ' chart', exact: true }).innerText(), name)
    const open = exactButton('Expand ' + name)
    if (await open.isVisible()) await open.click()
    const expected = roster.split(' ')
    const shown = await sector.locator('tr[data-symbol]').evaluateAll(rows => rows.map(tr => tr.dataset.symbol))
    assert.deepEqual(shown.slice(shown.indexOf(expected[0]), shown.indexOf(expected[0]) + expected.length), expected, name)
    await exactButton('Collapse ' + name).click()
    assert.equal(await row(expected[0]).count(), 0)
  }
  const industrialPrice = row('XLI').locator('td').first()
  const originalChart = await page.locator('#chart-title').textContent()
  await industrialPrice.click()
  assert.equal(await row('BA').count(), 1)
  assert.equal(await page.locator('#chart-title').textContent(), originalChart)
  await row('XLI').locator('td').last().click()
  assert.equal(await row('BA').count(), 0)
  await exactButton('Expand Tech/AI').click()
  const width = await page.locator('.study-rail').evaluate(el => el.getBoundingClientRect().width)
  assert(width < 470, `Rail too wide: ${width}px`)
  const fits = await groups.locator('table').evaluateAll(tables => tables.every(table =>
    table.getBoundingClientRect().right <= table.closest('.watch-group').getBoundingClientRect().right + 1))
  assert(fits, 'All six columns must fit')
  await page.screenshot({ path: resolve(output, 'watchlist-desktop.png') })
  checks.push(`Eye tab, headers, index and ETF order, four complete alphabetical rosters and six-column layout (${width}px)`)
}

async function checkStarred() {
  const url = page.url()
  const key = 'arbitrade.mobile.favorites.v1'
  const region = browserPage => browserPage.getByRole('region', { name: 'Starred', exact: true })
  const saved = async browserPage => {
    const response = await browserPage.request.get(new URL('/api/starred-charts', url).href)
    assert(response.ok(), 'The API must return the shared Starred list')
    return response.json()
  }
  const starAppearance = async (star, filled) => {
    const { background, fill, stroke } = await star.evaluate(button => {
      const icon = getComputedStyle(button.querySelector('svg path'))
      return { background: getComputedStyle(button).backgroundColor, fill: icon.fill, stroke: icon.stroke }
    })
    assert.equal(fill, filled ? stroke : 'none', 'Only starred charts should have a filled star')
    return background
  }
  const confirmRemoval = async (browserPage, action, symbol, accept) => {
    const prompt = browserPage.waitForEvent('dialog', { timeout: 10000 }).then(async dialog => {
      const message = dialog.message()
      await (accept ? dialog.accept() : dialog.dismiss())
      assert.equal(dialog.type(), 'confirm')
      assert.equal(message, 'Remove ' + symbol + ' from Starred?')
    })
    await Promise.all([prompt, action()])
  }
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    await desktop.goto(url)
    const starred = region(desktop)
    const openAMD = starred.getByRole('button', { name: 'Open AMD chart' })
    await starred.getByText('Star a chart to add it here.').waitFor()
    await desktop.getByRole('button', { name: 'Open AMD chart' }).click()
    const star = desktop.getByRole('button', { name: 'Star AMD', exact: true })
    const background = await starAppearance(star, false)
    await star.click()
    await openAMD.waitFor()
    assert.equal(await starAppearance(star, true), background, 'Starring should keep the desktop button background')
    await desktop.getByRole('button', { name: 'Collapse Tech/AI' }).click()
    await openAMD.waitFor()
    if (stage === 'quotes') await starred.getByText('105.00', { exact: true }).waitFor()
    assert.deepEqual(await saved(desktop), ['AMD'])
    await desktop.reload()
    await desktop.getByRole('button', { name: 'Star AMD', pressed: true }).waitFor()
    const rowActions = desktop.getByRole('group', { name: 'Starred actions' })
    await openAMD.click({ button: 'right' })
    assert.equal(await rowActions.count(), Number(servedRowActions), 'Right-click should preserve the release’s row actions')
    await desktop.keyboard.press('Escape')
    await openAMD.press('Shift+F10')
    assert.equal(await rowActions.count(), Number(servedRowActions), 'Shift+F10 should preserve the release’s row actions')
    await desktop.keyboard.press('Escape')
    await openAMD.press('Enter')
    assert.deepEqual(await saved(desktop), ['AMD'])
    await confirmRemoval(desktop, () => star.click(), 'AMD', false)
    assert.equal(await star.getAttribute('aria-pressed'), 'true')
    await openAMD.waitFor()
    await confirmRemoval(desktop, () => star.click(), 'AMD', true)
    await starred.getByText('Star a chart to add it here.').waitFor()
    await desktop.reload()
    assert.equal(await star.getAttribute('aria-pressed'), 'false')
    assert.deepEqual(await saved(desktop), [])
    if (stage === 'quotes') {
      const ticker = desktop.getByRole('textbox', { name: 'Ticker', exact: true })
      await ticker.fill('LAES')
      await ticker.press('Enter')
      await desktop.getByRole('button', { name: 'Star LAES', exact: true }).click()
      const custom = starred.locator('tr[data-symbol="LAES"]')
      const verifyQuote = async () => {
        await custom.getByText('1.50×', { exact: true }).waitFor()
        assert.deepEqual(await custom.locator('td').allTextContents(), ['5.25', '+5.00%', '+5.00%', '1.5M', '1.50×'])
        assert.deepEqual(await saved(desktop), ['LAES'])
      }
      await verifyQuote()
      await desktop.reload()
      await verifyQuote()
      checks.push('Starring a ticker outside the roster fills all five cells and keeps doing so after a reload')
    }
    await desktop.evaluate(key => localStorage.setItem(key, JSON.stringify({ LAES: true, '^GSPC': false })), key)
    await desktop.reload()
    await desktop.waitForFunction(key => localStorage.getItem(key) === null, key)
    assert.deepEqual(await saved(desktop), ['LAES', '^GSPC'])
    checks.push('Desktop Starred persists across reload and removes tickers through the chart star')
    checks.push('Desktop chart star fills without changing the button background')
    if (stage === 'quotes') checks.push('Starred retains the AMD quote after Tech/AI collapses')
  } finally {
    await desktop.close()
  }

  const phone = await browser.newPage({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true })
  const observer = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    await observer.goto(url)
    await phone.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({ AMD: true, IBM: true }))
    }, key)
    await phone.goto(url)
    const nav = name => phone.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name, exact: true })
    await nav('Watchlist').tap()
    const starred = region(phone)
    assert.deepEqual(await phone.locator('section.watch-group').evaluateAll(items => items.map(group => group.getAttribute('aria-label'))),
      ['Market', 'Starred', 'Sector', 'Benchmark ETFs'])
    const openAMD = starred.getByRole('button', { name: 'Open AMD chart' })
    const openLAES = starred.getByRole('button', { name: 'Open LAES chart' })
    await openLAES.scrollIntoViewIfNeeded()
    assert.deepEqual(await saved(phone), ['LAES', '^GSPC', 'IBM'])
    await openAMD.waitFor({ state: 'hidden' })
    await region(observer).getByRole('button', { name: 'Open IBM chart' }).waitFor()
    const box = await openLAES.boundingBox()
    const x = box.x + 94
    const y = box.y + box.height / 2
    const session = await phone.context().newCDPSession(phone)
    for (const [type, touchPoints] of [
      ['touchStart', [{ x, y }]],
      ['touchMove', [{ x: x - 39, y }]],
      ['touchMove', [{ x: x - 78, y }]],
      ['touchEnd', []],
    ]) await session.send('Input.dispatchTouchEvent', { type, touchPoints })
    const swipeRemove = starred.getByRole('button', { name: 'Remove', exact: true })
    assert.equal(await swipeRemove.count(), Number(servedRowActions), 'A left swipe should preserve the release’s row actions')
    assert.equal(await nav('Watchlist').getAttribute('aria-current'), 'page')
    assert.equal(await phone.evaluate(key => localStorage.getItem(key), key), null)

    if (servedRowActions) await openLAES.press('Enter')
    else await openLAES.tap()
    const star = phone.getByRole('button', { name: 'Star LAES', exact: true })
    assert(await phone.getByRole('button', { name: 'Chart alerts for LAES' }).isEnabled())
    await confirmRemoval(phone, () => star.tap(), 'LAES', false)
    assert.equal(await star.getAttribute('aria-pressed'), 'true')
    await confirmRemoval(phone, () => star.tap(), 'LAES', true)
    await phone.getByRole('button', { name: 'Star LAES', pressed: false }).waitFor()
    const background = await starAppearance(star, false)
    await nav('Watchlist').tap()
    await openLAES.waitFor({ state: 'hidden' })
    await region(observer).getByRole('button', { name: 'Open LAES chart' }).waitFor({ state: 'hidden' })
    assert.deepEqual(await saved(phone), ['^GSPC', 'IBM'])
    await nav('Chart').tap()
    await star.tap()
    await phone.getByRole('button', { name: 'Star LAES', pressed: true }).waitFor()
    assert.equal(await starAppearance(star, true), background, 'Starring should keep the phone button background')
    await nav('Watchlist').tap()
    await openLAES.waitFor()
    await region(observer).getByRole('button', { name: 'Open LAES chart' }).waitFor()
    assert.deepEqual(new Set(await saved(phone)), new Set(['LAES', '^GSPC', 'IBM']))
    if (servedRowActions) {
      await region(observer).getByRole('button', { name: 'Open LAES chart' }).click({ button: 'right' })
      await confirmRemoval(observer, () => observer.getByRole('button', { name: 'Delete', exact: true }).click(), 'LAES', true)
      await openLAES.waitFor({ state: 'hidden' })
      assert.deepEqual(await saved(phone), ['^GSPC', 'IBM'])
    }
    checks.push('Independent desktop and phone profiles merge legacy tickers without restoring removals and sync phone edits to the open desktop')
    checks.push('Phone Starred survives a left swipe, opens the chart on tap, and supports removing and re-adding via the chart star')
    checks.push('Phone chart star fills without changing the button background')
  } finally {
    await phone.close()
    await observer.close()
  }
}

async function checkChart(label, symbol, close) {
  await rosterGroups.getByRole('button', { name: 'Open ' + label + ' chart', exact: true }).click()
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
  for (const name of ['Indicators', 'Drawing Tools', 'AI', 'Watchlist']) {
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
    await sample.routeWebSocket('**/api/watchlist/stream?**', ws => ws.close())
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
    await sample.getByRole('button', {name: 'Expand all sectors', exact: true}).click()
    const expectedStocks = Object.values(rosters).flatMap(list => list.split(' '))
    const stocks = sample.locator('.watch-child')
    assert.deepEqual(await stocks.evaluateAll(rows => rows.map(row => row.dataset.symbol)), expectedStocks)
    await sample.waitForFunction(() => [...document.querySelectorAll('.watch-child td:first-of-type')].every(cell => cell.textContent !== '—'))
    for (const width of [1560, 1471, 1200, 768, 390, 320]) {
      await sample.setViewportSize({width, height: 900})
      if (width === 390) {
        await sample.getByRole('navigation', { name: 'Mobile workspace' })
          .getByRole('button', { name: 'Watchlist', exact: true }).click()
        const expand = sample.getByRole('button', {name: 'Expand all sectors', exact: true})
        if (await expand.isVisible()) await expand.click()
      }
      await sample.evaluate(() => document.fonts.ready)
      await checkSectorToggleAlignment(sample.getByRole('button', {name: 'Collapse all sectors', exact: true}), false)
      const issues = await sample.locator('.watch-group table').evaluateAll(tables => {
        const result = []
        const phone = matchMedia('(max-width: 700px)').matches
        for (const table of tables) {
          const group = table.parentElement
          const frame = group.getBoundingClientRect()
          if (!phone && group.scrollWidth > group.clientWidth + 1) result.push('Table requires horizontal scrolling')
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
                || ink.some(rect => rect.left < (phone ? bounds.left : Math.max(bounds.left, frame.left)) - 1
                  || rect.right > (phone ? bounds.right : Math.min(bounds.right, frame.right)) + 1)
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
    checks.push(`All four sectors expanded together: ${expectedStocks.length} ticker rows and all six columns remain single line from 320 to 1560 px, with scrolling confined to phone tables`)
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
  await page.routeWebSocket('**/api/watchlist/stream?**', ws => ws.close())
  const failed = page.waitForResponse(response => response.url().includes('/api/watchlist/quotes?') && response.status() === 503)
  await page.route(request, route => route.fulfill({status: 503}), {times: 1})
  await page.getByRole('tab', {name: 'Indicators', exact: true}).click()
  await page.getByRole('tab', {name: 'Watchlist', exact: true}).click()
  await failed
  await row('AMD').getByRole('img', {name: /Quote connection lost/}).waitFor()
  assert.equal(await page.getByText(/Refresh delayed|^As of /).count(), 0)
  assert.deepEqual(await cells('AMD'), format)
  await page.waitForResponse(response => response.url().includes('/api/watchlist/quotes?') && response.ok(), {timeout: 20000})
  checks.push('A failed refresh preserved the quote cells, omitted the timestamp banner and recovered on retry')
  checks.push('AMD and XLK show 1.50× RVOL using an older complete session in place of a recent volume gap; returns and volume match and unavailable data displays dashes')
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
  checks.push('Two injected Yahoo-format AMD ticks updated the displayed price, both returns, cumulative volume and cell shading')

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
  const resumed = page.waitForEvent('websocket', ws => ws.url().includes('/api/watchlist/stream?'))
  await page.locator('#mode').selectOption('live')
  await resumed
  await amd.getByText('98.90', {exact: true}).waitFor()
  checks.push('Open-session quote requests pause outside Watchlist and in Replay, then resume in Live mode')
}

try {
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  if (stage === 'live') await checkLiveTicks()
  else if (stage === 'starred') await checkStarred()
  else {
    await checkLayout()
    await checkSingleLineCells()
    await checkMobileSectorToggle()
    await checkStarred()
  }
  if (stage === 'chart' || stage === 'quotes') {
    await checkChart('AMD', 'AMD', 151)
    await checkChart('SPX', '^GSPC', 5010)
    await checkChart('Industrials', 'XLI', 57)
    await page.locator('.overlay-legend').getByText('30-week average', {exact: true}).waitFor()
    await page.locator('.overlay-legend').getByText('Relative strength · XLI / S&P 500', {exact: true}).waitFor()
    assert.equal(await page.locator('#chart-title').textContent(), 'XLI · 1w candles')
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
    await checkChart('Industrials', 'XLI', 57)
    await page.setViewportSize({width: 1560, height: 1120})
    await page.locator('#rail-content').evaluate(el => el.scrollTop = 0)
    await page.getByRole('heading', {name: 'Watchlist', exact: true}).scrollIntoViewIfNeeded()
    await page.screenshot({path: resolve(output, 'watchlist-desktop.png')})
    await checkFit(1200, 900)
    await page.setViewportSize({width: 390, height: 844})
    await page.getByRole('navigation', { name: 'Mobile workspace' })
      .getByRole('button', { name: 'Watchlist', exact: true }).click()
    await page.screenshot({path: resolve(output, 'watchlist-phone.png')})
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({stage, checks}))
} catch (error) {
  await page.screenshot({path: resolve(output, 'failure.png')}).catch(() => {})
  throw error
} finally {
  await browser.close()
}
