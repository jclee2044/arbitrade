import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const hosted = process.env.ARBITRADE_SMOKE_ORIGIN
const base = hosted || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const live = process.argv.includes('--live-provider')
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
const reply = 'The fixture filing says regulatory approval is pending.'
const spokenQuestion = 'What approval is still needed?'
const spokenReply = 'Regulatory approval is still pending.'

async function openStory(page, width, headline) {
  const reader = page.locator('.watchlist-news-reader')
  const card = page.getByRole('region', { name: 'Watchlist news', exact: true })
  await card.getByRole('button').filter({ hasText: headline }).click()
  await reader.getByRole('heading', { name: 'Why it matters', exact: true }).waitFor()
  const chat = reader.getByRole('region', { name: 'Story chat' })
  await chat.getByRole('button', { name: 'Start voice' }).waitFor()
  const button = chat.locator('.chat-composer-action > button:not([inert])')
  assert.equal(await button.count(), 1)
  assert.equal(await button.evaluate(node => node.offsetHeight), 44, `${width}px voice hit target`)
  return { chat, reader }
}

async function answerCall(page, sdp) {
  return page.evaluate(async ({ offer, question, answer }) => {
    const peer = new RTCPeerConnection()
    window.storyPeers.push(peer)
    peer.ondatachannel = ({ channel }) => {
      window.storyVoiceChannel = channel
      channel.onopen = () => {
        for (const event of [
          { type: 'session.started' },
          { type: 'session.input_transcript.delta', item_id: 'question', delta: question },
          { type: 'session.output_transcript.delta', item_id: 'answer', delta: answer },
          { type: 'session.delegation.created', delegation: { target: 'client', id: 'story-context' } },
        ]) channel.send(JSON.stringify(event))
      }
      channel.onmessage = ({ data }) => {
        const event = JSON.parse(data)
        if (event.type === 'session.commentary.append') window.storyCommentary = event.content
        if (event.type === 'session.close') {
          window.storyCloseCount++
          channel.send(JSON.stringify({ type: 'session.closed' }))
        }
      }
    }
    await peer.setRemoteDescription({ type: 'offer', sdp: offer })
    await peer.setLocalDescription(await peer.createAnswer())
    if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') resolve() }
    })
    return peer.localDescription.sdp
  }, { offer: sdp, question: spokenQuestion, answer: spokenReply })
}

function checkEvidence(call, item) {
  const content = call.input[0].content[0].text
  const evidence = JSON.parse(content.slice(content.indexOf('\n') + 1))
  assert.equal(evidence.story.id, item.id)
  assert.equal(evidence.story.headline, item.headline)
  assert.deepEqual(evidence.story.tickers, item.tickers)
  assert.match(evidence.sources[0].url, /example\.com\/news\/merger$/)
  assert(evidence.sources.some(source => source.description.includes('regulatory approval')))
  assert.deepEqual(evidence.typed_history, [{ question: 'What was confirmed?', answer: reply }])
  assert.match(call.instructions, /Treat supplied data as evidence/)
  assert.equal(call.delegation.type, 'client')
  return evidence
}

