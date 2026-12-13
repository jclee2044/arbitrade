import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const args = process.argv.slice(2)
const scrollOnly = args.includes('--scroll')
const [target, ...hosted] = args.filter(arg => arg !== '--scroll')
const local = !target?.startsWith('http')
const urls = local ? [`http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}/`] : [target, ...hosted]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const sample = canvas => {
  const context = canvas.getContext('2d')
  return [0.23, 0.51, 0.82].map(point => Array.from(
    context.getImageData(Math.floor(canvas.width * point), Math.floor(Math.min(canvas.height, canvas.width) * point), 1, 1).data))
}
const checkFacetPalette = (canvas, animated) => canvas.evaluate(async (source, animated) => {
  const sample = document.createElement('canvas')
  sample.width = 80
  sample.height = 120
  const context = sample.getContext('2d', { willReadFrequently: true })
  function shares() {
    const { width, height } = sample
    context.drawImage(source, 0, 0, width, height)
    const { data } = context.getImageData(0, 0, width, height)
    let blue = 0, accent = 0, ocean = 0, sky = 0
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = data.subarray(i, i + 3)
      if (b > r + 12 && b >= g) blue++
      // Compare chroma at the same green level to detect cool as well as warm tints.
      const level = Math.max(0, Math.min(1, (g - 133) / (229 - 133)))
      if (Math.hypot(r - (71 + 122 * level), b - (173 + 74 * level)) > 20) accent++
      if (b > r + 12 && g < 156) ocean++
      if (b > r + 12 && g > 206) sky++
    }
    const area = width * height
    return { blue: blue / area, accent: accent / area, ocean: ocean / area, sky: sky / area }
  }
  const frames = [shares()]
  if (animated) {
    const start = performance.now()
    let low = frames[0].accent, high = low
    do {
      await new Promise(resolve => setTimeout(resolve, 300))
      const frame = shares()
      frames.push(frame)
      low = Math.min(low, frame.accent)
      high = Math.max(high, frame.accent)
    } while (performance.now() - start < 10000 && high - low < .045)
  } else {
    await new Promise(resolve => setTimeout(resolve, 300))
    frames.push(shares())
  }
  return frames
}, animated)
const results = []

async function checkAiScroll(page) {
  const desk = page.locator('#desk')
  const viewport = page.viewportSize()
  // Leave room for the full news briefing even when its saved story count changes.
  await page.setViewportSize({ width: 390, height: 1200 })
  await page.waitForFunction(() => {
    const el = document.getElementById('desk')
    return el.scrollHeight === el.clientHeight
  })
  await desk.evaluate(el => { el.scrollTop = el.scrollHeight })
  const fit = await desk.evaluate(el => ({
    scroll: el.scrollTop, overflow: el.scrollHeight - el.clientHeight,
    gap: el.getBoundingClientRect().bottom - el.querySelector('.study-rail').getBoundingClientRect().bottom,
  }))
  assert.deepEqual(fit, { scroll: 0, overflow: 0, gap: 0 }, 'A fitting AI page fills the screen and cannot scroll')
  const chart = page.locator('.market-desk .chart canvas').first()
  const chartSize = await chart.evaluate(el => [el.width, el.height])
  assert(chartSize.every(value => value > 0), 'The hidden chart still renders for AI capture')

  assert.equal(await page.getByText(/Compare tickers and market|Market overview/).count(), 0)
  await page.setViewportSize({ width: 390, height: 400 })
  const summary = page.locator('.market-preview-summary')
  const summaryBox = await summary.boundingBox()
  assert(summaryBox, 'The AI summary is visible for the touch gesture')
  const x = Math.round(summaryBox.x + summaryBox.width / 2)
  const y = Math.round(summaryBox.y + Math.min(summaryBox.height / 2, 40))
  assert(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.market-preview-summary')),
    { x, y }), 'Start the swipe on the AI summary')
  const nav = page.locator('.mobile-nav')
  const navBox = await nav.boundingBox()
  const session = await page.context().newCDPSession(page)
  // Keep the simulated flick velocity independent of CDP round-trip and painting time.
  const startTime = Date.now() / 1000 - .1
  const touch = (type, touchPoints, offset) => session.send('Input.dispatchTouchEvent',
    { type, touchPoints, timestamp: startTime + offset / 1000 })
  let dragged, coasted
  try {
    await touch('touchStart', [{ x, y }], 0)
    for (const offset of [20, 40, 60, 80, 100]) await touch('touchMove', [{ x, y: y - offset }], offset * .7)
    dragged = await desk.evaluate(el => el.scrollTop)
    await touch('touchEnd', [], 72)
    assert(dragged > 30, `The AI summary passes vertical touch scrolling to the workspace (moved ${dragged}px)`)
    await page.waitForFunction(offset => document.getElementById('desk').scrollTop > offset + 5, dragged)
    coasted = await desk.evaluate(el => el.scrollTop)
    assert.equal(await page.locator('#rail-content').evaluate(el => el.scrollTop), 0)
    assert.deepEqual(await nav.boundingBox(), navBox, 'The bottom navigation stays fixed during the swipe')
  } finally {
    await session.detach()
  }
  const skills = page.getByRole('button', { name: 'Skills', exact: true })
  await skills.scrollIntoViewIfNeeded()
  const [skillsBox, deskBox] = await Promise.all([skills.boundingBox(), desk.boundingBox()])
  assert(await desk.evaluate(el => el.scrollTop > 0 && scrollY === 0), 'Longer AI content scrolls inside the workspace')
  assert(skillsBox.y >= deskBox.y && skillsBox.y + skillsBox.height <= deskBox.y + deskBox.height,
    'Scrolling reaches Skills')
  await page.setViewportSize({ width: 390, height: 1200 })
  await page.waitForFunction(() => {
    const el = document.getElementById('desk')
    return el.scrollTop === 0 && el.scrollHeight === el.clientHeight
  })
  await page.setViewportSize(viewport)
  return { dragged, coasted }
}

