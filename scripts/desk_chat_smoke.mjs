import { formatEasternTimestamp } from '../frontend/src/display-time.js'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const [output, provider, scenario] = process.argv.slice(2)
const live = provider === 'live'
const conversation = scenario === 'conversation'
const base = 'http://127.0.0.1:' + (process.env.ARBITRADE_FRONTEND_PORT || 15264)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true })
let page = await browser.newPage({ viewport: { width: 1440, height: conversation ? 1450 : 1050 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
page.setDefaultTimeout(live ? 70000 : 10000)
let panel = page.getByRole('region', { name: 'Desk Assistant' })
const assessmentFrame = () => page.getByRole('region', { name: 'Chart assessment', exact: true })

async function send(question, afterSend, byEnter = false) {
  const pending = page.waitForResponse(r => r.url().endsWith('/api/desk-agent') && r.request().method() === 'POST')
  const textbox = panel.getByRole('textbox')
  await textbox.fill(question)
  if (byEnter) {
    if (question === '/assess-chart') {
      await page.getByRole('option', { name: /\/assess-chart/ }).waitFor()
      await textbox.press('Enter')
      assert.equal(await textbox.inputValue(), '/assess-chart ')
    }
    await textbox.press('Enter')
  }
  else await panel.getByRole('button', { name: 'Send' }).click()
  const [response] = await Promise.all([pending, afterSend?.()])
  const request = response.request().postDataJSON()
  assert.equal(request.question, question)
  assert.equal(request.capture.ticker, 'AAPL')
  assert(request.capture.image.startsWith('data:image/png;base64,'))
  const result = await response.json()
  console.log(JSON.stringify({ scenario: question, http: response.status(), status: result.status,
    error: result.error_code, tools: result.tool_results?.map(tool => [tool.name, tool.result.status, tool.result.error_code]) }))
  assert.equal(response.status(), 200, Array.isArray(result.detail)
    ? result.detail.map(({ loc, msg }) => `${loc.join('.')}: ${msg}`).join('\n') : undefined)
  const turn = panel.locator('.desk-chat-turn').last()
  const answer = turn.locator('.desk-chat-answer')
  await answer.waitFor()
  assert.equal(await turn.locator('.chat-typing').count(), 0)
  assert.equal(await turn.locator('.desk-chat-question').textContent(), question)
  if (!live && question.startsWith('What does WAIT')) {
    assert.match(result.answer, /\*\*WAIT\*\*/)
    assert.equal(await answer.locator('strong').textContent(), 'WAIT')
    assert.deepEqual(await answer.locator('ul > li').allTextContents(), ['Stay out of the market.', 'Review the next signal.'])
    assert.deepEqual(await answer.locator('ol > li').allTextContents(), ['Check 20/50 SMA.', 'See the rules.'])
    assert.equal(await answer.locator('em').textContent(), 'next')
    assert.equal(await answer.locator('code').textContent(), '20/50 SMA')
    assert.deepEqual(await answer.locator('a').evaluateAll(links => links.map(link => link.href)), ['https://example.com/rules'])
    assert.equal(await answer.locator('span').count(), 0)
    assert.match(await answer.innerText(), /<span>Literal HTML<\/span> \[blocked\]\(javascript:void%200\)/)
  } else if (!live) {
    assert.equal((await answer.textContent()).trim(), result.answer.trim())
  }
  if (result.tool_results.length) {
    const tools = turn.locator('.desk-chat-tools')
    const disclosure = tools.getByText('Tools and results', { exact: true })
    const activity = turn.locator('.desk-activity')
    if (result.activity) await activity.locator(':scope > summary').click()
    assert(await tools.evaluate(details => (details.closest('.desk-activity') || details).nextElementSibling?.matches('.desk-chat-answer')))
    assert.equal(await tools.locator('pre').first().isVisible(), false)
    assert.equal(await turn.locator('.desk-chat-assessment').evaluateAll(blocks =>
      blocks.every(block => block.parentElement.matches('.desk-chat-tools'))), true)
    await disclosure.click()
    await tools.locator('pre').first().waitFor()
    const returned = (await tools.locator('pre').allTextContents()).map(text => JSON.parse(text))
    assert.deepEqual(returned, result.tool_results.map(tool => tool.result))
    await disclosure.press('Enter')
    assert.equal(await tools.locator('pre').first().isVisible(), false)
  } else {
    assert.equal(await turn.getByText('Tools and results', { exact: true }).count(), 0)
  }
  return { result, turn, capture: request.capture, conversationId: request.conversation_id, mode: request.data_mode }
}

async function returnToTools() {
  await panel.getByRole('button', { name: /^(Collapse chat|Back to AI tools)$/ }).click()
  await panel.evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)))
  await page.getByRole('button', { name: 'Skills', exact: true }).waitFor()
  assert.equal(await assessmentFrame().count(), 0)
}

