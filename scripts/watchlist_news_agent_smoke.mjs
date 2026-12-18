import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const hosted = process.env.ARBITRADE_SMOKE_ORIGIN
const origin = hosted || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const reply = 'Controlled answer.'
const stamp = '2026-12-08T16:00:00Z'
const headline = { id: 'fixture-story', headline: 'Apple announces a material event', tickers: ['AAPL'],
  published_at: stamp, event_at: stamp }
const result = { status: 'ok', ticker: 'AAPL', fetched_at: stamp, sources: [
  { title: 'Fixture company news', url: 'https://example.com/aapl', published_at: stamp },
] }
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })

async function answerCall(page, offer) {
  return page.evaluate(async sdp => {
    const peer = new RTCPeerConnection()
    window.newsPeer?.close()
    window.newsPeer = peer
    peer.ondatachannel = ({ channel }) => {
      channel.onopen = () => {
        channel.send(JSON.stringify({ type: 'session.started' }))
        channel.send(JSON.stringify({ type: 'response.event', event: { type: 'response.output_item.done', item: {
          type: 'function_call', name: 'get_company_news', call_id: 'news-fixture', arguments: '{}',
        } } }))
      }
      channel.onmessage = ({ data }) => {
        if (JSON.parse(data).type === 'session.close') channel.send(JSON.stringify({ type: 'session.closed' }))
      }
    }
    await peer.setRemoteDescription({ type: 'offer', sdp })
    await peer.setLocalDescription(await peer.createAnswer())
    if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') resolve() }
    })
    return peer.localDescription.sdp
  }, offer)
}

