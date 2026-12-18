import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN ?? `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--allow-loopback-in-peer-connection',
    '--disable-features=WebRtcHideLocalIpsWithMdns'] })
const checks = []

async function answer(route, page) {
  const offer = route.request().postDataJSON()
  const sdp = await page.evaluate(async offer => {
    window.voicePeer?.close()
    const peer = window.voicePeer = new RTCPeerConnection()
    peer.ondatachannel = ({ channel }) => {
      window.voiceCaptions = channel
      channel.onmessage = event => {
        if (JSON.parse(event.data).type === 'session.close') channel.send(JSON.stringify({ type: 'session.closed' }))
      }
    }
    await peer.setRemoteDescription({ type: 'offer', sdp: offer })
    await peer.setLocalDescription(await peer.createAnswer())
    if (peer.iceGatheringState !== 'complete') await new Promise(done => {
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') done() }
    })
    return peer.localDescription.sdp
  }, offer.sdp)
  await route.fulfill({ status: 201, json: { decision_id: offer.decision_id ?? null, provider_mode: 'mocked',
    research_session: 'x'.repeat(43), session: { id: 'mobile-voice-fixture' }, transport: { type: 'webrtc', sdp } } })
}

try {
  for (const [width, agent] of [[390, 'orchestrator'], [320, 'trade_strategist'], [390, 'stock_research'], [320, 'desk']]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true,
      reducedMotion: 'reduce', permissions: ['microphone'] })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const cdp = await page.context().newCDPSession(page)
    try {
      await page.route('**/api/voice/sessions', route => answer(route, page))
      await page.route('**/api/voice/research', route => route.fulfill({ status: 204 }))
      await page.route('**/api/watchlist/news', route => route.fulfill({ json: { status: 'ok', items: [] } }))
      await seedOpeningChart(page)
      await page.goto(origin)
      await page.locator('.mobile-nav button[value="ai"]').tap()
      const chat = page.getByRole('region', { name: 'Desk Assistant', exact: true })
      await chat.getByRole('combobox', { name: 'Choose agent' }).selectOption(agent)
      const panel = chat.locator('.voice-panel')
      const toggle = panel.getByRole('button', { name: /^Transcript/ })
      const jump = panel.getByRole('button', { name: 'Jump to latest message' })
      const status = panel.getByText('Connected', { exact: true })
      const scroller = panel.locator('.voice-scroll')
      const transcript = panel.locator('#voice-transcript')
      const top = () => scroller.evaluate(el => el.scrollTop)
      const atBottom = () => page.waitForFunction(() => {
        const el = document.querySelector('.voice-with-history .voice-scroll')
        return el && el.scrollHeight > el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop <= 1
      })
      const speak = (id, delta, direction = 'output') => page.evaluate(([id, delta, direction]) => window.voiceCaptions.send(JSON.stringify({
        type: 'session.' + direction + '_transcript.delta', item_id: id, delta,
      })), [id, delta, direction])
      const start = async () => {
        await page.evaluate(() => { window.voiceCaptions = null })
        await chat.getByRole('button', { name: 'Start voice' }).tap()
        await page.waitForFunction(() => window.voiceCaptions?.readyState === 'open')
        await page.evaluate(() => window.voiceCaptions.send(JSON.stringify({ type: 'session.started' })))
        await status.waitFor()
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
        assert.equal(await transcript.isVisible(), false)
      }
      await start()
      const mic = await panel.getByText('Mic on', { exact: true }).boundingBox()
      const connected = await status.boundingBox()
      assert(connected.x < mic.x && Math.abs(connected.y + connected.height / 2 - mic.y - mic.height / 2) < 2)
      assert.match(await panel.locator('.voice-indicators').textContent(), /^Connected•Mic on$/)
      assert.equal(await panel.locator('#voice-microphone').evaluate(el => getComputedStyle(el, '::before').content), 'none')
      const question = 'Which stage is TTWO in currently'
      await speak('asked', question, 'input')
      await speak('price', 'The price is 251-')
      await speak('price', '82. Volume rose 10-12%. Next review is 2026-12-14.')
      await toggle.tap()
      const expected = 'The price is $251.82. Volume rose 10-12%. Next review is 2026-12-14.'
      await transcript.getByText(expected, { exact: true }).waitFor()

      const paragraph = 'Recent candles and trading volume are available. '.repeat(90)
      await speak('long', paragraph)
      await atBottom()
      const toolbar = panel.locator('.voice-toolbar')
      const header = await toolbar.boundingBox()
      const body = await scroller.boundingBox()
      const x = body.x + body.width / 2, y = body.y + body.height / 3
      const touch = (type, offset) => cdp.send('Input.dispatchTouchEvent', { type,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + offset }] })
      await touch('touchStart', 0)
      for (const offset of [15, 35, 65, 100]) await touch('touchMove', offset)
      await jump.waitFor()
      await page.waitForTimeout(180)
      await touch('touchEnd', 100)
      const reading = await top()
      await speak('long', 'More words at the end.')
      await speak('next', 'The next caption has arrived.')
      await transcript.getByText('The next caption has arrived.').waitFor({ state: 'attached' })
      await scroller.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      assert.equal(await top(), reading)
      assert.deepEqual(await toolbar.boundingBox(), header)
      const button = await jump.boundingBox()
      assert(Math.abs(body.x + body.width - button.x - button.width) <= 8)
      assert(Math.abs(body.y + body.height - button.y - button.height) <= 8)
      if (process.argv[2] && agent === 'orchestrator') await chat.screenshot({ path: resolve(process.argv[2], 'phone-reading.png') })
      await toggle.tap()
      assert.equal(await transcript.isVisible(), false)
      await toggle.tap()
      await jump.waitFor()
      assert.equal(await top(), reading)
      await jump.tap()
      await atBottom()
      await jump.waitFor({ state: 'detached' })
      await speak('latest', 'Following again. ' + paragraph)
      await transcript.getByText(/^Following again/).waitFor({ state: 'attached' })
      await atBottom()
      await toggle.tap()
      assert.equal(await transcript.isVisible(), false)
      await status.waitFor()
      await toggle.tap()
      await transcript.getByText(expected).waitFor()
      await chat.getByRole('button', { name: 'End voice' }).tap()
      await chat.locator('.desk-saved-voice').getByText(expected).waitFor()
      await start()
      await panel.locator('.desk-saved-voice').getByText(expected).waitFor()
      assert.equal(await transcript.isVisible(), false)
      await chat.getByRole('button', { name: 'End voice' }).tap()
      await page.reload()
      await page.locator('.mobile-nav button[value="ai"]').tap()
      await chat.locator('.desk-agent-gem').tap()
      const archive = chat.locator('.desk-saved-voice')
      await archive.locator('summary').first().tap()
      await archive.getByText(expected, { exact: true }).waitFor()
      await archive.getByText(question + '?', { exact: true }).waitFor()
      const rawPriceSaved = await page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('arbitrade-desk-chats')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const rows = db.transaction('turns').objectStore('turns').getAll()
          rows.onerror = () => { db.close(); reject(rows.error) }
          rows.onsuccess = () => {
            db.close()
            resolve(rows.result.some(row => row.message.captions?.some(turn => turn.text.includes('251-82'))))
          }
        }
      }))
      assert(rawPriceSaved, 'Reloaded transcripts format the original stored price for display')
      assert.deepEqual(errors, [])
      checks.push({ width, agent, result: 'Collapsed on both calls, formatted split price, fixed toolbar, touch scroll paused, jump resumed, stored price formatted after reload' })
    } catch (error) {
      console.error(agent, width, await page.evaluate(() => ({ status: document.querySelector('#voice-status')?.textContent,
        peer: window.voicePeer?.connectionState, channel: window.voiceCaptions?.readyState })))
      if (process.argv[2]) await page.screenshot({ path: resolve(process.argv[2], 'failure.png') }).catch(() => {})
      throw error
    } finally { await page.close() }
  }
  console.log(JSON.stringify({ checks }))
} finally { await browser.close() }