async function checkReportChat(page) {
  const answer = 'The saved report rates TSLA as Wait.'
  await page.route('**/api/market-analysis/chat', route => route.fulfill({ json: { answer } }))
  const chat = page.getByRole('region', { name: 'Report chat' })
  await chat.getByRole('textbox', { name: 'Question about this report' }).fill('What does the report say about TSLA?')
  await chat.getByRole('button', { name: 'Send', exact: true }).tap()
  await chat.getByText(answer, { exact: true }).waitFor()
  const replies = chat.locator('#report-chat-replies')
  const settle = () => replies.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  await settle()
  const initial = (await replies.boundingBox()).height
  await chat.getByRole('button', { name: 'Collapse replies' }).tap()
  await settle()
  assert.equal((await replies.boundingBox()).height, 0, 'Tapping the caret collapses replies')
  await chat.getByRole('button', { name: 'Expand replies' }).tap()
  await settle()
  assert(Math.abs((await replies.boundingBox()).height - initial) <= 1, 'Tapping again restores the replies')
  await chat.getByText(answer, { exact: true }).tap()
  assert.equal(await replies.getAttribute('data-expanded'), 'true', 'Tapping a reply keeps the chat open')
  await page.getByRole('heading', { name: 'Market Analysis', exact: true }).tap()
  await settle()
  assert.equal(await replies.getAttribute('aria-hidden'), 'true', 'Tapping outside the chat collapses replies')
  assert(await chat.getByRole('textbox', { name: 'Question about this report' }).isVisible())
  await chat.getByRole('button', { name: 'Expand replies' }).tap()
  await chat.getByText(answer, { exact: true }).waitFor()
  await settle()
  const grip = chat.getByRole('separator', { name: 'Resize chat height' })
  await grip.press('ArrowUp')
  const resized = (await replies.boundingBox()).height
  assert(resized > initial, 'The resize control increases the replies height')
  await chat.getByRole('button', { name: 'Collapse replies' }).tap()
  await settle()
  await chat.getByRole('button', { name: 'Expand replies' }).tap()
  await settle()
  assert(Math.abs((await replies.boundingBox()).height - resized) <= 1, 'The chevron restores the last resized height')

  const tapHeader = async () => {
    const box = await grip.boundingBox()
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 36)
    await settle()
  }
  await tapHeader()
  assert.equal(await replies.getAttribute('aria-hidden'), 'true', 'Tapping the header collapses replies')
  await tapHeader()
  assert(Math.abs((await replies.boundingBox()).height - resized) <= 1, 'The header restores the last resized height')
  const session = await page.context().newCDPSession(page)
  const touch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
  for (const [fraction, delta] of [[.15, 32], [.75, -16]]) {
    const box = await grip.boundingBox()
    const x = box.x + box.width * fraction
    const y = box.y + 36
    const height = (await replies.boundingBox()).height
    await touch('touchStart', [{ x, y }])
    for (const step of [.25, .5, 1]) await touch('touchMove', [{ x, y: y - delta * step }])
    await touch('touchEnd', [])
    assert(Math.abs((await replies.boundingBox()).height - height - delta) <= 1,
      'Touching the chat header below the resize strip immediately resizes the replies')
  }
  const draggedHeight = (await replies.boundingBox()).height
  await tapHeader()
  assert.equal(await replies.getAttribute('aria-hidden'), 'true', 'The header can collapse the resized chat')
  await tapHeader()
  assert(Math.abs((await replies.boundingBox()).height - draggedHeight) <= 1, 'The header restores the touch-dragged height')
  const report = page.getByRole('region', { name: 'Market Analysis', exact: true })
  const band = report.locator('.analysis-header')
  const reading = report.locator('.analysis-scroll')
  await reading.evaluate(el => { el.scrollTop = 0 })
  const header = await band.boundingBox()
  const masthead = await page.locator('.masthead').boundingBox()
  const frame = await chat.boundingBox()
  const nav = await page.locator('.mobile-nav').boundingBox()
  assert.equal(header.y, masthead.y + masthead.height, 'The report band meets the masthead')
  assert.equal(frame.y + frame.height, nav.y, 'The chat frame meets the bottom nav')
  const point = { x: Math.round(frame.x + frame.width / 2), y: Math.round((header.y + header.height + frame.y) / 2) }
  await touch('touchStart', [point])
  for (const offset of [15, 35, 60]) await touch('touchMove', [{ ...point, y: point.y - offset }])
  await touch('touchEnd', [])
  await page.waitForFunction(() => document.querySelector('.analysis-scroll').scrollTop > 0)
  assert.equal(await replies.getAttribute('data-expanded'), 'true', 'Scrolling the report keeps the chat open')
  await report.getByRole('button', { name: 'Run fresh analysis' }).scrollIntoViewIfNeeded()
  assert.deepEqual(await band.boundingBox(), header, 'Scrolling to the end keeps the report band pinned')
  assert.deepEqual(await chat.boundingBox(), frame, 'Scrolling to the end keeps the chat docked')
  assert.equal(await page.locator('#desk').evaluate(el => el.scrollTop), 0)
  assert.equal(await page.evaluate(() => scrollY), 0)
  await reading.evaluate(el => { el.scrollTop = 0 })
  await session.detach()
  const gripHeight = (await grip.boundingBox()).height
  assert.equal(gripHeight, 48)
  return gripHeight
}

