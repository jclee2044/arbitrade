import { formatEastern } from '../frontend/src/display-time.js'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

export async function checkTouchCrosshair(page, touch, screenshot) {
  const chart = page.locator('.market-column')
  const crosshair = chart.locator('.touch-crosshair')
  const points = await chart.evaluate(el => {
    const axes = el.__vueParentComponent?.props.market.drawingAxes()
    if (!axes) {
      const pane = el.querySelector('.chart canvas').getBoundingClientRect()
      return [[.47, .38], [.53, .38], [.53, .7], [.51, .02]]
        .map(([width, height]) => ({ client: [pane.left + pane.width * width, pane.top + pane.height * height] }))
    }
    const { scale, prices } = axes
    const pane = prices.getPane().getHTMLElement().getBoundingClientRect()
    const index = scale.coordinateToLogical(scale.width() / 2)
    const candle = prices.dataByIndex(index), next = prices.dataByIndex(index + 1)
    if (!candle || !next) throw new Error('Need adjacent candles near the plot center')
    const center = scale.timeToCoordinate(candle.time)
    const coordinates = [[-.22, .38], [.27, .38], [.27, .7], [.21, .02]]
    return coordinates.map(([fraction, height]) => {
      const x = center + fraction * scale.options().barSpacing
      const y = pane.height * height
      return { client: [pane.left + x, pane.top + y], index: scale.coordinateToLogical(x) }
    })
  })
  assert.equal(points[0].index, points[1].index, 'Both x positions must be in the same candle')
  const range = () => chart.evaluate(el => el.__vueParentComponent?.props.market.drawingAxes().scale.getVisibleLogicalRange())
  const initialRange = await range()
  await page.waitForFunction(([x, y]) => document.elementFromPoint(x, y)?.closest('.chart'), points[0].client)
  const [x, y] = points[0].client
  const nextX = await chart.evaluate(el => {
    const axes = el.__vueParentComponent?.props.market.drawingAxes()
    if (!axes) {
      const pane = el.querySelector('.chart canvas').getBoundingClientRect()
      return pane.left + pane.width * .76
    }
    const { scale, prices } = axes
    const pane = prices.getPane().getHTMLElement().getBoundingClientRect()
    return pane.left + scale.logicalToCoordinate(scale.coordinateToLogical(scale.width() / 2) + 1)
  })
  const snapped = () => crosshair.evaluate(el => ({
    text: el.firstElementChild.innerText,
    names: Array.from(el.querySelectorAll('dt'), term => term.textContent),
    values: Array.from(el.querySelectorAll('dd'), value => value.textContent),
    x: parseFloat(getComputedStyle(el, '::before').left),
    y: parseFloat(getComputedStyle(el, '::after').top),
  }))
  await touch('touchStart', [[x, y]])
  await page.waitForTimeout(300)
  assert(await crosshair.isHidden(), 'The OHLC bubble should stay hidden during a brief hold')
  await crosshair.waitFor({ state: 'visible', timeout: 550 })
  const candle = await snapped()
  assert.deepEqual(candle.names, ['Open', 'High', 'Low', 'Close'])
  for (const value of candle.values) assert.match(value, /^\$[\d,.]+$/)
  assert.match(candle.text, / at \d{1,2}:\d{2} [ap]\.m\.\nOpen/)
  if (screenshot) await page.screenshot({ path: screenshot.replace(/\.png$/, '-candle.png') })
  if (initialRange) {
    const values = await chart.evaluate((el, x) => {
      const { scale, prices } = el.__vueParentComponent.props.market.drawingAxes()
      const pane = prices.getPane().getHTMLElement().getBoundingClientRect()
      const candle = prices.dataByIndex(scale.coordinateToLogical(x - pane.left))
      return [candle.open, candle.high, candle.low, candle.close]
    }, x)
    const candlePrice = new Intl.NumberFormat('en-US', {
      style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4,
    })
    assert.deepEqual(candle.values, values.map(value => candlePrice.format(value)))
  }
  await touch('touchMove', [[x, y + 30]])
  assert.deepEqual(await snapped(), candle, 'An inspection drag should stay on the candle when only y changes')
  await touch('touchMove', [[nextX, y + 30]])
  assert.notEqual((await snapped()).text, candle.text, 'Dragging sideways should inspect the next candle')
  await touch('touchEnd', [])
  await crosshair.waitFor({ state: 'hidden' })
  if (initialRange) assert(await chart.evaluate((el, x) => {
    const market = el.__vueParentComponent.props.market
    const { scale, prices } = market.drawingAxes()
    const pane = prices.getPane().getHTMLElement().getBoundingClientRect()
    return market.pinned && market.selectedTime === scale.coordinateToTime(x - pane.left)
  }, nextX), 'Release should select the candle under the drag')

  const selectedTime = () => chart.evaluate(el => el.__vueParentComponent?.props.market.selectedTime)
  await touch('touchStart', [[nextX, y]])
  await touch('touchEnd', [])
  assert(await crosshair.isHidden(), 'A quick tap should select without opening a bubble')
  const selectedBeforeHold = await selectedTime()
  const holdPoint = points[1].client
  await touch('touchStart', [holdPoint])
  assert(await crosshair.isVisible(), 'The second touch should show the exact crosshair immediately')
  const held = await crosshair.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    return {
      x: bounds.left + parseFloat(getComputedStyle(el, '::before').left),
      y: bounds.top + parseFloat(getComputedStyle(el, '::after').top),
      time: el.querySelector('.touch-crosshair-label > div').innerText,
      price: el.querySelector('.touch-crosshair-label > strong').innerText,
    }
  })
  assert.match(held.time, /^(?:Today|Yesterday|[23] days ago|[A-Z][a-z]{2} \d{1,2}) at \d{1,2}:\d{2} [ap]\.m\.$/)
  assert.match(held.price, /^Price \$[\d,]+\.\d{2}$/)
  assert(Math.abs(held.x - holdPoint[0]) < .1 && Math.abs(held.y - holdPoint[1]) < .1,
    'A stationary second touch should show the crosshair at the contact')
  await page.waitForTimeout(300)
  await touch('touchEnd', [])
  await crosshair.waitFor({ state: 'hidden' })
  assert.equal(await selectedTime(), selectedBeforeHold, 'Releasing a free hold should preserve candle selection')

  await touch('touchStart', [[x, y]])
  await touch('touchEnd', [])
  await touch('touchStart', [[x, y + 30]])
  assert(await crosshair.isVisible(), 'Dragging can begin as soon as the second touch starts')
  const currency = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
  })
  if (initialRange) await chart.evaluate(el => {
    const { scale, prices } = el.__vueParentComponent.props.market.drawingAxes()
    const index = scale.coordinateToLogical(scale.width() / 2)
    const candle = prices.dataByIndex(index)
    const center = scale.timeToCoordinate(candle.time)
    const observer = new AbortController()
    window.addEventListener('touchmove', event => {
      const pane = prices.getPane().getHTMLElement().getBoundingClientRect()
      const { clientX, clientY } = event.touches[0]
      const x = clientX - pane.left
      const neighbor = prices.dataByIndex(index + Math.sign(x - center))
      const fraction = (x - center) / (scale.timeToCoordinate(neighbor.time) - center)
      el.crosshairContact = {
        time: candle.time + fraction * (neighbor.time - candle.time),
        price: prices.coordinateToPrice(clientY - pane.top),
      }
    }, { capture: true, passive: true, signal: observer.signal })
    window.addEventListener('touchend', () => observer.abort(), { capture: true, once: true })
  })
  const labels = []
  for (const [i, { client }] of points.entries()) {
    await touch('touchMove', [client])
    const actual = await crosshair.evaluate(el => {
      const { left, top } = el.getBoundingClientRect()
      const label = el.firstElementChild
      const vertical = getComputedStyle(el, '::before')
      const horizontal = getComputedStyle(el, '::after')
      return {
        x: left + parseFloat(vertical.left), y: top + parseFloat(horizontal.top),
        borders: [vertical.borderLeftWidth, horizontal.borderTopWidth],
        time: label.firstElementChild.textContent,
        price: label.querySelector('strong').innerText,
        candleDetailsHidden: getComputedStyle(label.querySelector('dl')).display === 'none',
        contact: el.closest('.market-column').crosshairContact,
        label: label.getBoundingClientRect().toJSON(),
      }
    })
    assert.deepEqual(actual.borders, ['1px', '1px'])
    assert(Math.abs(actual.x - client[0]) < .1 && Math.abs(actual.y - client[1]) < .1, JSON.stringify({ actual, client }))
    assert(actual.candleDetailsHidden)
    assert.match(actual.time, /^(?:Today|Yesterday|[23] days ago|[A-Z][a-z]{2} \d{1,2}) at \d{1,2}:\d{2} [ap]\.m\.$/)
    assert.match(actual.price, /^Price \$[\d,]+\.\d{2}$/)
    if (actual.contact) {
      assert.equal(actual.time, formatEastern(actual.contact.time))
      assert.equal(actual.price, 'Price ' + currency.format(actual.contact.price))
    }
    labels.push(actual)
    assert(actual.label.left >= 0 && actual.label.right <= page.viewportSize().width)
    assert(i === 3 ? actual.label.top - client[1] >= 23 : client[1] - actual.label.bottom >= 35)
    if (i === 2 && screenshot) await page.screenshot({ path: screenshot })
  }
  await touch('touchEnd', [])
  await crosshair.waitFor({ state: 'hidden' })
  assert.notEqual(labels[0].time, labels[1].time)
  assert.equal(labels[0].price, labels[1].price)
  assert.equal(labels[1].time, labels[2].time)
  assert.notEqual(labels[1].price, labels[2].price)
  assert.deepEqual(await range(), initialRange)

  const canvas = chart.locator('.chart canvas').first()
  const imageBeforePan = await canvas.evaluate(el => el.toDataURL())
  const selectionBeforePan = await selectedTime()
  await touch('touchStart', [[x, y]])
  await page.waitForTimeout(300)
  await touch('touchMove', [[x + 65, y + 15]])
  await page.waitForFunction(image => document.querySelector('.chart canvas')?.toDataURL() !== image,
    imageBeforePan, { timeout: 2000 })
  if (initialRange) assert((await range()).from < initialRange.from, 'Dragging right should reveal earlier times')
  await page.waitForTimeout(600)
  assert(await crosshair.isHidden(), 'Dragging before the hold deadline should pan and cancel inspection')
  await touch('touchMove', [[x, y]])
  await touch('touchEnd', [])
  assert.equal(await selectedTime(), selectionBeforePan, 'Panning should preserve the selected candle')

  await touch('touchStart', [[x, y]])
  await touch('touchStart', [[x, y], [x + 45, y]])
  await page.waitForTimeout(600)
  assert(await crosshair.isHidden(), 'A second finger should cancel the pending inspection')
  await touch('touchEnd', [])

  await touch('touchStart', [[x, y]])
  await crosshair.waitFor({ state: 'visible', timeout: 2000 })
  assert.deepEqual((await snapped()).names, candle.names)
  await touch('touchCancel', [])
  await crosshair.waitFor({ state: 'hidden' })

  const imageBeforeZoom = await canvas.evaluate(el => el.toDataURL())
  const beforeZoom = await range()
  await touch('touchStart', [[x - 35, y], [x + 35, y]])
  await touch('touchMove', [[x - 55, y], [x + 55, y]])
  await page.waitForFunction(image => document.querySelector('.chart canvas')?.toDataURL() !== image,
    imageBeforeZoom, { timeout: 2000 })
  if (beforeZoom) {
    const afterZoom = await range()
    assert(afterZoom.to - afterZoom.from < beforeZoom.to - beforeZoom.from, 'Spreading two fingers should zoom in')
  }
  await touch('touchEnd', [])
}

