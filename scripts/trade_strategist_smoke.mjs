import { chooseDeskAgent } from './desk-agent-browser.mjs'
import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const hosted = process.env.ARBITRADE_SMOKE_ORIGIN
const origin = hosted || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT || 15268}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const question = hosted ? 'How does Weinstein use the 30-week moving average during Stage 2?' : "What is Weinstein's approach?"
const answerModes = []
let desktopOption
const layoutOnly = process.argv.includes('--layout-only')
const viewports = [{ width: 1440, height: 900 }, { width: 390, height: 844 }]
if (layoutOnly) viewports.push({ width: 760, height: 900 }, { width: 320, height: 568 })

async function checkDesktopSelector(selector) {
  const { height, width, border, nowrap, widest } = await selector.evaluate(element => {
    const style = getComputedStyle(element)
    const text = document.createElement('canvas').getContext('2d')
    text.font = `${style.fontSize} ${style.fontFamily}`
    return {
      height: element.offsetHeight, width: element.clientWidth,
      border: style.borderTopWidth, nowrap: style.whiteSpace,
      widest: Math.max(...Array.from(element.options, option => text.measureText(option.text).width)),
    }
  })
  assert.equal(border, '1px')
  assert.equal(nowrap, 'nowrap')
  assert.ok(height <= 28 && widest + 26 <= width,
    `Agent labels up to ${widest.toFixed(1)} px need one line in the ${width} × ${height} control`)
}

async function checkDesktopChatActions(panel) {
  const collapse = panel.getByRole('button', { name: 'Collapse chat', exact: true })
  const newChat = panel.getByRole('button', { name: 'New chat', exact: true })
  await newChat.waitFor()
  const [top, bottom, heading] = await Promise.all([
    collapse.boundingBox(), newChat.boundingBox(), panel.locator('.desk-chat-heading').boundingBox(),
  ])
  assert.equal(top.x, bottom.x, 'Collapse and New chat share the right column')
  assert.equal(top.x + top.width, heading.x + heading.width)
  assert.equal(top.y, heading.y)
  assert.ok(top.y + top.height <= bottom.y, 'Collapse is above New chat')
  assert.equal(bottom.y - top.y, 24, 'The desktop chat actions are 24 px apart')
}

async function checkAgentLayout(panel, selector, mobile) {
  const label = panel.locator('.desk-agent-title .desk-session')
  const gem = panel.locator('.desk-agent-gem')
  for (const owner of ['stock_research', 'orchestrator', 'trade_strategist', 'desk']) {
    if (await panel.getAttribute('data-expanded') !== null) await gem.click()
    const name = await selector.locator(`option[value="${owner}"]`).innerText()
    await selector.selectOption(owner)
    if (mobile) {
      assert.equal(await selector.inputValue(), owner)
      await gem.click()
    }
    assert.equal(await selector.count(), 0)
    assert.equal(await panel.getByRole('heading', { name, exact: true }).innerText(), name)
    assert.equal(await label.isVisible(), owner !== 'trade_strategist')
  }
  await gem.click()
}

