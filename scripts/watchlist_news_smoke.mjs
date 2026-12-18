import { formatEasternTimestamp, inlineDate } from '../frontend/src/display-time.js'
import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const hosted = process.argv.includes('--hosted')
const askHosted = hosted && process.argv.includes('--ask')
const controlledHostedChat = hosted && process.argv.includes('--controlled-chat')
const composerOnly = controlledHostedChat && process.argv.includes('--composer-only')
const fixtureReply = 'The fixture filing says regulatory approval is pending.'
const parchment = 'rgb(241, 235, 221)'
const cream = 'rgb(250, 248, 242)'
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })

async function openAI(page, phone) {
  const ai = phone ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
    : page.getByRole('tab', { name: 'AI', exact: true })
  await ai.click()
}

async function watchSlide(panel, property) {
  await panel.evaluate((node, name) => {
    node.dataset.completedSlides = '0'
    node.addEventListener('transitionend', event => {
      if (event.target === node && event.propertyName === name) {
        node.dataset.completedSlides = String(Number(node.dataset.completedSlides) + 1)
      }
    })
  }, property)
}

async function checkFacets(page, panel, phone, motion) {
  const canvas = panel.locator(phone ? '.mobile-ai-facets' : '.desktop-ai-facets')
  const locator = '#watchlist-news-view ' + (phone ? '.mobile-ai-facets' : '.desktop-ai-facets')
  await canvas.waitFor()
  const pixels = element => {
    const drawing = element.getContext('2d')
    return [...drawing.getImageData(22, 38, 8, 8).data].join(',')
  }
  if (motion) await page.waitForFunction(() => document.querySelector('#watchlist-news-view')?.dataset.completedSlides === '1')
  const first = await canvas.evaluate(pixels)
  assert(!first.startsWith('0,0,0,'))
  if (motion) {
    await page.waitForFunction(({ first, locator }) => {
      const data = document.querySelector(locator)?.getContext('2d').getImageData(22, 38, 8, 8).data
      return data && [...data].join(',') !== first
    }, { first, locator })
  } else {
    assert.equal(await panel.evaluate(node => getComputedStyle(node).transitionDuration), '0s, 0s')
    const later = await canvas.evaluate(element => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      resolve([...element.getContext('2d').getImageData(22, 38, 8, 8).data].join(','))
    }))))
    assert.equal(later, first)
  }
}

async function checkSwipe(page, panel, item, motion) {
  const desk = page.locator('#desk')
  const scrollBefore = await desk.evaluate(element => element.scrollTop)
  await item.tap()
  const reader = panel.locator('.watchlist-news-reader')
  await reader.waitFor()
  const reading = await reader.locator('.watchlist-news-reading').boundingBox()
  const session = await page.context().newCDPSession(page)
  const touch = (type, x, y) => session.send('Input.dispatchTouchEvent', {
    type, touchPoints: x === undefined ? [] : [{ x, y }],
  })
  const y = Math.round(reading.y + Math.min(82, reading.height / 2))
  const position = () => panel.evaluate(node => node.getBoundingClientRect().left)
  const settled = () => page.waitForFunction(() => document.querySelector('#watchlist-news-view').getBoundingClientRect().left === 0)
  try {
    await settled()
    for (const [x, dx, dy] of [[95, 120, 0], [12, 0, 73], [12, 45, 0]]) {
      await touch('touchStart', x, y)
      await touch('touchMove', x + dx, y + dy)
      if (motion && dx === 45) assert(await position() > 25)
      await touch('touchEnd')
      assert.equal(await panel.getAttribute('data-open'), 'true')
      await settled()
    }
    await touch('touchStart', 12, y)
    await touch('touchMove', 120, y + 3)
    assert.equal(Math.round(await position()), motion ? 108 : 0)
    await touch('touchEnd')
    await reader.waitFor({ state: 'detached' })
    await item.waitFor()
    assert.equal(await desk.evaluate(element => element.scrollTop), scrollBefore)
    assert(await item.evaluate(node => node === document.activeElement))
    if (motion) await page.waitForFunction(() => document.querySelector('#watchlist-news-view').dataset.completedSlides === '5')
  } finally {
    await session.detach()
  }
}