async function usePlacementCandles(page, local) {
  const candles = Array.from({ length: 21 }, (_, i) => ({
    timestamp: new Date(Date.UTC(2026, 10, i + 1, 14, 30)).toISOString(),
    volume: 1000,
    ...(local
      ? i < 14 ? { open: 12.55, high: 13.2, low: 12.4, close: 12.95 }
        : { open: 14.25, high: 14.45, low: 12.4, close: 13.85 }
      : { open: i < 19 ? 12.95 : 13.6, high: i < 19 ? 13.9 : 15.5,
          low: i < 18 ? 12.75 : i === 18 ? 12.6 : 12.05, close: i < 19 ? 13.6 : 13.25 }),
  }))
  await page.routeWebSocket(/\/api\/live\?/, socket => {
    const url = new URL(socket.url())
    socket.send(JSON.stringify({
      type: 'snapshot', symbol: url.searchParams.get('symbol'), interval: url.searchParams.get('timeframe'),
      candles, coverage: [], source: 'Fixture', feed: { status: 'disabled' }, has_older: false,
    }))
  })
}

async function checkCandleBubblePlacement(page, touch, screenshot) {
  const chart = page.locator('.market-column')
  const label = chart.locator('.touch-crosshair-label')
  const { x, below, candlesTop, candlesBottom, outliersTop } = await chart.evaluate(el => {
    const canvas = el.querySelector('.chart canvas')
    const rect = canvas.getBoundingClientRect()
    const { width, height } = canvas
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data
    let first = height, last = -1, outlierFirst = height, outlierLast = -1
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2]
      const row = Math.floor(offset / 4 / width)
      if (r === 8 && g === 76 && b === 61) {
        first = Math.min(first, row)
        last = Math.max(last, row)
      } else if (r === 104 && g === 45 && b === 64) {
        outlierFirst = Math.min(outlierFirst, row)
        outlierLast = Math.max(outlierLast, row)
      }
    }
    if (last < first || outlierFirst >= first || outlierLast <= last) throw new Error('Expected tall outlier wicks')
    const candlesTop = rect.top + first * rect.height / height
    const candlesBottom = rect.top + (last + 1) * rect.height / height
    const outliersTop = rect.top + outlierFirst * rect.height / height
    const outliersBottom = rect.top + (outlierLast + 1) * rect.height / height
    return { x: rect.left + rect.width / 2,
      below: (outliersBottom + candlesBottom) / 2, candlesTop, candlesBottom, outliersTop }
  })
  async function capture(side, y) {
    if (!screenshot) return
    await page.evaluate(({ x, y }) => {
      const marker = document.createElement('div')
      marker.id = 'smoke-touch-marker'
      Object.assign(marker.style, {
        position: 'fixed', left: x + 'px', top: y + 'px', transform: 'translate(-50%, -50%)',
        width: '26px', height: '26px', border: '2px solid #385f85', borderRadius: '50%',
        background: '#5384af30', pointerEvents: 'none', zIndex: '1000',
      })
      document.body.append(marker)
    }, { x, y })
    await page.screenshot({ path: screenshot.replace(/\.png$/, '-' + side + '.png') })
    await page.locator('#smoke-touch-marker').evaluate(el => el.remove())
  }
  await touch('touchStart', [[x, below]])
  await label.getByText('Open', { exact: true }).waitFor({ state: 'visible' })
  const span = candlesBottom - candlesTop
  for (const y of [candlesBottom - span * .25, below]) {
    await touch('touchMove', [[x, y]])
    const box = await label.boundingBox()
    const edge = box.y + box.height
    const gap = Math.min(candlesTop, y) - edge
    assert(gap >= 5 && gap <= 12 && edge > outliersTop, JSON.stringify({ box, y, candlesTop, outliersTop }))
  }
  await capture('above', below)
  await touch('touchEnd', [])
  await label.waitFor({ state: 'hidden' })
}