async function verifyHeaderExpansion(mobile = false) {
  const header = panel.getByRole('button', { name: 'Desk Assistant', exact: true })
  const textbox = panel.getByRole('textbox')
  const compact = await panel.boundingBox()
  const draft = 'A draft question'
  await textbox.fill(draft)

  async function sampleSlide() {
    return panel.evaluate(async card => {
      const slide = card.getAnimations()[0]
      if (!slide) return null
      slide.pause()
      const duration = slide.effect.getTiming().duration
      const boxes = [0, duration / 2, duration - 1].map(time => {
        slide.currentTime = time
        const { y, height } = card.getBoundingClientRect()
        return { y, height }
      })
      slide.play()
      await slide.finished
      return boxes
    })
  }

  await panel.locator('.desk-chat-heading .chat-diamond').scrollIntoViewIfNeeded()
  await header.click()
  const open = await sampleSlide()
  assert(open, 'Expected a slide after clicking the header diamond')
  assert(open[0].height < open[1].height && open[1].height < open[2].height)
  assert(open[0].y > open[1].y && open[1].y > open[2].y)
  assert(Math.abs(open[0].height - compact.height) < 2)
  assert.equal(await header.count(), 1, 'The header must stay clickable when the chat is open')
  assert.equal(await header.getAttribute('aria-expanded'), 'true')
  assert.equal(await textbox.evaluate(field => field === document.activeElement), true)
  await page.keyboard.press('End')
  await page.keyboard.type(' ready')
  assert.equal(await page.locator('#summary-title').isVisible(), false)

  await header.click()
  const close = await sampleSlide()
  assert(close, 'Expected a slide after clicking the header again')
  assert(close[0].height > close[1].height && close[1].height > close[2].height)
  assert(close[0].y < close[1].y && close[1].y < close[2].y)
  await page.getByRole('button', { name: 'Skills', exact: true }).waitFor()
  assert.equal(await header.getAttribute('aria-expanded'), 'false')
  assert.equal(await header.evaluate(button => button === document.activeElement), true)
  assert.equal(await textbox.inputValue(), draft + ' ready')
  assert.equal(await panel.locator('.desk-chat-turn').count(), 0)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await header.press('Enter')
  assert.equal(await header.getAttribute('aria-expanded'), 'true')
  assert.equal(await textbox.evaluate(field => field === document.activeElement), true)
  assert.equal(await panel.evaluate(card => card.getAnimations().length), 0)
  await header.press('Enter')
  assert.equal(await header.getAttribute('aria-expanded'), 'false')
  assert.equal(await panel.evaluate(card => card.getAnimations().length), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await textbox.fill('')
  console.log(`PASS: ${mobile ? 'phone' : 'desktop'} header focuses the composer and preserves the draft when toggled`)
}

async function verifyImmediateExpansion(question, mobile = false) {
  const compact = await panel.boundingBox()
  let releaseReply
  const hold = new Promise(resolve => { releaseReply = resolve })
  await page.route('**/api/desk-agent', async route => {
    await hold
    await route.continue()
  }, { times: 1 })
  const sent = await send(question, async () => {
    try {
      const turn = panel.locator('.desk-chat-turn').last()
      const indicator = turn.getByRole('status').filter({ hasText: 'Assistant is typing' })
      await indicator.waitFor()
      const dots = indicator.locator('.chat-typing-dot')
      assert.equal(await dots.count(), 3)
      assert.equal(await indicator.getByText('Assistant is typing').evaluate(label => getComputedStyle(label).clipPath), 'inset(50%)')
      assert.deepEqual(await dots.evaluateAll(nodes => nodes.map(dot => getComputedStyle(dot).animationDelay)),
        ['0s', '0.14s', '0.28s'])
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.chat-typing-dot')).some(
        dot => new DOMMatrix(getComputedStyle(dot).transform).m42 < -1))
      assert.equal(await turn.locator('.desk-chat-question').textContent(), question)
      await panel.evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)))
      assert.equal(await page.locator('#summary-title').isVisible(), false)
      assert.equal(await page.locator('.market-analysis-card').isVisible(), false)
      const expanded = await panel.boundingBox()
      const log = await panel.getByRole('log').boundingBox()
      const composer = await panel.locator('form').boundingBox()
      const bottom = mobile ? (await page.locator('.mobile-nav').boundingBox()).y : page.viewportSize().height
      const top = await page.locator(mobile ? '.masthead' : '.rail-heading').boundingBox()
      assert(expanded.height > compact.height && log.height > compact.height)
      assert(Math.abs(expanded.y - (top.y + top.height) - 14) < 2)
      const bottomGap = bottom - (expanded.y + expanded.height)
      assert(Math.abs(bottomGap - (mobile ? 0 : 26)) < 2, `Expanded chat bottom gap is ${bottomGap}px`)
      assert(Math.abs(expanded.y + expanded.height - (composer.y + composer.height) - 13) < 2)
      await page.screenshot({ path: resolve(output, mobile ? 'expanded-mobile-pending.png' : 'expanded-desktop-pending.png') })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(await dots.evaluateAll(nodes => nodes.every(dot => dot.getAnimations().length === 0)), true)
      assert.equal(await dots.first().isVisible(), true)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    } finally {
      releaseReply()
    }
  }, true)
  const bubbles = sent.turn.locator('.desk-chat-question, .desk-chat-answer')
  assert.deepEqual(await bubbles.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fontSize)), ['13.5px', '13.5px'])
  await returnToTools()
  const answer = sent.turn.locator('.desk-chat-answer')
  const gem = panel.getByRole('button', { name: 'Desk Assistant', exact: true })
  if (mobile) {
    await answer.waitFor({ state: 'hidden' })
    assert.equal(await panel.getByRole('textbox').evaluate(field => field === document.activeElement), false)
    await gem.click()
    await answer.waitFor()
    await returnToTools()
  } else {
    assert.equal(await answer.isVisible(), true)
    assert.equal(await gem.evaluate(button => button === document.activeElement), true)
  }
  console.log(`PASS: ${mobile ? 'phone' : 'desktop'} Enter fills AI tools before the reply and Back keeps the conversation`)
  return sent
}