async function checkChatDock(page, chat, phone) {
  if (!phone) return
  const nav = page.getByRole('navigation', { name: 'Mobile workspace' })
  const [sheet, bar] = await Promise.all([chat.boundingBox(), nav.boundingBox()])
  assert(Math.abs(sheet.y + sheet.height - bar.y) <= 1, 'Story chat meets the navigation bar')
  await checkStoryFrameMargins(chat)
  await checkStoryInputMargins(chat)
  assert.equal(await nav.evaluate(node => getComputedStyle(node).backgroundColor), cream)
  assert.deepEqual(await chat.evaluate(node => {
    const style = getComputedStyle(node)
    return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]
  }), ['9px', '9px', '0px', '0px'])
}

async function checkStoryFrameMargins(chat) {
  const margins = await chat.evaluate(node => {
    const sheet = node.getBoundingClientRect()
    const reading = node.parentElement.querySelector('.watchlist-news-reading').getBoundingClientRect()
    return [sheet.left - reading.left, reading.right - sheet.right, sheet.bottom - reading.bottom]
  })
  assert.deepEqual(margins, [14, 14, 0], 'The frame matches the ticker-card inset and overlays the reader')
}

async function checkStoryOverlay(page, reader, requireOverlap = false) {
  await page.waitForFunction(() => {
    const reading = document.querySelector('.watchlist-news-reading')
    const sheet = document.querySelector('.watchlist-story-chat')
    return Number.parseFloat(getComputedStyle(reading).scrollPaddingBottom) === sheet.offsetHeight
  })
  const details = await reader.evaluate(node => {
    const reading = node.querySelector('.watchlist-news-reading')
    const article = reading.querySelector('article')
    const sheet = node.querySelector('.watchlist-story-chat')
    const lastLink = article.querySelector('.watchlist-news-sources li:last-child a')
    const offset = reading.scrollTop
    reading.scrollTop = 0
    const frame = sheet.getBoundingClientRect()
    const story = article.getBoundingClientRect()
    const y = frame.top + 2
    const gutter = document.elementFromPoint((frame.left + story.left) / 2, y)
    const center = document.elementFromPoint((frame.left + frame.right) / 2, y)
    reading.scrollTop = reading.scrollHeight
    const lastLinkBottom = lastLink.getBoundingClientRect().bottom
    reading.scrollTop = offset
    return { storyBehindFrame: story.top < y && story.bottom > y && article.contains(gutter) && sheet.contains(center),
      lastLinkBottom, frameTop: frame.top, frameBottom: frame.bottom, bottomAfterScroll: sheet.getBoundingClientRect().bottom }
  })
  if (requireOverlap) assert(details.storyBehindFrame, 'The article continues behind the center frame and is visible beside it')
  assert(details.lastLinkBottom < details.frameTop, 'The last source can scroll clear of the overlay')
  assert.equal(details.bottomAfterScroll, details.frameBottom)
}

async function checkStoryInputMargins(chat) {
  const [left, right] = await chat.evaluate(node => {
    const sheet = node.getBoundingClientRect()
    const field = node.querySelector('.chat-composer').getBoundingClientRect()
    return [field.left - sheet.left, sheet.right - field.right]
  })
  assert.deepEqual([left, right], [14, 14], 'The mobile question box has a small, symmetric inset')
}