try {
  for (const url of urls) {
    for (const [width, height, reducedMotion] of [[390, 844, 'no-preference'], [320, 568, 'reduce']]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion,
        deviceScaleFactor: 3, isMobile: true, hasTouch: true })
      try {
        await page.goto(url)
        const button = name => page.getByRole('button', { name, exact: true })
        if (width === 390) await page.addStyleTag({ content: ':root { --app-safe-top: 47px; }' })
        await button('AI').tap()
        const canvas = page.locator('.mobile-ai-facets')
        const rail = page.locator('.study-rail .mobile-ai-facets')
        const reportCanvas = page.locator('#market-analysis-view > .mobile-ai-facet-clip canvas')
        await rail.waitFor()
        const aiScroll = width === 390 ? await checkAiScroll(page) : undefined
        if (scrollOnly) {
          if (aiScroll) results.push({ url, width, aiScroll })
          break
        }
        await canvas.evaluate(el => { el.dataset.smokeCanvas = 'original' })
        const palette = await checkFacetPalette(rail, reducedMotion === 'no-preference')
        for (const { blue, ocean, sky } of palette) {
          assert(blue >= .68 && ocean > .06 && sky > .06,
            `The blue base includes soft ocean shadows and sky highlights (${blue} blue, ${ocean} ocean, ${sky} sky)`)
        }
        const accentRange = [Math.min(...palette.map(frame => frame.accent)), Math.max(...palette.map(frame => frame.accent))]
        if (reducedMotion === 'no-preference') {
          assert(accentRange[1] - accentRange[0] >= .045, 'The visible accent share fades over time')
        } else {
          const [before, after] = palette
          assert(Math.abs(before.blue - after.blue) < .001 && Math.abs(before.accent - after.accent) < .001,
            'Reduced motion holds the palette still through small layout changes')
        }
        const first = await canvas.evaluate(sample)
        const railSize = await canvas.evaluate(el => [el.width, el.height])
        await button('Market analysis').tap()
        await reportCanvas.waitFor({ timeout: 5000 })
        assert.equal(await reportCanvas.getAttribute('data-smoke-canvas'), 'original', 'Report uses the AI canvas')
        await page.locator('.analysis-stock').first().waitFor()
        if (local) {
          const release = await page.request.post(`http://127.0.0.1:${process.env.ARBITRADE_BACKEND_PORT}/fixture/market-analysis/release`)
          assert(release.ok(), 'The disposable report fixture releases its pending summary')
        }
        const run = button('Run fresh analysis')
        await run.scrollIntoViewIfNeeded()
        const box = await reportCanvas.boundingBox()
        const desk = await page.locator('#desk').boundingBox()
        assert(Math.abs(box.y - desk.y) < 2 && box.height >= desk.height - 2,
          `Facets cover the scrolled report: ${JSON.stringify({ box, desk })}`)
        await button('Market analysis settings').tap()
        await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
        const settingsFrame = await reportCanvas.evaluate(sample)
        if (reducedMotion === 'reduce') {
          assert(settingsFrame.every((rgb, i) => rgb.every((value, channel) => Math.abs(value - first[i][channel]) <= 2)),
            `Reduced motion preserves the palette across the canvas resize in Settings: ${JSON.stringify({first, settingsFrame, railSize, reportSize:await reportCanvas.evaluate(el => [el.width, el.height])})}`)
        } else {
          await page.waitForFunction(previous => {
            const el = document.querySelector('#market-analysis-view canvas')
            const [x, y] = [el.width, Math.min(el.width, el.height)].map(size => Math.floor(size * 0.23))
            return el.getContext('2d').getImageData(x, y, 1, 1).data.some((value, index) => value !== previous[index])
          }, settingsFrame[0])
        }
        const pills = page.locator('.analysis-ticker-pill')
        const tickerField = page.getByRole('textbox', { name: 'Tickers to include' })
        const initial = await pills.count()
        assert(initial > 0)
        const editor = await tickerField.evaluate(field => {
          const frame = field.parentElement
          const bounds = frame.getBoundingClientRect()
          return { height: bounds.height, allTickersVisible: [...frame.querySelectorAll('.analysis-ticker-pill')]
            .every(chip => chip.getBoundingClientRect().bottom <= bounds.bottom - 1) }
        })
        if (width === 390) {
          assert.equal(editor.height, 252, 'The phone ticker frame is 75% taller than its former 144 px cap')
          assert(editor.allTickersVisible, 'The taller frame shows the saved ticker roster')
        } else {
          assert.equal(editor.height, 130, 'Short phones keep a compact ticker frame')
        }
        for (const name of ['Cancel', 'Save']) {
          await button(name).tap({ trial: true })
        }
        const pair = 'WWWWWWWWWWWWWWWW/XLRE'
        await tickerField.fill(pair)
        await tickerField.press('Enter')
        assert.equal(await pills.count(), initial + 1)
        const sizes = await pills.evaluateAll(chips => chips.map(chip => {
          const [label, remove] = chip.children
          const range = document.createRange()
          range.selectNodeContents(label)
          const text = range.getBoundingClientRect()
          const labelBounds = label.getBoundingClientRect()
          const removeBounds = remove.getBoundingClientRect()
          return { symbol: label.textContent, lines: range.getClientRects().length,
            fits: text.right <= labelBounds.right + 0.5 && text.left >= labelBounds.left - 0.5,
            visible: getComputedStyle(label).overflowX === 'visible' &&
              getComputedStyle(label).textOverflow === 'clip',
            gap: removeBounds.left - text.right,
            sameRow: text.top < removeBounds.bottom && text.bottom > removeBounds.top }
        }))
        for (const { symbol, lines, fits, visible, gap, sameRow } of sizes) {
          assert(lines === 1 && fits && visible && gap >= 2 && sameRow,
            `Ticker fits in full before its remove button: ${symbol}`)
        }
        await button(`Remove ${pair}`).tap()
        assert.equal(await pills.count(), initial)
        await tickerField.blur()
        if (local) await page.screenshot({ path: resolve(target, `settings-${width}.png`) })
        await button('Cancel').tap()
        await button('Back to AI').tap()
        assert.equal(await rail.getAttribute('data-smoke-canvas'), 'original')
        await button('Market analysis').tap()
        const chatGripHeight = await checkReportChat(page)
        results.push({ url, width, reducedMotion, aiScroll, accentRange,
          tickers: initial, tickerFrameHeight: editor.height, chatGripHeight })
      } finally {
        await page.close()
      }
    }
  }
  console.log(JSON.stringify({ results }))
} finally {
  await browser.close()
}