async function checkVoice(page, panel, selector, mobile, coverage) {
  await page.route('**/api/voice/sessions', async route => {
    const { sdp, ...context } = route.request().postDataJSON()
    assert.deepEqual(context, { strategist: true, allow_handoff: true })
    const response = await route.fetch()
    assert.equal(response.status(), 201)
    const result = await response.json()
    result.transport.sdp = await page.evaluate(async offer => {
      const peer = new RTCPeerConnection()
      window.strategyPeer = peer
      window.strategyEvents = []
      peer.ondatachannel = ({ channel }) => {
        window.strategyChannel = channel
        channel.onopen = () => channel.send(JSON.stringify({ type: 'session.started' }))
        channel.onmessage = ({ data }) => {
          const event = JSON.parse(data)
          window.strategyEvents.push(event)
          if (event.type === 'session.close') channel.send(JSON.stringify({ type: 'session.closed' }))
        }
      }
      await peer.setRemoteDescription({ type: 'offer', sdp: offer })
      await peer.setLocalDescription(await peer.createAnswer())
      if (peer.iceGatheringState !== 'complete') await new Promise(done => {
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') done() }
      })
      return peer.localDescription.sdp
    }, sdp)
    await route.fulfill({ response, json: result })
  })
  await panel.getByRole('button', { name: 'Start voice' }).click()
  const voice = panel.locator('.voice-panel')
  await voice.getByText(mobile ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
  if (mobile) await voice.getByRole('button', { name: /^Transcript/ }).click()
  await voice.getByText('Mic on', { exact: true }).waitFor()
  assert.equal(await voice.getByRole('button', { name: 'Choose voice context' }).count(), 0)
  const spoken = "How does Weinstein use the weekly trend?"
  const pending = page.waitForResponse(response => response.url().endsWith('/api/desk-agent') &&
    response.request().postDataJSON()?.question === spoken)
  await page.evaluate(question => {
    const item = { type: 'function_call', name: 'ask_trade_strategist', call_id: 'strategy-book',
      arguments: JSON.stringify({ question }) }
    const event = { type: 'response.event', event: { type: 'response.output_item.done', item } }
    window.strategyChannel.send(JSON.stringify(event))
    window.strategyChannel.send(JSON.stringify(event))
  }, spoken)
  const response = await pending
  assert.deepEqual(response.request().postDataJSON(), { agent: 'trade_strategist', data_mode: 'live', question: spoken })
  assert.equal(response.status(), 200)
  const evidence = (mobile ? voice.locator('.voice-scroll-content') : voice).locator(':scope > .desk-research-evidence')
  await evidence.getByText(`Sources · ${coverage}`, { exact: true }).click()
  await evidence.getByText(/Synthetic smoke copy · PDF p\. 2/).waitFor()
  await page.waitForFunction(() => window.strategyEvents.some(event => event.item?.call_id === 'strategy-book'))
  assert.equal(await page.evaluate(() => window.strategyEvents.filter(event => event.item?.call_id === 'strategy-book').length), 1)
  await page.evaluate(() => window.strategyChannel.send(JSON.stringify({ type: 'session.output_transcript.delta',
    item_id: 'mock-answer', delta: 'Weinstein starts with the weekly trend.' })))
  await voice.getByText('Weinstein starts with the weekly trend.', { exact: true }).waitFor()
  if (mobile) {
    await panel.getByRole('button', { name: 'End voice' }).click()
    await panel.locator('.desk-saved-voice').getByText('Voice ended · microphone released', { exact: true }).waitFor()
    await voice.waitFor({ state: 'hidden' })
  } else {
    await chooseDeskAgent(panel, 'desk')
    await voice.waitFor({ state: 'hidden' })
    await chooseDeskAgent(panel, 'trade_strategist')
    assert.equal(await voice.getByText('Weinstein starts with the weekly trend.', { exact: true }).count(), 0)
  }
  await page.waitForFunction(() => window.strategyMic.getTracks().every(track => track.readyState === 'ended'))
  await page.evaluate(() => window.strategyPeer.close())
}

try {
  for (const viewport of viewports) {
    const mobile = viewport.width < 700
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async options => (window.strategyMic = await get(options))
    })
    if (!hosted) {
      await page.routeWebSocket('**/api/watchlist/stream?*', route => {
        route.send(JSON.stringify({ type: 'snapshot', epoch: 'strategist-fixture', version: 0, status: 'ready', quotes: {} }))
      })
      await page.routeWebSocket('**/api/live?*', route => {
        const query = new URL(route.url()).searchParams
        route.send(JSON.stringify({
          type: 'snapshot', symbol: query.get('symbol'), interval: query.get('timeframe'),
          candles: [{ timestamp: '2026-11-11T14:30:00Z', open: 110, high: 113, low: 108, close: 112, volume: 1200 }],
          coverage: [], indicators: [], presets: [], source: 'Strategy fixture', feed: { status: 'disabled' }, has_older: false,
        }))
      })
    }
    await page.goto(origin)
    if (mobile) await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true }).tap()
    else await page.locator('#tab-ai').click()

    const panel = page.getByRole('region', { name: 'Desk Assistant' })
    const selector = panel.getByRole('combobox', { name: 'Choose agent' })
    const input = panel.getByRole('textbox')
    assert.deepEqual(await selector.locator('option').allTextContents(), ['Orchestrator', 'Chart Evaluator', 'Company Reporter', 'Trade Strategist'])
    if (mobile) {
      assert.equal(await selector.evaluate(element => getComputedStyle(element).appearance), 'none')
      assert.equal(await panel.getByRole('button', { name: 'Expand chat', exact: true }).count(), 0)
    } else {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      const gem = panel.getByRole('button', { name: 'Desk Assistant', exact: true })
      const collapse = panel.getByRole('button', { name: 'Collapse chat', exact: true })
      const expand = panel.getByRole('button', { name: 'Expand chat', exact: true })
      const settle = () => panel.evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)))
      const positionInHeader = button => button.evaluate(element => {
        const header = element.closest('.desk-chat-heading').getBoundingClientRect()
        const { x, y, width, height } = element.getBoundingClientRect()
        return { x: x - header.x, y: y - header.y, width, height }
      })
      const compact = await panel.boundingBox()
      await input.click()
      await input.pressSequentially('Desktop draft')
      assert.equal(await input.evaluate(field => field === document.activeElement), true)
      assert.equal(await gem.getAttribute('aria-expanded'), 'false', 'Clicking and typing keeps desktop chat compact')
      const expandBox = await positionInHeader(expand)
      assert.equal(await expand.locator('svg').evaluate(icon => new DOMMatrix(getComputedStyle(icon).transform).d), -1)
      await expand.click()
      assert.equal(await gem.getAttribute('aria-expanded'), 'true')
      await settle()
      assert.ok((await panel.boundingBox()).height > compact.height)
      assert.equal(await collapse.locator('svg').evaluate(icon => getComputedStyle(icon).transform), 'none')
      assert.equal((await positionInHeader(collapse)).x, expandBox.x)
      assert.equal(await selector.count(), 0)
      await collapse.click({ timeout: 3000 })
      await settle()
      assert.equal(await gem.getAttribute('aria-expanded'), 'false')
      assert.equal(await gem.evaluate(button => button === document.activeElement), true)
      assert.equal((await panel.boundingBox()).height, compact.height)
      assert.deepEqual(await positionInHeader(expand), expandBox)
      await input.click()
      assert.equal(await gem.getAttribute('aria-expanded'), 'false', 'Refocusing the draft keeps desktop chat compact')
      assert.equal(await input.inputValue(), 'Desktop draft')
      await input.fill('')
      await page.emulateMedia({ reducedMotion: 'reduce' })

      await checkDesktopSelector(selector)
      const selectedSize = await selector.evaluate(element => getComputedStyle(element).fontSize)
      assert.equal(selectedSize, '13px')
      await selector.click()
      const reporter = selector.getByRole('option', { name: 'Company Reporter' })
      await reporter.waitFor({ state: 'visible' })
      const row = await reporter.boundingBox()
      assert.ok(row.width <= 150 && row.height <= 22, `Desktop option measured ${row.width} × ${row.height}`)
      const optionSizes = await selector.getByRole('option').evaluateAll(options => options.map(option => getComputedStyle(option).fontSize))
      assert.deepEqual(optionSizes, Array(4).fill(selectedSize))
      desktopOption = { width: row.width, height: row.height, fontSize: 13 }
      await reporter.click()
      assert.equal(await selector.count(), 0)
      await collapse.click()
      assert.equal(await selector.inputValue(), 'stock_research')
      await selector.click()
      await selector.press('Escape')
      assert.equal(await selector.evaluate(element => element.matches(':open')), false)
      assert.equal(await selector.inputValue(), 'stock_research')
      await chooseDeskAgent(panel, 'desk')
      await panel.locator('.desk-agent-gem').click()
    }
    await checkAgentLayout(panel, selector, mobile)
    if (layoutOnly) {
      if (!mobile) {
        await page.route('**/api/desk-agent', route => route.fulfill({
          json: { status: 'ok', answer: 'Layout check reply.' },
        }), { times: 1 })
        await chooseDeskAgent(panel, 'trade_strategist')
        await input.fill('Check the chat header.')
        await input.press('Enter')
        const reply = panel.getByText('Layout check reply.', { exact: true })
        await reply.waitFor()
        await checkDesktopChatActions(panel)
        await panel.getByRole('button', { name: 'Collapse chat', exact: true }).click()
        const gem = panel.getByRole('button', { name: 'Desk Assistant', exact: true })
        assert.equal(await gem.getAttribute('aria-expanded'), 'false')
        await panel.getByRole('button', { name: 'Expand chat', exact: true }).press('Enter')
        await reply.waitFor()
        await panel.getByRole('button', { name: 'New chat', exact: true }).click()
        assert.equal(await reply.count(), 0)
      }
      assert.deepEqual(errors, [])
      await page.close()
      continue
    }
    await input.fill('Chart evaluator draft')
    await chooseDeskAgent(panel, 'stock_research')
    await input.fill('Stock research draft')
    await chooseDeskAgent(panel, 'trade_strategist')
    assert.equal(await input.inputValue(), '')
    await panel.getByRole('button', { name: 'Start voice', exact: true }).waitFor()

    async function ask(text) {
      const response = page.waitForResponse(res => res.url().endsWith('/api/desk-agent') &&
        res.request().postDataJSON()?.question === text, { timeout: 60_000 })
      await input.fill(text)
      await input.press('Enter')
      const result = await response
      assert.equal(result.status(), 200)
      const { conversation_id: id, ...request } = result.request().postDataJSON()
      assert.equal(request.agent, 'orchestrator')
      assert.equal(request.preferred_agent, 'trade_strategist')
      assert.equal(request.data_mode, 'live')
      return { id, data: await result.json(), turn: panel.locator('.desk-chat-turn').last() }
    }

    const first = await ask(question)
    answerModes.push(first.data.coverage.answer_mode)
    const coverage = hosted ? '4 of 4 book PDFs indexed' : '1 of 4 book PDFs indexed'
    const sources = first.turn.getByText(`Sources · ${coverage}`, { exact: true })
    await sources.click()
    const citations = first.turn.locator('.desk-research-evidence')
    assert.match(await citations.locator('li').first().innerText(), /Stan Weinstein.*Secrets for Profiting/s)
    assert.match(await citations.locator('ul').innerText(), hosted ? /Indexed book.*PDF p\. [1-9]\d*/ : /Indexed book.*PDF p\. 2/)
    const reply = await first.turn.locator('.desk-chat-answer').innerText()
    if (!mobile) await checkDesktopChatActions(panel)
    assert.match(reply, /\[1(?:, \d+)*\]/)
    assert.doesNotMatch(reply, /\[999\]/)
    if (!hosted) {
      const followup = await ask('What about his weekly trend?')
      assert.equal(followup.id, first.id)
      const chartQuestion = 'Explain Weinstein Chart 3-3.'
      const chart = await ask(chartQuestion)
      assert.equal(chart.data.coverage.original_page, 'attached')
      assert.equal(chart.data.coverage.answer_mode, 'generated')
      assert.equal(first.data.coverage.original_page, undefined)
      await chart.turn.locator('.desk-research-evidence > summary').click()
      assert.match(await chart.turn.locator('.desk-research-evidence li').innerText(), /PDF p\. 3 · Original page · Chart 3-3/)
      assert.match(await chart.turn.locator('.desk-chat-answer').innerText(), /line rises after a pullback/)
      const absentQuestion = 'Explain Weinstein Chart 93-94.'
      const absent = await ask(absentQuestion)
      assert.equal(absent.data.coverage.original_page, 'unavailable')
      assert.equal(absent.data.citations.length, 0)
      assert.match(await absent.turn.locator('.desk-chat-answer').innerText(), /couldn’t identify a matching original page/)
      const supplemental = await ask('What is pairs trading?')
      await supplemental.turn.locator('.desk-research-evidence > summary').click()
      assert.equal(await supplemental.turn.getByRole('link', { name: /Pairs Trading/ }).getAttribute('href'), 'https://www.nber.org/papers/w7032')
      const missing = await ask('What is astrophysics?')
      assert.equal(missing.data.coverage.answer_mode, 'no_match')
      assert.deepEqual(missing.data.citations, [])
      const invalid = await page.request.post(`${origin}/api/desk-agent`, {
        data: { question, agent: 'trade_strategist', data_mode: 'live', ticker: 'AAPL' },
      })
      assert.equal(invalid.status(), 422)
      const invalidOffer = await page.request.post(`${origin}/api/voice/sessions`, {
        data: { strategist: true, research: { ticker: 'AAPL' }, sdp: 'v=0\r\nm=audio ' },
      })
      assert.equal(invalidOffer.status(), 422)
      await checkVoice(page, panel, selector, mobile, coverage)
      const stored = await page.request.get(`http://127.0.0.1:${process.env.ARBITRADE_BACKEND_PORT}/fixture/strategist-turns/${first.id}`)
      assert.deepEqual(await stored.json(), [question, 'What about his weekly trend?', chartQuestion, absentQuestion, 'What is pairs trading?', 'What is astrophysics?'])
    }
    await chooseDeskAgent(panel, 'stock_research')
    assert.equal(await input.inputValue(), 'Stock research draft')
    assert.equal(await panel.getByText(question, { exact: true }).count(), 0)
    await chooseDeskAgent(panel, 'desk')
    assert.equal(await input.inputValue(), 'Chart evaluator draft')
    await chooseDeskAgent(panel, 'trade_strategist')
    await panel.getByText(question, { exact: true }).waitFor({ state: 'visible' })
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log(JSON.stringify({ desktop: 'PASS', mobile: 'PASS', origin, widths: viewports.map(({ width }) => width), desktopOption, answerModes }))
} finally {
  await browser.close()
}