async function checkLocalCandlePlacement(page, touch, screenshot) {
  const label = page.locator('.touch-crosshair-label')
  const { left, right, y, leftHigh, rightHigh } = await page.locator('.chart canvas').first().evaluate(canvas => {
    const rect = canvas.getBoundingClientRect()
    const { width, height } = canvas
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data
    let greenTop = height, redTop = height, bottom = 0
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2]
      const row = Math.floor(offset / 4 / width)
      const green = r === 8 && g === 76 && b === 61
      const red = r === 104 && g === 45 && b === 64
      if (green) greenTop = Math.min(greenTop, row)
      if (red) redTop = Math.min(redTop, row)
      if (green || red) bottom = Math.max(bottom, row)
    }
    const toY = row => rect.top + row * rect.height / height
    return {
      left: rect.left + rect.width * .12, right: rect.left + rect.width * .88,
      y: (toY(bottom) + rect.bottom) / 2, leftHigh: toY(greenTop), rightHigh: toY(redTop),
    }
  })
  assert(leftHigh - rightHigh > 35, 'Fixture should have clearly separated price areas')
  await touch('touchStart', [[left, y]])
  await label.getByText('Open', { exact: true }).waitFor({ state: 'visible' })
  for (const [i, [x, high]] of [[left, leftHigh], [right, rightHigh], [left, leftHigh]].entries()) {
    if (i) await touch('touchMove', [[x, y]])
    const box = await label.boundingBox()
    const gap = high - (box.y + box.height)
    assert(gap >= 5 && gap <= 12, JSON.stringify({ box, x, y, high, gap }))
    if (screenshot && i < 2) await page.screenshot({ path: screenshot.replace(/\.png$/, i ? '-right.png' : '-left.png') })
  }
  await touch('touchEnd', [])
  await label.waitFor({ state: 'hidden' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
  const fixture = process.env.ARBITRADE_FRONTEND_PORT
  const sites = fixture ? ['http://127.0.0.1:' + fixture] : process.argv.slice(2)
  assert(sites.length)
  const checked = []
  try {
    for (const site of sites) {
      for (const width of [390, 320]) {
        const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true })
        await page.goto(site)
        const chartTab = page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Chart', exact: true })
        if (await chartTab.getAttribute('aria-current') !== 'page') await chartTab.tap()
        await page.locator('#arbitrade-opening').waitFor({ state: 'hidden' })
        await page.waitForFunction(() => {
          const market = document.querySelector('.market-column')?.__vueParentComponent?.props.market
          return market ? market.chartVerified && market.candles.length > 2
            : document.querySelector('.chart canvas') && !document.querySelector('.chart-empty')
        })
        await page.locator('.market-column').evaluate(el => Promise.all(el.getAnimations({ subtree: true })
          .filter(animation => animation.effect.getTiming().iterations !== Infinity).map(animation => animation.finished)))
        const session = await page.context().newCDPSession(page)
        const touch = (type, points) => session.send('Input.dispatchTouchEvent', {
          type, touchPoints: points.map(([x, y]) => ({ x, y })),
        })
        const screenshot = fixture && resolve(process.argv[2], 'crosshair-' + width + '.png')
        await checkTouchCrosshair(page, touch, screenshot)
        await page.close()
        for (const local of [false, true]) {
          const placement = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true })
          await usePlacementCandles(placement, local)
          await placement.goto(site)
          const placementTab = placement.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Chart', exact: true })
          if (await placementTab.getAttribute('aria-current') !== 'page') await placementTab.tap()
          await placement.locator('#arbitrade-opening').waitFor({ state: 'hidden' })
          await placement.locator('.chart canvas').first().waitFor()
          const placementSession = await placement.context().newCDPSession(placement)
          const placementTouch = (type, points) => placementSession.send('Input.dispatchTouchEvent', {
            type, touchPoints: points.map(([x, y]) => ({ x, y })),
          })
          const check = local ? checkLocalCandlePlacement : checkCandleBubblePlacement
          await check(placement, placementTouch, screenshot)
          await placement.close()
        }
        checked.push({ site, width })
      }
    }
    console.log(JSON.stringify({ crosshair: checked }))
  } finally {
    await browser.close()
  }
}