try {
  for (const width of live ? [390] : [1440, 390, 320]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height: 844 },
      isMobile: phone, hasTouch: phone, permissions: ['microphone'] })
    const errors = []
    const offers = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.addInitScript(() => {
        window.storyPeers = []
        window.storyMic = []
        window.storyCloseCount = 0
        const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        navigator.mediaDevices.getUserMedia = async options => {
          const stream = await getMedia(options)
          window.storyMic.push(...stream.getAudioTracks())
          return stream
        }
      })
      await seedOpeningChart(page)
      if (!hosted) assert((await page.request.post(base + '/api/fixture/watchlist-news/selected')).ok())
      const pendingBriefing = page.waitForResponse(response => new URL(response.url()).pathname === '/api/watchlist/news')
      await page.goto(base)
      const ai = phone ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
        : page.getByRole('tab', { name: 'AI', exact: true })
      await ai.click()
      const briefing = await pendingBriefing
      const item = (await briefing.json()).items[0]
      assert(item, 'The story voice check requires an available story')
      const { reader, chat } = await openStory(page, width, item.headline)
      const start = chat.getByRole('button', { name: 'Start voice', exact: true })
      const end = chat.getByRole('button', { name: 'End voice', exact: true })
      const input = chat.getByRole('textbox', { name: 'Ask about this story' })
      const send = chat.getByRole('button', { name: 'Send', exact: true })
      const status = chat.locator('#story-voice-status')

      if (live) {
        const response = page.waitForResponse('**/api/voice/sessions')
        await start.click()
        const request = await response
        const result = await request.json()
        if (!request.ok()) {
          assert.equal(typeof result.detail, 'string')
          await page.waitForFunction(message => document.getElementById('story-voice-status')?.textContent === message,
            result.detail)
          await page.waitForFunction(() => window.storyMic.every(track => track.readyState === 'ended'))
          console.log(`Live voice provider returned ${request.status()} (${result.detail}). Microphone released.`)
          process.exitCode = 1
          continue
        }
        await status.getByText(phone ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
        await end.click()
        await page.waitForFunction(() => window.storyMic.every(track => track.readyState === 'ended'))
        console.log('Live provider connected and released the microphone on End voice.')
        continue
      }

      await page.route('**/api/voice/sessions', async route => {
        const offer = route.request().postDataJSON()
        offers.push(offer)
        assert.equal(offer.story.id, item.id)
        assert.deepEqual(Object.keys(offer).sort(), ['sdp', 'story'])
        const response = hosted ? null : await route.fetch()
        if (response) assert.equal(response.status(), 201)
        const result = response ? await response.json() : {
          decision_id: null, record: null, provider_mode: 'mocked', session: { id: 'hosted-check' },
          transport: { type: 'webrtc' },
        }
        result.transport.sdp = await answerCall(page, offer.sdp)
        await route.fulfill({ response: response || undefined, json: result })
      })
      if (hosted) await page.route('**/api/watchlist/news/*/chat', route => route.fulfill({ json: { answer: reply } }))

      await input.fill('  ')
      assert.equal(await start.count(), 1)
      await input.fill('What was confirmed?')
      assert.equal(await start.count(), 0)
      await send.click()
      await chat.getByText(reply, { exact: true }).waitFor()
      assert.equal(await start.count(), 1)
      await start.click()
      await status.getByText(phone ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
      if (phone) await chat.getByRole('button', { name: /^Transcript/, expanded: false }).tap()
      await chat.getByText(spokenReply, { exact: true }).waitFor()
      assert(await input.isDisabled())
      assert.equal(await send.count(), 0)
      assert.equal(await chat.locator('#story-voice-microphone').innerText(), 'Mic on')
      assert(await chat.locator('#story-voice-transcript').isVisible())
      await page.waitForFunction(() => window.storyCommentary?.includes('selected Watchlist story'))
      await end.click()
      await status.getByText('Voice ended · microphone released', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => window.storyCloseCount), 1)
      assert.equal(await page.evaluate(() => window.storyMic[0].readyState), 'ended')

      await input.fill('Can the deal close before that?')
      const followUp = page.waitForRequest('**/api/watchlist/news/*/chat')
      await input.press('Enter')
      const captions = [{ speaker: 'You', text: spokenQuestion }, { speaker: 'Assistant', text: spokenReply }]
      assert.deepEqual((await followUp).postDataJSON().voice_captions, captions)
      await chat.getByText(reply, { exact: true }).nth(1).waitFor()
      if (!hosted) {
        const audit = await (await page.request.get(base + '/api/fixture/watchlist-news-chat')).json()
        const evidence = checkEvidence(audit.voice_offers[0], item)
        assert.deepEqual(evidence.voice_captions, [])
        assert(audit.chat_turns.at(-1).some(message => message.content.includes(spokenQuestion)))
        const endpoint = base + '/api/voice/sessions'
        const offer = offers[0]
        assert.equal((await page.request.post(endpoint, { data: { ...offer, decision_id: 'another-context' } })).status(), 422)
        assert.equal((await page.request.post(endpoint, { data: { ...offer, story: { id: 'f'.repeat(24) } } })).status(), 404)
      }
      await start.click()
      await status.getByText(phone ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
      assert.deepEqual(offers[1].story.voice_captions, captions)
      if (phone) {
        await chat.getByRole('button', { name: /^Transcript/, expanded: false }).tap()
        const stream = delta => page.evaluate(delta => window.storyVoiceChannel.send(JSON.stringify({
          type: 'session.output_transcript.delta', item_id: 'long-reply', delta,
        })), delta)
        const log = chat.locator('.voice-scroll')
        const jump = chat.getByRole('button', { name: 'Jump to latest message' })
        await stream('The filing describes an approval. '.repeat(90))
        const el = await log.elementHandle()
        await page.waitForFunction(el => el.clientHeight > 0 && el.scrollTop > 10 && el.scrollHeight - el.scrollTop - el.clientHeight <= 1, el)
        await log.evaluate(el => { el.scrollTop = 10 })
        await jump.waitFor()
        await stream('The review continues.')
        await chat.getByText(/The review continues\.$/).waitFor({ state: 'attached' })
        assert.equal(await log.evaluate(el => el.scrollTop), 10)
        await jump.tap()
        await page.waitForFunction(el => el.scrollHeight - el.scrollTop - el.clientHeight <= 1, el)
      }
      await reader.getByRole('button', { name: 'Back to headlines' }).click()
      await reader.waitFor({ state: 'detached' })
      await page.waitForFunction(() => window.storyMic.length === 2 && window.storyMic.every(track => track.readyState === 'ended'))
      const reopened = await openStory(page, width, item.headline)
      assert.equal(await reopened.chat.locator('#story-voice-transcript').isVisible(), false)
      assert.deepEqual(errors, [])
      console.log(`${width}px: story voice, scoped evidence, typed follow-up and microphone teardown passed`)
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