async function verifyConversation() {
  await page.locator('[data-frame="1m"]').click()
  await page.locator('#mode').selectOption('replay')
  await page.locator('#replay-symbol option').first().waitFor({ state: 'attached' })
  await page.locator('#replay-start').fill('2026-11-10T15:00:10Z')
  await page.locator('#replay-end').fill('2026-11-10T15:06:10Z')
  await page.getByRole('button', { name: 'Load / restart replay' }).click()
  await page.waitForFunction(() => document.querySelector('#replay-status')?.textContent.startsWith('0 /'))
  async function step(position) {
    await page.getByRole('button', { name: 'Next observation' }).click()
    await page.waitForFunction(n => document.querySelector('#replay-status')?.textContent.startsWith(n + ' /'), position)
  }
  await step(1)
  const rules = await send(live ? 'What does WAIT mean in this app?' : 'What does WAIT mean in this app? **Keep it short.**')
  assert.deepEqual(rules.result.tool_results.map(tool => tool.name), ['lookup_trading_rules'])
  assert.equal(await assessmentFrame().count(), 0)
  await page.screenshot({ path: resolve(output, '01-wait-rule.png') })

  function rawAssessment(turn) {
    assert.equal(turn.mode, 'replay')
    assert.deepEqual(turn.result.tool_results.map(tool => tool.name), ['assess_visible_chart'])
    const assessment = turn.result.tool_results[0].result
    assert.equal(assessment.status, 'valid')
    assert.equal(Date.parse(assessment.context.candle_timestamp), Date.parse(turn.capture.candle_timestamp))
    return assessment
  }
  const probability = decision => decision.answer.probabilities?.find(p => p.value === decision.choice)?.probability
  const percent = value => new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 4 }).format(value)
  async function verifyDisplay(turn, decision, earlier) {
    await returnToTools()
    console.log(JSON.stringify({ answer: turn.result.answer,
      choice: decision.choice, time: decision.context.candle_timestamp, probability: probability(decision) }))
    assert.match(turn.result.answer, new RegExp(`\\b${decision.choice}\\b`, 'i'))
    const value = probability(decision)
    if (value !== undefined) {
      const label = 'Returned probability · ' + percent(value)
      assert(turn.result.answer.includes(percent(value)))
      assert((await turn.turn.locator('.desk-chat-assessment').textContent()).includes(label))
    }
    const eastern = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    const time = result => eastern.format(new Date(result.context.candle_timestamp)) + ' ET'
    assert((await turn.turn.locator('.desk-chat-assessment').textContent()).includes(formatEasternTimestamp(decision.context.candle_timestamp)))
    if (earlier) {
      assert(turn.result.answer.includes(time(earlier)) && turn.result.answer.includes(time(decision)))
      assert.match(turn.result.answer, new RegExp(`\\b${earlier.choice}\\b`, 'i'))
      if (probability(earlier) !== undefined) assert(turn.result.answer.includes(percent(probability(earlier))))
      const priorText = await turn.turn.locator('.desk-chat-previous').textContent()
      assert(priorText.includes(formatEasternTimestamp(earlier.context.candle_timestamp)) && priorText.includes(earlier.choice.toUpperCase()))
    }
    const saved = await page.request.get(base + decision.image_url)
    assert.deepEqual(await saved.body(), Buffer.from(turn.capture.image.split(',')[1], 'base64'))
  }
  const first = await send("Run the decision on the chart I'm looking at. What do you recommend?")
  const earlier = rawAssessment(first)
  assert.equal(first.conversationId, rules.conversationId)
  assert.equal(first.result.previous_assessment, null)
  await verifyDisplay(first, earlier)
  await page.screenshot({ path: resolve(output, '02-first-assessment.png') })
  await step(2)
  const comparison = '/assess-chart compare'
  const later = await send(comparison)
  const newest = rawAssessment(later)
  assert.equal(later.conversationId, first.conversationId)
  assert.deepEqual(later.result.previous_assessment, earlier)
  assert(Date.parse(newest.context.candle_timestamp) > Date.parse(earlier.context.candle_timestamp))
  await verifyDisplay(later, newest, earlier)
  await page.screenshot({ path: resolve(output, '03-comparison.png') })
  await panel.getByRole('button', { name: 'New chat' }).click()
  assert.equal(await panel.locator('.desk-chat-turn').count(), 0)
  assert.equal(await assessmentFrame().count(), 0)
  if (!live) {
    const fresh = await send(comparison)
    assert.notEqual(fresh.conversationId, first.conversationId)
    assert.equal(fresh.result.previous_assessment, null)
    assert.match(fresh.result.answer, /no earlier assessment/i)
    await page.screenshot({ path: resolve(output, '04-new-chat.png') })
  }
  console.log('PASS: same conversation compared both replay snapshots; New chat cleared the prior assessment')
}

