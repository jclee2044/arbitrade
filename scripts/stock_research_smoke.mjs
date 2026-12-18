import { chooseDeskAgent } from './desk-agent-browser.mjs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { seedOpeningChart } from './chart-browser.mjs'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const [output] = process.argv.slice(2)
const base = process.env.ARBITRADE_SMOKE_ORIGIN || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT || 15264}`

try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const mobile = viewport.width < 700
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async options => (window.researchMic = await get(options))
    })
    let researchSession
    await page.route('**/api/voice/sessions', async route => {
      const request = route.request().postDataJSON()
      assert.deepEqual(request.research, { ticker: 'AAPL' })
      assert.equal(request.chart, undefined)
      const response = await route.fetch()
      assert.equal(response.status(), 201)
      const result = await response.json()
      researchSession = result.research_session
      result.transport.sdp = await page.evaluate(async offer => {
        const peer = new RTCPeerConnection()
        window.researchFixturePeer = peer
        window.researchFixtureEvents = []
        peer.ondatachannel = ({ channel }) => {
          window.researchFixtureChannel = channel
          channel.onopen = () => channel.send(JSON.stringify({ type: 'session.started' }))
          channel.onmessage = ({ data }) => {
            const message = JSON.parse(data)
            window.researchFixtureEvents.push(message)
            if (message.type === 'session.close') channel.send(JSON.stringify({ type: 'session.closed' }))
          }
        }
        await peer.setRemoteDescription({ type: 'offer', sdp: offer })
        await peer.setLocalDescription(await peer.createAnswer())
        if (peer.iceGatheringState !== 'complete') await new Promise(done => {
          peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') done() }
        })
        return peer.localDescription.sdp
      }, request.sdp)
      await route.fulfill({ response, json: result })
    })
    if (!process.env.ARBITRADE_SMOKE_ORIGIN) await seedOpeningChart(page)
    await page.goto(base)
    if (mobile) await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true }).tap()
    else await page.locator('#tab-ai').click()
    const panel = page.getByRole('region', { name: 'Desk Assistant' })
    const selector = panel.getByRole('combobox', { name: 'Choose agent' })
    const gem = panel.locator('.desk-agent-gem')
    const input = panel.getByRole('textbox')
    assert.equal(await selector.inputValue(), 'orchestrator')
    assert.equal(await selector.locator('option[value="stock_research"]').innerText(), 'Company Reporter')
    const icon = await gem.innerHTML()
    await gem.click()
    assert.equal(await gem.getAttribute('aria-expanded'), 'true')
    assert.equal(await gem.innerHTML(), icon)
    await input.fill('Orchestrator draft')
    await chooseDeskAgent(panel, 'stock_research')
    assert.equal(await input.inputValue(), '')

    async function ask(question, tool) {
      const pending = page.waitForResponse(r => r.url().endsWith('/api/desk-agent') && r.request().postDataJSON()?.question === question)
      await input.fill(question)
      await input.press('Enter')
      const response = await pending
      const request = response.request().postDataJSON()
      const result = await response.json()
      assert.equal(response.status(), 200)
      assert.equal(request.agent, 'orchestrator')
      assert.equal(request.preferred_agent, 'stock_research')
      assert.equal(request.ticker, 'AAPL')
      assert.equal(result.contributors[0].specialist, 'Company Reporter')
      assert.equal(result.tool_results[0].name, tool)
      return request.conversation_id
    }

    let release = () => {}
    let arrive = () => {}
    const held = new Promise(resolve => { release = resolve })
    const intercepted = new Promise(resolve => { arrive = resolve })
    await page.route('**/api/desk-agent', async route => {
      const response = await route.fetch()
      arrive()
      await held
      await route.fulfill({ response })
    }, { times: 1 })
    const first = ask('Any recent news?', 'get_company_news')
    try {
      await intercepted
      await chooseDeskAgent(panel, 'orchestrator')
      assert.equal(await input.inputValue(), 'Orchestrator draft')
      assert.equal(await panel.getByText('Any recent news?', { exact: true }).count(), 0)
    } finally {
      release()
    }
    const conversation = await first
    await chooseDeskAgent(panel, 'stock_research')
    async function checkSources(container, title, metadata) {
      const details = container.locator('details.desk-research-evidence')
      const summary = details.locator('summary')
      const link = details.locator('a').filter({ hasText: title })
      await summary.waitFor()
      assert.equal(await summary.innerText(), 'Sources')
      assert.equal(await details.getAttribute('open'), null)
      await link.waitFor({ state: 'hidden' })
      await summary.click()
      await link.waitFor()
      await details.getByText(metadata).waitFor()
      await summary.click()
      await link.waitFor({ state: 'hidden' })
      return link.getAttribute('href')
    }
    const turn = question => panel.locator('.desk-chat-turn').filter({ hasText: question })
    assert.equal(await checkSources(turn('Any recent news?'), 'Fixture company news', /AAPL · Company news/), 'https://example.com/aapl')
    await panel.locator('.desk-chat-answer strong').getByText('Controlled answer.', { exact: true }).waitFor()
    assert.equal(await turn('Any recent news?').locator('.desk-chat-answer').getAttribute('aria-description'), 'Company Reporter')
    assert.equal(await panel.locator('.desk-chat-answer a').count(), 0)
    assert.equal(await ask('What did MSFT report?', 'get_reported_earnings'), conversation)
    await checkSources(turn('What did MSFT report?'), 'Fixture quarterly filing', /MSFT · Earnings and filings/)
    assert.equal(await ask('What changed in Nano Banana?', 'get_company_news'), conversation)
    assert.match(await checkSources(turn('What changed in Nano Banana?'), 'Introducing Nano Banana 3', /GOOG · Company news/), /^https:\/\/blog\.google\//)
    assert.equal(await gem.innerHTML(), icon)
    await gem.click()
    assert.equal(await gem.getAttribute('aria-expanded'), 'false')
    await gem.click()
    assert.equal(await gem.innerHTML(), icon)
    await page.screenshot({ path: resolve(output, `stock-research-${viewport.width}.png`) })
    if (mobile) await panel.getByRole('button', { name: 'New chat' }).click()

    await panel.getByRole('button', { name: 'Start voice' }).click()
    const voice = panel.locator('.voice-panel')
    await voice.getByText(mobile ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
    if (mobile) await voice.getByRole('button', { name: /^Transcript/ }).click()
    assert.equal(await voice.getByText('AAPL · Company Reporter', { exact: true }).count(), 1)
    assert.equal(await panel.locator('.desk-chat-log').isVisible(), !mobile)
    if (!mobile) {
      const ticker = page.getByRole('textbox', { name: 'Ticker' })
      await ticker.fill('MSFT')
      await ticker.press('Enter')
      await input.getAttribute('placeholder').then(value => assert.equal(value, 'Ask about MSFT…'))
    }
    for (const [name, ticker, query, expected, title] of [
      ['get_company_news', null, null, 'AAPL', 'Fixture company news'],
      ['get_company_news', null, 'Nano Banana', 'GOOG', 'Introducing Nano Banana 3'],
      ['get_reported_earnings', 'MSFT', undefined, 'MSFT', 'Fixture quarterly filing'],
    ]) {
      const call = query || name
      const response = page.waitForResponse(r => r.url().endsWith('/api/voice/research') && r.request().method() === 'POST')
      await page.evaluate(({ name, ticker, query, call }) => {
        const channel = window.researchFixtureChannel
        const message = { type: 'response.event', event: { type: 'response.output_item.done',
          item: { type: 'function_call', call_id: call, name, arguments: JSON.stringify({ ticker, query }) } } }
        channel.send(JSON.stringify(message))
        channel.send(JSON.stringify(message))
      }, { name, ticker, query, call })
      const lookup = await response
      assert.equal(lookup.status(), 200)
      assert.equal((await lookup.json()).ticker, expected)
      await checkSources(voice, title, `${expected} · ${name === 'get_company_news' ? 'Company news' : 'Earnings and filings'}`)
      await page.waitForFunction(call => window.researchFixtureEvents.some(event => event.item?.call_id === call), call)
      assert.equal(await page.evaluate(call => window.researchFixtureEvents.filter(event => event.item?.call_id === call).length, call), 1)
    }
    const handoff = page.waitForResponse(r => r.url().endsWith('/api/desk-agent'))
    await page.evaluate(() => window.researchFixtureChannel.send(JSON.stringify({ type: 'response.event',
      event: { type: 'response.output_item.done', item: { type: 'function_call', name: 'ask_desk',
        call_id: 'chart-handoff', arguments: JSON.stringify({ question: 'Explain the wait rule.' }) } } })))
    const delegated = await handoff
    assert.equal(delegated.request().postDataJSON().preferred_agent, 'stock_research')
    assert.equal((await delegated.json()).contributors[0].specialist, 'Chart Evaluator')
    await page.waitForFunction(() => window.researchFixtureEvents.some(event => event.item?.call_id === 'chart-handoff'))
    await page.evaluate(() => window.researchFixtureChannel.send(JSON.stringify({ type: 'session.output_transcript.delta',
      delta: 'I found AAPL headlines and the reported MSFT quarter.', item_id: 'mock-answer' })))
    await voice.getByText('I found AAPL headlines and the reported MSFT quarter.', { exact: true }).waitFor()
    await page.screenshot({ path: resolve(output, `stock-research-voice-${viewport.width}.png`) })
    const revoked = page.waitForResponse(r => r.url().endsWith('/api/voice/research') && r.request().method() === 'DELETE')
    if (mobile) await panel.getByRole('button', { name: 'End voice' }).click()
    else await chooseDeskAgent(panel, 'desk')
    assert.equal((await revoked).status(), 204)
    assert(await page.evaluate(() => window.researchMic.getTracks().every(track => track.readyState === 'ended')))
    const after = await page.request.post(base + '/api/voice/research', {
      headers: { 'X-Research-Session': researchSession }, data: { name: 'get_company_news' },
    })
    assert.equal(after.status(), 404)
    if (!mobile) assert(!(await voice.isVisible()))
    await page.evaluate(() => window.researchFixturePeer.close())
    assert.deepEqual(errors, [])
    await page.close()
    console.log(`PASS: ${viewport.width}px separate chats, delayed reply isolation, permanent gem, research voice sources and microphone cleanup`)
  }
} finally {
  await browser.close()
}
