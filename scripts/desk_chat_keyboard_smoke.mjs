import { chooseDeskAgent } from './desk-agent-browser.mjs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const origins = process.env.ARBITRADE_FRONTEND_PORT
  ? [`http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`]
  : process.argv.slice(2)
assert(origins.length, 'Supply a dashboard origin or ARBITRADE_FRONTEND_PORT')

async function check(origin, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true,
    hasTouch: true, reducedMotion: width === 320 ? 'reduce' : 'no-preference' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12000)
  // Headless Chromium has no iPhone keyboard. Drive the same viewport events
  // with a measured visible height and a separate Safari-style vertical pan.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
    const native = window.visualViewport
    let dimensions
    const visual = new EventTarget()
    for (const name of ['height', 'width', 'pageTop', 'pageLeft', 'offsetTop', 'offsetLeft', 'scale']) {
      Object.defineProperty(visual, name, { get: () => dimensions?.[name] ?? native[name] })
    }
    Object.defineProperty(window, 'visualViewport', { value: visual })
    window.setKeyboardViewport = (height, top, scale, event) => {
      dimensions = { height, pageTop: top + 150, offsetTop: top, scale }
      if (event) visual.dispatchEvent(new Event(event))
    }
  })
  // Keep the cards above the composer at a reproducible height while measuring keyboard panning.
  await page.route('**/api/watchlist/news', route => route.fulfill({
    json: { status: 'ok', updated_at: '2026-12-10T16:00:00Z', items: [] },
  }))
  await page.route('**/api/market-analysis', route => route.fulfill({ json: { report: null, manual_status: 'idle', tickers: [], times: [] } }))
  await page.goto(origin)
  if (width === 390) await page.addStyleTag({ content: ':root { --app-safe-top: 44px; }' })
  const nav = page.getByRole('navigation', { name: 'Mobile workspace' })
  const ai = nav.getByRole('button', { name: 'AI', exact: true })
  await ai.tap()
  const panel = page.getByRole('region', { name: 'Desk Assistant' })
  const field = panel.getByRole('textbox', { name: 'Message for Desk Assistant' })
  const log = panel.getByRole('log')
  const open = page.locator('#app[data-desk-chat-keyboard]')
  const resize = (visible, top = 0, scale = 1, event = 'resize') => page.evaluate(
    ({ visible, top, scale, event }) => {
      window.setKeyboardViewport(visible, top, scale, event)
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, { visible, top, scale, event })

  const locations = () => page.evaluate(() => {
    const y = selector => document.querySelector(selector).getBoundingClientRect()
    const offsetTop = document.querySelector('.chart-chat[data-expanded]') ? 0 : visualViewport.offsetTop
    return {
      header: y('.masthead').top - offsetTop,
      chatHeading: y('.chart-chat .desk-chat-heading').top - offsetTop,
      logTop: y('.desk-chat-log').top - offsetTop,
      composer: y('.chart-chat .chat-composer').bottom - offsetTop,
      railBottom: y('.rail-ai').bottom - offsetTop,
      background: y('.study-rail').height,
    }
  })
  const cards = () => page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const top = visualViewport.offsetTop
    return {
      marketTop: rect('.market-analysis-card').top - top,
      marketGap: rect('.chart-chat').top - rect('.market-analysis-card').bottom,
      skillsGap: rect('.ai-skills-entry').top - rect('.chart-chat').bottom,
      skillsTop: rect('.ai-skills-entry').top - top,
    }
  })
  const selector = panel.getByRole('combobox', { name: 'Choose agent' })
  const gem = panel.locator('.desk-agent-gem')
  await page.getByRole('button', { name: 'Market analysis', exact: true }).waitFor()
  await page.getByText('Loading report…', { exact: true }).waitFor({ state: 'hidden' })
  await page.getByText('No new relevant updates to report.').waitFor()
  await page.locator('.watchlist-news-frame').evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {})))
  })
  await panel.evaluate(el => Promise.all(el.closest('.pane-ai').getAnimations().map(animation => animation.finished)))
  const compactBounds = await panel.boundingBox()
  const neighboringCards = await cards()
  const checkCompact = async () => {
    assert.equal(await gem.getAttribute('aria-expanded'), 'false', 'Choosing an agent keeps the mobile chat compact')
    assert.deepEqual(await panel.boundingBox(), compactBounds, 'The compact frame keeps its bounds')
    assert.deepEqual(await cards(), neighboringCards, 'The neighboring AI cards stay in place')
  }

  await chooseDeskAgent(panel, 'desk')
  await field.fill('Chart draft')
  await chooseDeskAgent(panel, 'stock_research')
  await checkCompact()
  assert.equal(await field.inputValue(), '')
  await field.fill('News?')
  await chooseDeskAgent(panel, 'desk')
  await checkCompact()
  assert.equal(await field.inputValue(), 'Chart draft')
  await field.fill('')
  await chooseDeskAgent(panel, 'stock_research')
  await checkCompact()
  assert.equal(await field.inputValue(), 'News?')
  await page.route('**/api/desk-agent', async route => {
    assert.equal(route.request().postDataJSON().preferred_agent, 'stock_research')
    await route.fulfill({ json: { status: 'ok', answer: 'Fixture company news reply.' } })
  }, { times: 1 })
  await panel.getByRole('button', { name: 'Send', exact: true }).tap()
  assert.equal(await gem.getAttribute('aria-expanded'), 'true', 'Sending opens the compact chat')
  const reply = log.getByText('Fixture company news reply.', { exact: true })
  await reply.waitFor()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  await chooseDeskAgent(panel, 'desk')
  assert.equal(await gem.getAttribute('aria-expanded'), 'true', 'Choosing an agent keeps a full chat open')
  await reply.waitFor({ state: 'hidden' })
  await panel.getByRole('button', { name: 'Collapse chat' }).tap()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  await chooseDeskAgent(panel, 'stock_research')
  await checkCompact()
  await reply.waitFor({ state: 'hidden' })
  await gem.tap()
  await reply.waitFor()
  await panel.getByRole('button', { name: 'New chat' }).tap()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  await chooseDeskAgent(panel, 'desk')
  await checkCompact()

  const compact = await locations()
  const restingCards = await cards()
  // The reference iPhone has about 53% of its screen above the accessory bar.
  const visible = Math.round(height * .53)
  const fieldBounds = await field.boundingBox()
  await page.touchscreen.tap(fieldBounds.x + 15, fieldBounds.y + fieldBounds.height / 2)
  const roomyKeyboard = Math.max(visible, Math.ceil(restingCards.skillsTop + 24))
  await resize(roomyKeyboard, 87)
  await open.waitFor({ timeout: 3000 })
  assert.deepEqual(await cards(), restingCards, 'Cards stay in place when the composer already fits')
  assert(restingCards.skillsTop < roomyKeyboard, 'Skills remains visible below the composer')
  if (process.env.ARBITRADE_FRONTEND_PORT && process.argv[2] && width === 390) {
    await resize(roomyKeyboard, 0)
    await page.screenshot({ path: resolve(process.argv[2], 'compact-chat-keyboard.png'), clip: { x: 0, y: 0, width, height: roomyKeyboard } })
  }
  const tightKeyboard = Math.min(visible, Math.floor(compact.composer - 28))
  await resize(tightKeyboard, 87)
  assert.equal((await locations()).header, compact.header, 'The masthead stays pinned while drafting')
  assert((await locations()).composer <= tightKeyboard, 'The tools pane scrolls to reveal the covered composer')
  const compactCards = await cards()
  assert.equal(compactCards.marketGap, restingCards.marketGap, 'Market Analysis stays above the compact chat')
  assert.equal(compactCards.skillsGap, restingCards.skillsGap, 'Skills stays below the compact chat')
  assert.equal(await panel.getAttribute('data-expanded'), null, 'Typing keeps the card compact')
  await field.fill('Keep this draft')
  await resize(height)
  await nav.waitFor()
  await panel.getByRole('button', { name: 'Desk Assistant', exact: true }).tap()
  await panel.locator('.desk-agent-gem[aria-expanded="true"], .desk-chat-back').waitFor()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  await field.tap()
  assert(await field.evaluate(el => el === document.activeElement))
  await resize(height - 56)
  assert.equal(await open.count(), 0, 'Toolbar resizing does not hide the tabs')
  await resize(height - 240, 0, 1.2)
  assert.equal(await open.count(), 0, 'Zooming does not hide the tabs')
  await resize(height)

  await log.evaluate(el => {
    for (let index = 0; index < 30; index++) {
      const line = document.createElement('p')
      line.className = 'desk-chat-turn'
      line.textContent = 'Saved chat message ' + index
      el.append(line)
    }
    el.scrollTop = el.scrollHeight
  })
  const before = await locations()
  // A keyboard resize can be reported late in standalone WebKit. Focus the
  // composer, then let the viewport values change before an event is delivered.
  await field.evaluate(el => {
    el.blur()
    window.composerFocusTop = null
    el.addEventListener('focus', () => { window.composerFocusTop = el.getBoundingClientRect().top }, { once: true })
  })
  const target = await field.boundingBox()
  await page.touchscreen.tap(target.x + 15, target.y + target.height / 2)
  assert((await page.evaluate(() => window.composerFocusTop)) < 0, 'The tap focuses the real textarea before WebKit can scroll to its resting position')
  assert(await field.evaluate(el => el === document.activeElement))
  await page.waitForTimeout(150)
  const opening = await page.evaluate(async visible => {
    window.setKeyboardViewport(visible, 440, 1, null)
    const frames = []
    const start = performance.now()
    do {
      await new Promise(requestAnimationFrame)
      frames.push({
        header: document.querySelector('.masthead').getBoundingClientRect().top,
        heading: document.querySelector('.chart-chat .desk-chat-heading').getBoundingClientRect().top,
        composer: document.querySelector('.chart-chat .chat-composer').getBoundingClientRect().bottom,
        rail: document.querySelector('.rail-ai').getBoundingClientRect().bottom,
      })
    } while ((Math.abs(frames.at(-1).rail - visible) > 0.5 || frames.length < 2) && performance.now() - start < 600)
    return frames
  }, visible)
  await open.waitFor({ timeout: 1500 })
  assert(opening.every(frame => frame.header === before.header), 'The masthead stays pinned on every opening frame')
  assert(opening.every(frame => frame.heading === before.chatHeading), 'The chat header stays pinned on every opening frame')
  const intermediate = opening.filter(frame => frame.composer < before.composer - 2 && frame.rail > visible + 2)
  if (width === 390) assert(intermediate.length >= 3, 'The composer animates through intermediate positions')
  else assert.equal(intermediate.length, 0, 'Reduced motion goes straight to the final layout')
  assert(opening.every((frame, i) => !i || frame.composer <= opening[i - 1].composer + 1), 'The composer moves upward without reversing')
  await page.waitForFunction(visible => Math.abs(document.querySelector('.rail-ai').getBoundingClientRect().bottom - visible) < .01, visible)
  assert.equal(await nav.isVisible(), false)
  const shown = await locations()
  for (const key of ['header', 'chatHeading', 'logTop', 'background']) assert.equal(shown[key], before[key], key)
  assert.equal(shown.railBottom, visible, 'The rail ends at the keyboard edge')
  assert(shown.composer < visible && shown.composer < before.composer, 'The composer moves above the keyboard')
  assert(await log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 2), 'Keep the latest messages in view')

  const anchor = await page.evaluate(() => {
    const app = document.querySelector('#app')
    const spacer = document.createElement('div')
    spacer.id = 'keyboard-scroll-fixture'
    spacer.style.height = '200vh'
    document.body.append(spacer)
    window.scrollTo(0, 160)
    const moved = scrollY
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      resolve({ moved, scroll: scrollY, position: getComputedStyle(app).position, top: app.getBoundingClientRect().top })
    })))
  })
  assert.equal(anchor.moved, 160, 'Exercise actual document scrolling')
  assert.equal(anchor.scroll, 0, 'Full chat clears unintended document scroll')
  assert.equal(anchor.position, 'fixed', 'The full chat shell stays at the top of the screen')
  assert.equal(anchor.top, 0, 'The reported focus offset cannot move the full chat shell')
  assert.equal((await locations()).header, before.header)
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    document.querySelector('#keyboard-scroll-fixture').remove()
  })

  await log.evaluate(el => { el.scrollTop = 100 })
  await resize(visible - 20, 120, 1, 'scroll')
  assert.equal((await locations()).header, before.header, 'A further pan leaves the masthead pinned')
  assert.equal(await log.evaluate(el => el.scrollTop), 100, 'Keep the reader’s position in earlier messages')
  if (process.env.ARBITRADE_FRONTEND_PORT && process.argv[2] && width === 390) {
    await resize(visible, 0)
    await page.waitForFunction(visible => document.querySelector('.rail-ai').getBoundingClientRect().bottom === visible, visible)
    await page.screenshot({ path: resolve(process.argv[2], 'expanded-chat-keyboard.png'), clip: { x: 0, y: 0, width, height: visible } })
  }

  const closing = await page.evaluate(async height => {
    window.setKeyboardViewport(height, 0, 1, 'resize')
    const app = document.querySelector('#app')
    const frames = []
    const start = performance.now()
    do {
      await new Promise(requestAnimationFrame)
      frames.push({
        header: document.querySelector('.masthead').getBoundingClientRect().top,
        composer: document.querySelector('.chart-chat .chat-composer').getBoundingClientRect().bottom,
      })
    } while (app.style.getPropertyValue('--desk-chat-panel-height') && performance.now() - start < 600)
    return frames
  }, height)
  assert(closing.every(frame => frame.header === before.header), 'The masthead stays pinned as the keyboard closes')
  assert(closing.every((frame, i) => !i || frame.composer >= closing[i - 1].composer - 1), 'The composer returns without reversing')
  await open.waitFor({ state: 'detached' })
  await nav.waitFor()
  await page.waitForFunction(() => !document.querySelector('#app').style.getPropertyValue('--desk-chat-panel-height'))
  assert.deepEqual(await locations(), before, 'Dismissing the keyboard restores the expanded layout')
  assert.equal(await field.inputValue(), 'Keep this draft')
  const reopenedField = await field.boundingBox()
  await page.touchscreen.tap(reopenedField.x + 15, reopenedField.y + reopenedField.height / 2)
  await page.waitForTimeout(150)
  await resize(visible, 50, 1, null)
  await open.waitFor()
  await panel.getByRole('button', { name: 'Collapse chat' }).tap()
  assert.equal(await panel.getAttribute('data-expanded'), null)
  assert.equal(await field.evaluate(el => el === document.activeElement), false)
  await resize(height)
  await open.waitFor({ state: 'detached' })
  await nav.waitFor()
  assert.equal(await field.inputValue(), 'Keep this draft')
  await panel.getByRole('button', { name: 'Desk Assistant', exact: true }).tap()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  assert.equal(await panel.getByRole('combobox', { name: 'Choose agent' }).count(), 0)
  const title = panel.locator('.desk-agent-title')
  const titleBounds = await title.boundingBox()
  await page.touchscreen.tap(titleBounds.x + 52, titleBounds.y + titleBounds.height - 5)
  assert.equal(await panel.getAttribute('data-expanded'), null, 'The top row also collapses chat with the keyboard closed')
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })

  const desk = page.locator('#desk')
  const scroll = () => desk.evaluate(el => el.scrollTop)
  const watchlist = nav.getByRole('button', { name: 'Watchlist' })
  const selectTab = async tab => {
    await tab.tap()
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-page-slide'))
    assert.equal(await tab.getAttribute('aria-current'), 'page')
  }
  await selectTab(watchlist)
  await desk.evaluate(el => { el.scrollTop = 180 })
  const watchlistScroll = await scroll()
  const watchlistHeader = page.locator('.pane-watchlist .watch-group').first()
  const watchlistTop = (await watchlistHeader.boundingBox()).y
  assert(watchlistScroll > 0, 'The Watchlist is scrolled before opening AI')
  await selectTab(ai)
  // Give the compact AI home enough content to have a saved scroll position.
  const scrollFixture = await page.addStyleTag({
    content: '.workspace[data-mobile-page="ai"] .study-rail { min-height: calc(var(--mobile-workspace-height) + 24px); }',
  })
  await desk.evaluate(el => { el.scrollTop = 24 })
  const aiScroll = await scroll()
  const restingMax = await desk.evaluate(el => el.scrollHeight - el.clientHeight)
  assert.equal(aiScroll, 24)
  const fieldTop = (await field.boundingBox()).y
  const restoreScroll = action => page.evaluate(async source => {
    const desk = document.getElementById('desk')
    const frames = []
    const start = performance.now()
    window.setKeyboardViewport(source, 0, 1, 'resize')
    while (performance.now() - start < 400) {
      await new Promise(requestAnimationFrame)
      frames.push(desk.scrollTop)
    }
    return frames
  }, action)
  await field.tap()
  await resize(Math.min(visible, Math.floor(fieldTop - 18)))
  await open.waitFor()
  assert(await scroll() > aiScroll, 'The workspace scrolls to reveal the compact composer')
  const facetLayer = page.locator('.study-rail > .mobile-ai-facet-clip')
  const facets = await facetLayer.boundingBox()
  assert(facets.y + facets.height >= height, 'The blue facets reach behind the keyboard toolbar')
  if (process.env.ARBITRADE_FRONTEND_PORT && width === 390) {
    await page.screenshot({ path: resolve(process.argv[2], 'keyboard-backdrop.png') })
  }
  const beforeReturn = await scroll()
  if (width === 390) assert(beforeReturn > restingMax, 'Keyboard reveal moves past the resting scroll range')
  const compactFrames = await restoreScroll(height)
  await open.waitFor({ state: 'detached' })
  assert.equal(await scroll(), aiScroll, 'Dismissing the compact keyboard restores the previous AI scroll')
  if (width === 390) assert(compactFrames.some(top => top > aiScroll && top < beforeReturn),
    `The compact AI home slides back through intermediate positions: ${compactFrames}`)
  else assert(compactFrames.every(top => top === aiScroll), 'Reduced motion restores in a single frame')
  assert.equal((await field.boundingBox()).y, fieldTop, 'The compact composer returns to its visible position')

  await field.blur()
  await gem.tap()
  await panel.locator('.desk-chat-collapse[aria-expanded="true"]').waitFor()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  const fullField = await field.boundingBox()
  await page.touchscreen.tap(fullField.x + 15, fullField.y + fullField.height / 2)
  await resize(visible, 71)
  await open.waitFor()
  await panel.getByRole('button', { name: 'Collapse chat' }).tap()
  assert.equal(await open.count(), 1, 'Back was tapped while the keyboard was still open')
  const fullFrames = await restoreScroll(height)
  await open.waitFor({ state: 'detached' })
  assert.equal(await scroll(), aiScroll, 'Returning from full chat restores the previous AI scroll')
  if (width === 390) assert(fullFrames.some(top => top > 0 && top < aiScroll),
    `Back slides AI home to the saved scroll: ${fullFrames}`)
  else assert(fullFrames.every(top => top === aiScroll), 'Back respects reduced motion')
  await selectTab(watchlist)
  assert.equal(await scroll(), watchlistScroll, 'Returning from AI restores the previous Watchlist scroll')
  assert.equal((await watchlistHeader.boundingBox()).y, watchlistTop, 'The Watchlist returns to the same visible content')
  await selectTab(ai)
  assert.equal(await scroll(), aiScroll, 'The AI tab keeps its own scroll position')
  await chooseDeskAgent(panel, 'stock_research')
  await page.route('**/api/desk-agent', route => route.fulfill({ json: { status: 'ok', answer: 'Saved-scroll chat reply.' } }), { times: 1 })
  await field.fill('Check the saved scroll')
  await panel.getByRole('button', { name: 'Send', exact: true }).tap()
  await log.getByText('Saved-scroll chat reply.', { exact: true }).waitFor()
  await page.locator('.chart-chat[data-sliding]').waitFor({ state: 'detached' })
  await panel.getByRole('button', { name: 'New chat' }).tap()
  await page.waitForFunction(top => document.getElementById('desk').scrollTop === top &&
    !document.getElementById('desk').hasAttribute('data-desk-chat-restoring'), aiScroll)
  assert(await field.evaluate(el => el === document.activeElement), 'New chat focuses the composer after restoring the home position')
  // Expose the space beyond the cards, as in the screenshot after an unexpected scroll.
  await scrollFixture.evaluate(el => el.remove())
  await page.addStyleTag({ content: '.workspace[data-mobile-page="ai"] { padding-bottom: 260px; }' })
  await desk.evaluate(el => { el.scrollTop = el.scrollHeight })
  const viewport = await desk.boundingBox()
  const scrolledFacets = await facetLayer.boundingBox()
  assert(scrolledFacets.y <= viewport.y + 1, 'The facets stay behind the top of the scrolled viewport')
  assert(scrolledFacets.y + scrolledFacets.height >= viewport.y + viewport.height - 1,
    'The facets cover the entire viewport beyond the end of AI home content')
  const facetPixels = () => facetLayer.locator('canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, Math.floor(canvas.height * .83),
      canvas.width, Math.ceil(canvas.height * .06)).data
    return Array.from(pixels.filter((_, i) => i % 137 === 0))
  })
  const lowerPixels = await facetPixels()
  assert(new Set(lowerPixels).size > 12, 'The exposed lower area contains facet shading')
  if (width === 390) {
    await page.waitForTimeout(190)
    assert.notDeepEqual(await facetPixels(), lowerPixels, 'The exposed lower facets keep moving')
    if (process.env.ARBITRADE_FRONTEND_PORT) {
      await page.screenshot({ path: resolve(process.argv[2], 'scrolled-ai-backdrop.png') })
    }
  }
  assert.deepEqual(errors, [])
  await page.close()
}

try {
  for (const origin of origins) {
    await check(origin, 390, 844)
    await check(origin, 320, 675)
  }
  console.log(JSON.stringify({ keyboardViewport: true, compactCardOrder: true, mastheadPinned: true,
    keyboardEdge: true, delayedKeyboard: true, documentScroll: true, smoothMotion: true, reducedMotion: true,
    transcriptPosition: true, bottomTabsRestored: true, headerCollapses: true,
    agentSwitchKeepsFrame: true, sendExpandsChat: true, previousTabScroll: true,
    compactAndExpandedScrollRestored: true, animatedScrollReturn: true, fullKeyboardBackdrop: true,
    animatedBackdropBeyondCards: true, origins }))
} finally {
  await browser.close()
}