try {
  for (const width of [1440, 390, 320]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
      reducedMotion: width === 320 ? 'reduce' : 'no-preference', permissions: ['microphone'] })
    const errors = [], turns = []
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
    await seedOpeningChart(page)
    await page.addInitScript(() => {
      window.newsTracks = []
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async options => {
        const stream = await capture(options)
        window.newsTracks.push(...stream.getAudioTracks())
        return stream
      }
      const native = window.visualViewport
      const viewport = Object.assign(new EventTarget(), { height: native.height, width: native.width, scale: 1, offsetTop: 0 })
      Object.defineProperty(window, 'visualViewport', { value: viewport })
      window.setNewsViewport = height => { viewport.height = height; viewport.dispatchEvent(new Event('resize')) }
    })
    await page.route('**/api/watchlist/news', route => route.fulfill({ json: {
      status: 'ok', items: [headline], more_items: [], updated_at: stamp,
    } }))
    await page.route(`**/api/watchlist/news/${headline.id}`, route => route.fulfill({ json: {
      ...headline, summary: 'Fixture story.', why: 'Fixture context.', sources: [],
    } }))
    await page.route('**/api/desk-agent', async route => {
      const body = route.request().postDataJSON()
      assert.equal(body.agent, 'stock_research')
      assert.equal(body.ticker, 'AAPL')
      assert.equal(body.data_mode, 'live')
      assert.match(body.conversation_id, /^[0-9a-f-]{36}$/)
      turns.push(body)
      if (!hosted) return route.continue()
      return route.fulfill({ json: { status: 'ok', answer: `**${reply}**`,
        tool_results: [{ name: 'get_company_news', result }] } })
    })
    await page.route('**/api/voice/sessions', async route => {
      const { research, sdp, ...rest } = route.request().postDataJSON()
      assert.deepEqual(research, { ticker: 'AAPL' })
      assert.deepEqual(rest, {})
      const upstream = hosted ? null : await route.fetch()
      if (upstream) assert.equal(upstream.status(), 201)
      const session = upstream ? await upstream.json() : { decision_id: null, record: null, provider_mode: 'mocked',
        research_session: 'a'.repeat(43), transport: { type: 'webrtc' }, session: { id: 'fixture' } }
      session.transport.sdp = await answerCall(page, sdp)
      await route.fulfill({ response: upstream || undefined, json: session })
    })
    if (hosted) await page.route('**/api/voice/research', route => route.request().method() === 'DELETE'
      ? route.fulfill({ status: 204 }) : route.fulfill({ json: result }))

    await page.goto(origin)
    await page.evaluate(() => window.setNewsViewport(innerHeight))
    await page.getByRole(phone ? 'button' : 'tab', { name: 'AI', exact: true }).click()
    const preview = page.locator('.watchlist-news-frame').first()
    const open = preview.getByRole('button', { name: 'Watchlist news', exact: true })
    await open.click()
    const list = page.locator('.watchlist-news-headlines')
    const chat = list.getByRole('region', { name: 'Company Reporter' })
    const input = chat.getByRole('textbox', { name: 'Ask Company Reporter' })
    const voice = chat.getByRole('button', { name: 'Start voice' })
    const mic = chat.getByRole('button', { name: 'Start dictation' })
    const send = chat.getByRole('button', { name: 'Send' })
    const assertDock = () => page.waitForFunction(() => {
      const frame = document.querySelector('.watchlist-news-headlines > .analysis-chat')
      if (!frame) return false
      const bounds = frame.getBoundingClientRect()
      const phone = matchMedia('(width <= 700px)').matches
      const dock = phone ? document.querySelector('.mobile-nav').getBoundingClientRect().top : innerHeight
      const view = frame.closest('#watchlist-news-view')
      return Math.abs(view.getBoundingClientRect().left - view.offsetLeft) <= 1 && Math.abs(bounds.bottom - dock) <= 1
    }, null, { timeout: 5000 }).catch(async error => {
      const layout = await chat.evaluate(frame => ({ frame: frame.getBoundingClientRect().toJSON(),
        viewport: visualViewport.height, keyboard: frame.parentElement.hasAttribute('data-keyboard'),
        navigation: document.querySelector('.mobile-nav')?.getBoundingClientRect().toJSON() }))
      throw new Error(`Expected the chat to dock: ${JSON.stringify(layout)}`, { cause: error })
    })
    await assertDock()
    assert.equal(await input.getAttribute('placeholder'), 'Ask Company Reporter…')
    assert.equal(await chat.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(241, 235, 221)')
    assert.equal(await chat.locator('.chat-composer').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(250, 248, 242)')
    assert.equal((await voice.boundingBox()).height, 44)
    assert.equal(await mic.count(), phone ? 1 : 0)
    if (phone) {
      const [field, dictation, call] = await Promise.all([input.boundingBox(), mic.boundingBox(), voice.boundingBox()])
      assert(field.x + field.width <= dictation.x && Math.abs(dictation.x + dictation.width - call.x) <= 4,
        `Expected field, microphone and voice in one row: ${JSON.stringify({ field, dictation, call })}`)
      await input.focus()
      await page.evaluate(() => window.setNewsViewport(430))
      await page.waitForFunction(() => Math.abs(document.querySelector(
        '.watchlist-news-headlines[data-keyboard] > .analysis-chat')?.getBoundingClientRect().bottom - 430) <= 1)
      await input.blur()
      await page.evaluate(() => window.setNewsViewport(innerHeight))
      await assertDock()
    }
    if (width === 390) {
      await page.route('**/api/dictation', route => route.fulfill({ json: { text: 'What is the latest company news?' } }))
      await mic.click()
      await chat.getByRole('button', { name: 'Stop dictation' }).waitFor()
      await send.click()
    } else {
      await input.fill('What is the latest company news?')
      await send.click()
    }
    const transcript = chat.getByRole('log', { name: 'Company Reporter conversation' })
    await transcript.getByText(reply, { exact: true }).waitFor()
    await transcript.getByText('Sources', { exact: true }).click()
    assert.equal(await transcript.getByRole('link', { name: 'Fixture company news' }).getAttribute('href'), 'https://example.com/aapl')
    await chat.getByRole('button', { name: 'Collapse replies' }).click()
    await chat.getByRole('button', { name: 'Expand replies' }).click()
    await transcript.getByText(reply, { exact: true }).waitFor()
    await list.getByRole('button', { name: /^Apple announces/ }).click()
    const reader = page.locator('.watchlist-news-reader')
    await reader.getByText('Fixture story.').waitFor()
    await reader.getByRole('button', { name: 'Back to headlines' }).click()
    if (phone) await chat.getByRole('button', { name: 'Expand replies' }).click()
    await transcript.getByText(reply, { exact: true }).waitFor()
    await input.fill('Any further updates?')
    await send.click()
    await transcript.getByText(reply, { exact: true }).nth(1).waitFor()
    assert.equal(turns[0].question, 'What is the latest company news?')
    assert.equal(turns[1].conversation_id, turns[0].conversation_id)
    await voice.click()
    const voicePanel = chat.locator('.voice-panel')
    await voicePanel.getByText(phone ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
    await voicePanel.getByText('Sources', { exact: true }).waitFor()
    assert(await input.isDisabled())
    await chat.getByRole('button', { name: 'End voice' }).click()
    await voicePanel.getByText('Voice ended · microphone released', { exact: true }).waitFor()
    await page.waitForFunction(() => window.newsTracks.length && window.newsTracks.every(track => track.readyState === 'ended'))
    await assertDock()
    await list.getByRole('button', { name: 'Back to AI' }).click()
    await open.click()
    await assertDock()
    assert.equal(await input.inputValue(), '')
    assert.equal(await transcript.count(), 0)
    assert.deepEqual(errors, [])
    console.log(`PASS: ${width}px Company Reporter dock, typed follow-ups, story navigation and voice${phone ? ', plus keyboard and dictation control' : ''}`)
    await page.close()
  }
  if (!hosted) {
    const count = execFileSync('/usr/bin/python', ['-c', `
import json, os, sqlite3
with sqlite3.connect(os.environ['ARBITRADE_CONFIG_DATABASE']) as db:
    rows = db.execute('SELECT scope, question FROM desk_chat_turns ORDER BY rowid').fetchall()
assert len(rows) == 6 and len(set(scope for scope, _ in rows)) == 3
assert all(json.loads(scope)[1] == 'stock_research' for scope, _ in rows)
assert [question for _, question in rows] == ['What is the latest company news?', 'Any further updates?'] * 3
print(len(rows))
`], { encoding: 'utf8' }).trim()
    console.log(`PASS: ${count} Company Reporter turns persisted in disposable SQLite`)
  }
} finally {
  await browser.close()
}
