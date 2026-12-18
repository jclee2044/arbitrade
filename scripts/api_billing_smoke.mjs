import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const fixture = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT
const hosted = process.env.ARBITRADE_SMOKE_ORIGIN
const base = hosted || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const billing = 'https://platform.openai.com/settings/organization/billing/overview'
const code = 'openai_api_limit_reached'
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium', chromiumSandbox: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
const button = (root, name) => root.getByRole('button', { name, exact: true })
const link = root => root.getByRole('link', { name: 'Replenish API credits', exact: true })

async function notice(root, openLink = false) {
  const alert = root.getByRole('alert').filter({ hasText: 'OpenAI API limit reached.' }).first()
  await link(alert).waitFor()
  assert.equal(await link(alert).getAttribute('href'), billing)
  assert.equal(await link(alert).getAttribute('target'), '_blank')
  if (openLink) {
    const popupPromise = root.page().waitForEvent('popup')
    await link(alert).click()
    const popup = await popupPromise
    await popup.waitForURL(billing)
    await popup.close()
  }
}

async function submit(page, chat, field, text, url) {
  await chat.getByRole('textbox', { name: field }).fill(text)
  const posted = page.waitForResponse(r => r.url().endsWith(url) && r.request().method() === 'POST')
  await button(chat, 'Send').click()
  return posted
}

try {
  for (const width of [1440, 390]) {
    const mobile = width < 700
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile,
      permissions: ['microphone'], reducedMotion: 'reduce' })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.context().route(billing, route => route.fulfill({ body: 'Controlled destination' }))
    await page.addInitScript(() => {
      window.testMicrophone = []
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async options => {
        const stream = await original(options)
        window.testMicrophone.push(...stream.getAudioTracks())
        return stream
      }
    })
    try {
      const mode = async value => assert((await page.request.put(fixture + '/api/fixture/billing/' + value)).ok())
      const audit = async () => (await page.request.get(fixture + '/api/fixture/billing')).json()
      await mode('exhausted')
      const before = await audit()
      if (hosted) {
        await page.route(/\/api\/(?:desk-agent|market-analysis(?:\/.*)?|watchlist\/news(?:\/.*)?|voice\/sessions)$/, async route => {
          const path = new URL(route.request().url()).pathname
          await route.fulfill({ response: await route.fetch({ url: fixture + path }) })
        })
      }
      await seedOpeningChart(page)
      await page.goto(base)
      const ai = mobile ? button(page.getByRole('navigation', { name: 'Mobile workspace' }), 'AI')
        : page.getByRole('tab', { name: 'AI', exact: true })
      await ai.click()
      const card = page.locator('.market-analysis-card')
      await notice(card, true)

      const desk = page.getByRole('region', { name: 'Desk Assistant', exact: true })
      const deskField = 'Message for Desk Assistant'
      const deskFailure = await submit(page, desk, deskField, 'Test.', '/api/desk-agent')
      assert.equal(deskFailure.status(), 429)
      assert.equal((await deskFailure.json()).error_code, code)
      await notice(desk)
      assert.equal(await desk.locator('.desk-chat-answer').count(), 0)
      assert.deepEqual(await audit(), before)
      const direct = await page.request.post(fixture + '/api/desk-agent', {
        data: { agent: 'stock_research', data_mode: 'live', ticker: 'AAPL', question: 'Explain the recent filings.' },
      })
      assert.equal(direct.status(), 429)
      assert.equal((await direct.json()).error_code, code)

      await mode('busy')
      const transient = await submit(page, desk, deskField, 'Explain the chart volume.', '/api/desk-agent')
      assert.equal((await transient.json()).error_code, 'routing_unavailable')
      await desk.getByText('The assistant couldn’t route this message.').waitFor()
      assert.equal(await link(desk.getByRole('alert').filter({ hasText: 'couldn’t route' })).count(), 0)

      const collapse = desk.locator('.desk-chat-collapse[aria-expanded="true"]')
      if (await collapse.isVisible()) await collapse.click()
      else if (mobile) await ai.click()
      await button(card, 'Market analysis').click()
      const report = page.locator('#market-analysis-panel')
      await notice(report.locator('.analysis-overview'))
      const reportChat = report.locator('.analysis-chat')
      const reportField = 'Question about this report'
      await mode('exhausted')
      const ticker = report.locator('[data-analysis-ticker="AAPL"]')
      const tickerResponse = page.waitForResponse('**/api/market-analysis/ticker-summary')
      await ticker.locator('summary').click()
      assert.deepEqual(await (await tickerResponse).json(), { detail: code })
      await notice(ticker)
      const question = 'What does this report show?'
      const reportFailure = await submit(page, reportChat, reportField, question, '/api/market-analysis/chat')
      assert.equal(reportFailure.status(), 429)
      assert.deepEqual(await reportFailure.json(), { detail: code })
      await notice(reportChat)
      assert.equal(await reportChat.getByRole('textbox', { name: reportField }).inputValue(), question)
      assert.deepEqual(await audit(), before)

      await mode('recovered')
      const reportRecovery = await submit(page, reportChat, reportField, question, '/api/market-analysis/chat')
      assert.equal(reportRecovery.status(), 200)
      const recoveryPayload = await reportRecovery.text()
      for (const field of ['input_tokens', 'provider_request_id', 'trace_id', 'req_fixture']) {
        assert(!recoveryPayload.includes(field))
      }
      assert.equal((await page.request.get(fixture + '/api/openai/usage')).status(), 404)
      const answer = 'The controlled provider answered.'
      await reportChat.getByText(answer, { exact: true }).waitFor()
      assert.equal(await link(reportChat).count(), 0)
      assert.deepEqual((await audit()).chats.slice(before.chats.length), [[question, answer]])

      await mode('exhausted')
      const voice = page.waitForResponse('**/api/voice/sessions')
      await button(reportChat, 'Start voice').click()
      const voiceFailure = await voice
      assert.equal(voiceFailure.status(), 429)
      assert.deepEqual(await voiceFailure.json(), { detail: code })
      await notice(reportChat.locator('#report-voice-status').locator('..'))
      await page.waitForFunction(() => window.testMicrophone.length && window.testMicrophone.every(t => t.readyState === 'ended'))

      await button(report, 'Back to AI').click()
      await mode('exhausted')
      await page.getByRole('region', { name: 'Watchlist news', exact: true })
        .getByRole('button', { name: /Apple agrees to acquire a supplier/ }).click()
      const story = page.getByRole('region', { name: 'Story chat' })
      const storyField = 'Ask about this story'
      const storyQuestion = 'Summarize the filing.'
      const storyReply = page.waitForResponse(/\/api\/watchlist\/news\/[^/]+\/chat$/)
      await story.getByRole('textbox', { name: storyField }).fill(storyQuestion)
      await button(story, 'Send').click()
      const storyFailure = await storyReply
      assert.equal(storyFailure.status(), 429)
      assert.deepEqual(await storyFailure.json(), { detail: code })
      await notice(story)
      assert.equal(await story.getByRole('textbox', { name: storyField }).inputValue(), storyQuestion)
      assert.equal(await page.getByText('Fixture-only provider message', { exact: false }).count(), 0)
      assert.deepEqual(errors, [])
      console.log(`${width}px: AI card and billing link, desk chat and temporary rate limit, report chat and recovery, voice cleanup, story chat, and stored turns passed.`)
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