async function verifySingleTurn() {
  const rules = await verifyImmediateExpansion('Explain the wait rule in Arbitrade’s paper strategy.')
  assert.deepEqual(rules.result.tool_results.map(tool => tool.name), ['lookup_trading_rules'])
  assert.equal(await assessmentFrame().count(), 0)
  const unclear = await send('Should I wait?')
  await panel.locator('.desk-agent-gem[aria-expanded="true"], .desk-chat-back').waitFor()
  assert.deepEqual(unclear.result.tool_results, [])
  assert.match(unclear.result.answer, /rule/i)
  assert.match(unclear.result.answer, /chart/i)
  assert.equal(await assessmentFrame().count(), 0)

  const assessment = await send('/assess-chart')
  assert.deepEqual(assessment.result.tool_results.map(tool => tool.name), ['assess_visible_chart'])
  const decision = assessment.result.tool_results.find(tool => tool.name === 'assess_visible_chart')?.result
  assert.equal(decision?.status, 'valid')
  assert.match(assessment.result.answer, new RegExp(`\\b${decision.choice}\\b`, 'i'))
  assert.equal(decision.context.ticker, assessment.capture.ticker)
  assert.equal(Date.parse(decision.context.candle_timestamp), Date.parse(assessment.capture.candle_timestamp))
  await returnToTools()
  const summary = await assessment.turn.locator('.desk-chat-assessment').textContent()
  assert(summary.startsWith(`AAPL · ${decision.context.interval} · `))
  assert(summary.includes(decision.choice.toUpperCase()))
  const probability = decision.answer?.probabilities?.find(item => item.value === decision.choice)?.probability
  if (probability !== undefined) {
    const label = `Returned probability · ${new Intl.NumberFormat('en-US', {
      style: 'percent', maximumFractionDigits: 4,
    }).format(probability)}`
    assert(summary.includes(label))
  } else {
    assert(!summary.includes('Returned probability'))
  }
  const saved = await page.request.get(base + decision.image_url)
  assert.deepEqual(await saved.body(), Buffer.from(assessment.capture.image.split(',')[1], 'base64'))
  await page.screenshot({ path: resolve(output, 'assessment.png') })

  if (!live) {
    const failure = await send('/assess-chart')
    assert.equal(failure.result.tool_results[0].result.error_code, 'controlled_chart_timeout')
    assert.match(failure.result.answer, /timed out/)
    await returnToTools()
    assert.match(await failure.turn.locator('.desk-chat-tools').textContent(), /controlled_chart_timeout/)
    assert(!((await failure.turn.locator('.desk-chat-assessment').textContent()).includes('Returned probability')))

    let releaseReply, processed
    const hold = new Promise(resolve => { releaseReply = resolve })
    const ready = new Promise(resolve => { processed = resolve })
    await page.route('**/api/desk-agent', async route => {
      const response = await route.fetch()
      processed()
      await hold
      await route.fulfill({ response })
    }, { times: 1 })
    const delayed = await send('Assess the visible chart one more time.', async () => {
      await ready
      try {
        await page.locator('[data-frame="5m"]').click()
        await page.locator('[data-frame="1m"]').click()
      } finally {
        releaseReply()
      }
    })
    assert.equal(delayed.result.tool_results[0].result.choice, 'long')
    const snapshot = delayed.turn.getByText('Result for an earlier chart snapshot.')
    assert.equal(await snapshot.isVisible(), false)
    const disclosure = delayed.turn.getByText('Tools and results', { exact: true })
    await disclosure.click()
    await snapshot.waitFor()
    await disclosure.click()
    assert.equal(await assessmentFrame().count(), 0)
    await page.close()
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(10000)
    panel = page.getByRole('region', { name: 'Desk Assistant' })
    await seedOpeningChart(page)
    await page.goto(base)
    await page.locator('.mobile-nav button[value="ai"]').click()
    assert.equal(await assessmentFrame().count(), 0)
    await verifyHeaderExpansion(true)
    await verifyImmediateExpansion('Explain the wait rule in Arbitrade’s paper strategy.', true)
    const phone = await send('/assess-chart', undefined, true)
    assert.deepEqual(phone.result.tool_results.map(tool => [tool.name, tool.result.status]),
      [['assess_visible_chart', 'valid']])
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  console.log('PASS: assistant text, actual tool records, captured PNG and chart display agree')
}

try {
  if (!live) await seedOpeningChart(page)
  await page.goto(base, { waitUntil: 'networkidle' })
  await page.getByRole('tab', { name: 'AI', exact: true }).click()
  assert.equal(await assessmentFrame().count(), 0)
  const composer = panel.locator('form')
  const question = panel.getByRole('textbox')
  const emptyHeight = (await composer.boundingBox()).height
  assert.equal(emptyHeight, 34)
  assert.deepEqual(await question.evaluate(el => [
    getComputedStyle(el).fontSize, getComputedStyle(el, '::placeholder').fontSize,
  ]), ['10.4px', '10.4px'])
  await question.fill('Check the entry.\nCheck the exit.')
  assert((await composer.boundingBox()).height > emptyHeight)
  assert(await panel.getByRole('button', { name: 'Send', exact: true }).isEnabled())
  await question.press('Shift+Enter')
  assert((await question.inputValue()).endsWith('\n'))
  assert.equal(await panel.getByRole('log').count(), 0)
  await question.fill('')
  assert.equal((await composer.boundingBox()).height, emptyHeight)
  await verifyHeaderExpansion()
  if (conversation) await verifyConversation()
  else await verifySingleTurn()
  assert.deepEqual(errors, [])
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await browser.close()
}
