import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN ?? `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce',
  permissions: ['microphone'] })
await context.addInitScript(() => {
  window.RTCPeerConnection = class extends RTCPeerConnection {
    createDataChannel(...args) {
      return window.captionClientChannel = super.createDataChannel(...args)
    }
  }
})
const page = await context.newPage()
const errors = []
let offers = 0
page.on('pageerror', error => errors.push(error.message))

// Use Chromium's real WebRTC data channel without opening a provider session.
await page.route('**/api/voice/sessions', async route => {
  offers++
  const offer = route.request().postDataJSON()
  const sdp = await page.evaluate(async offer => {
    const peer = window.captionPeer = new RTCPeerConnection()
    peer.ondatachannel = ({ channel }) => {
      window.captionChannel = channel
      channel.onmessage = ({ data }) => {
        if (JSON.parse(data).type === 'session.close') channel.send(JSON.stringify({ type: 'session.closed' }))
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
    session: { id: 'desktop-caption-fixture' }, transport: { type: 'webrtc', sdp } } })
})

const chat = page.getByRole('region', { name: 'Desk Assistant', exact: true })
const voice = chat.locator('.voice-panel')
const bubbles = voice.locator('#voice-transcript .chat-bubble')
const scroll = () => voice.evaluate(panel => ({ top: panel.scrollTop, bottom: panel.scrollHeight - panel.clientHeight }))

async function send(speaker, id, delta, expected) {
  await page.evaluate(({ speaker, id, delta }) => {
    window.captionChannel.send(JSON.stringify({ type: `session.${speaker}_transcript.delta`, item_id: id, delta }))
  }, { speaker, id, delta })
  if (expected !== undefined) await page.waitForFunction(text =>
    [...document.querySelectorAll('#voice-transcript .chat-bubble')].some(bubble => bubble.textContent === text), expected)
}

async function wheel(delta) {
  await voice.scrollIntoViewIfNeeded()
  const box = await voice.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, delta)
}

async function atBottom() {
  const { top, bottom } = await scroll()
  assert(bottom > 0, 'The voice viewport must be scrollable')
  assert(bottom - top <= 1, `Expected the latest caption at the bottom. Scroll position ${top} of ${bottom}.`)
}

async function returnToBottom() {
  await wheel(10000)
  await page.waitForFunction(() => {
    const panel = document.querySelector('.voice-panel')
    return panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 1
  })
}

async function startCall() {
  await chat.getByRole('button', { name: 'Start voice', exact: true }).click()
  await page.waitForFunction(() => window.captionClientChannel?.readyState === 'open' && window.captionChannel?.readyState === 'open')
  await page.evaluate(() => window.captionChannel.send(JSON.stringify({ type: 'session.started' })))
  await voice.getByText(/^(Voice connected|Connected)$/).waitFor()
}

async function openPhoneChat() {
  await page.goto(origin)
  await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true }).click()
}

try {
  await page.goto(origin)
  await page.getByRole('tab', { name: 'AI', exact: true }).click()
  await startCall()

  await send('input', 'question', ' \n\t ')
  await send('input', 'question', '  Alright,', 'Alright,')
  const question = 'Alright, what can you help me with?'
  await send('input', 'question', ' what can you help me with?', question)
  const reply = 'I can help with things like reading the chart.'
  await send('output', 'reply', ' \n  ' + reply, reply)
  assert.deepEqual(await bubbles.allTextContents(), [question, reply])

  const paragraph = ' I can explain how to read price, volume and moving averages on the chart.'.repeat(25)
  await send('output', 'reply', paragraph, reply + paragraph)
  await atBottom()
  const next = 'What does volume show?'
  await send('input', 'follow-up', ' ' + next, next)
  await atBottom()

  const start = await scroll()
  await wheel(-250)
  await page.waitForFunction(top => document.querySelector('.voice-panel').scrollTop < top - 20, start.top)
  const reading = await scroll()
  const growing = 'The volume bars show trading activity.'
  await send('output', 'volume', ' ' + growing, growing)
  await send('output', 'volume', paragraph, growing + paragraph)
  assert.equal((await scroll()).top, reading.top, 'Keep the reader at the same scroll position while more speech arrives')
  assert(await chat.getByRole('button', { name: 'End voice', exact: true }).isEnabled())

  await returnToBottom()
  await send('input', 'latest', '   Let’s look at the latest candle.', 'Let’s look at the latest candle.')
  await atBottom()

  await chat.getByRole('button', { name: 'Collapse chat', exact: true }).click()
  assert.equal(await chat.getAttribute('data-expanded'), null)
  await returnToBottom()
  const collapsedReply = 'Here is how I would read it.' + paragraph
  await send('output', 'candle', ' ' + collapsedReply, collapsedReply)
  await atBottom()
  await chat.locator('.desk-agent-gem').click()

  await chat.getByRole('button', { name: 'End voice', exact: true }).click()
  const saved = chat.locator('.desk-saved-voice')
  await saved.getByText(question, { exact: true }).waitFor()
  assert.equal(await saved.locator('.chat-bubble').first().textContent(), question)

  await page.setViewportSize({ width: 390, height: 844 })
  await openPhoneChat()
  await startCall()
  const transcriptToggle = voice.getByRole('button', { name: /Transcript/, expanded: false })
  if (await transcriptToggle.count()) await transcriptToggle.click()
  await send('input', 'silent', ' \t')
  await send('input', 'q', ' \n')
  await send('input', 'q', '  Which')
  await send('output', 'a', '\u00a0 Volume')
  await send('input', 'q', ' chart?')
  await send('output', 'a', ' ')
  await send('output', 'a', 'bars.\nNext line.')
  await bubbles.filter({ hasText: 'Next line.' }).waitFor()
  const phoneText = ['Which chart?', 'Volume bars.\nNext line.']
  assert.deepEqual(await bubbles.allTextContents(), phoneText, 'Phone transcript, including interleaved fragments')
  await chat.getByRole('button', { name: 'End voice', exact: true }).click()
  await saved.last().getByText('Which chart?', { exact: true }).waitFor()
  assert.deepEqual(await saved.last().locator('.chat-bubble').allTextContents(), phoneText)

  // Check the new saved row, then give it the spacing of an older phone recording in this disposable profile.
  const stored = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('arbitrade-desk-chats')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('turns', 'readwrite')
      const store = tx.objectStore('turns')
      const latest = store.index('time').openCursor(null, 'prev')
      let texts
      latest.onsuccess = () => {
        const row = latest.result.value
        texts = row.message.captions.map(caption => caption.text)
        row.message.captions.unshift({ speaker: 'You', text: '\t ' })
        row.message.captions.forEach(caption => { caption.text = ' ' + caption.text })
        latest.result.update(row)
      }
      tx.oncomplete = () => { db.close(); resolve(texts) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }))
  assert.deepEqual(stored, phoneText, 'IndexedDB saves clean text')
  await openPhoneChat()
  if (await chat.getAttribute('data-expanded') === null) await chat.locator('.desk-agent-gem').click()
  await saved.last().locator('summary').click()
  assert.deepEqual(await saved.last().locator('.chat-bubble').allTextContents(), phoneText, 'Reopened older recording')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ checks: ['Leading whitespace removed for both speakers and word spacing preserved',
    'Scrolling follows new turns and in-place growth, pauses on wheel-up, and resumes at the bottom',
    'Voice captions also follow at the bottom when Desk Assistant is collapsed',
    'Phone turns retain internal spacing, skip initial whitespace and save clean text in IndexedDB',
    'Reopening an older voice conversation removes leading whitespace and skips empty captions'] }))
} catch (error) {
  console.error('Voice status', await page.evaluate(() => ({ status: document.querySelector('#voice-status')?.textContent,
    peer: window.captionPeer?.connectionState, ice: window.captionPeer?.iceGatheringState,
    channel: window.captionChannel?.readyState })), { offers, errors })
  if (process.argv[2]) await page.screenshot({ path: resolve(process.argv[2], 'failure.png') }).catch(() => {})
  throw error
} finally {
  await browser.close()
}