async function checkStoryPull(page, width, motion, refresh = false) {
  const selectors = ['.masthead', '.watchlist-news-reader-header', '.watchlist-news-reading article',
    '.watchlist-story-chat', '.mobile-nav']
  const desk = page.locator('#desk')
  const wheel = page.locator('.pull-reveal .reload-wheel')
  if (refresh) await desk.evaluate(node => node.setAttribute('data-before-story-pull', ''))
  const measure = () => page.evaluate(selectors => selectors.map(selector =>
    document.querySelector(selector).getBoundingClientRect().top), selectors)
  const initial = await measure()
  const session = await page.context().newCDPSession(page)
  const touch = (type, y) => session.send('Input.dispatchTouchEvent', {
    type, touchPoints: y === undefined ? [] : [{ x: width / 2, y }],
  })
  try {
    const distance = refresh ? 95 : 46
    await touch('touchStart', initial[0] + 20)
    await touch('touchMove', initial[0] + 20 + distance)
    await wheel.waitFor({ state: 'visible' })
    const shift = Math.round(Math.min(90, distance) * .74)
    assert.deepEqual(await measure(), initial.map((y, index) => y + (index < 4 ? shift : 0)),
      'The masthead, article and composer must move together while navigation stays fixed')
    if (!refresh && motion) {
      await page.evaluate(selectors => {
        const tray = document.querySelector('.pull-reveal')
        window.storyPullFrames = []
        function sample() {
          const offset = tray.getBoundingClientRect().height
          if (!offset) return
          window.storyPullFrames.push([offset, ...selectors.map(selector =>
            document.querySelector(selector).getBoundingClientRect().top)])
          requestAnimationFrame(sample)
        }
        sample()
      }, selectors)
    }
    await touch('touchEnd')
    await wheel.waitFor({ state: 'detached' })
    if (refresh) {
      await page.locator('#desk:not([data-before-story-pull])').waitFor()
      await page.locator('.watchlist-news-list button').first().waitFor()
    } else {
      assert.deepEqual(await measure(), initial)
      if (motion) {
        const frames = await page.evaluate(() => window.storyPullFrames)
        assert(frames.some(([offset]) => offset > 0 && offset < shift))
        for (const [offset, ...positions] of frames) {
          assert.deepEqual(positions, initial.map((y, index) => y + (index < 4 ? offset : 0)))
        }
      }
    }
  } finally {
    await session.detach()
  }
}

function mockKeyboard() {
  const native = window.visualViewport
  const viewport = new EventTarget()
  let frame
  for (const name of ['height', 'width', 'offsetTop', 'offsetLeft', 'scale', 'pageTop', 'pageLeft']) {
    Object.defineProperty(viewport, name, { get: () => frame?.[name] ?? native[name] })
  }
  Object.defineProperty(window, 'visualViewport', { value: viewport })
  window.setStoryViewport = (height, offsetTop, scale, event) => {
    frame = height ? { height, offsetTop, scale, pageTop: offsetTop + window.scrollY } : undefined
    if (event) viewport.dispatchEvent(new Event(event))
  }
}

async function checkKeyboardBackdrop(page, width, edge) {
  const clip = { x: 0, y: Math.ceil(edge) + 1, width, height: 52 }
  const screenshot = await page.screenshot({ clip, scale: 'css' })
  const colors = await page.evaluate(async png => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + png
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    return data.every((channel, index) => channel === [241, 235, 221, 255][index % 4])
  }, screenshot.toString('base64'))
  assert(colors, 'Only parchment is painted beneath the composer and behind the keyboard toolbar')
}

