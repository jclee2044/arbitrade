import assert from 'node:assert/strict'
import { resolve } from 'node:path'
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
  // Hold Vue at startup so even a fast reload exposes the opening screen.
  const openingPage = await browser.newPage({ javaScriptEnabled: false })
  await openingPage.goto(fixtureUi)
  await openingPage.reload()
  const openingWheel = openingPage.locator('.opening-status .reload-wheel')
  assert(await openingWheel.isVisible())
  assert.equal(await openingWheel.evaluate(el => getComputedStyle(el).animationName), 'reload-spin')
  const wheelAsset = await openingPage.request.get(fixtureUi + '/brand/reload-wheel.svg')
  assert(wheelAsset.ok())
  assert.equal((await wheelAsset.text()).match(/<path /g)?.length, 12)
  await openingPage.close()
  const desktopContext = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const desktop = await desktopContext.newPage()
  await desktop.goto(fixtureUi)
  const desktopStudies = desktop.locator('.overlay-legend .study-key')
  await desktop.waitForFunction(() => document.querySelector('.market-column')?.__vueParentComponent.props.market.chartVerified)
  assert.deepEqual(await desktopStudies.allTextContents(), ['SMA 200 · 1D'])
  assert.equal(await desktop.locator('[data-frame="1d"]').getAttribute('aria-pressed'), 'true')
  const desktopTicker = desktop.getByRole('textbox', { name: 'Ticker' })
  await desktopTicker.click()
  await desktop.keyboard.type('msft')
  assert.equal(await desktopTicker.inputValue(), 'MSFT')
  await desktopTicker.press('Enter')
  assert.equal(await desktop.evaluate(() => localStorage.getItem('arbitrade.lastLiveSymbol')), 'MSFT')
  await desktop.getByRole('heading', { name: /Microsoft/i }).waitFor()
  await desktop.getByRole('tab', { name: 'Indicators', exact: true }).click()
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
    else await navPage.goto(fixtureUi)
    const navBar = navPage.getByRole('navigation', { name: 'Mobile workspace' })
    // Wider label metrics made the bold Watchlist tab push the Chart icon sideways.
    const largerText = width === 320
      ? await page.addStyleTag({ content: '.mobile-nav button { font-size: 14px; }' })
      : null
    let startingRows
    for (const name of ['Watchlist', 'AI', 'Backtest', 'Chart']) {
      const previous = await navBar.locator('[aria-current=page]').textContent()
      if (navPage !== page && previous !== 'Chart') {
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
      await navBar.evaluate(el => {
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
                const marker = getComputedStyle(button, '::before')
                return { button: measure(button), icon: measure(button.firstElementChild), label: measure(label),
                  marked: marker.content !== 'none', markerTransform: marker.transform }
              })
              frames.push({ tabs, active: buttons.findIndex(button => button.hasAttribute('aria-current')),
                railMarker: getComputedStyle(el, '::before').content,
                chartStroke: getComputedStyle(el.querySelector('[value=chart] svg')).stroke })
              if (performance.now() - start < 520) requestAnimationFrame(sample)
              else resolve(frames)
            }
            sample()
          }, { capture: true, once: true })
        })
      })
      const target = navBar.getByRole('button', { name, exact: true })
      await target.tap()
      assert.equal(await target.getAttribute('aria-current'), 'page')
      const frames = await navBar.evaluate(el => el.transitionFrames)
      assert(await navPage.evaluate(() => scrollY === 0 && document.getElementById('desk').scrollTop === 0),
        previous + ' → ' + name + ' should start at the top without scrolling the viewport')
      assert(frames.length > 2, 'Sample the navigation before and after the switch')
      startingRows ??= { icon: frames[0].tabs[0].icon.y, label: frames[0].tabs[0].label.y }
      const stroke = frames[0].chartStroke
      for (const frame of frames) {
        assert.equal(frame.railMarker, 'none', 'No moving highlight behind the tab icons')
        assert.equal(frame.chartStroke, stroke, 'The Chart icon keeps the same stroke color')
        frame.tabs.forEach(({ button, icon, label, marked, markerTransform }, index) => {
          const center = (index + .5) * width / 4
          const tolerance = .05
          assert.equal(marked, index === frame.active, 'Highlight only the active tab during taps')
          assert.equal(markerTransform, 'none', 'The highlight stays inside the tab')
          assert(Math.abs(button.width - width / 4) < tolerance, name + ' tab widths must stay equal')
          assert([button, icon, label].every(item => Math.abs(item.x - center) < tolerance),
            name + ' icon and label centers must stay fixed in each tab')
          assert(Math.abs(icon.y - startingRows.icon) < tolerance && Math.abs(label.y - startingRows.label) < tolerance,
            name + ' icon and label rows must stay aligned')
        })
      }
    }
    await largerText?.evaluate(el => el.remove())
    if (navPage !== page) await navPage.close()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const bell = button('New candle notifications for AAPL')
  assert(await bell.isDisabled())
  await button('Star AAPL').click()
  await bell.click()
  await page.reload()
  assert.equal(await bell.getAttribute('aria-pressed'), 'true')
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
  await page.getByRole('status').filter({ hasText: 'AAPL · New 1m candle' }).click()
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
  await touch('touchStart', [[x,y]])
  await touch('touchEnd', [])
  // A small vertical wobble at the start must not surrender the whole drag
  // to the page. Releasing a crosshair inspection must allow the next pan.
  for (const [sx, sy, dx, inspectFirst] of [
    [x - 42, y - 30, 1, false], [x + 38, y + 34, -1, true],
  ]) {
    if (inspectFirst) {
      await touch('touchStart', [[sx, sy]])
      await page.waitForTimeout(650)
      await touch('touchEnd', [])
    } else {
      await page.touchscreen.tap(sx, sy)
    }
    const reference = await candlePosition(null, true)
    const span = (await ranges()).time
    await touch('touchStart', [[sx, sy]])
    for (const [mx, my] of [[2, 9], [7, 14], [18, 16], [34, 18], [52, 20]]) {
      await touch('touchMove', [[sx + dx * mx, sy + my]])
      await paint()
    }
    const moved = ((await candlePosition(reference.time)).x - reference.x) * dx
    assert(moved > 24, JSON.stringify({ message: 'One-finger plot drag must move the candles', inspectFirst, moved }))
    assert(Math.abs((await ranges()).time - span) < .01)
    assert.equal(await page.evaluate(() => window.scrollY), 0)
    await page.waitForTimeout(180)
    await touch('touchEnd', [])
  }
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
  for (const [label, type] of [['Trend Line','line'], ['Freehand','freehand'], ['Fibonacci Retracement','fibonacci'], ['1:2','box']]) {
    await button('Draw').click()
    await page.locator('.study-rail').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    const sheet = await page.locator('.study-rail').boundingBox()
    assert(sheet.y > 0 && Math.abs(sheet.y + sheet.height - 844) < 1)
    if (type === 'line') await page.screenshot({ path: resolve(process.argv[2], 'draw-sheet.png') })
    await button(label).tap()
    await nav('Chart').waitFor()
    await touch('touchStart', [[x-38,y-30]])
    await touch('touchMove', [[x+38,y+30]])
    await touch('touchEnd', [])
    const drawing = page.locator('[data-drawing="' + type + '"]')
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
  await button('Assess chart').waitFor()
  assert(await page.locator('#voice-title').isVisible())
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
  assert(await button('New candle notifications for AMD').isDisabled())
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
      const title = sheet.getByRole('heading', { name: 'Paper trading', exact: true })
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
      const scrolled = await sheet.evaluate(element => {
        element.scrollTop = 70
        return element.scrollTop
      })
      assert(scrolled > 0)
      assert.equal((await title.boundingBox()).y, initialTitle.y, 'Paper trading title must stay visible when scrolled')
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
    const gripY = handle.y + handle.height / 2
    const pane = grip.locator('xpath=ancestor::aside')
    const full = await pane.boundingBox()
    await touch('touchStart', [[120,gripY]])
    await touch('touchMove', [[120,gripY+60]])
    await page.waitForTimeout(340)
    await touch('touchEnd', [])
    const shorter = await pane.boundingBox()
    assert(Math.abs(full.height - shorter.height - 60) < 2, name + ' must retain its resized height')
    assert(Math.abs(full.y + full.height - shorter.y - shorter.height) < 2)
    const moved = await grip.boundingBox()
    const y2 = moved.y + moved.height / 2
    await touch('touchStart', [[120,y2]])
    await touch('touchMove', [[120,y2-36]])
    await touch('touchEnd', [])
    const taller = await pane.boundingBox()
    assert(Math.abs(taller.height - shorter.height - 36) < 2)
    const raised = await grip.boundingBox()
    await touch('touchStart', [[120,raised.y+20]])
    await touch('touchMove', [[120,raised.y+68]])
    await touch('touchEnd', [])
    await nav('Chart').waitFor()
  }
  await nav('Backtest').tap()
  await page.getByRole('region', { name: 'Daily strategy backtest' }).waitFor()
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
  const deskTop = (await page.locator('#desk').boundingBox()).y
  await touch('touchStart', [[170,22]])
  await touch('touchMove', [[170,115]])
  await page.getByText('Release to refresh').waitFor()
  await page.locator('.pull-reveal .reload-wheel').waitFor()
  await page.waitForFunction(top => document.querySelector('#desk').getBoundingClientRect().top > top + 20, deskTop)
  const wheel = await page.locator('.pull-reveal .reload-wheel').boundingBox()
  const pullWheel = page.locator('.pull-reveal .reload-wheel')
  assert.match(await pullWheel.evaluate(el => getComputedStyle(el).maskImage), /reload-wheel\.svg/)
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
  assert.deepEqual(errors, [])
  // Simulate a new entry bundle appearing while the phone keeps the old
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
  await updatePage.getByRole('heading', { name: 'AI assistant' }).waitFor()
  await updateNav.getByRole('button', { name: 'Backtest', exact: true }).tap()
  const newEntry = '/src/main.js?smoke-build=next'
  const nextHtml = (await (await updatePage.request.get(fixtureUi)).text()).replace('/src/main.js', newEntry)
  const htmlRequests = []
  await updatePage.route(fixtureUi + '/', async route => {
    htmlRequests.push(route.request().resourceType())
    await route.fulfill({ contentType: 'text/html', body: nextHtml })
  })
  const nextModule = updatePage.waitForResponse(response => new URL(response.url()).pathname +
    new URL(response.url()).search === newEntry)
  await pullToRefresh()
  assert((await nextModule).ok())
  await updatePage.locator('.masthead').waitFor()
  assert.deepEqual(htmlRequests, ['fetch', 'document'])
  assert.equal(await updatePage.locator(`script[src="${newEntry}"]`).count(), 1)
  assert.equal(await selectedTab.textContent(), 'Backtest')
  await updatePage.getByRole('region', { name: 'Daily strategy backtest' }).waitFor()
  await updatePage.close()
  console.log(JSON.stringify({ desktopDailySmaDefault: true, desktopPresetPersistence: true, directionalPinch: true, centerAndStationaryFingerAnchored: true, stablePinchRelease: true, scrubNavigation: true, compactWatchlist: true, drawingHoldDelete: true, pullRefresh: true, mobileTabRestoration: true, mobileNavigation: true, candleAlert: true, aiCapture: true, preferencePersistence: true, sharedChart: true, desktopResize: true }))
} finally { await browser.close() }
