import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { checkTouchCrosshair } from './touch_crosshair_smoke.mjs'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true,
  ignoreDefaultArgs: ['--hide-scrollbars'] })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
const button = name => page.getByRole('button', { name, exact: true })
const nav = name => page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name, exact: true })
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  const fixtureApi = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT
  const fixtureUi = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
  // The initial HTML still identifies the app before any browser script runs.
  const openingPage = await browser.newPage({ javaScriptEnabled: false })
  await openingPage.goto(fixtureUi)
  await openingPage.reload()
  assert(await openingPage.getByRole('heading', { name: 'Opening Arbitrade' }).isVisible())
  assert(await openingPage.locator('.opening-emblem img').isVisible())
  const wheelAsset = await openingPage.request.get(fixtureUi + '/brand/reload-wheel.svg')
  assert(wheelAsset.ok())
  assert.equal((await wheelAsset.text()).match(/<path /g)?.length, 12)
  await openingPage.close()
  const desktopContext = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const desktop = await desktopContext.newPage()
  await desktop.goto(fixtureUi)
  const desktopStudies = desktop.locator('.overlay-legend .study-key')
  await desktop.waitForFunction(() => document.querySelector('.market-column')?.__vueParentComponent.props.market.chartVerified)
  assert.equal(await desktop.locator('.chart a[href*="tradingview.com"]').count(), 0, 'Desktop chart should open without the TradingView logo')
  assert.deepEqual(await desktopStudies.allTextContents(), ['SMA 200 · 1D'])
  assert.equal(await desktop.locator('[data-frame="1d"]').getAttribute('aria-pressed'), 'true')
  const desktopTicker = desktop.getByRole('textbox', { name: 'Ticker' })
  await desktopTicker.click()
  await desktop.keyboard.type('msft')
  assert.equal(await desktopTicker.inputValue(), 'MSFT')
  await desktopTicker.press('Enter')
  assert.equal(await desktopTicker.evaluate(el => el.matches(':focus')), false, 'Enter should exit desktop ticker editing')
  await desktop.keyboard.type('x')
  assert.equal(await desktopTicker.inputValue(), 'MSFT')
  assert.equal(await desktop.evaluate(() => localStorage.getItem('arbitrade.lastLiveSymbol')), 'MSFT')
  await desktop.getByRole('heading', { name: /Microsoft/i }).waitFor()
  await desktopTicker.click()
  await desktopTicker.press('Backspace')
  assert.equal(await desktopTicker.inputValue(), '')
  await desktopTicker.press('Enter')
  assert.equal(await desktopTicker.evaluate(el => el.matches(':focus')), false)
  assert.equal(await desktopTicker.inputValue(), 'MSFT')
  await desktop.getByRole('tab', { name: 'Indicators', exact: true }).click()
  await desktop.getByText('Feed details', { exact: true }).click()
  const chartCredit = desktop.getByRole('link', { name: 'TradingView, Inc.' })
  assert(await chartCredit.isVisible())
  assert.equal(await chartCredit.getAttribute('href'), 'https://www.tradingview.com/')
  const desktopEma = desktop.getByRole('button', { name: 'EMA 30 · 1m', exact: true })
  await desktop.waitForFunction(() => document.querySelector('.market-column')?.__vueParentComponent.props.market.chartVerified)
  assert.equal(await desktopEma.getAttribute('aria-pressed'), 'false')
  await desktopEma.click()
  await desktopStudies.filter({ hasText: 'EMA 30 · 1m' }).waitFor()
  await desktop.close()
  const reopened = await desktopContext.newPage()
  const liveSymbols = []
  reopened.on('websocket', ws => {
    const url = new URL(ws.url())
    if (url.pathname === '/api/live') liveSymbols.push(url.searchParams.get('symbol'))
  })
  await reopened.goto(fixtureUi)
  const reopenedTicker = reopened.getByRole('textbox', { name: 'Ticker' })
  await reopened.getByRole('heading', { name: /Microsoft/i }).waitFor()
  await reopened.waitForFunction(() => document.querySelector('.market-column')?.__vueParentComponent.props.market.chartVerified)
  assert.equal(await reopenedTicker.inputValue(), 'MSFT')
  assert.equal(liveSymbols[0], 'MSFT')
  assert.deepEqual((await reopened.locator('.overlay-legend .study-key').allTextContents()).sort(), ['EMA 30 · 1m', 'SMA 200 · 1D'])
  await reopenedTicker.click()
  await reopened.keyboard.type('aapl')
  assert.equal(await reopenedTicker.inputValue(), 'AAPL')
  await desktopContext.close()
  await page.goto(fixtureUi)
  await page.locator('.chart canvas').first().waitFor()
  assert.equal(await page.locator('.app-brand img').getAttribute('src'), '/brand/arbitrade-wordmark-on-emerald.svg')
  const diamond = nav('AI').locator('img')
  for (const [motion, asset] of [['reduce', 'arbitrade-diamond.svg'], ['no-preference', 'arbitrade-diamond-spin.png']]) {
    await page.emulateMedia({ reducedMotion: motion })
    await page.waitForFunction(({ img, asset }) => img.complete && img.naturalWidth > 0 && img.currentSrc.endsWith('/' + asset),
      { img: await diamond.elementHandle(), asset })
  }
  for (const width of [320, 390]) {
    // The second context shows classic scrollbars at the phone breakpoint.
    const navPage = width === 320 ? page : await browser.newPage({ viewport: { width, height: 600 }, hasTouch: true })
    if (navPage === page) await page.setViewportSize({ width, height: 844 })
    else {
      await navPage.goto(fixtureUi)
      // The history fixture can leave Backtest without enough content to scroll.
      await navPage.addStyleTag({ content: '#backtest-workspace:not(.parked) { min-height: 820px; }' })
    }
    const navBar = navPage.getByRole('navigation', { name: 'Mobile workspace' })
    // Wider label metrics made the bold Watchlist tab push the Chart icon sideways.
    const largerText = width === 320
      ? await page.addStyleTag({ content: '.mobile-nav button { font-size: 14px; }' })
      : null
    let startingRows
    for (const name of ['Watchlist', 'AI', 'Backtest', 'Chart']) {
      const previous = await navBar.locator('[aria-current=page]').textContent()
      if (navPage !== page && ['Watchlist', 'Backtest'].includes(previous)) {
        if (previous === 'Watchlist') await navPage.getByRole('button', { name: 'Expand all sectors' }).click()
        await navPage.waitForFunction(() => {
          const desk = document.getElementById('desk')
          return desk.scrollHeight > desk.clientHeight && desk.clientWidth < innerWidth
        })
        assert(await navPage.locator('#desk').evaluate(el => {
          el.scrollTop = 215
          return el.scrollTop > 0 && scrollY === 0
        }), previous + ' should scroll inside the workspace')
      }
      await navBar.evaluate((el, name) => {
        const pane = { Watchlist: '.pane-watchlist', Chart: '.market-desk', AI: '.pane-ai', Backtest: '#backtest-workspace' }[name]
        function measure(element) {
          const { left, top, width, height } = element.getBoundingClientRect()
          return { x: left + width / 2, y: top + height / 2, width }
        }
        el.transitionFrames = new Promise(resolve => {
          el.addEventListener('pointerdown', () => {
            const frames = []
            const start = performance.now()
            const buttons = [...el.querySelectorAll('button')]
            function sample() {
              const tabs = buttons.map(button => {
                const label = document.createRange()
                label.selectNodeContents(button.lastChild)
                return { button: measure(button), icon: measure(button.firstElementChild), label: measure(label),
                  marked: button.hasAttribute('data-highlight') }
              })
              const marker = getComputedStyle(el, '::before')
              const body = document.querySelector(pane)
              const arriving = getComputedStyle(document.documentElement, '::view-transition-new(workspace-page)')
              const facets = document.querySelector('.mobile-ai-facet-clip')
              frames.push({ tabs, active: buttons.findIndex(button => button.hasAttribute('aria-current')),
                markerX: new DOMMatrixReadOnly(marker.transform).m41,
                bodyX: new DOMMatrixReadOnly(arriving.transform === 'none' ? undefined : arriving.transform).m41,
                bodyVisible: body && getComputedStyle(body).visibility === 'visible',
                facetOpacity: facets && Number(getComputedStyle(facets).opacity),
                chartStroke: getComputedStyle(el.querySelector('[value=chart] svg')).stroke })
              const elapsed = performance.now() - start
              if (elapsed >= 1700 || (elapsed >= 520 && !document.documentElement.dataset.pageSlide)) resolve(frames)
              else requestAnimationFrame(sample)
            }
            sample()
          }, { capture: true, once: true })
        })
      }, name)
      const target = navBar.getByRole('button', { name, exact: true })
      await target.tap()
      await target.and(navBar.locator('[aria-current="page"]')).waitFor()
      assert.equal(await target.getAttribute('aria-current'), 'page')
      const frames = await navBar.evaluate(el => el.transitionFrames)
      assert(await navPage.evaluate(() => scrollY === 0 && document.getElementById('desk').scrollTop === 0),
        previous + ' → ' + name + ' should start at the top without scrolling the viewport')
      assert(frames.length > 2, 'Sample the navigation before and after the switch')
      const first = frames[0], last = frames.at(-1)
      const from = first.active * width / 4, to = last.active * width / 4
      assert.equal(first.markerX, from)
      assert.equal(last.markerX, to)
      assert(frames.some(frame => frame.markerX > Math.min(from, to) + 1 && frame.markerX < Math.max(from, to) - 1),
        previous + ' → ' + name + ' should slide the highlight through intermediate positions')
      assert(frames.some(frame => frame.active === last.active && frame.bodyX * Math.sign(to - from) > width / 4 &&
        frame.bodyVisible), previous + ' → ' + name + ' should slide in the arriving page')
      assert.equal(last.bodyX, 0)
      const facets = navPage.locator('.mobile-ai-facet-clip')
      if (name === 'AI') {
        assert(frames.some(frame => frame.facetOpacity > 0 && frame.facetOpacity < 1), 'AI facets should fade in')
        assert.equal(last.facetOpacity, 1)
        const bounds = await facets.boundingBox()
        const workspace = await navPage.locator('#desk').boundingBox()
        assert(bounds.x <= workspace.x && bounds.x + bounds.width >= workspace.x + workspace.width &&
          bounds.y <= workspace.y && bounds.y + bounds.height >= workspace.y + workspace.height,
        'Facets should cover the viewport behind the AI cards')
      } else {
        assert.equal(await facets.isVisible(), false, 'Facets should be hidden on other tabs')
      }
      startingRows ??= { icon: frames[0].tabs[0].icon.y, label: frames[0].tabs[0].label.y }
      const stroke = frames[0].chartStroke
      for (const frame of frames) {
        assert.equal(frame.chartStroke, stroke, 'The Chart icon keeps the same stroke color')
        frame.tabs.forEach(({ button, icon, label, marked }, index) => {
          const center = (index + .5) * width / 4
          const tolerance = .05
          assert.equal(marked, index === frame.active, 'Highlight only the active tab during taps')
          assert(Math.abs(button.width - width / 4) < tolerance, name + ' tab widths must stay equal')
          assert([button, icon, label].every(item => Math.abs(item.x - center) < tolerance),
            name + ' icon and label centers must stay fixed in each tab')
          assert(Math.abs(icon.y - startingRows.icon) < tolerance && Math.abs(label.y - startingRows.label) < tolerance,
            name + ' icon and label rows must stay aligned')
        })
      }
    }
    await navPage.emulateMedia({ reducedMotion: 'reduce' })
    await navBar.getByRole('button', { name: 'AI', exact: true }).press('Enter')
    assert.deepEqual(await navBar.evaluate(el => {
      const marker = getComputedStyle(el, '::before')
      const body = getComputedStyle(document.querySelector('.pane-ai'))
      return [new DOMMatrixReadOnly(marker.transform).m41, marker.transitionDuration, body.translate, body.opacity]
    }), [width / 2, '0s', 'none', '1'])
    const stillFacets = await navPage.locator('.mobile-ai-facets').evaluate(async canvas => {
      const pixel = () => [...canvas.getContext('2d').getImageData(10, 30, 1, 1).data]
      const before = pixel()
      await new Promise(resolve => setTimeout(resolve, 150))
      return { before, after: pixel(), animation: getComputedStyle(canvas.parentElement).animationName }
    })
    assert(stillFacets.before[2] > stillFacets.before[0], 'Reduced motion should retain the blue background')
    assert.deepEqual(stillFacets.before, stillFacets.after, 'Reduced motion should keep the facets still')
    assert.equal(stillFacets.animation, 'none')
    await navBar.getByRole('button', { name: 'Chart', exact: true }).tap()
    await navPage.emulateMedia({ reducedMotion: 'no-preference' })
    await largerText?.evaluate(el => el.remove())
    if (navPage !== page) await navPage.close()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const device = await page.context().newCDPSession(page)
  for (const [bottom, expectedPadding] of [[34, 14], [48, 28], [0, 10]]) {
    await device.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom, left: 0, right: 0 } })
    const layout = await page.locator('.mobile-nav').evaluate(bar => {
      const { top, bottom, height } = bar.getBoundingClientRect()
      return {
        height, padding: parseFloat(getComputedStyle(bar).paddingBottom), anchored: bottom === innerHeight,
        chartFits: document.querySelector('.mobile-chart-actions').getBoundingClientRect().bottom <= top,
      }
    })
    assert.deepEqual(layout, { height: 62 + expectedPadding, padding: expectedPadding, anchored: true, chartFits: true },
      `The navigation should fit the bottom safe area of ${bottom}px`)
    await nav('Watchlist').tap()
    await nav('Watchlist').and(page.locator('[aria-current="page"]')).waitFor()
    await nav('Chart').tap()
    await nav('Chart').and(page.locator('[aria-current="page"]')).waitFor()
  }
  await device.detach()
  const bell = button('Chart alerts for AAPL')
  assert(await bell.isEnabled())
  await bell.click()
  await page.getByRole('dialog', { name: 'Chart alerts' }).waitFor()
  await page.keyboard.press('Escape')
  await button('Star AAPL').click()
  await page.getByRole('button', { name: 'Star AAPL', pressed: true }).waitFor()
  await page.reload()
  await page.getByRole('button', { name: 'Star AAPL', pressed: true }).waitFor()
  const chart = await page.locator('.chart').elementHandle()
  const legend = page.locator('.overlay-legend')
  await legend.getByText('SMA 200 · 1D', { exact: true }).waitFor()
  assert.equal(await page.locator('[data-frame="1d"]').getAttribute('aria-pressed'), 'true')
  await page.locator('[data-frame="1m"]').click()
  await page.waitForFunction(() => {
    const m = document.querySelector('.market-column').__vueParentComponent.props.market
    return m.chartVerified && m.latest?.close === 112.19 && m.timeframe === '1m'
  })
  assert.deepEqual(await legend.locator('.study-key').allTextContents(), ['SMA 200 · 1D'])
  await button('Indicators').click()
  for (const period of [10, 20, 30, 50, 100]) {
    const preset = button('SMA ' + period + ' · 1m')
    await preset.click()
    await page.waitForFunction(text => [...document.querySelectorAll('.periods button')].some(el =>
      el.getAttribute('aria-label') === text && el.getAttribute('aria-pressed') === 'true'), 'SMA ' + period + ' · 1m')
  }
  await button('Dismiss panel').tap({ position: { x: 12, y: 75 } })
  await nav('Chart').waitFor()
  const desktopPresets = await page.request.get(fixtureApi + '/api/indicator-presets?matrix=true&symbol=AAPL')
  assert.deepEqual((await desktopPresets.json()).map(item => item.id), ['1d-sma-200'])
  await page.setViewportSize({ width: 320, height: 844 })
  await legend.locator('.study-key').nth(5).waitFor()
  assert(await legend.evaluate(el => {
    const chips = [...el.children]
    el.scrollLeft = el.scrollWidth
    return el.scrollLeft > 0 && getComputedStyle(el).flexWrap === 'nowrap' &&
      chips.every(chip => getComputedStyle(chip).whiteSpace === 'nowrap' && chip.offsetTop === chips[0].offsetTop)
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.locator('.chart a[href*="tradingview.com"]').count(), 0)
  const rollover = await page.request.post('http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT + '/fixture/rollover')
  assert(rollover.ok())
  await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.latest?.close === 115)
  await page.screenshot({ path: resolve(process.argv[2], 'chart.png') })
  const session = await page.context().newCDPSession(page)
  const touch = (type, points) => session.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([x,y], id) => ({ x, y, id: id + 1 })),
  })
  const plot = await page.locator('.drawing-layer').boundingBox()
  const x = Math.round(plot.x + plot.width * .5), y = Math.round(plot.y + plot.height * .45)
  const ranges = () => page.locator('.market-column').evaluate(el => {
    const { scale, prices } = el.__vueParentComponent.props.market.drawingAxes()
    const t = scale.getVisibleLogicalRange(), p = prices.priceScale().getVisibleRange()
    return { time: t.to - t.from, price: p.to - p.from }
  })
  const candlePosition = (time, middle = false) => page.locator('.market-column').evaluate((el, { time, middle }) => {
    const market = el.__vueParentComponent.props.market
    const { scale, prices } = market.drawingAxes()
    const range = scale.getVisibleLogicalRange()
    const centerIndex = Math.round((range.from + range.to) / 2)
    const candle = time ?? (middle ? prices.dataByIndex(centerIndex).time : market.latest.time)
    return { time: candle, x: scale.timeToCoordinate(candle) }
  }, { time, middle })
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  // Follow an exact plot pixel, including its fractional offset from the nearest candle.
  const markPoint = clientX => page.locator('.market-column').evaluate((el, clientX) => {
    const { scale } = el.__vueParentComponent.props.market.drawingAxes()
    const x = clientX == null ? scale.width() / 2 : clientX - el.querySelector('.chart').getBoundingClientRect().left
    const time = scale.coordinateToTime(x)
    if (time == null) throw new Error('Expected a candle at the test anchor')
    return { time, x, offset: (x - scale.timeToCoordinate(time)) / scale.options().barSpacing }
  }, clientX)
  const checkPoint = async (point, gesture) => {
    const actual = await page.locator('.market-column').evaluate((el, point) => {
      const { scale } = el.__vueParentComponent.props.market.drawingAxes()
      return scale.timeToCoordinate(point.time) + point.offset * scale.options().barSpacing
    }, point)
    assert(Math.abs(actual - point.x) < .6, JSON.stringify({ gesture, expected: point.x, actual }))
  }
  const chartHeading = page.getByRole('heading', { name: 'AAPL · 1m candles', exact: true })
  const marketHeading = page.getByRole('heading', { name: 'Market', exact: true })
  const chartAnchor = await markPoint()
  const chartRanges = await ranges()
  async function edgeDrag(start, distance, vertical = 0, startY = y) {
    await page.waitForFunction(() => !document.documentElement.dataset.pageSlide)
    await touch('touchStart', [[start, startY]])
    for (const fraction of [.2,.5,1]) {
      await touch('touchMove', [[start + distance * fraction, startY + vertical * fraction]])
    }
  }
  async function releaseSlide(direction) {
    await page.evaluate(() => {
      const root = document.documentElement
      const offset = side => {
        const style = getComputedStyle(root, `::view-transition-${side}(workspace-page)`)
        return new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform).m41
      }
      const width = document.getElementById('desk').getBoundingClientRect().width
      root.edgeSlideFrames = new Promise(resolve => {
        const frames = [], start = performance.now()
        function sample() {
          if (document.getAnimations().some(animation => animation.animationName === 'page-slide-in')) {
            frames.push({ incoming: offset('new'), outgoing: offset('old') })
          }
          if ((frames.length && !root.dataset.pageSlide) || performance.now() - start > 950) {
            resolve({ frames, width })
          } else requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
    })
    await touch('touchEnd', [])
    const { frames, width } = await page.evaluate(() => document.documentElement.edgeSlideFrames)
    assert(frames.some(({ incoming, outgoing }) => -incoming * direction > 60 && outgoing * direction > 60),
      'The outgoing and incoming workspaces should slide together in the gesture direction')
    assert(frames.every(({ incoming, outgoing }) => Math.abs((outgoing - incoming) * direction - width) < 1),
      'The two workspaces should meet without a gap as they slide')
  }
  // The left contact starts on the chart canvas rather than the outer gutter.
  assert(await page.evaluate(y => Boolean(document.elementFromPoint(20, y)?.closest('.chart')), y))
  await edgeDrag(20, 35)
  await touch('touchEnd', [])
  assert.equal(await nav('Chart').getAttribute('aria-current'), 'page')
  await edgeDrag(20, 110)
  assert(await chartHeading.isVisible(), 'The chart must stay open until the swipe is released')
  await releaseSlide(1)
  await marketHeading.waitFor({ timeout: 2500 })
  assert.equal(await nav('Watchlist').getAttribute('aria-current'), 'page')
  await nav('Chart').tap()
  await chartHeading.waitFor()
  await checkPoint(chartAnchor, 'left edge navigation preserves the chart position')

  await edgeDrag(382, -110)
  assert(await chartHeading.isVisible(), 'The chart must stay open until the swipe is released')
  await releaseSlide(-1)
  await button('Skills').waitFor({ timeout: 2500 })
  assert.equal(await nav('AI').getAttribute('aria-current'), 'page')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('arbitrade.mobile.tab')), 'ai')
  const aiPane = page.locator('.pane-ai')
  const settleAi = () => aiPane.evaluate(pane => Promise.all(pane.getAnimations().map(animation => animation.finished)))
  const aiSwipeY = 370
  await settleAi()
  await edgeDrag(12, 110, 0, aiSwipeY)
  assert(await button('Skills').isVisible(), 'AI must stay open until the left-edge swipe is released')
  await releaseSlide(1)
  await chartHeading.waitFor({ timeout: 2500 })
  assert.equal(await nav('Chart').getAttribute('aria-current'), 'page')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('arbitrade.mobile.tab')), 'chart')
  await checkPoint(chartAnchor, 'right edge navigation preserves the chart position')
  assert.deepEqual(await ranges(), chartRanges)

  await nav('AI').tap()
  await button('Skills').waitFor()
  await settleAi()
  await edgeDrag(378, -110, 0, aiSwipeY)
  assert(await button('Skills').isVisible(), 'AI must stay open until the right-edge swipe is released')
  await releaseSlide(-1)
  const backtest = page.getByRole('region', { name: 'Backtest', exact: true })
  await backtest.waitFor({ timeout: 2500 })
  assert.equal(await nav('Backtest').getAttribute('aria-current'), 'page')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('arbitrade.mobile.tab')), 'backtest')
  await edgeDrag(12, 110, 0, aiSwipeY)
  assert(await backtest.isVisible(), 'Backtest must stay open until the left-edge swipe is released')
  await releaseSlide(1)
  await button('Skills').waitFor()
  assert.equal(await nav('AI').getAttribute('aria-current'), 'page')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('arbitrade.mobile.tab')), 'ai')
  await settleAi()
  for (const [start, distance, vertical] of [[12, 35, 0], [170, 110, 0], [378, -80, -125]]) {
    await edgeDrag(start, distance, vertical, aiSwipeY)
    await touch('touchEnd', [])
    assert.equal(await nav('AI').getAttribute('aria-current'), 'page')
  }
  await nav('Chart').tap()
  await chartHeading.waitFor()

  assert((await candlePosition()).x < plot.width, 'Start with the latest candle visible')
  for (const vertical of [true, false]) {
    const before = await ranges()
    const anchor = await markPoint()
    // Offset both contacts from the plot center to distinguish the two possible centers.
    const pair = n => vertical ? [[x,y-n],[x,y+n]] : [[x-35-n,y],[x-35+n,y]]
    await touch('touchStart', pair(50))
    for (const distance of [38, 25, 60, 25]) {
      await touch('touchMove', pair(distance))
      await paint()
      await checkPoint(anchor, vertical ? 'vertical pinch' : 'centered live-edge zoom')
    }
    await touch('touchEnd', [])
    await page.waitForTimeout(100)
    const after = await ranges()
    const changed = vertical ? 'price' : 'time', stable = vertical ? 'time' : 'price'
    assert(after[changed] > before[changed] * 1.2, JSON.stringify({ vertical, before, after }))
    assert(Math.abs(after[stable] / before[stable] - 1) < .02)
  }
  // Either finger can hold the time under it while the other moves and reverses.
  for (const held of [0, 1]) {
    const baseline = [x - 60, x + 42]
    const anchor = await markPoint(baseline[held])
    const before = await ranges()
    await touch('touchStart', baseline.map(px => [px,y]))
    for (const travel of [28, -24, 44, 0]) {
      await touch('touchMove', baseline.map((px, i) =>
        [px + (i === held ? (travel === -24 ? 1 : 0) : travel), y]))
      await paint()
      await checkPoint(anchor, 'stationary finger ' + held)
      if (travel) assert(Math.abs((await ranges()).time / before.time - 1) > .1)
    }
    await touch('touchEnd', [])
  }
  await page.locator('.market-column').evaluate(el => {
    const { scale } = el.__vueParentComponent.props.market.drawingAxes()
    scale.setVisibleLogicalRange({ from: 110, to: 154.2 })
  })
  await paint()
  const historical = await markPoint()
  assert((await candlePosition()).x > plot.width, 'The newest candle should be outside the historical view')
  const chartBox = await chart.boundingBox()
  const axisY = chartBox.y + chartBox.height - 10
  const initialSpan = (await ranges()).time
  await touch('touchStart', [[x,axisY]])
  for (const dx of [38,-46,0]) {
    await touch('touchMove', [[x+dx,axisY]])
    await paint()
    await checkPoint(historical, 'time-axis drag')
    if (dx) assert(Math.abs((await ranges()).time - initialSpan) > 2)
  }
  await touch('touchEnd', [])
  // Plant a finger after both have moved, then resume moving both without lifting.
  await touch('touchStart', [[x-60,y],[x+40,y]])
  await touch('touchMove', [[x-70,y],[x+50,y]])
  await paint()
  await checkPoint(historical, 'both fingers moving in history')
  const planted = await markPoint(x-70)
  await touch('touchMove', [[x-70,y],[x+75,y]])
  await paint()
  await checkPoint(planted, 'finger planted during a pinch')
  const newCenter = await markPoint()
  await touch('touchMove', [[x-48,y],[x+53,y]])
  await paint()
  await checkPoint(newCenter, 'both fingers moving again')
  await touch('touchEnd', [])
  // CDP touchEnd lifts every finger. Dispatch DOM touch events on the canvas to
  // release one contact at a time and move the one that is still touching it.
  for (const remaining of [1, 2, 0]) {
    const result = await page.evaluate(async ({ x, y, remaining }) => {
      const target = document.elementFromPoint(x, y)
      const market = document.querySelector('.market-column').__vueParentComponent.props.market
      const { scale } = market.drawingAxes()
      const down = new Map()
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      function send(type, id, clientX) {
        const contact = new Touch({ identifier: id, target, clientX, clientY: y, pageX: clientX, pageY: y })
        if (type === 'touchend') down.delete(id)
        else down.set(id, contact)
        target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, view: window,
          touches: [...down.values()], targetTouches: [...down.values()], changedTouches: [contact] }))
      }
      send('touchstart', 1, x - 65)
      if (remaining !== 2) {
        for (const dx of [8, 22, 42]) {
          send('touchmove', 1, x - 65 + dx)
          await frame()
        }
      }
      if (remaining === 0) send('touchmove', 1, x + 12)
      const beforeZoom = scale.options().barSpacing
      send('touchstart', 2, x + 50)
      send('touchmove', 2, x + 80)
      await frame()
      const time = scale.coordinateToTime(scale.width() / 2)
      const position = scale.timeToCoordinate(time), spacing = scale.options().barSpacing
      const selection = market.selectedTime
      let maxShift = 0, maxSpacingChange = 0
      async function sample() {
        await frame()
        maxShift = Math.max(maxShift, Math.abs(scale.timeToCoordinate(time) - position))
        maxSpacingChange = Math.max(maxSpacingChange, Math.abs(scale.options().barSpacing - spacing))
      }
      const survivorX = remaining === 1 ? x - 23 : x + 80
      if (remaining === 0) {
        send('touchend', 1, x + 12)
        send('touchend', 2, x + 80)
      } else {
        send('touchend', 3 - remaining, remaining === 1 ? x + 80 : x - 65)
        for (const dx of [3, 9, 16]) {
          send('touchmove', remaining, survivorX + dx)
          await sample()
        }
        send('touchend', remaining, survivorX + 16)
      }
      const until = performance.now() + 300
      do { await sample() } while (performance.now() < until)
      return { remaining, zoomed: spacing > beforeZoom * 1.1, maxShift, maxSpacingChange, selectionPreserved: selection === market.selectedTime }
    }, { x, y, remaining })
    assert(result.zoomed && result.maxShift < .6 && result.maxSpacingChange < .01 && result.selectionPreserved,
      JSON.stringify(result))
  }
  const tapPoint = await markPoint(x - 32)
  await page.touchscreen.tap(x - 32, y)
  assert.equal(await page.locator('.market-column').evaluate(el => el.__vueParentComponent.props.market.selectedTime), tapPoint.time)
  // Reveal the latest candle and reverse without switching away from the center.
  await page.locator('.market-column').evaluate(el => {
    const market = el.__vueParentComponent.props.market
    const { scale } = market.drawingAxes()
    const last = scale.timeToIndex(market.latest.time)
    scale.setVisibleLogicalRange({ from: last - 35, to: last - 1 })
  })
  await paint()
  const middle = await markPoint()
  assert((await candlePosition()).x > plot.width)
  await touch('touchStart', [[x-40,y],[x+40,y]])
  for (const distance of [24, 55, 40]) {
    await touch('touchMove', [[x-distance,y],[x+distance,y]])
    await paint()
    await checkPoint(middle, 'centered historical zoom')
    if (distance === 24) assert((await candlePosition()).x < plot.width)
  }
  await touch('touchEnd', [])
  const wheelMiddle = await markPoint()
  await page.mouse.move(x, y)
  await page.mouse.wheel(0, 45)
  await page.waitForTimeout(250)
  assert((await candlePosition()).x < plot.width)
  await checkPoint(wheelMiddle, 'wheel zoom momentum')
  await page.waitForTimeout(2000)
  await checkTouchCrosshair(page, touch, resolve(process.argv[2], 'touch-crosshair.png'))
  // A fresh parallel two-finger swipe pans after inspection ends.
  const reference = await candlePosition(null, true)
  const span = (await ranges()).time
  await touch('touchStart', [[x - 55, y], [x + 35, y]])
  for (const dx of [8, 22, 44]) {
    await touch('touchMove', [[x - 55 + dx, y], [x + 35 + dx, y]])
    await paint()
  }
  assert((await candlePosition(reference.time)).x - reference.x > 30)
  assert(Math.abs((await ranges()).time - span) < .01)
  assert.equal(await page.evaluate(() => window.scrollY), 0)
  await touch('touchEnd', [])
  const volumeY = Math.round(plot.y + plot.height + 32)
  const plotGeometry = () => page.locator('.market-column').evaluate(el => {
    const { scale } = el.__vueParentComponent.props.market.drawingAxes()
    return [scale.width(), scale.logicalToCoordinate(250)]
  })
  const volumeCanvas = page.locator('.chart canvas').filter({ visible: true })
  const volumeImage = () => volumeCanvas.evaluateAll(canvases => {
    const pane = canvases.find(el => el.clientWidth > 150 && el.clientHeight > 30 && el.clientHeight < 180)
    return pane.toDataURL()
  })
  await page.locator('.market-column').evaluate(el => {
    const { scale } = el.__vueParentComponent.props.market.drawingAxes()
    window.volumeFrameSamples = []
    function sample() {
      window.volumeFrameSamples.push([scale.width(), scale.logicalToCoordinate(250)])
      window.volumeFrameRequest = requestAnimationFrame(sample)
    }
    sample()
  })
  const initialGeometry = await plotGeometry()
  const initialVolume = await volumeImage()
  await touch('touchStart', [[x,volumeY-14],[x,volumeY+14]])
  for (const distance of [10, 6, 12, 18, 22]) {
    await touch('touchMove', [[x,volumeY-distance],[x,volumeY+distance]])
    await page.waitForTimeout(40)
    assert.deepEqual(await plotGeometry(), initialGeometry)
    if (distance === 6) assert.notEqual(await volumeImage(), initialVolume, 'Volume bars should rescale')
  }
  await touch('touchEnd', [])
  for (const startX of [plot.x + plot.width - 30, plot.x + plot.width + 12]) {
    const baseline = await plotGeometry(), bars = await volumeImage()
    await touch('touchStart', [[startX,volumeY]])
    await touch('touchMove', [[startX + 23,volumeY + 3]])
    await page.waitForTimeout(40)
    assert.deepEqual(await plotGeometry(), baseline, 'Minor initial sideways drift must not shift a volume drag')
    for (const dy of [10, 25, -12, 18]) {
      await touch('touchMove', [[startX + dy * .25, volumeY + dy]])
      await page.waitForTimeout(45)
      assert.deepEqual(await plotGeometry(), baseline)
      if (dy === 25) assert.notEqual(await volumeImage(), bars, 'Dragging the volume scale changes the bars')
    }
    await touch('touchEnd', [])
  }
  const sampled = await page.evaluate(() => {
    cancelAnimationFrame(window.volumeFrameRequest)
    return window.volumeFrameSamples
  })
  assert(sampled.length > 10)
  for (const geometry of sampled) assert.deepEqual(geometry, initialGeometry)
  for (const [label, type] of [['Trend Line','line'], ['Zigzag','zigzag'], ['Freehand','freehand'], ['Fibonacci Retracement','fibonacci'], ['1:2','box']]) {
    await button('Draw').click()
    await page.locator('.study-rail').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    const sheet = await page.locator('.study-rail').boundingBox()
    assert(sheet.y > 0 && Math.abs(sheet.y + sheet.height - 844) < 1)
    if (type === 'line') await page.screenshot({ path: resolve(process.argv[2], 'draw-sheet.png') })
    await button(label).tap()
    await nav('Chart').waitFor()
    const drawing = page.locator('[data-drawing="' + type + '"]')
    if (type === 'zigzag') {
      const [start, turn, end, extension, last] = [[x - 38, y - 30], [x + 38, y + 30],
        [x + 68, y - 18], [x + 30, y - 50], [x + 10, y - 36]]
      const plot = await page.locator('.drawing-layer').boundingBox()
      const halfway = (a, b) => a.map((coordinate, i) => (coordinate + b[i]) / 2)
      async function checkVertices(expected) {
        await page.waitForFunction(({ expected, plot }) => {
          const drawn = document.querySelector('polyline[data-drawing="zigzag"]')
          const points = drawn?.getAttribute('points').split(' ').map(pair => pair.split(',').map(Number))
          return points?.length === expected.length && points.every(([px, py], index) => {
            const [expectedX, expectedY] = expected[index]
            return Math.hypot(px + plot.x - expectedX, py + plot.y - expectedY) < 2
          })
        }, { expected, plot }, { timeout: 3000 })
      }
      await page.touchscreen.tap(...start)
      assert.equal(await drawing.count(), 0)
      await touch('touchStart', [start])
      const middle = [x, y + 17]
      await touch('touchMove', [middle])
      await checkVertices([start, middle])
      // A shallow bend still tracks the thumb without becoming a vertex.
      await touch('touchMove', [turn])
      await checkVertices([start, turn])
      const shortTurn = [turn[0] + 5, turn[1] - 8]
      await touch('touchMove', [shortTurn])
      await checkVertices([start, shortTurn])
      const afterTurn = halfway(turn, end)
      await touch('touchMove', [afterTurn])
      await checkVertices([start, turn, afterTurn])
      await touch('touchMove', [end])
      await checkVertices([start, turn, end])
      await touch('touchEnd', [])
      await touch('touchStart', [end])
      await touch('touchMove', [extension])
      await touch('touchEnd', [])
      await page.touchscreen.tap(...last)
      await checkVertices([start, turn, end, extension, last])
      await button('Draw').tap()
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true')
      await button(label).tap()
      assert.equal(await button(label).getAttribute('aria-pressed'), 'false')
      await page.locator('#mobile-close-tools').tap()
      await nav('Chart').waitFor()
    } else {
      await touch('touchStart', [[x-38,y-30]])
      await touch('touchMove', [[x+38,y+30]])
      await touch('touchEnd', [])
    }
    await drawing.waitFor()
    await page.touchscreen.tap(x, y + 2)
    await touch('touchStart', [[x,y+2]])
    await button('Delete drawing').waitFor({ timeout: 2500 })
    await touch('touchEnd', [])
    await button('Delete drawing').tap()
    assert.equal(await drawing.count(), 0)
  }
  await touch('touchStart', [[150,24],[210,24]])
  await touch('touchMove', [[90,24],[270,24]])
  await touch('touchEnd', [])
  assert.equal(await page.evaluate(() => visualViewport.scale), 1)
  const tickerInput = page.getByRole('textbox', { name: 'Ticker' })
  await tickerInput.tap()
  assert.deepEqual(await tickerInput.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, 4])
  await page.keyboard.type('msft')
  assert.equal(await tickerInput.inputValue(), 'MSFT')
  await tickerInput.tap()
  await page.keyboard.type('aapl')
  assert.equal(await tickerInput.inputValue(), 'AAPL')
  assert(await tickerInput.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16))
  await tickerInput.blur()
  assert(await page.evaluate(() => {
    window.scrollTo(0, 200)
    return window.scrollY === 0 && getComputedStyle(document.querySelector('.instrument')).userSelect === 'none'
  }))
  const aiTab = await nav('AI').boundingBox()
  const navX = aiTab.x + aiTab.width / 2, bottomY = aiTab.y + aiTab.height - 2
  for (const dx of [0, -85]) {
    await touch('touchStart', [[navX,bottomY]])
    await touch('touchMove', [[navX+dx/2,bottomY-24]])
    await touch('touchMove', [[navX+dx,bottomY-52]])
    await touch('touchEnd', [])
    assert.equal(await nav('Chart').getAttribute('aria-current'), 'page')
  }
  await nav('AI').tap()
  await button('Skills').waitFor()
  assert(await page.locator('.chart-chat form').getByRole('button', { name: 'Start voice', exact: true }).isVisible())
  const capture = await page.locator('.market-column').evaluate(async el => {
    const { ticker, interval, visible_candles, image } = await el.__vueParentComponent.props.market.captureVisibleChart()
    return { ticker, interval, readable: visible_candles > 0 && image.startsWith('data:image/png;') }
  })
  assert.deepEqual(capture, { ticker: 'AAPL', interval: '1m', readable: true })
  assert(await chart.evaluate(el => el.isConnected && el.clientWidth > 0 && el.clientHeight > 0))
  await page.screenshot({ path: resolve(process.argv[2], 'ai.png') })
  const watchTab = await nav('Watchlist').boundingBox()
  const chartTab = await nav('Chart').boundingBox()
  const navY = watchTab.y + watchTab.height / 2
  await touch('touchStart', [[aiTab.x + aiTab.width / 2, navY]])
  await touch('touchMove', [[chartTab.x + chartTab.width / 2, navY]])
  await page.locator('.mobile-nav [value=chart][data-highlight]').waitFor()
  await touch('touchMove', [[watchTab.x + watchTab.width / 2, navY]])
  await touch('touchEnd', [])
  await page.locator('.mobile-nav [value=watchlist][aria-current=page]').waitFor()
  await page.getByRole('region', { name: 'Starred', exact: true }).getByRole('button', { name: 'Open AAPL chart' }).click()
  await nav('Watchlist').click()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const table of await page.locator('.watch-group table').all()) {
      const row = await table.locator('tbody tr').first().boundingBox()
      assert(row.height <= 36, 'Mobile watchlist rows must stay compact: ' + row.height)
      const headers = table.locator('thead th:visible')
      assert.deepEqual((await headers.allTextContents()).slice(2), ['ΔOpen', 'ΔPrev', 'Vol', 'RVOL'])
      assert.equal(await table.locator('tbody tr').first().locator('td:visible').count(), 5)
      await headers.last().scrollIntoViewIfNeeded()
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await button('Open AMD chart').click()
  assert.equal(await page.getByLabel('Ticker', { exact: true }).inputValue(), 'AMD')
  assert(await button('Chart alerts for AMD').isEnabled())
  await page.waitForFunction(() => document.querySelector('.market-column').__vueParentComponent.props.market.chartVerified)
  assert.equal(await legend.locator('.study-key').count(), 6)
  assert(!(await legend.textContent()).includes('EMA 30'))
  for (const [name, gripName] of [['Draw','Close chart tools'], ['Indicators','Close chart tools'], ['Trade','Close paper trading']]) {
    await button(name).click()
    await button('Dismiss panel').tap({ position: { x: 12, y: 75 } })
    await nav('Chart').waitFor()
    await button(name).click()
    const grip = button(gripName)
    await grip.evaluate(el => Promise.all(el.closest('aside').getAnimations().map(a => a.finished)))
    const bg = await grip.evaluate(el => getComputedStyle(el.closest('aside')).backgroundColor)
    assert.equal(bg, 'rgb(32, 33, 37)')
    if (name === 'Indicators') {
      await page.getByText('Feed details', { exact: true }).click()
      assert.equal(await page.getByRole('link', { name: 'TradingView, Inc.' }).getAttribute('href'), 'https://www.tradingview.com/')
      await grip.scrollIntoViewIfNeeded()
    }
    if (name === 'Trade') {
      const sheet = page.locator('#paper-workspace')
      const title = sheet.getByRole('heading', { name: 'Paper account', exact: true })
      const heading = await title.evaluate(element => {
        const line = document.createRange()
        line.selectNodeContents(element)
        const text = line.getBoundingClientRect()
        const grip = element.closest('aside').querySelector('.sheet-grip').getBoundingClientRect()
        return { centerOffset: (text.left + text.right - grip.left - grip.right) / 2,
          gap: element.getBoundingClientRect().top - grip.bottom }
      })
      assert(Math.abs(heading.centerOffset) < 1 && heading.gap >= 0, 'Paper trading title must clear and center under the grip')
      const initialTitle = await title.boundingBox()
      await sheet.locator('#pnl-title').click()
      const scrolled = await sheet.evaluate(element => {
        element.scrollTop = 70
        return element.scrollTop
      })
      assert(scrolled > 0)
      assert.equal((await title.boundingBox()).y, initialTitle.y, 'Paper trading title must stay visible when scrolled')
      await sheet.evaluate(element => { element.scrollTop = 0 })
      const tradeBounds = await sheet.boundingBox()
      await touch('touchStart', [[120,680]])
      await touch('touchMove', [[120,603]])
      await touch('touchMove', [[120,555]])
      await touch('touchEnd', [])
      await page.waitForFunction(() => document.querySelector('#paper-workspace').scrollTop > 0)
      assert.equal((await sheet.boundingBox()).y, tradeBounds.y, 'A gesture below the midpoint must scroll the account')
      await grip.tap()
      await nav('Chart').waitFor()
      await button('Trade').tap()
      await grip.evaluate(el => Promise.all(el.closest('aside').getAnimations().map(a => a.finished)))
      assert.equal(await sheet.evaluate(element => element.scrollTop), 0, 'Trade must reopen at the top')
      await page.screenshot({ path: resolve(process.argv[2], 'trade-sheet.png') })
      const history = page.waitForResponse(r => r.url().includes('/api/paper/pnl-history?'))
      await page.getByText('P&L history', { exact: true }).click()
      assert((await history).ok())
      await page.getByText('No P&L events yet.', { exact: false }).waitFor()
      await grip.scrollIntoViewIfNeeded()
    }
    const handle = await grip.boundingBox()
    assert(handle.height >= 44)
    const pane = grip.locator('xpath=ancestor::aside')
    const full = await pane.boundingBox()
    const backdropY = Math.min(full.y - 24, page.viewportSize().height / 2 - 24)
    await touch('touchStart', [[120,backdropY]])
    await touch('touchMove', [[120,backdropY+60]])
    assert(Math.abs(full.height - (await pane.boundingBox()).height - 60) < 2, name + ' must follow the drag')
    await page.waitForTimeout(340)
    await touch('touchEnd', [])
    const shorter = await pane.boundingBox()
    assert(Math.abs(full.height - shorter.height - 60) < 2, name + ' must retain its resized height')
    assert(Math.abs(full.y + full.height - shorter.y - shorter.height) < 2)
    if (name === 'Trade') {
      for (const tab of ['Automation', 'Orders']) {
        await pane.getByRole('button', {name:tab, exact:true}).tap()
        assert.deepEqual(await pane.boundingBox(), shorter, 'Switching tabs must preserve the resized sheet')
      }
    }
    const moved = await grip.boundingBox()
    const y2 = moved.y + moved.height / 2
    await touch('touchStart', [[120,y2]])
    await touch('touchMove', [[120,y2-36]])
    await touch('touchEnd', [])
    const taller = await pane.boundingBox()
    assert(Math.abs(taller.height - shorter.height - 36) < 2)
    let flickStart = [120, backdropY]
    if (name === 'Trade') {
      await pane.evaluate(element => { element.scrollTop = 0 })
      const automation = await button('Automation').boundingBox()
      const controlX = automation.x + automation.width / 2
      const controlY = automation.y + automation.height / 2
      assert(controlY < page.viewportSize().height / 2)
      await touch('touchStart', [[controlX,controlY]])
      await touch('touchMove', [[controlX,controlY+40]])
      await page.waitForTimeout(340)
      await touch('touchEnd', [])
      assert(Math.abs((await pane.boundingBox()).y - taller.y - 40) < 2, 'A pull inside Trade must move the sheet')
      assert.equal(await button('Automation').getAttribute('aria-pressed'), 'false', 'Dragging a control must not activate it')
      const heading = await pane.locator('.paper-header h2').boundingBox()
      flickStart = [controlX, heading.y + heading.height / 2]
      assert(flickStart[1] < page.viewportSize().height / 2)
    }
    await touch('touchStart', [flickStart])
    await touch('touchMove', [[flickStart[0], flickStart[1]+68]])
    await touch('touchEnd', [])
    await nav('Chart').waitFor()
  }
  await nav('Backtest').tap()
  await page.getByRole('region', { name: 'Backtest', exact: true }).waitFor()
  assert.equal(await nav('Backtest').getAttribute('aria-current'), 'page')
  assert.equal(await button('Paper trading').count(), 0)
  await nav('Chart').click()
  assert(await chart.evaluate(el => el.isConnected))
  const frameCenter = async value => {
    const rect = await page.locator('[data-frame="' + value + '"]').boundingBox()
    return [rect.x + rect.width / 2, rect.y + rect.height / 2]
  }
  await touch('touchStart', [await frameCenter('1m')])
  await touch('touchMove', [await frameCenter('5m')])
  await touch('touchMove', [await frameCenter('15m')])
  await page.locator('[data-frame="15m"][data-preview]').waitFor()
  await touch('touchEnd', [])
  assert.equal(await page.locator('#timeframe [aria-pressed=true]').getAttribute('data-frame'), '15m')
  const refreshColors = () => page.evaluate(() => {
    const background = el => getComputedStyle(el).backgroundColor
    let top = document.elementFromPoint(2, 2)
    while (top.parentElement && background(top) === 'rgba(0, 0, 0, 0)') top = top.parentElement
    return [background(document.documentElement), background(top),
      background(document.querySelector('#desk')), background(document.querySelector('.mobile-nav'))]
  })
  const phoneColors = ['rgb(8, 76, 61)', 'rgb(8, 76, 61)', 'rgb(250, 248, 242)', 'rgb(250, 248, 242)']
  assert.deepEqual(await refreshColors(), phoneColors, 'The page canvas and masthead use the same emerald')
  const deskTop = (await page.locator('#desk').boundingBox()).y
  await touch('touchStart', [[170,22]])
  await touch('touchMove', [[170,115]])
  await page.getByText('Release to refresh').waitFor()
  await page.locator('.pull-reveal .reload-wheel').waitFor()
  assert.deepEqual(await refreshColors(), phoneColors, 'The refresh region and exposed page canvas stay emerald')
  assert.equal(await page.locator('.pull-reveal').evaluate(el => getComputedStyle(el).backgroundColor), phoneColors[0])
  await page.waitForFunction(top => document.querySelector('#desk').getBoundingClientRect().top > top + 20, deskTop)
  const wheel = await page.locator('.pull-reveal .reload-wheel').boundingBox()
  const pullWheel = page.locator('.pull-reveal .reload-wheel')
  assert.match(await pullWheel.evaluate(el => getComputedStyle(el).maskImage), /^url\("data:image\/svg\+xml/)
  assert.equal(await pullWheel.evaluate(el => getComputedStyle(el).animationTimingFunction), 'steps(12)')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await pullWheel.evaluate(el => getComputedStyle(el).animationName), 'none')
  const masthead = await page.locator('.masthead').boundingBox()
  assert(wheel.y + wheel.height <= masthead.y)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const oldChart = await page.locator('.chart').elementHandle()
  await pullWheel.evaluate(wheel => {
    const strip = wheel.closest('.pull-reveal')
    const wrapper = wheel.parentElement
    window.refreshFrames = []
    function sample() {
      if (!wheel.isConnected) return
      window.refreshFrames.push({ height: strip.getBoundingClientRect().height, opacity: Number(getComputedStyle(wrapper).opacity) })
      requestAnimationFrame(sample)
    }
    sample()
  })
  await touch('touchEnd', [])
  await pullWheel.waitFor({ state: 'detached' })
  const refreshFrames = await page.evaluate(() => window.refreshFrames)
  assert(refreshFrames[0].height >= 60)
  assert(refreshFrames.some(frame => frame.opacity > 0 && frame.opacity < 1), JSON.stringify(refreshFrames))
  assert(refreshFrames.at(-1).height < 1 && refreshFrames.at(-1).opacity < .02)
  assert.equal(await oldChart.evaluate(el => el.isConnected), false)
  assert.equal(await page.locator('.pull-reveal').evaluate(el => el.getBoundingClientRect().height), 0)
  assert.deepEqual(await refreshColors(), phoneColors, 'The phone colors persist after refresh settles')
  await nav('Chart').waitFor()
  await legend.locator('.study-key').nth(5).waitFor()
  await page.locator('#mode').selectOption('replay')
  await page.locator('#replay-symbol').selectOption('MSFT')
  await button('Load / restart replay').click()
  await page.waitForFunction(() => {
    const m = document.querySelector('.market-column').__vueParentComponent.props.market
    return m.symbol === 'MSFT' && m.chartVerified && m.paperAccount?.startsWith('replay-')
  })
  assert.equal(await legend.locator('.study-key').count(), 6)
  const replayAccount = await page.locator('.paper-trading').getAttribute('data-account-id')
  const refreshedChart = await page.locator('.chart').elementHandle()
  await page.setViewportSize({ width: 320, height: 680 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1400, height: 900 })
  await nav('Chart').waitFor({ state: 'detached' })
  assert(await page.locator('#tab-watchlist').isVisible())
  await page.waitForFunction(() => [...document.querySelectorAll('.overlay-legend .study-key')].some(el => el.textContent.includes('EMA 30')))
  assert.equal(await page.locator('.paper-trading').getAttribute('data-account-id'), replayAccount)
  assert.equal(await page.locator('.app-brand img').getAttribute('src'), '/brand/arbitrade-wordmark.svg')
  assert(await refreshedChart.evaluate(el => el.isConnected))
  assert.equal(await page.locator('.chart a[href*="tradingview.com"]').count(), 0, 'Resizing to desktop should keep the TradingView logo off the chart')
  assert.deepEqual(errors, [])
  // Simulate a new opening script appearing while the phone keeps the old
  // document open. The first request checks HTML. The second loads it.
  const updatePage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await updatePage.goto(fixtureUi)
  await updatePage.locator('.masthead').waitFor()
  const updateNav = updatePage.getByRole('navigation', { name: 'Mobile workspace' })
  const selectedTab = updateNav.locator('[aria-current="page"]')
  assert.equal(await selectedTab.textContent(), 'Chart')
  for (const name of ['Watchlist', 'AI', 'Backtest', 'Chart']) {
    await updateNav.getByRole('button', { name, exact: true }).tap()
    await updateNav.getByRole('button', { name, exact: true }).and(selectedTab).waitFor()
    await updatePage.reload()
    assert.equal(await selectedTab.textContent(), name, name + ' should survive a browser reload')
  }
  await updateNav.getByRole('button', { name: 'AI', exact: true }).tap()
  const updateTouch = await updatePage.context().newCDPSession(updatePage)
  async function pullToRefresh() {
    await updateTouch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 170, y: 22 }] })
    await updateTouch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 170, y: 115 }] })
    await updatePage.getByText('Release to refresh').waitFor()
    await updateTouch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const oldDesk = await updatePage.locator('#desk').elementHandle()
  await pullToRefresh()
  await updatePage.waitForFunction(el => !el.isConnected, oldDesk)
  await updatePage.getByText('Refreshing', { exact: true }).waitFor({ state: 'detached' })
  assert.equal(await selectedTab.textContent(), 'AI')
  await updatePage.getByRole('heading', { name: 'Desk Assistant', exact: true }).waitFor()
  await updatePage.locator('.mobile-ai-facets').waitFor()
  await updateNav.getByRole('button', { name: 'Backtest', exact: true }).tap()
  const newEntry = '/opening.js?smoke-build=next'
  const nextHtml = (await (await updatePage.request.get(fixtureUi)).text()).replace('/opening.js', newEntry)
  const htmlRequests = []
  await updatePage.route(fixtureUi + '/', async route => {
    htmlRequests.push(route.request().resourceType())
    await route.fulfill({ contentType: 'text/html', body: nextHtml })
  })
  const nextScript = updatePage.waitForResponse(response => new URL(response.url()).pathname +
    new URL(response.url()).search === newEntry)
  await pullToRefresh()
  assert((await nextScript).ok())
  await updatePage.locator('.masthead').waitFor()
  assert.deepEqual(htmlRequests, ['fetch', 'document'])
  assert.equal(await updatePage.locator(`script[src="${newEntry}"]`).count(), 1)
  assert.equal(await selectedTab.textContent(), 'Backtest')
  await updatePage.getByRole('region', { name: 'Backtest', exact: true }).waitFor()
  await updatePage.close()
  console.log(JSON.stringify({ desktopDailySmaDefault: true, desktopPresetPersistence: true, chartEdgeNavigation: true, aiEdgeNavigation: true, backtestEdgeNavigation: true, mobileEdgeSlide: true, directionalPinch: true, centerAndStationaryFingerAnchored: true, stablePinchRelease: true, scrubNavigation: true, compactWatchlist: true, drawingHoldDelete: true, pullRefresh: true, mobileTabRestoration: true, mobileNavigation: true, mobileSheetGestures: true, candleAlert: true, candlePopupAboveTouch: true, aiCapture: true, preferencePersistence: true, sharedChart: true, desktopResize: true }))
} finally { await browser.close() }
