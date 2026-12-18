import { chooseDeskAgent } from './desk-agent-browser.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const hosted = Boolean(process.env.ARBITRADE_SMOKE_ORIGIN)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 700, hasTouch: width < 700,
      reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    if (!hosted) await seedOpeningChart(page)
    await page.goto(origin)
    if (width < 700) await page.locator('.mobile-nav button[value="ai"]').click()
    else await page.locator('#tab-ai').click()
    const panel = page.getByRole('region', { name: 'Desk Assistant' })
    const select = panel.getByRole('combobox', { name: 'Choose agent' })
    assert.equal(await select.inputValue(), 'orchestrator')
    assert.deepEqual(await select.locator('option').allTextContents(), ['Orchestrator', 'Chart Evaluator', 'Company Reporter', 'Trade Strategist'])
    async function ask(question, owners) {
      const response = page.waitForResponse(r => r.url().endsWith('/api/desk-agent') && r.request().postDataJSON().question === question,
        { timeout: 150000 })
      await panel.getByRole('textbox').fill(question)
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      const http = await response
      assert.equal(http.status(), 200)
      const data = await http.json()
      assert.deepEqual(data.contributors.map(part => part.specialist).sort(), owners.slice().sort())
      const turn = panel.locator('.desk-chat-turn').last()
      await turn.locator('.desk-chat-answer').waitFor()
      assert.equal(await turn.locator('.desk-chat-attribution').count(), 0)
      assert.equal(await panel.locator('.desk-chat-heading select').count(), 0)
      assert.equal(await panel.getByRole('combobox', { name: 'Choose agent' }).count(), 0)
      const details = turn.locator('.desk-activity')
      const summary = details.locator(':scope > summary')
      const seconds = Math.round(data.activity.elapsed_ms / 1000)
      assert.equal(await summary.innerText(), 'Worked for ' + (data.activity.elapsed_ms < 1000
        ? 'under a second' : seconds + (seconds === 1 ? ' second' : ' seconds')))
      assert.equal(await details.evaluate(el => el.open), false)
      await summary.press('Enter')
      const branches = details.locator('.desk-activity-branch')
      assert.equal(await branches.count(), owners.length)
      for (const [i, branch] of data.activity.specialists.entries()) {
        assert.ok(owners.includes(branch.specialist))
        assert.equal(await branches.nth(i).locator('strong').innerText(), [branch.specialist, branch.ticker].filter(Boolean).join(' · '))
        assert.deepEqual(await branches.nth(i).locator('code').allTextContents(), branch.tools.map(tool => tool.name))
      }
      assert.ok(await details.locator('.desk-activity-steps').isVisible())
      await summary.press('Space')
      assert.equal(await details.evaluate(el => el.open), false)
      return { turn, data, id: http.request().postDataJSON().conversation_id }
    }
    async function checkSector() {
      const result = await ask('How is LAES performance against its sector performance?', ['Chart Evaluator'])
      const { name, result: facts } = result.data.tool_results[0]
      assert.equal(name, 'compare_sector_performance')
      assert.deepEqual([facts.ticker, facts.sector, facts.industry, facts.benchmark, facts.status],
        ['LAES', 'Technology', 'Semiconductors', 'XLK', 'ok'])
      assert.deepEqual(facts.windows.map(window => window.sessions), [1, 20])
      assert.ok(facts.windows.every(window => window.through === facts.through))
      assert.equal(facts.relative_strength.weeks, 13)
      assert.ok(Number.isFinite(facts.relative_strength.change_pct))
      const answer = await result.turn.locator('.desk-chat-answer').innerText()
      assert.match(answer, /LAES.*XLK/)
      assert.match(answer, /13-week relative strength/)
      for (const value of [...facts.windows.flatMap(row => [row.stock_change_pct, row.benchmark_change_pct]),
        facts.relative_strength.change_pct]) assert.ok(answer.includes(value.toFixed(2) + '%'), answer)
      if (!hosted) {
        assert.equal(facts.through, '2026-11-09')
        assert.equal(facts.relative_strength.through, '2026-11-06')
        assert.ok(facts.relative_strength.change_pct > 0)
      }
      const api = await page.request.get(origin + '/api/decisions/sector-performance?ticker=LAES')
      assert.equal(api.status(), 200)
      assert.deepEqual(await api.json(), facts)
      return result.id
    }
    if (hosted) {
      const result = await ask('/check-earnings MSFT', ['Company Reporter'])
      assert.equal(result.data.tool_results[0].result.ticker, 'MSFT')
      assert.deepEqual(result.data.activity.specialists[0].tools.map(tool => tool.name), ['get_reported_earnings'])
      assert.ok(result.data.tool_results[0].result.sources.length)
      await checkSector()
      await page.close()
      console.log(width + 'px: verified the sourced earnings command and the live LAES/XLK comparison')
      continue
    }
    const mixed = await ask('Earnings and strategy for MSFT', ['Company Reporter', 'Trade Strategist'])
    assert.deepEqual(mixed.data.activity.specialists.map(branch => branch.tools.map(tool => tool.name)),
      [['get_reported_earnings'], ['search_trading_library']])
    await mixed.turn.locator('.desk-activity > summary').click()
    await mixed.turn.getByText('Consulted specialists in parallel').waitFor()
    await mixed.turn.getByText('Combined the specialist findings', { exact: false }).waitFor()
    if (process.argv[2]) await panel.screenshot({ path: join(process.argv[2], 'activity-' + width + '.png') })
    await mixed.turn.getByText('Sources', { exact: true }).click()
    await mixed.turn.getByRole('link', { name: 'Fixture quarterly filing' }).waitFor()
    const next = await ask('What did it report?', ['Company Reporter'])
    assert.equal(next.id, mixed.id)
    assert.equal(next.data.tool_results[0].result.ticker, 'MSFT')
    const clarify = await ask('Any update?', [])
    assert.match(await clarify.turn.innerText(), /On the earnings or the strategy/)
    assert.equal(clarify.data.activity.routing, 'clarification')
    assert.equal(clarify.data.activity.synthesis, undefined)
    await chooseDeskAgent(panel, 'desk')
    const handoff = await ask('What did MSFT report?', ['Company Reporter'])
    assert.notEqual(handoff.id, mixed.id)
    await chooseDeskAgent(panel, 'orchestrator')
    assert.equal(await panel.locator('.desk-chat-turn').count(), 3)

    // A local WebRTC peer delivers one spoken tool call twice and receives one answer.
    await page.route('**/api/voice/sessions', async route => {
      const offer = route.request().postDataJSON()
      assert.equal(offer.orchestrator.ticker, 'AAPL')
      const response = await route.fetch()
      assert.equal(response.status(), 201)
      const result = await response.json()
      result.transport.sdp = await page.evaluate(async sdp => {
        const peer = window.deskPeer = new RTCPeerConnection()
        window.deskOutputs = []
        peer.ondatachannel = ({ channel }) => {
          window.deskChannel = channel
          channel.onopen = () => channel.send(JSON.stringify({ type: 'session.started' }))
          channel.onmessage = ({ data }) => {
            const message = JSON.parse(data)
            if (message.item) window.deskOutputs.push(message.item)
            if (message.type === 'session.close' && !window.holdDeskClose) {
              channel.send(JSON.stringify({ type: 'session.closed' }))
            }
          }
        }
        await peer.setRemoteDescription({ type: 'offer', sdp })
        await peer.setLocalDescription(await peer.createAnswer())
        if (peer.iceGatheringState !== 'complete') await new Promise(done => {
          peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') done() }
        })
        return peer.localDescription.sdp
      }, offer.sdp)
      await route.fulfill({ response, json: result })
    })
    await panel.getByRole('button', { name: 'Start voice' }).click()
    try {
      await panel.getByText(width < 700 ? 'Connected' : 'Voice connected', { exact: true }).waitFor()
      if (width < 700) await panel.getByRole('button', { name: /^Transcript/ }).click()
    } catch (error) {
      console.error('Controlled voice startup', await page.evaluate(() => ({
        status: document.querySelector('#voice-status')?.textContent,
        panelHidden: document.querySelector('.voice-panel')?.hidden,
        peer: window.deskPeer?.connectionState, channel: window.deskChannel?.readyState,
      })))
      throw error
    }
    const voiceDraft = panel.getByRole('textbox')
    await voiceDraft.fill('Keep this draft during the call')
    await voiceDraft.press('Enter')
    assert.equal(await voiceDraft.inputValue(), 'Keep this draft during the call')
    assert.equal(await panel.getByRole('button', { name: 'Send', exact: true }).count(), 0)
    assert(await panel.getByRole('button', { name: 'End voice', exact: true }).isEnabled())
    await voiceDraft.fill('')
    await voiceDraft.blur()
    async function voiceLookup(id, question, specialists) {
      const spoken = page.waitForResponse(r => r.url().endsWith('/api/desk-agent'))
      await page.evaluate(({ id, question }) => {
        const item = { type: 'function_call', name: 'ask_desk', call_id: id, arguments: JSON.stringify({ question }) }
        const event = JSON.stringify({ type: 'response.event', event: { type: 'response.output_item.done', item } })
        window.deskChannel.send(event)
        window.deskChannel.send(event)
      }, { id, question })
      const reply = await spoken
      assert.equal(reply.request().postDataJSON().conversation_id, mixed.id)
      await page.waitForFunction(id => window.deskOutputs.some(item => item.call_id === id), id)
      const outputs = await page.evaluate(id => window.deskOutputs.filter(item => item.call_id === id)
        .map(item => JSON.parse(item.output[0].text)), id)
      assert.deepEqual(outputs.map(output => output.specialists), [specialists])
      return outputs[0]
    }
    await voiceLookup('earnings', '/check-earnings MSFT', ['Company Reporter'])
    const voiceActivity = panel.locator('.voice-panel .desk-activity').filter({ hasText: 'Voice called' })
    await voiceActivity.locator('summary').click()
    assert.deepEqual(await voiceActivity.locator('code').allTextContents(), ['ask_desk', 'get_reported_earnings'])
    assert.equal(await panel.locator('.voice-context').getByText('Orchestrator').count(), 0)
    await voiceLookup('mixed', 'Earnings and strategy for MSFT', ['Company Reporter', 'Trade Strategist'])
    // Exercise an assigned Chart Evaluator branch that stops before an agent is called.
    await page.route('**/api/desk-agent', route => {
      const { capture, ...request } = route.request().postDataJSON()
      return route.continue({ postData: JSON.stringify(request) })
    }, { times: 1 })
    const missingChart = await voiceLookup('missing-chart', '/assess-chart', [])
    assert.match(missingChart.answer, /Open the chart/)
    await page.evaluate(() => window.deskChannel.send(JSON.stringify({ type: 'session.output_transcript.delta',
      item_id: 'answer', delta: 'The filing lookup is complete.' })))
    await panel.locator('.voice-panel').getByText('The filing lookup is complete.', { exact: true }).waitFor()
    const quickSend = width < 700
    await page.evaluate(hold => { window.holdDeskClose = hold }, quickSend)
    await panel.getByRole('button', { name: 'End voice' }).click()
    if (quickSend) {
      assert.equal((await ask('What did MSFT report?', ['Company Reporter'])).id, mixed.id)
      await page.evaluate(() => window.deskChannel.send(JSON.stringify({ type: 'session.closed' })))
    }
    const finished = panel.locator('.desk-saved-voice')
    await finished.locator(':scope > summary').waitFor()
    assert.equal(await panel.locator('.voice-panel').isVisible(), false)
    await finished.getByText('The filing lookup is complete.', { exact: true }).waitFor()
    await finished.getByText('Voice ended · microphone released', { exact: true }).waitFor()
    assert.equal(await panel.getByText('The filing lookup is complete.', { exact: true }).count(), 1)
    assert.equal(await finished.evaluate(el => el.open), true)
    await finished.locator(':scope > summary').click()
    assert.equal(await finished.getByText('The filing lookup is complete.', { exact: true }).isVisible(), false)
    await finished.locator(':scope > summary').click()
    const log = await panel.locator('.desk-chat-log').boundingBox()
    const composer = await panel.locator('.chat-composer').boundingBox()
    assert.ok(composer.y >= log.y + log.height - 1 && composer.y - log.y - log.height < 20)
    if (!quickSend) assert.equal((await ask('What did MSFT report?', ['Company Reporter'])).id, mixed.id)
    assert.ok(await finished.evaluate(el => el.nextElementSibling?.classList.contains('desk-chat-turn')))

    const retryText = 'Any recent news about MSFT?'
    await page.route('**/api/desk-agent', route => route.fulfill({ status: 503, json: {
      status: 'unavailable', error_code: 'routing_unavailable', answer: null, tool_results: [],
    } }), { times: 1 })
    await panel.getByRole('textbox').fill(retryText)
    await panel.getByRole('button', { name: 'Send', exact: true }).click()
    const failed = panel.locator('.desk-chat-turn').last()
    await failed.getByRole('alert').waitFor()
    await panel.getByRole('textbox').fill('Keep this draft')
    const retryResponse = page.waitForResponse(r => r.url().endsWith('/api/desk-agent'))
    await failed.getByRole('button', { name: 'Try again' }).click()
    const recovered = await retryResponse
    assert.equal(recovered.status(), 200)
    assert.equal(recovered.request().postDataJSON().conversation_id, mixed.id)
    await failed.locator('.desk-chat-answer').waitFor()
    assert.equal(await failed.getByRole('alert').count(), 0)
    assert.equal(await panel.getByRole('textbox').inputValue(), 'Keep this draft')
    assert.equal(await panel.getByText(retryText, { exact: true }).count(), 1)
    const testReply = await ask('Test', [])
    assert.equal(testReply.id, mixed.id)
    assert.equal(testReply.data.answer, 'Ready to help with your chart.')
    await page.evaluate(() => window.deskPeer.close())
    await panel.getByRole('button', { name: 'New chat' }).click()
    assert.equal(await panel.locator('.desk-chat-turn').count(), 0)
    await page.reload()
    if (width < 700) await page.locator('.mobile-nav button[value="ai"]').click()
    else await page.locator('#tab-ai').click()
    await panel.locator('.desk-agent-gem').click()
    await panel.getByText('Past chats', { exact: true }).click()
    await panel.getByRole('button', { name: /Earnings and strategy for MSFT/ }).click()
    const savedVoice = panel.locator('.desk-saved-voice')
    assert.equal(await savedVoice.count(), 1)
    assert.equal(await panel.getByText(retryText, { exact: true }).count(), 1)
    await panel.locator('.desk-chat-turn').last().locator('.desk-chat-answer').waitFor()
    await savedVoice.locator(':scope > summary').click()
    await savedVoice.getByText('The filing lookup is complete.', { exact: true }).waitFor()
    const savedEarnings = savedVoice.locator('.desk-activity').first()
    await savedEarnings.locator('summary').click()
    assert.deepEqual(await savedEarnings.locator('code').allInnerTexts(), ['ask_desk', 'get_reported_earnings'])
    const history = await ask('Inspect IBM daily from July 6 through July 8, 2026. Did it reach $305?', ['Chart Evaluator'])
    assert.equal(history.id, mixed.id)
    const result = history.data.tool_results.find(tool => tool.name === 'inspect_chart').result
    assert.deepEqual([result.ticker, result.first, result.through, result.completed_bars, result.coverage],
      ['IBM', '2026-07-06', '2026-07-08', 3, 'complete'])
    await history.turn.locator('.desk-chat-answer').getByText('IBM reached $305 on July 7, 2026.').waitFor()
    assert.equal(await checkSector(), mixed.id)
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width + 'px: routing, follow-ups, voice, saved history and the LAES/XLK comparison passed')
  }
} finally {
  await browser.close()
}
