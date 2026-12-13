import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const fixture = fileURLToPath(new URL('../backend/.packages/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/test_wavs/en.wav', import.meta.url))
const reference = 'Ask not what your country can do for you, ask what you can do for your country.'
const mediumBlue = ['rgb(62, 130, 184)', 'rgb(255, 255, 255)']
const actionColors = action => action.locator('svg').evaluate(icon => {
  const style = getComputedStyle(icon)
  return [style.backgroundColor, style.color]
})
const hosted = process.env.ARBITRADE_SMOKE_ORIGIN
const base = hosted || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${fixture}%noloop`],
})

async function openAI(page, phone) {
  await seedOpeningChart(page)
  await page.goto(base)
  const ai = phone ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
    : page.getByRole('tab', { name: 'AI', exact: true })
  await ai.click()
  return page.getByRole('region', { name: 'Desk Assistant', exact: true })
}

function watchAudio(streamPage) {
  return streamPage.addInitScript(() => {
    window.dictationStreams = []
    const getAudio = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async options => {
      const stream = await getAudio(options)
      window.dictationStreams.push(stream)
      return stream
    }
  })
}

try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 844 } })
  const desktopChat = await openAI(desktop, false)
  await desktopChat.getByRole('button', { name: 'Start voice', exact: true }).waitFor()
  assert.equal(await desktopChat.getByRole('button', { name: 'Start dictation' }).count(), 0)
  const endpoint = new URL('/api/dictation', base).href
  const raw = await readFile(fixture)
  const direct = await desktop.request.post(endpoint, { data: raw, headers: { 'Content-Type': 'audio/wav' } })
  assert.equal(direct.status(), 200)
  assert.equal((await direct.json()).text, reference)
  assert.equal(direct.headers()['cache-control'], 'no-store')
  const aac = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', 'pipe:0', '-c:a', 'aac',
    '-movflags', '+frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { input: raw })
  const mp4 = await desktop.request.post(endpoint, { data: aac, headers: { 'Content-Type': 'audio/mp4;codecs=mp4a.40.2' } })
  assert.equal(mp4.status(), 200)
  assert.equal((await mp4.json()).text, reference)
  if (!hosted) {
    assert.equal((await desktop.request.post(endpoint, { data: raw, headers: { 'Content-Type': 'application/pdf' } })).status(), 415)
    assert.equal((await desktop.request.post(endpoint, { data: Buffer.from('bad wav'), headers: { 'Content-Type': 'audio/wav' } })).status(), 422)
    assert.equal((await desktop.request.post(endpoint, { data: Buffer.alloc(2 * 1024 * 1024 + 1), headers: { 'Content-Type': 'audio/wav' } })).status(), 413)
  }
  await desktop.close()

  const results = []
  for (const [width, mode] of [[390, 'send'], [320, 'insert'], [390, 'review'], [320, 'retry'], [390, 'limit']]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true,
      permissions: ['microphone'], reducedMotion: width === 320 ? 'reduce' : 'no-preference' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await watchAudio(page)
      const chat = await openAI(page, true)
      const composer = chat.locator('.chat-composer')
      const input = composer.getByRole('textbox')
      const mic = composer.getByRole('button', { name: 'Start dictation', exact: true })
      const stop = composer.getByRole('button', { name: 'Stop dictation', exact: true })
      const voice = composer.getByRole('button', { name: 'Start voice', exact: true })
      const send = composer.getByRole('button', { name: 'Send', exact: true })
      const status = chat.locator('.dictation-status [role="status"]')
      await mic.waitFor()
      const [micBox, voiceBox] = await Promise.all([mic.boundingBox(), voice.boundingBox()])
      assert.deepEqual([micBox.width, micBox.height, voiceBox.width, voiceBox.height], [44, 44, 44, 44])
      assert(Math.abs(voiceBox.x - (micBox.x + micBox.width)) < .5, 'The two tap targets touch at their edges')
      const [micIcon, voiceIcon] = await Promise.all([
        mic.locator('svg').boundingBox(), voice.locator('svg').boundingBox(),
      ])
      const iconGap = voiceIcon.x - (micIcon.x + micIcon.width)
      assert(Math.abs(iconGap - 4) < .5, `Expected a 4 px visual gap, got ${iconGap}`)
      assert.equal(await send.count(), 0)
      assert.deepEqual(await actionColors(mic), mediumBlue)
      assert.deepEqual(await actionColors(voice), mediumBlue)
      const typed = mode === 'insert' || mode === 'retry'
      const original = mode === 'limit' ? 'x'.repeat(1975) : typed ? 'Before after' : ''
      if (original) await input.fill(original)
      if (typed) {
        await input.evaluate((field, offset) => field.setSelectionRange(offset, offset), mode === 'insert' ? 0 : 7)
      }
      const messages = []
      await page.route('**/api/desk-agent', route => {
        messages.push(route.request().postDataJSON().question)
        return route.fulfill({ json: { status: 'ok', answer: 'The dictated message reached chat.' } })
      })
      if (mode === 'retry') await page.route(endpoint, route => route.fulfill({
        status: 503, json: { detail: 'Dictation is temporarily unavailable.' },
      }), { times: 1 })
      await mic.click()
      await stop.waitFor()
      assert.equal(await status.innerText(), 'Listening…')
      assert.equal((await actionColors(stop))[0], 'rgb(240, 220, 227)')
      assert(await send.isEnabled())
      assert.equal(await voice.count(), 0)
      assert.equal((await send.boundingBox()).x, voiceBox.x)
      assert.deepEqual(await actionColors(send), mediumBlue)
      if (mode === 'insert') {
        await input.focus()
        await input.evaluate(field => field.setSelectionRange(7, 7))
      }
      // The browser consumes the known reference clip at microphone speed.
      await page.waitForTimeout(4150)
      const sentAudio = page.waitForResponse(endpoint)
      const started = performance.now()
      await (mode === 'review' ? stop : send).click()
      const first = await sentAudio
      assert.match(first.request().headers()['content-type'], /^(audio|video)\/(mp4|webm|ogg)/)
      await page.waitForFunction(() => window.dictationStreams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')))
      if (mode === 'retry') {
        assert.equal(first.status(), 503)
        assert.equal(await input.inputValue(), original)
        assert.deepEqual(messages, [])
        const retried = page.waitForResponse(endpoint)
        await chat.getByRole('button', { name: 'Retry dictation' }).click()
        assert.equal((await retried).status(), 200)
        assert.equal(await page.evaluate(() => window.dictationStreams.length), 1)
      } else assert.equal(first.status(), 200)
      if (mode === 'limit') {
        await status.getByText('Draft limit reached. Review before sending.', { exact: true }).waitFor()
        assert.equal(await input.inputValue(), original + ' ' + reference.slice(0, 24))
        assert.deepEqual(messages, [], 'A truncated transcript must stay in the draft')
        assert.deepEqual(errors, [])
        results.push({ width, mode })
        continue
      }
      const expected = typed ? `Before ${reference} after` : reference
      if (mode === 'review' || mode === 'retry') {
        await status.getByText('Dictation added', { exact: true }).waitFor()
        assert.equal(await input.inputValue(), expected)
        assert.deepEqual(messages, [], 'Stop or retry must leave an unsent draft')
        await send.click()
      }
      await chat.getByText('The dictated message reached chat.', { exact: true }).waitFor()
      assert.deepEqual(messages, [expected])
      assert.equal(await input.inputValue(), '')
      results.push({ width, mode, iconGap, milliseconds: Math.round(performance.now() - started) })
      await mic.click()
      await stop.waitFor()
      const chart = page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'Chart', exact: true })
      await chart.click()
      await page.waitForFunction(() => window.dictationStreams.length === 2 &&
        window.dictationStreams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')))
      assert.deepEqual(messages, [expected])
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  }
  console.log(JSON.stringify({ desktopHidden: true, checked: 'Dictation send, cursor insertion, review, retry and microphone release', results }))
} finally {
  await browser.close()
}