async function checkStoryKeyboard(page, reader, chat, input, width, withReplies = false) {
  const layout = () => reader.evaluate(node => {
    const offset = visualViewport.offsetTop
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const reading = node.querySelector('.watchlist-news-reading')
    return {
      masthead: rect('.masthead').top - offset,
      header: rect('.watchlist-news-reader-header').top - offset,
      article: rect('.watchlist-news-reading article').top - offset,
      scroll: reading.scrollTop,
      sheetTop: rect('.watchlist-story-chat').top - offset,
      sheetBottom: rect('.watchlist-story-chat').bottom - offset,
      fieldBottom: rect('.watchlist-story-chat input').bottom - offset,
      nav: ['visibility', 'backgroundColor', 'top', 'height'].map(property =>
        getComputedStyle(document.querySelector('.mobile-nav'))[property]),
      keyboardBackdrop: getComputedStyle(document.getElementById('app'), '::after').content,
    }
  })
  const setViewport = (height, offset, scale = 1, event = 'resize', record = false) =>
    page.evaluate(({ args, record }) => {
      if (record) {
        const drawer = document.querySelector('.watchlist-story-chat')
        const frames = window.storyKeyboardFrames = [drawer.getBoundingClientRect().bottom]
        const until = performance.now() + 300
        requestAnimationFrame(function sample(now) {
          frames.push(drawer.getBoundingClientRect().bottom)
          if (now < until) requestAnimationFrame(sample)
        })
      }
      window.setStoryViewport(...args)
    }, { args: [height, offset, scale, event], record })
  async function checkKeyboardSlide(from, to) {
    const frames = await page.evaluate(() => window.storyKeyboardFrames)
    const hasIntermediate = frames.some(y => y > Math.min(from, to) + 15 && y < Math.max(from, to) - 15)
    assert.equal(hasIntermediate, width === 390, 'The composer should slide through intermediate heights with motion enabled')
  }
  await input.blur()
  const baseline = await layout()
  const restingHeight = await page.evaluate(() => visualViewport.height)
  const canvas = page.locator('#watchlist-news-view .mobile-ai-facets')
  const facetHeight = await canvas.evaluate(node => node.clientHeight)
  if (width === 390) await input.tap()
  else await input.click()
  assert(await input.evaluate(node => node === document.activeElement))
  await setViewport(380, 0, 1.2)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await reader.getAttribute('data-keyboard'), null, 'Pinch zoom is not a keyboard')
  // The first iPhone measurement can arrive after focus without another resize event.
  await setViewport(345, 0, 1, width === 390 ? null : 'resize', true)
  await page.waitForFunction(() => document.querySelector('.watchlist-news-reader[data-keyboard]'))
  for (const [height, offset, event] of [[345, 0, 'resize'], [345, 105, 'scroll'], [324, 72, 'resize']]) {
    await setViewport(height, offset, 1, event)
    await page.waitForFunction(h => {
      const bottom = document.querySelector('.watchlist-story-chat').getBoundingClientRect().bottom
      return Math.abs(bottom - visualViewport.offsetTop - h) <= 1
    }, height)
    if (height === 345 && offset === 0) await checkKeyboardSlide(baseline.sheetBottom, height)
    const shown = await layout()
    for (const key of ['masthead', 'header', 'article', 'scroll']) assert.equal(shown[key], baseline[key], key)
    assert(shown.sheetTop >= restingHeight / 3 - 1, 'Keep the top third of the screen clear of the chat')
    assert(shown.fieldBottom <= height && shown.fieldBottom >= height - 16,
      `Keep the field directly above the keyboard (field ${shown.fieldBottom}, keyboard ${height})`)
    assert.deepEqual(shown.nav, baseline.nav, 'Opening the keyboard leaves the navigation styling and bounds alone')
    await checkStoryFrameMargins(chat)
    await checkStoryInputMargins(chat)
    await checkKeyboardBackdrop(page, width, height + offset)
    assert.equal(await canvas.evaluate(node => node.clientHeight), facetHeight)
    if (withReplies) assert((await chat.getByRole('log').boundingBox()).height <= 76)
  }
  await input.fill('Keyboard draft')
  const coveredSheet = await chat.boundingBox()
  await setViewport(0, 0, 1, 'resize', true)
  await page.waitForFunction(() => !document.querySelector('.watchlist-news-reader[data-keyboard]'))
  await checkKeyboardSlide(coveredSheet.y + coveredSheet.height, baseline.sheetBottom)
  assert.deepEqual(await layout(), baseline, 'Closing the keyboard restores the resting layout')
  await checkChatDock(page, chat, true)
  assert.equal(await input.inputValue(), 'Keyboard draft')
  await input.fill('')
  await input.blur()
}

async function checkChatResize(page, chat, phone) {
  const grip = chat.getByRole('separator', { name: 'Resize story chat' })
  const log = chat.getByRole('log', { name: 'Story conversation' })
  const height = async () => (await log.boundingBox()).height
  const initial = await height()
  assert(initial > 0)
  const session = phone ? await page.context().newCDPSession(page) : null
  async function drag(distance) {
    const box = await grip.boundingBox()
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2)
    if (session) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + distance }] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + distance, { steps: 4 })
      await page.mouse.up()
    }
  }
  try {
    await drag(-64)
    assert(await height() > initial + 48, 'Dragging up expands the story conversation')
    await checkChatDock(page, chat, phone)
    await drag(96)
    assert(await height() < initial - 20, 'Dragging down shrinks the story conversation')
    await checkChatDock(page, chat, phone)
    await grip.press('Home')
    assert.equal(await chat.locator('#watchlist-story-log').evaluate(node => node.offsetHeight), 0)
    await grip.press('ArrowUp')
    assert.equal(await height(), 24)
    await grip.press('End')
    assert(await height() > initial)
  } finally {
    await session?.detach()
  }
}

