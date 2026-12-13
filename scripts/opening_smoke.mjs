import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const origin = process.argv[3] ?? `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const output = process.argv[2]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const title = 'Opening Arbitrade'
const firstMessage = 'Reconciling the opening ledger…'
const secondMessage = 'Shushing the volatility…'
const thirdMessage = 'Cross-examining the moving averages…'
const statusCount = 20
const appEntry = /\/(?:src\/main\.js|assets\/index-[^/]+\.js)(?:\?.*)?$/
const minimum = 2000
const topTint = '#084c3d'

async function openPage(options) {
  const page = await browser.newPage(options)
  if (process.argv[3]) {
    await page.addInitScript(() => {
      const read = window.fetch.bind(window)
      window.fetch = (input, options) => {
        const method = options?.method || input.method || 'GET'
        if (!['GET', 'HEAD'].includes(method.toUpperCase())) return Promise.reject(Error('Read-only opening check'))
        return read(input, options)
      }
    })
  }
  return page
}

async function heldStartup(page) {
  let release
  const gate = new Promise(resolve => { release = resolve })
  // Hold the Vue entry while letting the pre-mount opening assets run normally.
  await page.route(appEntry, async route => {
    await gate
    await route.continue()
  })
  await page.goto(origin, { waitUntil: 'commit' })
  await page.getByRole('heading', { name: title }).waitFor()
  return release
}

async function layout(page) {
  const viewport = page.viewportSize()
  const screen = await page.locator('.opening-status').boundingBox()
  const emblem = await page.locator('.opening-emblem').boundingBox()
  const heading = await page.locator('.opening-label').boundingBox()
  const status = page.locator('.opening-message')
  const message = await status.boundingBox()
  assert.deepEqual(screen, { x: 0, y: 0, ...viewport })
  assert(Math.abs(emblem.x + emblem.width / 2 - screen.width / 2) < 1)
  assert(Math.abs(emblem.y + emblem.height / 2 - screen.height * .405) < 1)
  const gap = heading.y - (emblem.y + emblem.height)
  assert(gap >= 17 && gap <= 40, `The opening title should sit close below the diamond, measured ${gap.toFixed(1)}px`)
  assert(heading.y + heading.height < message.y)
  assert(message.y + message.height < screen.height)
  assert.equal(await status.evaluate(el => getComputedStyle(el).color), 'rgb(241, 235, 221)')
}

async function motion(page) {
  const gem = page.locator('.opening-gem')
  await gem.waitFor()
  const samples = await gem.evaluate(async svg => {
    const glint = svg.querySelector('g > path')
    const phrase = document.querySelector('.opening-message')
    const frames = []
    const start = performance.getEntriesByName('arbitrade-opening-start')[0].startTime
    return new Promise(resolve => {
      function sample(now) {
        const x = glint.transform.baseVal.getItem(0).matrix.e / 8.6
        const z = Math.sqrt(Math.max(0, 1 - x * x)) * (Number(glint.getAttribute('opacity')) > 0 ? 1 : -1)
        frames.push({ time: now - start, angle: Math.atan2(x, z), text: phrase.textContent })
        if (now - start < 5450) requestAnimationFrame(sample)
        else resolve(frames)
      }
      requestAnimationFrame(sample)
    })
  })
  assert(samples.length > 30)
  const speeds = samples.slice(1).map((sample, i) => {
    const delta = sample.angle - samples[i].angle
    const change = Math.atan2(Math.sin(delta), Math.cos(delta))
    assert(change < 0.002, `The diamond moved to the right at ${sample.time.toFixed(0)} ms`)
    return { time: sample.time, velocity: -change / ((sample.time - samples[i].time) / 1000) }
  })
  const angleAt = time => samples.find(sample => sample.time >= time).angle
  for (const start of [0, 1500, 3000]) {
    assert.notEqual(angleAt(start + 990), angleAt(start + 1100), 'The diamond should still be coasting near one second')
    assert.equal(angleAt(start + 1210), angleAt(start + 1390), 'The diamond should settle between flicks')
  }
  const flicks = [1500, 3000].map(expected => {
    const motion = speeds.filter(sample => Math.abs(sample.time - expected) < 180)
    const onset = motion.find(sample => sample.velocity > 8)
    assert(onset, `Expected a new flick around ${expected} ms`)
    assert(Math.abs(onset.time - expected) < 100)
    const peak = Math.max(...motion.map(sample => sample.velocity))
    assert(peak > 15, `The diamond should turn quickly at the start of each flick (peak ${peak.toFixed(1)} rad/s)`)
    return { startMs: Math.round(onset.time), peakRadPerSec: +peak.toFixed(1) }
  })
  const lateSpeed = Math.abs(angleAt(2320) - angleAt(2080)) / 0.24
  assert(lateSpeed < flicks[0].peakRadPerSec / 4)
  const statuses = samples.filter((sample, i) => !i || sample.text !== samples[i - 1].text)
  assert.deepEqual(statuses.map(sample => sample.text),
    [secondMessage, thirdMessage, 'Building a position in patience…'])
  const statusChangeMs = statuses.slice(1).map(sample => Math.round(sample.time))
  assert(Math.abs(statusChangeMs[0] - 2000) < 200, 'The first status should last two seconds')
  assert(Math.abs(statusChangeMs[1] - statusChangeMs[0] - 2000) < 200, 'Later statuses should last two seconds')
  return { flicks, lateRadPerSec: +lateSpeed.toFixed(1), statusChangeMs }
}

async function readStatusPool() {
  const page = await openPage({ viewport: { width: 390, height: 844 } })
  try {
    await page.route(appEntry, route => route.abort())
    await page.addInitScript(() => {
      const wait = window.setTimeout.bind(window)
      window.setTimeout = (callback, delay, ...args) => wait(callback, delay === 2000 ? 35 : delay, ...args)
      window.openingSmokeLines = []
      new MutationObserver(() => {
        const text = document.querySelector('.opening-status[data-managed] .opening-message')?.textContent
        if (text && text !== window.openingSmokeLines.at(-1)) window.openingSmokeLines.push(text)
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-managed'] })
    })
    await page.goto(origin)
    await page.waitForFunction(count => window.openingSmokeLines.length > count, statusCount)
    const order = await page.evaluate(() => window.openingSmokeLines)
    const pool = new Set(order.slice(0, statusCount))
    assert.equal(pool.size, statusCount)
    assert.deepEqual([...pool].filter(line => line.startsWith('Testing ')),
      ['Testing today’s alpha…'])
    assert.equal(order[statusCount], order[0], 'The opening sequence should loop after all 20 lines')
    const words = new Intl.Segmenter('en', { granularity: 'word' })
    for (const line of pool) {
      const count = [...words.segment(line)].filter(part => part.isWordLike).length
      assert(count <= 5, `Opening line has ${count} words: ${line}`)
      assert.match(line, /^\p{L}+(?:-\p{L}+)*ing\s/u, `Opening line should lead with a gerund: ${line}`)
    }
    return pool
  } finally {
    await page.close()
  }
}

function revealFrames(page) {
  return page.evaluate(() => new Promise(resolve => {
    const screen = document.querySelector('.opening-status')
    const app = document.getElementById('app')
    const emblem = screen.querySelector('.opening-emblem')
    const frames = []
    function sample(now) {
      if (!screen.isConnected) {
        resolve(frames)
        return
      }
      if (screen.hasAttribute('data-leaving')) {
        const rim = screen.querySelector('.opening-rim')
        const matrix = rim.getScreenCTM()
        const backdrop = document.querySelector('.opening-backdrop')
        const clip = getComputedStyle(backdrop).clipPath
        const outline = clip.split(',').slice(6, 11).map(pair => pair.trim().split(/\s+/).map(Number.parseFloat))
        const gradient = screen.querySelector('#arbitrade-opening-rim')
        const masthead = app.querySelector('.masthead').getBoundingClientRect()
        const workspacePreparing = app.hasAttribute('data-opening-preparing')
        const rimTop = rim.getBoundingClientRect().top
        const rimColor = getComputedStyle(rim).fill
        const emeraldEnd = new DOMPoint(0, gradient.y1.baseVal.value).matrixTransform(matrix).y
        frames.push({ now, outline, rimTop, rimColor, emeraldEnd, workspacePreparing,
          mastheadBottom: masthead.bottom, size: emblem.getBoundingClientRect().width, inert: app.inert,
          pending: Boolean(app.querySelector('[data-opening-pending]')),
          emeraldColor: gradient.firstElementChild.getAttribute('stop-color') })
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
}

function insideOutline(outline, x, y) {
  let inside = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [a, b] = outline[i], [c, d] = outline[j]
    if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside
  }
  return inside
}

async function verifyReveal(page, release, name) {
  const recorded = revealFrames(page)
  release()
  await page.waitForFunction(() => {
    const facets = document.querySelector('.opening-status[data-leaving] .opening-gem g')
    return facets && Number(facets.getAttribute('opacity')) < .15
  })
  const reveal = await page.screenshot({ path: join(output, `${name}-reveal.png`) })
  if (name !== 'desktop') {
    const { height } = page.viewportSize()
    const center = await sampleRow(page, reveal, height * .53, [.45, .5, .55])
    const outside = await sampleRow(page, reveal, height * .15, [.04, .96])
    assert(outside.every(([red, green, blue]) => red < 40 && green < 100 && blue < 90),
      'The loading backdrop should still be visible outside the diamond')
    assert(center.some(([red, green, blue]) => red > 143 && green > 145 && blue > 135),
      `The chart should be visible through the expanding diamond. Observed ${JSON.stringify(center)}`)
  }
  if (page.viewportSize().width <= 700) {
    await page.waitForFunction(() => {
      const rim = document.querySelector('.opening-status[data-leaving] .opening-gem > path')
      return rim && rim.getBoundingClientRect().top < 0
    }, null, { timeout: 1500 })
    await verifyTopTint(page, await page.screenshot({ path: join(output, `${name}-top-edge.png`) }))
  }
  const frames = await recorded
  const first = frames[0], last = frames.at(-1)
  const { width, height } = page.viewportSize()
  assert(frames.length >= 15)
  assert.equal(first.pending, false)
  assert(frames.every((frame, i) => frame.inert && frame.workspacePreparing && frame.outline.length === 5 &&
    frame.outline.flat().every(Number.isFinite) && (!i || frame.size >= frames[i - 1].size - 0.03)))
  assert(last.now - first.now >= 800 && last.now - first.now <= 1080)
  const corners = [[1, 1], [width - 1, 1], [1, height - 1], [width - 1, height - 1]]
  assert(corners.every(([x, y]) => !insideOutline(first.outline, x, y)))
  assert(corners.every(([x, y]) => insideOutline(last.outline, x, y)),
    `Final diamond must cover ${width} × ${height}: ${JSON.stringify(last.outline)}`)
  if (width <= 700) {
    const crossingIndex = frames.findIndex(frame => frame.rimTop < frame.mastheadBottom)
    assert(crossingIndex > 0, 'The rim should pass through the masthead during the reveal')
    for (const frame of frames.slice(crossingIndex)) {
      assert.match(frame.rimColor, /#arbitrade-opening-rim/)
      assert.equal(frame.emeraldColor, topTint)
      assert(Math.abs(frame.emeraldEnd - frame.mastheadBottom) < 1,
        'The rim should stay emerald through the entire masthead')
    }
  }
  return { count: frames.length, reveal }
}

async function sampleRow(page, screenshot, row, fractions) {
  return page.evaluate(async ({ png, row, fractions }) => {
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = 1
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, -Math.round(row * image.naturalHeight / innerHeight))
    const { data } = context.getImageData(0, 0, canvas.width, 1)
    return fractions.map(fraction =>
      Array.from(data.slice(Math.floor(canvas.width * fraction) * 4, Math.floor(canvas.width * fraction) * 4 + 3)))
  }, { png: screenshot.toString('base64'), row, fractions })
}

async function verifyTopTint(page, screenshot, row = 0) {
  const colors = await sampleRow(page, screenshot, row, [.03, .25, .5, .75, .97])
  colors.forEach(rgb => assert(rgb.every((value, index) => Math.abs(value - [8, 76, 61][index]) <= 1),
    `Row ${row} should match the native emerald tint. Observed ${rgb}.`))
}

async function verifySolidMasthead(page) {
  const paint = await page.locator('.masthead').evaluate(header => {
    const { backgroundColor, backgroundImage } = getComputedStyle(header)
    return { backgroundColor, backgroundImage }
  })
  assert.deepEqual(paint, { backgroundColor: 'rgb(8, 76, 61)', backgroundImage: 'none' })
}

async function desk(page) {
  await page.locator('#app[data-v-app]').waitFor()
  await page.locator('.opening-status').waitFor({ state: 'detached' })
  assert.equal(await page.locator('#app').evaluate(el => el.inert), false)
  await page.locator('.chart canvas').first().waitFor()
  const elapsed = await page.evaluate(() => performance.getEntriesByName('arbitrade-workspace-visible')[0].startTime -
    performance.getEntriesByName('arbitrade-opening-start')[0].startTime)
  assert(elapsed >= minimum, `Opened after ${elapsed.toFixed(0)} ms`)
  return Math.round(elapsed)
}

function hold() {
  let release
  const untilReleased = new Promise(resolve => { release = resolve })
  return { untilReleased, release }
}

async function delayedData() {
  const page = await openPage({ viewport: { width: 1440, height: 900 } })
  const chart = hold(), account = hold(), quotes = hold()
  await page.routeWebSocket(/\/api\/live\?/, client => {
    const server = client.connectToServer()
    server.onMessage(async message => {
      await chart.untilReleased
      client.send(message)
    })
  })
  await page.routeWebSocket(/\/api\/watchlist\/stream\?/, async client => {
    const base = { epoch: 'opening-smoke', session: '2026-11-11' }
    client.send(JSON.stringify({ ...base, type: 'snapshot', version: 0, status: 'loading', quotes: {} }))
    await quotes.untilReleased
    client.send(JSON.stringify({ ...base, type: 'delta', version: 1, status: 'partial',
      quotes: { AAPL: { price: 123.45, freshness: 'current', source: 'bar' } } }))
  })
  await page.route('**/api/paper/account?*', async route => {
    await account.untilReleased
    await route.continue()
  })
  await page.goto(origin)
  const indicator = page.locator('.opening-status:not([data-leaving])')
  const waitFor = path => page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok())
  await page.waitForFunction(ms => performance.now() >= performance.getEntriesByName('arbitrade-opening-start')[0].startTime + ms, minimum + 150)
  assert(await indicator.isVisible())
  assert.equal(await page.evaluate(() => performance.getEntriesByName('arbitrade-first-chart').length), 0)
  chart.release()
  await page.waitForFunction(() => performance.getEntriesByName('arbitrade-first-chart').length === 1)
  assert(await indicator.isVisible(), 'The chart alone must not release startup')
  const paperAccount = waitFor('/api/paper/account')
  account.release()
  assert.equal(new URL((await paperAccount).url()).searchParams.get('include_pnl_history'), 'false')
  await page.locator('.market-desk:not([data-opening-pending])').waitFor()
  assert(await indicator.isVisible(), 'Watchlist loading must still hold startup')
  const quote = page.locator('.pane-watchlist tr[data-symbol="AAPL"] td').first()
  const regularPoll = page.waitForRequest(request => {
    const url = new URL(request.url())
    return url.pathname === '/api/paper/account' && url.searchParams.get('include_pnl_history') === 'false'
  })
  quotes.release()
  const elapsed = await desk(page)
  assert.equal(await quote.innerText(), '123.45')
  assert.equal(await page.locator('.chart-empty, .chart-preview').count(), 0)
  await regularPoll
  await page.close()
  return elapsed
}

async function restoredTab(tab, path, pending, errorMessage) {
  const page = await openPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const response = hold()
  await page.addInitScript(value => sessionStorage.setItem('arbitrade.mobile.tab', value), tab)
  await page.route(path, async route => {
    await response.untilReleased
    await route.fulfill({ status: 503, json: { detail: 'Opening SmokeTest offline fixture' } })
  })
  await page.goto(origin)
  await page.locator(pending).waitFor()
  await page.waitForFunction(ms => performance.now() >= performance.getEntriesByName('arbitrade-opening-start')[0].startTime + ms, minimum + 100)
  assert(await page.locator('.opening-status:not([data-leaving])').isVisible())
  response.release()
  await page.locator('.opening-status').waitFor({ state: 'detached' })
  assert(await page.getByText(errorMessage).isVisible())
  assert.equal(await page.locator('.mobile-nav [aria-current=page]').getAttribute('value'), tab)
  await page.close()
}

async function stayCoveredWhileWaiting() {
  const page = await openPage({ viewport: { width: 390, height: 844 } })
  // Keep the connection open without delivering a first chart snapshot.
  await page.routeWebSocket(/\/api\/live\?/, () => {})
  await page.goto(origin)
  await page.locator('.market-desk[data-opening-pending]').waitFor()
  await page.setViewportSize({ width: 844, height: 320 })
  await page.getByText('Still waiting for workspace data…', { exact: true }).waitFor({ timeout: 18000 })
  await layout(page)
  const sparkle = page.locator('.opening-gem g > path')
  const pose = await sparkle.getAttribute('transform')
  await page.waitForFunction(previous => document.querySelector('.opening-gem g > path').getAttribute('transform') !== previous,
    pose, { timeout: 1800 })
  assert(await page.locator('.opening-status:not([data-leaving])').isVisible())
  assert.equal(await page.locator('#app').evaluate(el => el.inert), true)
  await page.close()
}

async function reopenDuringReconnect() {
  const page = await openPage({ viewport: { width: 390, height: 797 }, hasTouch: true, isMobile: true })
  await page.goto(origin)
  await desk(page)
  const chart = hold()
  const firstClosed = hold()
  let connections = 0
  await page.addInitScript(() => {
    const readStyle = window.getComputedStyle.bind(window)
    window.getComputedStyle = (element, pseudo) => {
      const style = readStyle(element, pseudo)
      if (element.id === 'arbitrade-opening' && performance.now() < 1000) {
        const read = style.getPropertyValue.bind(style)
        style.getPropertyValue = name => name === '--opening-emblem-center' ? '' : read(name)
      }
      return style
    }
  })
  await page.routeWebSocket(/\/api\/live\?/, client => {
    if (++connections === 1) {
      client.close({ code: 1011 })
      firstClosed.release()
      return
    }
    const server = client.connectToServer()
    server.onMessage(async message => {
      await chart.untilReleased
      client.send(message)
    })
  })
  await page.reload()
  await firstClosed.untilReleased
  await page.waitForFunction(ms => performance.now() >= performance.getEntriesByName('arbitrade-opening-start')[0].startTime + ms,
    minimum + 400)
  const cover = page.locator('.opening-status:not([data-leaving])')
  assert(await cover.isVisible(), 'A disconnected first chart must keep reopening covered')

  chart.release()
  await page.locator('.opening-status[data-leaving]').waitFor()
  const setHidden = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await setHidden(true)
  await cover.waitFor()
  assert.equal(await page.locator('.opening-backdrop').evaluate(backdrop => getComputedStyle(backdrop).clipPath), 'none')
  assert(await page.locator('.opening-backdrop').isVisible())
  await verifyReveal(page, () => setHidden(false), 'reopened-phone')
  await desk(page)
  await page.close()
}

try {
  await mkdir(output, { recursive: true })
  const messages = await readStatusPool()
  const desktop = await openPage({ viewport: { width: 1440, height: 900 } })
  await desktop.addInitScript(count => {
    const originalRandom = Math.random
    const reloading = sessionStorage.getItem('opening-smoke-launched') === 'yes'
    sessionStorage.setItem('opening-smoke-launched', 'yes')
    let draws = count - 1
    Math.random = () => {
      if (draws > 0 && performance.getEntriesByName('arbitrade-opening-start').length) {
        draws--
        return reloading ? .999 : 0
      }
      return originalRandom()
    }
  }, statusCount)
  const errors = []
  desktop.on('pageerror', error => errors.push(error.message))
  const release = await heldStartup(desktop)
  const desktopMotion = motion(desktop)
  await layout(desktop)
  await desktop.screenshot({ path: join(output, 'desktop.png') })
  const rotation = await desktopMotion
  const desktopReveal = await verifyReveal(desktop, release, 'desktop')
  const held = await desk(desktop)
  await desktop.unrouteAll({ behavior: 'wait' })
  await desktop.reload({ waitUntil: 'commit' })
  await desktop.getByRole('heading', { name: title }).waitFor()
  await desktop.locator('.opening-gem g > path').waitFor()
  assert.equal(await desktop.locator('.opening-message').textContent(), firstMessage)
  await desktop.getByText(secondMessage, { exact: true }).waitFor({ timeout: 3500 })
  const warm = await desk(desktop)
  await desktop.getByRole('tab', { name: 'Indicators', exact: true }).click()
  assert.deepEqual(errors, [])
  await desktop.close()

  const phone = await openPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  const safeInsets = { top: 47, bottom: 34, left: 0, right: 0 }
  const device = await phone.context().newCDPSession(phone)
  await device.send('Emulation.setSafeAreaInsetsOverride', { insets: safeInsets })
  const releasePhone = await heldStartup(phone)
  await layout(phone)
  assert.match(await phone.locator('meta[name="viewport"]').getAttribute('content'), /viewport-fit=cover/)
  assert.equal(await phone.locator('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute('content'), 'black-translucent')
  const theme = phone.locator('meta[name="theme-color"]')
  assert.equal(await theme.getAttribute('content'), topTint)
  assert(await phone.locator('.opening-status').evaluate(screen => screen.contains(document.elementFromPoint(innerWidth / 2, 1))))
  await phone.locator('.opening-gem g > path').waitFor()
  const phoneText = await phone.locator('.opening-message').textContent()
  assert(messages.has(phoneText))
  await phone.waitForFunction(first => document.querySelector('.opening-message').textContent !== first, phoneText)
  await verifyTopTint(phone, await phone.screenshot({ path: join(output, 'phone.png') }))
  const phoneReveal = await verifyReveal(phone, releasePhone, 'phone')
  await desk(phone)
  await verifySolidMasthead(phone)
  assert.equal(await theme.getAttribute('content'), topTint)
  await verifyTopTint(phone, phoneReveal.reveal)
  await verifyTopTint(phone, phoneReveal.reveal, 24)
  await verifyTopTint(phone, await phone.screenshot({ path: join(output, 'phone-ready.png') }))
  const nav = phone.getByRole('navigation', { name: 'Mobile workspace' })
  assert(await nav.isVisible())
  const masthead = await phone.locator('.masthead').boundingBox()
  const navBox = await nav.boundingBox()
  const chartDesk = await phone.locator('.market-desk').boundingBox()
  const actions = await phone.locator('.mobile-chart-actions').boundingBox()
  assert.equal(masthead.y, safeInsets.top)
  assert.equal(navBox.y + navBox.height, phone.viewportSize().height)
  assert.equal(await nav.evaluate(el => getComputedStyle(el).paddingBottom), '14px')
  assert(Math.abs(chartDesk.y + chartDesk.height - navBox.y) < 1)
  assert(actions.y + actions.height <= navBox.y)
  await phone.close()

  // Model the shorter viewport when the native status strip sits outside the page.
  const insetPhone = await openPage({ viewport: { width: 390, height: 797 }, hasTouch: true, isMobile: true })
  const releaseInsetPhone = await heldStartup(insetPhone)
  await verifyTopTint(insetPhone, await insetPhone.screenshot({ path: join(output, 'phone-inset.png') }))
  const insetReveal = await verifyReveal(insetPhone, releaseInsetPhone, 'phone-inset')
  await desk(insetPhone)
  await verifySolidMasthead(insetPhone)
  assert.equal((await insetPhone.locator('.masthead').boundingBox()).y, 0)
  assert.equal(await insetPhone.locator('meta[name="theme-color"]').getAttribute('content'), topTint)
  await verifyTopTint(insetPhone, insetReveal.reveal)
  await verifyTopTint(insetPhone, insetReveal.reveal, 24)
  await verifyTopTint(insetPhone, await insetPhone.screenshot({ path: join(output, 'phone-inset-ready.png') }))
  await insetPhone.close()

  const reduced = await openPage({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' })
  const releaseReduced = await heldStartup(reduced)
  await layout(reduced)
  const image = reduced.locator('.opening-emblem img')
  assert(await image.isVisible())
  assert(await image.evaluate(img => img.decode().then(() => img.naturalWidth > 0)))
  assert.equal(await reduced.locator('.opening-gem polygon').count(), 0)
  assert(messages.has(await reduced.locator('.opening-message').textContent()))
  await reduced.screenshot({ path: join(output, 'reduced-motion.png') })
  const reducedFrames = revealFrames(reduced)
  releaseReduced()
  const reducedElapsed = await desk(reduced)
  assert.deepEqual(await reducedFrames, [])
  await reduced.close()

  const fallback = await browser.newPage({ javaScriptEnabled: false })
  await fallback.goto(origin)
  assert(await fallback.getByRole('heading', { name: title }).isVisible())
  assert(await fallback.locator('.opening-emblem img').isVisible())
  await fallback.close()

  await reopenDuringReconnect()
  let data
  if (!process.argv[3] || process.env.ARBITRADE_OPENING_DELAY_CHECK === '1') {
    data = await delayedData()
    await restoredTab('ai', '**/api/market-analysis', '.market-analysis-card[data-opening-pending]', 'Report unavailable')
    await restoredTab('backtest', '**/api/backtests/outcomes?*', '.bt-page[data-opening-pending]', 'Opening SmokeTest offline fixture')
    await stayCoveredWhileWaiting()
  }
  console.log(JSON.stringify({ opening: 'desktop, phone, reduced motion and static fallback passed',
    statusLines: messages.size, rotation,
    revealFrames: { desktop: desktopReveal.count, phone: phoneReveal.count, phoneInset: insetReveal.count },
    milliseconds: { held, warm, reduced: reducedElapsed, delayedData: data } }))
} finally {
  await browser.close()
}