async function watchReplySlide(chat) {
  await chat.evaluate(sheet => {
    const replies = sheet.querySelector('.watchlist-story-replies')
    const heights = []
    sheet.addEventListener('transitionstart', event => {
      if (event.target !== replies || event.propertyName !== 'grid-template-rows') return
      function sample() {
        heights.push(replies.getBoundingClientRect().height)
        if (replies.getAnimations().length) requestAnimationFrame(sample)
        else sheet.dataset.slideHeights = JSON.stringify(heights)
      }
      sample()
    })
  })
}

async function checkReplySlide(page, chat, motion) {
  if (!motion) {
    assert.equal(await chat.locator('.watchlist-story-replies').evaluate(node => getComputedStyle(node).transitionDuration), '0s')
    return
  }
  await page.waitForFunction(() => document.querySelector('.watchlist-story-chat')?.dataset.slideHeights)
  const heights = JSON.parse(await chat.getAttribute('data-slide-heights'))
  assert(heights.at(-1) > 100)
  assert(heights.some(height => height > 5 && height < heights.at(-1) - 10),
    'The conversation passes through intermediate heights as it slides up')
}

try {
  for (const width of [1440, 390, 320]) {
    const phone = width < 700
    const motion = width !== 320
    const page = await browser.newPage({
      viewport: { width, height: phone ? 668 : 900 }, isMobile: phone, hasTouch: phone,
      reducedMotion: motion ? 'no-preference' : 'reduce',
      userAgent: width === 390 ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1' : undefined,
    })
    if (phone) await page.addInitScript(mockKeyboard)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    if (!hosted) {
      await seedOpeningChart(page)
      assert((await page.request.post(origin + '/api/fixture/watchlist-news/selected')).ok())
    }
    if (controlledHostedChat) {
      await page.route('**/api/watchlist/news/*/chat', route => route.fulfill({ json: { answer: fixtureReply } }))
    }
    const newsResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/watchlist/news',
      { timeout: 60000 })
    await page.goto(origin)
    await openAI(page, phone)
    const frame = page.getByRole('region', { name: 'Watchlist news', exact: true })
    await frame.getByRole('heading', { name: 'Watchlist news' }).waitFor()
    const payload = await (await newsResponse).json()
    if (payload.updated_at) {
      const updated = frame.locator('h2 + time')
      await updated.waitFor()
      assert.equal(await updated.getAttribute('datetime'), payload.updated_at)
      const label = await updated.innerText()
      assert.equal(label, 'As of ' + inlineDate(formatEasternTimestamp(payload.updated_at)))
    }
    assert(payload.items.length <= 6)
    assert.equal(await page.getByRole('region', { name: 'Story chat' }).count(), 0)
    if (payload.items.length) {
      if (!hosted) {
        assert.equal(payload.items.length, 1)
        assert.equal(payload.items[0].headline, 'Apple agrees to acquire a supplier')
      }
      const item = frame.getByRole('button', { name: new RegExp(payload.items[0].headline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
      const panel = page.locator('#watchlist-news-view')
      assert.equal(await item.locator('strong').evaluate(node => getComputedStyle(node).fontWeight), '550')
      if (motion) await watchSlide(panel, phone ? 'transform' : 'width')
      if (phone) await item.tap()
      else await item.click()
      const reader = page.locator('.watchlist-news-reader')
      await reader.getByRole('heading', { name: payload.items[0].headline, exact: true }).waitFor()
      await checkFacets(page, panel, phone, motion)
      const sourceRegion = reader.getByRole('region', { name: 'Story sources' })
      await sourceRegion.getByRole('link').first().waitFor()
      assert((await sourceRegion.getByRole('link').first().getAttribute('href')).startsWith('https://'))
      assert(await page.locator('.watchlist-news-frame').isVisible())
      assert.equal(await page.locator('.workspace').evaluate(node => node.inert), true)
      const chat = reader.getByRole('region', { name: 'Story chat' })
      const input = chat.getByRole('textbox', { name: 'Ask about this story' })
      const send = chat.getByRole('button', { name: 'Send', exact: true })
      const voice = chat.getByRole('button', { name: 'Start voice', exact: true })
      await input.waitFor()
      assert.equal(await input.getAttribute('placeholder'), 'Ask about this story…')
      const composerActions = chat.locator('.chat-composer-action > button:not([inert])')
      assert.equal(await composerActions.count(), 1)
      assert.equal(await voice.count(), 1)
      if (composerOnly) {
        await input.fill('What was confirmed?')
        assert.equal(await composerActions.count(), 1)
        assert.equal(await voice.count(), 0)
        await send.click()
        await chat.getByText(fixtureReply).waitFor()
        assert.equal(await send.count(), 0)
        assert.equal(await voice.count(), 1)
        assert.equal(await input.inputValue(), '')
        console.log(`${width}px: hosted story composer passed`)
        await page.close()
        continue
      }
      assert.equal(await chat.getByRole('heading').count(), 0)
      assert.equal(await chat.evaluate(node => getComputedStyle(node).backgroundColor), parchment)
      assert.equal(await chat.locator('.chat-composer').evaluate(node => getComputedStyle(node).backgroundColor), cream)
      assert.equal(await chat.getByRole('separator').count(), 0)
      await checkChatDock(page, chat, phone)
      assert(await reader.evaluate(element => element.scrollWidth === element.clientWidth))
      assert(await input.evaluate(node => node.getBoundingClientRect().bottom <= window.innerHeight))
      const dockedPosition = await input.boundingBox()
      await sourceRegion.getByRole('link').last().scrollIntoViewIfNeeded()
      assert.equal((await input.boundingBox()).y, dockedPosition.y)
      if (phone) {
        await checkStoryOverlay(page, reader, !hosted)
        await checkStoryPull(page, width, motion)
        await checkStoryKeyboard(page, reader, chat, input, width)
      }
      if (!hosted || controlledHostedChat) {
        if (!hosted) assert.equal(await sourceRegion.getByRole('link').count(), 2)
        await watchReplySlide(chat)
        await input.fill('What was confirmed?')
        assert.equal(await composerActions.count(), 1)
        await send.click()
        await chat.getByText(fixtureReply).waitFor()
        assert.equal(await send.count(), 0)
        await checkReplySlide(page, chat, motion)
        await checkChatResize(page, chat, phone)
        if (phone) await checkStoryOverlay(page, reader, !hosted)
        await input.fill('What is still pending?')
        await input.press('Enter')
        await chat.getByText(fixtureReply).nth(1).waitFor()
        if (phone) await checkStoryKeyboard(page, reader, chat, input, width, true)
      } else if (askHosted && width === 1440) {
        await input.fill('What is confirmed by the sources, and what is still uncertain?')
        await chat.getByRole('button', { name: 'Send' }).click()
        const reply = chat.locator('[data-speaker="Assistant"]')
        await reply.waitFor({ timeout: 40000 })
        assert((await reply.innerText()).trim())
        console.log('Verified a live Company Reporter reply in the deployed story view')
      }
      if (phone) await reader.getByRole('button', { name: 'Back to headlines' }).tap()
      else await reader.getByRole('button', { name: 'Back to headlines' }).click()
      await item.waitFor()
      assert(await item.evaluate(node => node === document.activeElement))
      if (motion) await page.waitForFunction(() => document.querySelector('#watchlist-news-view')?.dataset.completedSlides === '2')
      await reader.waitFor({ state: 'detached' })
      if (phone) await checkSwipe(page, panel, item, motion)
      if (!hosted) {
        await page.getByRole('button', { name: 'Market analysis', exact: true }).click()
        await page.locator('#market-analysis-view').locator(phone ? '.mobile-ai-facets' : '.desktop-ai-facets').waitFor()
        await page.getByRole('button', { name: 'Back to AI' }).click()
        await item.waitFor()
        if (phone) {
          await item.tap()
          await chat.waitFor()
          await page.waitForFunction(() => document.querySelector('#watchlist-news-view').getBoundingClientRect().left === 0)
          await checkStoryPull(page, width, motion, true)
        }
      }
    } else {
      await frame.getByRole('status').filter({ hasText: /temporarily unavailable|No new relevant updates|Showing the last available briefing/ }).waitFor()
    }
    assert.deepEqual(errors, [])
    console.log(width + 'px: verified Watchlist news (' + payload.status + ', ' + payload.items.length + ' stories)')
    await page.close()
  }
  if (!hosted) {
    for (const [mode, message] of [
      ['limit', null],
      ['balanced', null],
      ['verified', null],
      ['priority-launch', null],
      ['empty', 'No new relevant updates to report.'],
      ['partial-empty', 'No new relevant updates to report.'],
      ['unavailable', 'News is temporarily unavailable.'],
    ]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      await seedOpeningChart(page)
      if (mode === 'verified') assert((await page.request.put(origin + '/api/starred-charts/LAES', { data: { starred: true } })).ok())
      if (mode === 'priority-launch') assert((await page.request.put(origin + '/api/starred-charts/JPM', { data: { starred: true } })).ok())
      assert((await page.request.post(origin + '/api/fixture/watchlist-news/' + mode)).ok())
      await page.goto(origin)
      await openAI(page, false)
      const frame = page.getByRole('region', { name: 'Watchlist news', exact: true })
      if (mode !== 'unavailable') await frame.locator('h2 + time').waitFor()
      if (message) {
        const status = frame.getByRole('status').filter({ hasText: message })
        await status.waitFor()
        assert.equal(await status.textContent(), message)
        assert.equal(await frame.getByRole('listitem').count(), 0)
      } else if (mode === 'balanced') {
        const headline = frame.getByRole('button', { name: /Introducing Nano Banana 3/ })
        await headline.waitFor()
        assert.deepEqual(await frame.locator('ol li strong').allTextContents(), [
          'NVIDIA releases new accelerator', 'Introducing Nano Banana 3', 'NVIDIA signs a supply agreement',
        ])
        assert.equal(await headline.locator('time').getAttribute('datetime'), '2026-12-08T15:00:00+00:00')
        await headline.click()
        const details = page.getByRole('link', { name: 'Introducing Nano Banana 3' })
        await details.waitFor()
        assert.match(await details.getAttribute('href'), /^https:\/\/blog\.google\//)
      } else if (mode === 'verified') {
        const deal = frame.getByRole('button', { name: /SEALSQ signed development agreements/ })
        await deal.waitFor()
        assert.deepEqual(await frame.locator('ol li strong').allTextContents(), [
          'SEALSQ signed development agreements with Texas Instruments', 'NVIDIA filed its 10-Q',
          'Broadcom filed financial results with the SEC',
        ])
        assert.equal(await frame.getByText(/Checked filings for .* · Researched/).count(), 0)
        await deal.click()
        await page.getByRole('link', { name: 'SEALSQ signed development agreements with Texas Instruments' }).waitFor()
      } else if (mode === 'priority-launch') {
        const launch = frame.getByRole('button', { name: /Nano Banana 3 reaches general availability/ })
        await launch.waitFor()
        assert.deepEqual(await frame.locator('ol li strong').allTextContents(), [
          'JPMorgan announces a transaction', 'Nano Banana 3 reaches general availability', 'Caterpillar announces a contract',
        ])
        await launch.click()
        await page.getByRole('link', { name: 'Introducing Nano Banana 3' }).waitFor()
        await page.getByRole('link', { name: /Gemini Nano Banana 3/ }).waitFor()
      } else {
        await frame.getByRole('button', { name: /Material event 5/ }).waitFor()
        assert.equal(await frame.getByRole('listitem').count(), 5)
        assert.equal(await frame.getByRole('button', { name: /Material event 6/ }).count(), 0)
      }
      if (mode === 'unavailable') assert.equal(await frame.locator('h2 + time').count(), 0)
      assert.equal(await frame.getByText('News coverage is limited.', { exact: true }).count(), 0)
      console.log('Verified Watchlist news ' + mode + ' state')
      await page.close()
    }
  }
} finally {
  await browser.close()
}
