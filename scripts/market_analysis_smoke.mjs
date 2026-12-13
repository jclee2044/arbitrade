import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from '../frontend/node_modules/playwright-core/index.mjs'
import {checkRowSlide} from './market_analysis_row_check.mjs'
import {seedOpeningChart} from './chart-browser.mjs'
import roster from '../frontend/src/watchlist-roster.json' with {type:'json'}
const hostedOrigin = process.env.ARBITRADE_SMOKE_ORIGIN
const base = hostedOrigin || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const fixture = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT + '/fixture/market-analysis'
const browser = await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true,
  ignoreDefaultArgs:['--hide-scrollbars'],
  args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
const page = await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true,
  permissions:['microphone']})
await page.addInitScript(() => {
  const stroke = CanvasRenderingContext2D.prototype.stroke
  window.previewWidths = {}
  CanvasRenderingContext2D.prototype.stroke = function (...args) {
    if (this.canvas.closest('.analysis-chart-renderer') && ['#3a60d0', '#2846a8'].includes(this.strokeStyle)) {
      const ratio = this.canvas.height / parseFloat(this.canvas.style.height)
      window.previewWidths[this.strokeStyle] = this.lineWidth / ratio
    }
    return stroke.apply(this, args)
  }
})
const checkPreviewWidths = () => page.waitForFunction(() =>
  Math.abs(window.previewWidths['#3a60d0'] - 1) < 0.02 &&
  Math.abs(window.previewWidths['#2846a8'] - 2) < 0.02)
const errors = []
page.on('pageerror', e=>errors.push(e.message))
const button = name => page.getByRole('button',{name,exact:true})
const nav = name => page.getByRole('navigation', {name:'Mobile workspace'}).getByRole('button', {name,exact:true})
async function fullPreview(card) {
  const paragraph = card.locator('.market-preview-summary')
  await paragraph.waitFor()
  assert(await paragraph.evaluate(el =>
    el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth), 'AI card shows the full summary')
  return paragraph.innerText()
}
async function checkReportControl(control, {mouse = false} = {}) {
  const page = control.page()
  const label = await control.getAttribute('aria-label') || await control.innerText()
  const appearance = () => control.evaluate(el => {
    const style = getComputedStyle(el)
    return {
      border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      outline: style.outlineStyle, highlight: style.webkitTapHighlightColor,
      fill: style.backgroundColor, shadow: style.boxShadow, transform: style.transform,
      animations: el.getAnimations({subtree: true}).length,
    }
  })
  const borderless = style => {
    assert.deepEqual(style.border, Array(4).fill('0px'), label)
    assert.equal(style.outline, 'none', label)
    assert.equal(style.highlight, 'rgba(0, 0, 0, 0)', label)
  }
  await control.evaluate(el => el.blur())
  if (mouse) await page.mouse.move(0, 0)
  await control.evaluate(el => Promise.allSettled(el.getAnimations({subtree: true}).map(animation => animation.finished)))
  const idle = await appearance()
  borderless(idle)
  assert.equal(idle.animations, 0, label)
  if (mouse) {
    await control.hover()
    assert.deepEqual(await appearance(), idle, `${label} stays still on hover`)
    await page.mouse.down()
    try {
      assert.deepEqual(await appearance(), idle, `${label} stays borderless while pressed`)
    } finally {
      await page.mouse.move(0, 0)
      await page.mouse.up()
    }
  }
  await page.keyboard.press('Tab')
  await control.focus()
  assert(await control.evaluate(el => el.matches(':focus-visible')), label)
  const focused = await appearance()
  borderless(focused)
  assert.notEqual(focused.fill, idle.fill, label)
  await control.evaluate(el => el.blur())
}
async function checkComposer(chat, label, { compact = false, placeholder = 'Ask anything…', motion = false } = {}) {
  const form = chat.locator('form.chat-composer')
  const field = form.getByRole('textbox', {name: label})
  const send = form.getByRole('button', {name: 'Send', exact: true})
  const voice = form.getByRole('button', {name: 'Start voice', exact: true})
  const actionColors = action => action.locator('svg').evaluate(icon => {
    const style = getComputedStyle(icon)
    return [style.backgroundColor, style.color]
  })
  const mediumBlue = ['rgb(62, 130, 184)', 'rgb(255, 255, 255)']
  await form.page().mouse.move(0, 0)
  const hint = await field.getAttribute('placeholder')
  if (placeholder instanceof RegExp) assert.match(hint, placeholder)
  else assert.equal(hint, placeholder)
  await form.locator('.composer-icon[inert]').waitFor({state: 'detached'})
  assert.equal(await send.count(), 0)
  assert.equal(await voice.locator('svg').count(), 1)
  assert.deepEqual(await actionColors(voice), mediumBlue)
  const actionGeometry = () => form.evaluate(el => {
    const button = el.querySelector('.chat-composer-action > button:not([inert])')
    const action = button.getBoundingClientRect()
    const input = el.querySelector('.chat-composer-field').getBoundingClientRect()
    return { inset: el.getBoundingClientRect().right - action.right,
      height: button.offsetHeight, fieldGap: action.left - input.right }
  })
  const voiceBox = await actionGeometry()
  const reduced = motion && await form.evaluate(el => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return true
    delete el.dataset.composerMotion
    const events = []
    const controller = new AbortController()
    el.addEventListener('transitionrun', event => {
      if (event.propertyName !== 'transform' || !event.target.matches('.composer-icon svg')) return
      const button = event.target.closest('button')
      const effect = event.target.getAnimations().find(animation => animation.transitionProperty === 'transform')
      events.push({ action: button.getAttribute('aria-label'), inert: button.inert,
        duration: effect?.effect.getTiming().duration, easing: getComputedStyle(event.target).transitionTimingFunction })
      el.dataset.composerMotion = JSON.stringify(events)
      if (events.length === 2) controller.abort()
    }, {signal: controller.signal})
    return false
  })
  await field.fill('  ')
  assert.equal(await send.count(), 0)
  await field.fill('Draft for the composer check')
  assert.equal(await voice.count(), 0)
  await field.blur()
  assert.equal(await send.innerText(), '')
  assert.equal(await send.locator('svg').count(), 1)
  assert.deepEqual(await actionColors(send), mediumBlue)
  const sendBox = await actionGeometry()
  assert(Math.abs(voiceBox.inset - sendBox.inset) <= 1, 'Both actions share one slot')
  assert.equal(voiceBox.height, sendBox.height)
  assert(sendBox.fieldGap >= -.5, JSON.stringify(sendBox))
  assert(sendBox.inset >= -.5 && sendBox.inset <= 6.5, JSON.stringify(sendBox))
  assert.deepEqual(await form.evaluate(el => {
    const style = getComputedStyle(el)
    const field = el.querySelector('.chat-composer-field')
    return [style.borderRadius, style.borderTopColor, getComputedStyle(field).fontSize,
      ...[...el.querySelectorAll('.chat-composer-action > button:not([inert])')].map(button => button.offsetHeight)]
  }), [compact ? '17px' : '28px', 'rgb(163, 198, 215)', compact ? '10.4px' : '16px', compact ? 28 : 44])
  if (motion && reduced) {
    assert.equal(await send.locator('svg').evaluate(icon => getComputedStyle(icon).transform), 'none')
    assert.equal(await form.locator('.chat-composer-action > button:visible').count(), 1)
  } else if (motion) {
    await form.page().waitForFunction(el => JSON.parse(el.dataset.composerMotion || '[]').length >= 2, await form.elementHandle())
    const events = JSON.parse(await form.getAttribute('data-composer-motion'))
    assert.deepEqual(events.map(event => [event.action, event.inert, event.duration]).sort(),
      [['Send', false, 160], ['Start voice', true, 160]])
    assert.equal(events.find(event => event.action === 'Send').easing, 'cubic-bezier(0.22, 1.8, 0.45, 1)')
  }
  await field.fill('')
  assert.equal(await send.count(), 0)
  assert.equal(await voice.count(), 1)
  await field.blur()
}
async function checkComposerOnly() {
  const reply = 'Verified the composer submission.'
  const prompt = 'What stood out?'
  for (const width of [1440, 390, 320]) {
    const phone = width < 700
    const screen = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
      reducedMotion: width === 320 ? 'reduce' : 'no-preference' })
    try {
      await screen.goto(base)
      const ai = phone ? screen.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
        : screen.getByRole('tab', { name: 'AI', exact: true })
      await ai.click()
      const desk = screen.getByRole('region', { name: 'Desk Assistant', exact: true })
      const agent = desk.getByRole('combobox', { name: 'Choose agent' })
      for (const [owner, label, placeholder] of [
        ['orchestrator', 'Message for Desk Assistant'], ['stock_research', 'Message for Desk Assistant', /^Ask about [A-Z0-9.-]+…$/],
        ['trade_strategist', 'Message for Trade Strategist', 'Ask about a strategy…'], ['desk', 'Message for Desk Assistant'],
      ]) {
        // Selecting the current option avoids opening the desktop transcript before the swap check.
        if (await agent.inputValue() !== owner) {
          await agent.selectOption(owner)
          if (!phone) await desk.locator('.desk-chat-collapse[aria-expanded="true"]').click()
        }
        await checkComposer(desk, label, { compact: !phone, placeholder, motion: true })
      }
      await screen.route('**/api/desk-agent', route => {
        assert.equal(route.request().postDataJSON().question, prompt)
        return route.fulfill({ json: { status: 'ok', answer: reply } })
      })
      await desk.getByRole('textbox', { name: 'Message for Desk Assistant' }).fill(prompt)
      await desk.getByRole('button', { name: 'Send', exact: true }).click()
      await desk.getByText(reply, { exact: true }).waitFor()
      assert.equal(await desk.getByRole('button', { name: 'Start voice', exact: true }).count(), 1)
      await desk.locator(phone ? '.desk-agent-gem[aria-expanded="true"], .desk-chat-back'
        : '.desk-chat-collapse[aria-expanded="true"]').click()
      if (!hostedOrigin) assert((await screen.request.post(fixture + '/release')).ok())
      await screen.getByRole('button', { name: 'Market analysis', exact: true }).locator('.market-preview-summary').click()
      const report = screen.getByRole('region', { name: 'Report chat' })
      const voice = report.getByRole('button', { name: 'Start voice', exact: true })
      await screen.waitForFunction(node => !node.disabled, await voice.elementHandle())
      await checkComposer(report, 'Question about this report', { motion: true })
      await screen.route('**/api/market-analysis/chat', route => {
        assert.equal(route.request().postDataJSON().question, prompt)
        return route.fulfill({ json: { answer: reply } })
      })
      await report.getByRole('textbox', { name: 'Question about this report' }).fill(prompt)
      await report.getByRole('button', { name: 'Send', exact: true }).click()
      await report.getByText(reply, { exact: true }).waitFor()
      assert.equal(await voice.count(), 1)
    } finally {
      await screen.close()
    }
  }
  console.log(JSON.stringify({ widths: [1440, 390, 320], checked: 'Medium-blue actions, Soft Pop and reduced motion in Live AI and Market Analysis chat' }))
}
async function checkReportChatColors(chat) {
  const colors = await chat.evaluate(frame => [
    frame, frame.querySelector('.analysis-chat-log'), frame.querySelector('.voice-panel'),
    frame.querySelector('.chat-composer'),
  ].map(element => getComputedStyle(element).backgroundColor))
  assert.equal(colors[0], 'rgb(241, 235, 221)', 'Report chat frame uses Watchlist story parchment')
  assert.deepEqual(colors.slice(1), Array(3).fill('rgb(250, 248, 242)'), 'Chat surfaces use cream')
}
async function checkReportChatHeight(chat, opening) {
  const page = chat.page()
  const frame = await chat.elementHandle()
  await page.waitForFunction(frame => {
    const tab = document.querySelector('#market-analysis-view')
    const header = document.querySelector('.masthead')
    const nav = document.querySelector('.mobile-nav')
    const tabHeight = matchMedia('(max-width: 700px)').matches
      ? nav.getBoundingClientRect().top - header.getBoundingClientRect().bottom : tab.clientHeight
    return Math.abs(frame.getBoundingClientRect().height / tabHeight - .3) <= .015
  }, frame, { timeout: 4000 }).catch(async error => {
    const sizes = await frame.evaluate(el => ({
      chat: el.getBoundingClientRect().height, view: document.querySelector('#market-analysis-view').clientHeight,
      viewport: innerHeight, controls: el.style.getPropertyValue('--report-chat-chrome'),
    }))
    throw new Error(`${opening} should open at 30% of the report height. ${JSON.stringify(sizes)}`, { cause: error })
  })
}
async function checkReportVoice(reportChat) {
  const page = reportChat.page()
  await page.route('**/api/voice/sessions', async route => {
    const response = await route.fetch(), body = await response.json()
    assert(response.ok(), JSON.stringify(body))
    const { sdp, report, chart, decision_id } = route.request().postDataJSON()
    assert(report.generated_at && report.revision && !chart && !decision_id)
    body.transport.sdp = await page.evaluate(async offer => {
      const peer = new RTCPeerConnection()
      window.reportVoicePeer = peer
      peer.ondatachannel = ({ channel }) => {
        channel.onopen = () => {
          for (const event of [
            { type: 'session.started' },
            { type: 'session.input_transcript.delta', item_id: 'question', delta: 'Which stock were we discussing?' },
            { type: 'response.event', event: { type: 'response.output_item.done', item: { type: 'function_call',
              name: 'inspect_chart', call_id: 'weekly_voice', arguments: JSON.stringify({ticker: 'MSFT', timeframe: '30m', focus: 'Show the smaller scale.',
                indicators: [{kind:'sma', timeframe:'1d', window:200}, {kind:'relative_strength', timeframe:'chart', window:null}]}) } } },
          ]) channel.send(JSON.stringify(event))
        }
        channel.onmessage = ({ data }) => {
          const message = JSON.parse(data)
          if (message.type === 'response.item.create' && message.item.call_id === 'weekly_voice')
            window.reportChartFinding = message.item.output[1]?.type === 'input_image' &&
              message.item.output[1].image_url.startsWith('data:image/png;base64,') && JSON.parse(message.item.output[0].text)
          if (message.type === 'response.item.create' && message.item.call_id === 'voice_earnings')
            window.reportEarnings = JSON.parse(message.item.output[0].text)
          if (message.type === 'response.create' && window.reportChartFinding?.timeframe === '30m' &&
              window.reportChartFinding.indicators.length === 2 && window.reportChartFinding.indicators.every(s=>s.available_points>0)) {
            if (window.reportEarnings?.ticker === 'MSFT') {
              channel.send(JSON.stringify({type:'session.output_transcript.delta', item_id:'answer', delta:'We were discussing MSFT in this report.'}))
            } else {
              channel.send(JSON.stringify({type:'response.event', event:{type:'response.output_item.done',
                item:{type:'function_call', name:'ask_company_research', call_id:'voice_earnings',
                  arguments:JSON.stringify({ticker:'MSFT', question:'Find recent MSFT earnings.'})}}}))
            }
          }
          if (message.type === 'session.close') channel.send(JSON.stringify({ type: 'session.closed' }))
        }
      }
      await peer.setRemoteDescription({ type: 'offer', sdp: offer })
      await peer.setLocalDescription(await peer.createAnswer())
      if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') resolve() }
      })
      return peer.localDescription.sdp
    }, sdp)
    await route.fulfill({ response, json: body })
  }, { times: 1 })
  await reportChat.getByRole('button', { name: 'Start voice' }).tap()
  const caption = reportChat.getByText('We were discussing MSFT in this report.', { exact: true })
  await caption.waitFor()
  assert.equal(await caption.textContent(), 'We were discussing MSFT in this report.')
  const sources = reportChat.locator('.voice-panel').getByText('Sources', { exact: true })
  await sources.tap()
  assert.equal(await reportChat.getByRole('link', { name: 'MSFT fixture 10-Q' }).getAttribute('href'),
    'https://www.sec.gov/Archives/msft-fixture.htm')
  await sources.tap()
  assert.equal(await reportChat.locator('#report-voice-microphone').textContent(), 'Mic on')
  assert.equal(await reportChat.getByRole('button', { name: 'Send', exact: true }).count(), 0)
  await reportChat.getByRole('button', { name: 'End voice' }).tap()
  await reportChat.getByText('Voice ended · microphone released', { exact: true }).waitFor()
  assert(await caption.isVisible())
  await page.evaluate(() => window.reportVoicePeer.close())
}

async function checkReportVoiceOnly() {
  await seedOpeningChart(page)
  const report = page.getByRole('region', { name: 'Market Analysis', exact: true })
  const chat = report.getByRole('region', { name: 'Report chat' })
  const input = chat.getByRole('textbox', { name: 'Question about this report' })
  const start = chat.getByRole('button', { name: 'Start voice' })
  await page.addInitScript(() => {
    const native = visualViewport
    let frame
    const viewport = new EventTarget()
    for (const name of ['height', 'width', 'pageTop', 'pageLeft', 'offsetTop', 'offsetLeft', 'scale']) {
      Object.defineProperty(viewport, name, {
        get: () => frame && name === 'pageTop' ? frame.offsetTop + scrollY : frame?.[name] ?? native[name],
      })
    }
    Object.defineProperty(window, 'visualViewport', { value: viewport })
    window.setReportKeyboardViewport = (height, offsetTop) => {
      frame = height ? { height, offsetTop, scale: 1 } : undefined
      viewport.dispatchEvent(new Event('resize'))
    }
  })
  await page.goto(base)
  await nav('AI').tap()
  await page.getByRole('button', { name: 'Market analysis', exact: true }).tap()
  await report.getByText('Preparing market overview and chart decisions…').waitFor()
  assert(await start.isDisabled())
  assert.equal((await page.request.post(fixture + '/release')).status(), 200)
  await report.getByText('Some chart assessments are unavailable.', { exact: true }).waitFor()
  await checkComposer(chat, 'Question about this report')
  await checkReportChatColors(chat)
  assert.equal(await chat.getByRole('heading').count(), 0)
  const expand = chat.getByRole('button', { name: 'Expand replies', exact: true })
  const collapse = chat.getByRole('button', { name: 'Collapse replies', exact: true })
  assert.equal(await expand.count(), 0)
  const keyboard = page.locator('#app[data-report-chat-keyboard]')
  const resize = (height, top = 0) => page.evaluate(([height, top]) => {
    window.setReportKeyboardViewport(height, top)
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }, [height, top])
  const layout = () => page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const offset = visualViewport.offsetTop
    return {
      masthead: rect('.masthead').top - offset,
      reportHeader: rect('.analysis-header').top - offset,
      reportBottom: rect('.analysis-header').bottom - offset,
      headerLeft: rect('.analysis-header').left,
      headerRight: rect('.analysis-header').right,
      deskLeft: rect('#desk').left,
      deskRight: rect('#desk').right,
      headerColor: getComputedStyle(document.querySelector('.analysis-header')).backgroundColor,
      composerTop: rect('.analysis-chat .chat-composer').top - offset,
      composerBottom: rect('.analysis-chat .chat-composer').bottom - offset,
      chatTop: rect('.analysis-chat').top - offset,
      chatBottom: rect('.analysis-chat').bottom - offset,
      chatHeight: rect('.analysis-chat').height,
      middleHeight: rect('#desk').height,
      appTop: rect('#app').top,
      layoutScroll: scrollY,
    }
  })
  const resting = await layout()
  assert.equal(resting.headerLeft, resting.deskLeft)
  assert.equal(resting.headerRight, resting.deskRight)
  assert.equal(resting.headerColor, 'rgb(8, 76, 61)')
  assert.equal(resting.composerTop - resting.chatTop, 11)
  assert.equal(resting.chatBottom - resting.composerBottom, 11)
  await input.tap()
  await resize(566, 87)
  await keyboard.waitFor()
  const shown = await layout()
  for (const key of ['masthead', 'reportHeader', 'reportBottom']) assert.equal(shown[key], resting[key], key)
  assert.equal(await page.getByRole('navigation', { name: 'Mobile workspace' }).isVisible(), false)
  assert(Math.abs(shown.composerBottom - 566) <= 1, JSON.stringify(shown))
  assert(shown.middleHeight < resting.middleHeight - 100)
  await input.fill('Which volume reading supported MSFT?')
  assert.equal(await expand.count(), 0)
  assert.equal((await layout()).chatHeight, shown.chatHeight)
  await resize(530, 120)
  const panned = await layout()
  for (const key of ['masthead', 'reportHeader', 'reportBottom']) assert.equal(panned[key], resting[key], JSON.stringify(panned))
  assert(Math.abs(panned.composerBottom - 530) <= 1, JSON.stringify(panned))
  await resize(566)
  await page.screenshot({ path: resolve(process.argv[2], 'report-chat-keyboard.png'), clip: { x: 0, y: 0, width: 390, height: 566 } })
  await resize(null)
  await keyboard.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'Which volume reading supported MSFT?')
  assert.equal((await layout()).chatHeight, resting.chatHeight)
  await input.tap()
  await resize(566, 87)
  await chat.getByRole('button', { name: 'Send', exact: true }).tap()
  await chat.getByText('MSFT weekly volume was 2.4 times its prior four-week mean.', { exact: true }).waitFor()
  const sent = await layout()
  assert.equal(sent.reportHeader, resting.reportHeader)
  assert(Math.abs(sent.composerBottom - 566) <= 1, JSON.stringify(sent))
  await resize(null)
  await keyboard.waitFor({ state: 'detached' })
  await checkReportChatHeight(chat, 'First submitted message')
  await page.setViewportSize({ width: 320, height: 675 })
  await input.tap()
  const narrow = await layout()
  await resize(397, 76)
  const narrowKeyboard = await layout()
  for (const key of ['masthead', 'reportHeader', 'reportBottom']) assert.equal(narrowKeyboard[key], narrow[key], key)
  assert(Math.abs(narrowKeyboard.composerBottom - 397) <= 1, JSON.stringify(narrowKeyboard))
  assert(narrowKeyboard.composerTop > narrowKeyboard.reportBottom)
  assert(await chat.getByRole('button', { name: 'Collapse replies' }).isVisible())
  await resize(null)
  await keyboard.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 390, height: 844 })
  await checkReportChatHeight(chat, 'After the keyboard closes')
  const grip = chat.getByRole('separator', { name: 'Resize chat height' })
  const initialHeight = (await chat.boundingBox()).height
  await grip.press('ArrowUp')
  const resizedHeight = (await chat.boundingBox()).height
  assert(resizedHeight >= initialHeight + 22)
  await collapse.tap()
  await expand.tap()
  const frame = await chat.elementHandle()
  await page.waitForFunction(([el, height]) => Math.abs(el.getBoundingClientRect().height - height) <= 1,
    [frame, resizedHeight])
  await checkReportVoice(chat)
  await input.fill('What did the agent decide for it?')
  await chat.getByRole('button', { name: 'Send' }).tap()
  await chat.getByText('The saved MSFT chart decision was long.', { exact: true }).waitFor()
  await checkReportChatColors(chat)
  const actualBubbles = await chat.locator('.chat-bubble').allTextContents()
  assert(actualBubbles.every(text => !/^(You|Assistant|Desk Assistant)\s*[:·]/.test(text)))
  await chat.screenshot({ path: resolve(process.argv[2], 'report-voice-phone.png') })
  const cutoff = await (await page.request.get(base + '/api/market-analysis')).json()
  const staleOffer = { sdp: 'v=0\r\nm=audio 9 RTP/AVP 0', report: {
    revision: cutoff.revision, slot: cutoff.report.slot, generated_at: '2000-01-01',
    conversation_id: 'a2b847ac-10cb-4d34-8d71-010377d17940',
  } }
  assert.equal((await page.request.post(base + '/api/voice/sessions', { data: staleOffer })).status(), 409)
  assert.equal((await page.request.post(base + '/api/market-analysis/chat/specialist', {
    data: { report: staleOffer.report, name: 'ask_company_research', arguments: {ticker:'MSFT', question:'Earnings?'} },
  })).status(), 409)
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  desktop.on('pageerror', error => errors.push(error.message))
  await seedOpeningChart(desktop)
  await desktop.goto(base)
  await desktop.getByRole('tab', { name: 'AI', exact: true }).click()
  await desktop.getByRole('button', { name: 'Market analysis', exact: true }).click()
  const desktopChat = desktop.getByRole('region', { name: 'Report chat' })
  await desktopChat.getByPlaceholder('Ask anything…').waitFor()
  await checkComposer(desktopChat, 'Question about this report')
  await checkReportChatColors(desktopChat)
  const desktopInput = desktopChat.getByRole('textbox', { name: 'Question about this report' })
  const desktopCompact = (await desktopChat.boundingBox()).height
  await desktopInput.fill('Which volume reading supported MSFT?')
  assert.equal((await desktopChat.boundingBox()).height, desktopCompact)
  assert.equal(await desktopChat.getByRole('button', { name: 'Expand replies' }).count(), 0)
  await desktopInput.press('Enter')
  await desktopChat.getByText('MSFT weekly volume was 2.4 times its prior four-week mean.', { exact: true }).waitFor()
  await checkReportChatHeight(desktopChat, 'Desktop first message')
  await desktopInput.fill('Check MSFT earnings and apply Weinstein’s breakout rules.')
  await desktopInput.press('Enter')
  await desktopChat.getByText(/The latest lookup found a September 30 quarter/).waitFor()
  const specialistSources = desktopChat.locator('#report-chat-replies details').filter({ hasText: 'Company Reporter' })
  await specialistSources.locator('summary').click()
  await specialistSources.getByText('Company Reporter · MSFT').waitFor()
  await specialistSources.getByText(/Looked up .* at \d{1,2}:\d{2} [ap]\.m\./).waitFor()
  assert.equal(await specialistSources.getByRole('link', { name: 'MSFT fixture 10-Q' }).getAttribute('href'),
    'https://www.sec.gov/Archives/msft-fixture.htm')
  await specialistSources.getByText('Trade Strategist', {exact: true}).waitFor()
  await specialistSources.getByText('Stan Weinstein · Fixture p. 42', {exact: true}).waitFor()
  const audit = await (await desktop.request.get(fixture + '/audit')).json()
  assert(audit.chats.every(turn => turn.scope[0] === 'market-report'))
  const combined = audit.chats.filter(turn => turn.question === 'Check MSFT earnings and apply Weinstein’s breakout rules.')
  assert.equal(combined.length, 1)
  assert.equal(combined[0].scope[2], cutoff.report.slot)
  assert.match(combined[0].answer, /September 30 quarter.*breakout confirmation/)
  await desktopChat.screenshot({ path: resolve(process.argv[2], 'report-chat-desktop.png') })
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    result: 'PASS', checked: ['parchment frame and cream chat surfaces on desktop and phone',
      'compact through first draft, opens at 30% on send', 'mobile keyboard docks under the composer while report headers stay pinned',
      'saved report ref and shared typed history',
      'typed chart request reads saved weekly volume and WebRTC receives the 30-minute PNG with daily SMA and Mansfield RS',
      'typed chat calls both specialists and shows lookup dates, filing links and book citations',
      'voice company lookup returns filing links, typed follow-up after voice and stale report rejection'],
  }))
}
async function checkSettingsFit(page, listsFit = true) {
  const panel = page.locator('#market-analysis-panel')
  const layout = await panel.evaluate(el => {
    const desk = el.closest('#desk')
    const form = el.querySelector('.analysis-settings')
    const overflows = selector => {
      const target = form.querySelector(selector)
      return Math.max(target.scrollHeight - target.clientHeight, target.scrollWidth - target.clientWidth)
    }
    const bottom = Math.min(innerHeight, el.getBoundingClientRect().bottom, desk.getBoundingClientRect().bottom)
    const actions = [...form.querySelectorAll('.analysis-settings-actions button')].map(button => {
      const {left, top, right, bottom: edge} = button.getBoundingClientRect()
      return edge <= bottom && left >= 0 && right <= innerWidth && button.contains(document.elementFromPoint((left + right) / 2, (top + edge) / 2))
    })
    return { actions, panelOverflow: el.scrollHeight - el.clientHeight, scroll: [el.scrollTop, desk.scrollTop, scrollY],
      bodyOverflow: overflows('.analysis-settings-body'), tickerOverflow: overflows('.analysis-ticker-editor'),
      scheduleOverflow: overflows('.analysis-run-times') }
  })
  assert.deepEqual(layout.actions, [true, true], JSON.stringify(layout))
  assert.deepEqual(layout.scroll, [0, 0, 0])
  assert(layout.panelOverflow <= 1 && layout.bodyOverflow <= 1, JSON.stringify(layout))
  if (listsFit) assert(layout.tickerOverflow <= 1 && layout.scheduleOverflow <= 1, JSON.stringify(layout))
  return layout
}
const session = await page.context().newCDPSession(page)
const touch = (type, points = []) => session.send('Input.dispatchTouchEvent', {
  type, touchPoints: points.map(([x,y], id) => ({x,y,id})),
})
async function drag(x, y, dx, dy = 0) {
  await touch('touchStart', [[x,y]])
  for (const progress of [.2,.5,1]) await touch('touchMove', [[x+dx*progress,y+dy*progress]])
}
async function chartColors(chart) {
  return chart.evaluate(async img => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(img,0,0)
    const pixels = context.getImageData(0,0,canvas.width,canvas.height).data
    const colors = { candles: 0, sma50: 0, sma200: 0 }
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 25 && pixels[i+1] === 125 && pixels[i+2] === 102) colors.candles++
      if (pixels[i] === 58 && pixels[i+1] === 96 && pixels[i+2] === 208) colors.sma50++
      if (pixels[i] === 40 && pixels[i+1] === 70 && pixels[i+2] === 168) colors.sma200++
    }
    const medianStroke = (red, green, blue) => {
      const widths = []
      for (let x = 0; x < canvas.width; x++) {
        let run = 0, longest = 0
        for (let y = 0; y < canvas.height; y++) {
          const i = (y * canvas.width + x) * 4
          run = pixels[i] === red && pixels[i+1] === green && pixels[i+2] === blue ? run + 1 : 0
          longest = Math.max(longest, run)
        }
        if (longest) widths.push(longest)
      }
      return widths.sort((a,b)=>a-b)[Math.floor(widths.length / 2)]
    }
    return {...colors, width50:medianStroke(58,96,208), width200:medianStroke(40,70,168)}
  })
}
async function checkMarketAnalysis() {
  await page.goto(base)
  const ticker = page.getByRole('textbox', {name:'Ticker',exact:true})
  await ticker.fill('MSFT')
  await ticker.press('Enter')
  await nav('Watchlist').tap()
  const link = button('Market analysis')
  assert.equal(await link.count(),0)
  await nav('AI').tap()
  await link.locator('.market-preview-heading time').waitFor()
  assert.equal(await link.getByText('New report', { exact: true }).count(), 0)
  await fullPreview(link)
  assert.equal(await page.locator('.market-preview-setups').count(), 0, 'Pending report ends at the paragraph')
  assert.equal(await page.locator('.market-analysis-card').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 253, 248)')
  assert.equal(await page.locator('.study-rail').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(250, 248, 242)')
  const chat = page.getByRole('region', {name:'Desk Assistant', exact:true})
  const question = chat.getByRole('textbox', {name:'Message for Desk Assistant'})
  const send = chat.getByRole('button', {name:'Send', exact:true})
  const voice = chat.getByRole('button', {name:'Start voice', exact:true})
  for (const width of [320, 390]) {
    await page.setViewportSize({width,height:844})
    await checkComposer(chat, 'Message for Desk Assistant')
    const aiNav = page.locator('.mobile-nav').filter({has: page.locator('button[value="ai"][data-highlight]')})
    await page.waitForFunction(() =>
      getComputedStyle(document.querySelector('.mobile-nav'), '::before').backgroundColor === 'rgb(211, 234, 244)')
    assert.equal(await aiNav.evaluate(el => getComputedStyle(el, '::before').backgroundColor), 'rgb(211, 234, 244)')
    assert.equal(await page.locator('.rail-ai').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
    const [cardBox, chatBox, fieldBox, voiceBox] = await Promise.all(
      [link, chat, question, voice].map(element => element.boundingBox()))
    assert(cardBox.y + cardBox.height < chatBox.y && chatBox.x + chatBox.width <= width)
    assert(fieldBox.x + fieldBox.width <= voiceBox.x)
    assert(Math.abs(fieldBox.y - voiceBox.y) <= 1 && voiceBox.height >= 44)
  }
  assert(!(await chat.locator('.voice-panel').isVisible()))
  assert.equal(await send.count(), 0)
  const prompt = 'What would confirm an entry?'
  const reply = 'Wait for a close through resistance, then confirm the entry range.'
  await page.route('**/api/desk-agent', route => {
    assert.equal(route.request().postDataJSON().question, prompt)
    return route.fulfill({json:{status:'ok', answer:reply}})
  })
  await chat.evaluate(el => {
    el.dataset.arrivals = ''
    el.addEventListener('animationstart', event => {
      if (event.animationName === 'chat-arrival') el.dataset.arrivals += event.target.dataset.speaker + ' '
    })
  })
  await question.fill(prompt)
  await send.tap()
  await chat.getByText(reply, {exact:true}).waitFor()
  await page.waitForFunction(el => el.dataset.arrivals === 'You Assistant ', await chat.elementHandle())
  assert.equal(await chat.locator('.outgoing').evaluate(el => getComputedStyle(el).backgroundColor),'rgb(197, 231, 246)')
  await chat.locator('.desk-agent-gem[aria-expanded="true"], .desk-chat-back').tap()
  await link.locator('.market-preview-summary').tap()
  const report = page.getByRole('region',{name:'Market Analysis',exact:true})
  const heading = report.getByRole('heading',{name:'Market Analysis',exact:true})
  assert(await heading.evaluate(el => el === document.activeElement))
  assert(!(await chat.isVisible()))
  const gear = button('Market analysis settings')
  const cards = report.locator('.analysis-stock')
  await report.getByText('Dec 2 at 1:07 p.m.',{exact:true}).waitFor()
  assert.equal(await cards.count(),15)
  assert(!(await cards.first().locator('.analysis-row-metrics').isVisible()))
  assert.deepEqual(await cards.locator('.analysis-rank').allTextContents(), Array.from({length:15}, (_, i)=>'#'+(i+1)))
  assert.deepEqual((await cards.locator('.analysis-card-title strong').allTextContents()).slice(0,2), ['MSFT','AAPL'])
  assert.deepEqual((await cards.locator('.analysis-recommendation').allTextContents()).slice(0,3), ['Breakout','Breakout','Wait'])
  const summary = report.getByRole('region', {name:'Market summary'})
  await summary.getByText('Preparing market overview and chart decisions…').waitFor()
  await summary.getByText('Session breadth · 12 up · 2 down · 0 flat · 1 unavailable').waitFor()
  assert.equal((await page.request.post(fixture + '/release')).status(),200)
  await summary.getByText(/MSFT and AAPL led the breakout screen/).waitFor()
  await summary.getByText(/Stage 2 characteristics/).waitFor()
  await summary.getByText('Review longs',{exact:true}).waitFor()
  await summary.getByText('Some chart assessments are unavailable.').waitFor()
  const overviewText = summary.getByText(/MSFT and AAPL led the breakout screen/)
  const previewText = await overviewText.innerText()
  assert.match(previewText, /^SPY was \$[\d.]+ \([+-][\d.]+% on the session\) on Dec 2 at 1:00 p\.m\. Eastern, with 12 up, 2 down, and 1 unavailable on the watchlist\./)
  assert.match(previewText, /SPY closed the week ending Nov 27.*MSFT and AAPL led the breakout screen with Stage 2 characteristics\.$/)
  for (const symbol of ['MSFT','AAPL']) {
    const chart = report.getByRole('img',{name:symbol+' weekly candlestick chart'})
    await chart.waitFor()
    assert.match(await chart.getAttribute('src'), /^\/api\/decisions\/[a-f0-9-]+\/image$/)
    const colors = await chartColors(chart)
    assert(colors.candles && colors.sma50 > 50 && colors.sma200 > 50, 'Chart contains candles and both plotted SMA lines')
    assert(colors.width200 > colors.width50, 'Assessed PNG plots a thicker 200-day line')
  }
  assert.notEqual(await report.getByRole('img',{name:'MSFT weekly candlestick chart'}).getAttribute('src'),
    await report.getByRole('img',{name:'AAPL weekly candlestick chart'}).getAttribute('src'))
  assert.equal(await report.getByText(/run times|Edit tickers|Next scheduled report/i).count(),0)
  assert.equal(await report.locator('form').count(),1)
  const reportChat = report.getByRole('region', {name:'Report chat'})
  const reportInput = reportChat.getByRole('textbox', {name:'Question about this report'})
  await checkComposer(reportChat, 'Question about this report')
  await checkReportChatColors(reportChat)
  const chatBottom = await reportChat.boundingBox()
  const navTop = (await page.locator('.mobile-nav').boundingBox()).y
  assert(chatBottom.y > 0 && Math.abs(chatBottom.y + chatBottom.height - navTop) <= 2)
  let releaseReportReply
  const heldReportReply = new Promise(resolve => { releaseReportReply = resolve })
  await page.route('**/api/market-analysis/chat', async route => {
    await heldReportReply
    await route.continue()
  }, { times: 1 })
  await reportInput.fill('Which volume reading supported MSFT?')
  await reportInput.press('Enter')
  const reportTyping = reportChat.getByRole('status').filter({ hasText: /Reading the report|Assistant is typing/ })
  try {
    await reportTyping.waitFor()
    const dots = reportTyping.locator('.chat-typing-dot')
    if (await dots.count()) {
      assert.equal(await dots.count(), 3)
      assert.equal(await dots.first().evaluate(dot => getComputedStyle(dot).animationName), 'chat-typing-bounce')
    }
  } finally {
    releaseReportReply()
  }
  await reportChat.getByText('MSFT weekly volume was 2.4 times its prior four-week mean.').waitFor()
  await reportTyping.waitFor({ state: 'detached' })
  await checkReportVoice(reportChat)
  await reportInput.fill('What did the agent decide for it?')
  const reportSend = reportChat.getByRole('button', {name:'Send'})
  await reportSend.tap()
  await reportChat.getByText('The saved MSFT chart decision was long.').waitFor()
  assert.equal(await reportChat.locator('.chat-bubble.incoming strong').textContent(), 'long')
  const toggle = reportChat.getByRole('button', {name:'Collapse replies'})
  assert.equal(await toggle.innerText(), '')
  assert.equal(await toggle.locator('svg').count(), 1)
  assert.equal(await toggle.getAttribute('title'), 'Collapse replies')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await reportChat.locator('.outgoing').first().evaluate(el => getComputedStyle(el).color), 'rgb(0, 0, 0)')
  await checkReportChatColors(reportChat)
  const grip = reportChat.getByRole('separator', {name:'Resize chat height'})
  assert.equal(await grip.evaluate(el => getComputedStyle(el, '::after').content), 'none')
  const replies = reportChat.locator('#report-chat-replies')
  const naturalHeight = (await replies.boundingBox()).height
  await checkReportControl(toggle)
  async function slide(button, opening, height) {
    await replies.evaluate(el => {
      el.heights = [el.offsetHeight]
      el.addEventListener('transitionrun', () => {
        function sample() {
          el.heights.push(el.offsetHeight)
          if (el.getAnimations().length) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }, {once:true})
    })
    await button.tap()
    await page.waitForFunction(([el, height, opening]) => {
      // Reopening recalculates the reply area after voice captions change the frame height.
      const target = opening ? el.querySelector('.analysis-chat-log').offsetHeight : height
      return Math.abs(el.offsetHeight - (opening ? target : 0)) <= 1 &&
        el.heights.some(h => h > 2 && h < target - 2)
    }, [await replies.elementHandle(), height, opening], {timeout:3000}).catch(async error => {
        throw new Error(error.message + ' ' + JSON.stringify(await replies.evaluate(el => ({
          heights: el.heights, open: el.hasAttribute('data-expanded'), height: el.offsetHeight,
          transition: getComputedStyle(el).transition, frames: getComputedStyle(el).gridTemplateRows,
        }))))
      })
  }
  await slide(toggle, false, naturalHeight)
  const expandReplies = reportChat.getByRole('button', {name:'Expand replies'})
  assert.equal(await expandReplies.getAttribute('title'), 'Expand replies')
  assert.equal(await expandReplies.getAttribute('aria-expanded'), 'false')
  await checkReportControl(expandReplies)
  await slide(expandReplies, true, naturalHeight)
  const reopenedHeight = (await replies.boundingBox()).height
  const gripBox = await grip.boundingBox()
  await drag(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2, 0, -76)
  await touch('touchEnd')
  const adjusted = (await replies.boundingBox()).height
  assert(Math.abs(adjusted - reopenedHeight - 76) < 2, 'Upward touch drag increases the replies height')
  await toggle.press('Enter')
  const savedReport = await page.request.get(base + '/api/market-analysis').then(r => r.json())
  assert(savedReport.report.entries.every(row => !row.summary))
  const tickerCalls = async () => (await page.request.get(fixture + '/audit').then(r => r.json())).ticker_summaries
  assert.deepEqual(await tickerCalls(), [])
  const stale = await page.request.post(base + '/api/market-analysis/chat', {data: {
    conversation_id: 'ead9748a-1240-48a4-b74e-cb29784bc02b', revision:savedReport.revision,
    slot:savedReport.report.slot, generated_at:'2000-01-01', question:'Which one?',
  }})
  assert.equal(stale.status(),409)
  const back = button('Back to AI')
  await checkReportControl(back)
  await checkReportControl(gear)
  const [backBox, titleBox, gearBox] = await Promise.all([back.boundingBox(), heading.boundingBox(), gear.boundingBox()])
  assert(backBox.x < titleBox.x && titleBox.x < gearBox.x && Math.abs(backBox.y - gearBox.y) < 1)
  await page.screenshot({path:resolve(process.argv[2],'ranked-rows.png')})
  const lead = cards.first()
  const leadChart = lead.getByRole('img', {name:/weekly candlestick chart with 50-day SMA and 200-day SMA/})
  const thumbnail = await leadChart.boundingBox()
  await checkRowSlide(lead, () => lead.locator('summary').tap(), true)
  const weeklyCutoff = lead.getByText(/^Weekly candles through /)
  await weeklyCutoff.waitFor()
  assert.equal(await weeklyCutoff.locator('time').getAttribute('datetime'), '2026-11-27')
  const setupEvidence = lead.locator('dl[aria-label="Bullish setup evidence"]')
  await setupEvidence.getByText('Weekly breakout · Retest held on close', {exact:true}).waitFor()
  assert.equal(await setupEvidence.getByText('$124.74', {exact:true}).count(), 1)
  assert.equal(await setupEvidence.getByText('$118.26 · range edge', {exact:true}).count(), 1)
  assert.equal(await setupEvidence.getByText('$7.74 per share', {exact:true}).count(), 1)
  await lead.getByRole('status').getByText('Generating ticker summary…').waitFor()
  assert((await page.request.post(fixture + '/release-ticker')).ok())
  await lead.getByText(/The weekly close was above the prior 12-week high/).waitFor()
  await lead.getByText(/above the 50-day SMA .* and above the 200-day SMA/).waitFor()
  await lead.getByText('Long',{exact:true}).waitFor()
  await lead.getByText('Price as of',{exact:true}).waitFor()
  for (const name of ['50-day SMA','200-day SMA']) {
    await lead.locator('.analysis-chart-legend').getByText(name,{exact:true}).waitFor()
    await lead.locator('dt').getByText(name,{exact:true}).waitFor()
  }
  assert.deepEqual(await lead.locator('.analysis-chart-legend .study-key').evaluateAll(keys => keys.map(key => {
    const swatch = getComputedStyle(key, '::before')
    return [key.style.getPropertyValue('--line'), swatch.height, swatch.backgroundImage.startsWith('repeating-linear-gradient')]
  })), [['#3a60d0', '1px', false], ['#2846a8', '2px', true]])
  assert((await leadChart.boundingBox()).width > thumbnail.width * 2)
  await lead.getByText('12K shares · 2.40× prior 4 weeks',{exact:true}).waitFor()
  await page.screenshot({path:resolve(process.argv[2],'expanded-row.png')})
  await lead.screenshot({path:resolve(process.argv[2],'expanded-chart-and-values.png')})
  await checkRowSlide(lead, () => lead.locator('summary').tap(), false)
  assert.equal(await lead.locator('details').getAttribute('open'),null)
  assert.deepEqual((await tickerCalls()).map(call => call.ticker), ['MSFT'])
  const generated = await page.request.get(base + '/api/market-analysis').then(r => r.json())
  assert.deepEqual(generated.report.entries.filter(row => row.summary).map(row => row.ticker), ['MSFT'])
  await cards.last().scrollIntoViewIfNeeded()
  assert.equal(await cards.last().locator('.analysis-card-title strong').innerText(),'PFE')
  assert(await cards.last().getByText('Chart unavailable').isVisible())
  await cards.last().locator('summary').tap()
  assert(await cards.last().getByText('No weekly chart at this cutoff').isVisible())
  assert.equal(await cards.last().locator('dd').getByText('Unavailable',{exact:true}).count(),2)
  await cards.last().locator('summary').tap()
  assert.equal((await gear.boundingBox()).y,gearBox.y)
  await report.locator('.analysis-scroll').evaluate(el=>el.scrollTo(0,0))
  assert.equal(await page.locator('.watch-group:visible').count(),0)
  const market = page.getByRole('heading', {name:'Market',exact:true})
  for (const width of [390, 320]) {
    await page.setViewportSize({width,height:844})
    assert(await overviewText.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth))
    await page.waitForFunction(targetWidth => {
      const [first, second] = [...document.querySelectorAll('#market-analysis-panel .analysis-stock')]
        .slice(0, 2).map(el => el.getBoundingClientRect())
      return first && second && first.x === second.x && first.bottom < second.y && second.right <= targetWidth
    }, width)
    if (width === 320) {
      await lead.locator('summary').tap()
      await lead.locator('details:not([data-animating])').waitFor()
      const plot = await leadChart.boundingBox()
      const first = await cards.first().boundingBox()
      assert(plot.width > first.width * .85 && plot.x + plot.width <= width)
      await lead.locator('summary').tap()
      await report.locator('.analysis-scroll').evaluate(el=>el.scrollTo(0,0))
    }
    await drag(width - 8, 280, -110)
    await touch('touchEnd')
    assert(await report.isVisible(), 'A swipe from the right edge keeps the report open')
    await drag(8, 280, 110)
    assert(await report.isVisible(), 'The report stays open until the swipe is released')
    await touch('touchEnd')
    await link.waitFor({timeout:2500})
    assert.equal(await nav('AI').getAttribute('aria-current'), 'page')
    assert(await link.evaluate(el => el === document.activeElement))
    assert.equal(await fullPreview(link), previewText)
    const savedReply = chat.getByText(reply, {exact:true})
    const openTranscript = !await savedReply.isVisible()
    const chatToggle = chat.getByRole('button', {name:'Desk Assistant', exact:true})
    if (openTranscript) await chatToggle.click()
    await savedReply.waitFor()
    if (openTranscript) await chatToggle.click()
    if (width === 390) await page.screenshot({path:resolve(process.argv[2],'ai-phone.png'), animations:'disabled'})
    if (width === 320) {
      await link.tap()
      await report.waitFor()
      await nav('AI').tap()
      await link.waitFor()
    }
    await nav('Watchlist').tap()
    await market.waitFor({timeout:2500})

    if (width === 390) {
      const desk = page.locator('#desk')
      await button('Expand all sectors').tap()
      await desk.evaluate(el => {
        el.addEventListener('scrollend', () => { el.dataset.scrollFinished = 'true' }, {once:true})
      })
      await drag(width-20,420,0,-125)
      await touch('touchEnd')
      await page.waitForFunction(el => el.dataset.scrollFinished && el.scrollTop > 0,
        await desk.elementHandle(), {timeout:2500})
      assert.equal(await nav('Watchlist').getAttribute('aria-current'), 'page')
      await desk.evaluate(el => { el.scrollTop = 0 })
    }
    const group = page.getByRole('region',{name:'Market',exact:true})
    const row = group.locator('tbody tr').first()
    const bounds = await row.boundingBox()
    const rowY = Math.round(bounds.y + bounds.height / 2)
    if (width === 320) {
      // Make room for a horizontal scroll even when fixture quotes are short.
      await group.evaluate(el => {
        el.querySelector('table').style.minWidth = '430px'
        el.addEventListener('scrollend', () => { el.dataset.scrollFinished = 'true' }, {once:true})
      })
      await drag(width-65,rowY,-100)
      await touch('touchEnd')
      // Chromium treats the first touch during momentum as a stop for the native scroll.
      await page.waitForFunction(el => el.dataset.scrollFinished && el.scrollLeft > 0,
        await group.elementHandle(), {timeout:2500})
    }
    await drag(width-20,rowY,-110)
    assert(await market.isVisible(), 'Watchlist must stay open until release')
    await touch('touchEnd')
    await ticker.waitFor({timeout:2500})
    assert.equal(await ticker.inputValue(), 'MSFT')
    assert.equal(await nav('Chart').getAttribute('aria-current'), 'page')
    assert.equal(await page.evaluate(() => sessionStorage.getItem('arbitrade.mobile.tab')), 'chart')
    await nav('AI').tap()
    await link.tap()
    await report.waitFor()
  }
  await page.setViewportSize({width:390,height:844})
  await gear.tap()
  assert.equal(await gear.getAttribute('aria-expanded'),'true')
  assert.equal(await cards.count(),0)
  assert.equal(await page.getByLabel('Run time 1',{exact:true}).inputValue(),'10:00')
  await checkSettingsFit(page)
  await page.setViewportSize({width:320,height:568})
  await checkSettingsFit(page)
  await page.setViewportSize({width:390,height:844})
  await page.screenshot({path:resolve(process.argv[2],'settings.png')})
  const tickerField = page.getByRole('textbox', {name:'Tickers to include',exact:true})
  const pills = report.locator('.analysis-ticker-pill > span')
  const groupPicker = page.getByLabel('Add from watchlist', {exact:true})
  const addGroup = button('Add group')
  assert.equal(await pills.count(), 15)
  assert.equal(await tickerField.inputValue(), '')
  assert.equal(await tickerField.getAttribute('placeholder'), null)
  assert.equal(await tickerField.evaluate(el => getComputedStyle(el).fontSize), '16px')
  assert.equal(await pills.first().evaluate(el => getComputedStyle(el).fontSize), '11px')
  await tickerField.focus()
  assert.deepEqual(await tickerField.evaluate(el => [getComputedStyle(el).outlineStyle,
    getComputedStyle(el).borderTopWidth, getComputedStyle(el.parentElement).borderTopColor]), ['none', '0px', 'rgb(52, 114, 144)'])
  const initialPills = await pills.allTextContents()
  const alphabetical = entries => entries.toSorted((a, b) => a.split('/')[0].localeCompare(b.split('/')[0], 'en-US'))
  const savedSettings = await page.request.get(base+'/api/market-analysis').then(r=>r.json())
  assert.deepEqual(initialPills, alphabetical(savedSettings.tickers))
  assert(await groupPicker.getByRole('option', {name:'Starred (no eligible tickers)'}).isDisabled())
  const importStars = await page.request.post(new URL('/api/starred-charts/import', page.url()).href, {
    data: ['IBM', 'TGT', '^GSPC'],
  })
  assert(importStars.ok())
  await groupPicker.locator('option[value=starred]:enabled').waitFor({state:'attached'})
  await groupPicker.selectOption('starred')
  await addGroup.tap()
  assert.deepEqual(await pills.allTextContents(), alphabetical([...initialPills, 'IBM']))
  await addGroup.tap()
  await report.getByText('All available tickers from Starred are already included.', {exact:true}).waitFor()
  await groupPicker.selectOption('sector-etfs')
  await addGroup.tap()
  const withEtfs = [...initialPills, 'IBM', ...roster.sectors.map(group => group.symbol)]
  assert.deepEqual(await pills.allTextContents(), alphabetical(withEtfs))
  const financials = roster.sectors.find(group => group.symbol === 'XLF')
  await groupPicker.selectOption(financials.symbol)
  await addGroup.tap()
  const members = financials.stocks.map(stock => stock.symbol).filter(symbol => !withEtfs.includes(symbol))
  assert.deepEqual(await pills.allTextContents(), alphabetical([...withEtfs, ...members]))
  await tickerField.fill(Array.from({length:50 - withEtfs.length - members.length}, (_, index) => `TEST${index}`).join(' '))
  await tickerField.press('Enter')
  await groupPicker.selectOption('benchmarks')
  await addGroup.tap()
  await report.getByText('This group would exceed 50 tickers. Remove some tickers and try again.', {exact:true}).waitFor()
  assert.equal(await pills.count(), 50)
  for (let i = 0; i < 14; i++) await button('Add time').tap()
  const crowded = await checkSettingsFit(page, false)
  assert(crowded.tickerOverflow > 0 && crowded.scheduleOverflow > 0)
  await page.getByLabel('Run time 17', {exact:true}).fill('17:10')
  await button('Remove run time 17').tap()
  assert.equal(await page.getByLabel('Run time 17', {exact:true}).count(), 0)
  await checkSettingsFit(page, false)
  await button('Cancel').tap()
  await gear.tap()
  assert.deepEqual(await pills.allTextContents(), initialPills)
  await tickerField.fill('ibm')
  await tickerField.press('Enter')
  assert.deepEqual(await pills.allTextContents(), alphabetical([...initialPills, 'IBM']))
  assert.equal(await tickerField.inputValue(), '')
  assert.equal(await gear.getAttribute('aria-expanded'), 'true')
  await tickerField.fill('ibm/xlf')
  await tickerField.press('Enter')
  await report.getByRole('alert').filter({hasText:'Each ticker can appear only once.'}).waitFor()
  assert.equal(await pills.count(), 16)
  await tickerField.fill('^GSPC')
  await tickerField.press('Enter')
  await report.getByRole('alert').filter({hasText:'Enter a ticker like AAPL or a pair like TGT/XLP.'}).waitFor()
  await tickerField.fill('')
  for (const ticker of await pills.allTextContents()) await button(`Remove ${ticker}`).tap()
  assert.equal(await pills.count(), 0)
  assert(await tickerField.evaluate(el => el === document.activeElement))
  await button('Save').tap()
  await report.getByRole('alert').filter({hasText:'Include at least one ticker.'}).waitFor()
  await tickerField.fill('tgt/xlp, ibm')
  await tickerField.press('Enter')
  assert.deepEqual(await pills.allTextContents(), ['IBM', 'TGT/XLP'])
  await button('Remove IBM').tap()
  assert.deepEqual(await pills.allTextContents(), ['TGT/XLP'])
  await tickerField.fill('ibm')
  await tickerField.press('Enter')
  await button('Remove run time 3').tap()
  await button('Add time').tap()
  await page.getByLabel('Run time 3',{exact:true}).fill('10:00')
  await button('Save').tap()
  await report.getByText('Use a different time for each run.',{exact:true}).waitFor()
  await page.getByLabel('Run time 2',{exact:true}).fill('12:58')
  await page.getByLabel('Run time 3',{exact:true}).fill('16:22')
  await button('Save').tap()
  await cards.locator('strong').filter({hasText:/^IBM$/}).waitFor()
  await summary.getByText(/with 2 up and 0 down on the watchlist\..*Their weekly charts still lack a confirmed breakout\./).waitFor()
  await summary.getByText('Wait',{exact:true}).waitFor()
  await cards.locator('summary').filter({hasText:'TGT'}).tap()
  await report.locator('.analysis-evidence').getByText('XLP',{exact:true}).waitFor()
  await cards.filter({hasText:'TGT'}).getByText(/The weekly close was below the prior 12-week high/).waitFor()
  const state = await page.request.get(base+'/api/market-analysis').then(r=>r.json())
  assert.equal(await reportChat.getByRole('log', {includeHidden:true}).count(),0)
  assert.deepEqual(state.tickers,['TGT/XLP','IBM'])
  assert.deepEqual(state.times,['10:00','12:58','16:22'])
  assert.equal(state.report.analysis.status,'ready')
  assert.equal(state.report.analysis.recommendation,'wait')
  assert.equal(state.report.entries.length,2)
  assert(state.report.entries.every(row=>row.quote.price===144 && row.week==='2026-11-27' &&
    row.quote.as_of==='2026-12-02T12:55:00-05:00' && row.preview.length===26 && row.preview.at(-1).time==='2026-11-27'))
  assert((await report.innerText()).includes('$144.00'))
  assert.equal(state.report.slot,'2026-12-02T12:58:00-05:00')
  assert.equal((await page.request.put(base+'/api/market-analysis/tickers',{data:{tickers:['TGT/XYZ']}})).status(),422)
  assert.equal((await page.request.put(base+'/api/market-analysis/settings',{data:{tickers:['IBM'],times:['25:00']}})).status(),422)
  await back.tap()
  assert.equal(await link.getByText('New report').count(),0)
  await page.reload()
  await link.waitFor()
  await link.tap()
  await gear.tap()
  assert.deepEqual(await pills.allTextContents(), ['IBM', 'TGT/XLP'])
  assert.equal(await tickerField.inputValue(), '')
  assert.equal(await page.getByLabel('Run time 2',{exact:true}).inputValue(),'12:58')
  await button('Back to report').tap()
  await cards.first().waitFor()
  await summary.getByText('Wait',{exact:true}).waitFor()
  const targetRow = cards.filter({has: page.locator('.analysis-card-title strong').filter({hasText:/^TGT$/})})
  await targetRow.locator('summary').tap()
  await targetRow.getByText(/The weekly close was below the prior 12-week high/).waitFor()
  assert.deepEqual((await tickerCalls()).map(call => call.ticker), ['MSFT', 'TGT'])
  await targetRow.locator('summary').tap()
  const missingChart = '/api/decisions/fixture-missing/image'
  const reportRoute = '**/api/market-analysis'
  await page.route('**' + missingChart, route => route.fulfill({ status: 404 }))
  await page.route(reportRoute, async route => {
    const response = await route.fetch()
    const body = await response.json()
    for (const row of body.report?.entries ?? []) {
      if (row.chart_decision?.image_url) row.chart_decision.image_url = missingChart
    }
    await route.fulfill({ response, json: body })
  })
  // Use a fresh URL so Chromium cannot reuse the previously decoded image.
  await page.reload()
  await link.tap()
  const fallback = cards.first().getByRole('img', {name:/weekly candlestick chart with 50-day SMA and 200-day SMA/})
  await cards.first().locator('img[src^="data:image/png"]').waitFor()
  const fallbackColors = await chartColors(fallback)
  assert(fallbackColors.candles && fallbackColors.sma50 > 20 && fallbackColors.sma200 > 50,
    'Local fallback contains candles and both plotted SMA lines: ' + JSON.stringify(fallbackColors))
  await checkPreviewWidths()
  await page.unroute('**' + missingChart)
  await page.unroute(reportRoute)
  await page.route(reportRoute, async route => {
    const response = await route.fetch()
    const body = await response.json()
    for (const row of body.report?.entries ?? []) delete row.chart_decision?.image_style
    await route.fulfill({response, json:body})
  })
  await page.reload()
  await link.tap()
  await cards.first().locator('img[src^="data:image/png"]').waitFor()
  const olderReportColors = await chartColors(fallback)
  assert(olderReportColors.sma50 > 20 && olderReportColors.sma200 > 50, 'Older report plots both SMA colors')
  await checkPreviewWidths()
  const audit = await page.request.get(fixture + '/audit').then(response=>response.json())
  assert.equal(audit.decisions.length,16)
  assert.equal(audit.saved.length,16)
  assert(audit.saved.every(row=>!row.eligible))
  const aapl = audit.saved.find(row=>row.ticker==='AAPL')
  assert.equal(aapl.model_choice, 'long')
  assert.equal(aapl.choice, 'wait')
  assert.equal(audit.saved.find(row=>row.ticker==='AMZN').model_choice, 'short')
  assert.equal(audit.saved.find(row=>row.ticker==='AMZN').choice, 'wait')
  assert.equal(audit.saved.find(row=>row.ticker==='MSFT').evidence.stock_daily.as_of, '2026-12-01T21:00:00+00:00')
  assert.deepEqual(audit.summaries.map(run=>[run.tickers.length,run.assessed.length]),[[15,14],[2,2]])
  assert.equal(audit.reports[0].summary, 'Most watched stocks advanced and SPY’s weekly trend was supportive. ' +
    'MSFT and AAPL led the breakout screen with Stage 2 characteristics. AMZN and NVDA weakened during the session.')
  assert(state.report.entries.every(entry=>audit.saved.some(row=>row.id===entry.chart_decision.id && row.ticker===entry.ticker)))
  await page.unroute('**/api/market-analysis')

  const current = () => page.request.get(base + '/api/market-analysis').then(response => response.json())
  const prepare = async (fail = false) => {
    const response = await page.request.post(fixture + '/manual?fail=' + fail)
    assert(response.ok())
    return (await response.json()).cutoff
  }
  const run = report.getByRole('button', {name:'Run fresh analysis',exact:true})
  const running = report.getByText('Running fresh market analysis…', {exact:true})
  const updated = report.getByText('Market analysis updated.', {exact:true})
  const requestRun = async () => {
    const accepted = page.waitForResponse(response => response.url() === base + '/api/market-analysis/run')
    await run.tap()
    assert.equal((await accepted).status(),202)
  }
  await page.setViewportSize({width:320,height:844})
  await run.scrollIntoViewIfNeeded()
  const [runBox, lastBox] = await Promise.all([run.boundingBox(), cards.last().boundingBox()])
  assert(runBox.y > lastBox.y + lastBox.height && runBox.height >= 44 && runBox.x + runBox.width <= 320)
  assert.equal(await run.evaluate(el => getComputedStyle(el).backgroundColor),'rgb(170, 219, 241)')
  assert.equal(await run.evaluate(el => getComputedStyle(el).color),'rgb(23, 62, 82)')
  await page.screenshot({path:resolve(process.argv[2],'run-fresh-analysis.png')})

  const firstCutoff = await prepare()
  await requestRun()
  await running.waitFor()
  assert(await run.isDisabled())
  assert.equal((await current()).report.slot,state.report.slot)
  assert((await page.request.post(base + '/api/market-analysis/run')).ok())
  await page.reload()
  await link.waitFor()
  await link.tap()
  await running.waitFor()
  assert(await run.isDisabled())
  assert((await page.request.post(fixture + '/release')).ok())
  await updated.waitFor()
  assert(await run.isEnabled())
  await report.getByText('Dec 2 at 1:08 p.m.',{exact:true}).waitFor()
  assert((await report.innerText()).includes('$999.00'))
  assert.equal((await current()).report.slot,firstCutoff)

  await prepare(true)
  await requestRun()
  await report.getByRole('alert').getByText('Market analysis failed. Try again.').waitFor()
  assert(await run.isEnabled())
  assert.equal((await current()).report.slot,firstCutoff)
  const latestCutoff = await prepare()
  await requestRun()
  await running.waitFor()
  assert((await page.request.post(fixture + '/release')).ok())
  await updated.waitFor()
  const latest = await current()
  assert.equal(latest.report.slot,latestCutoff)
  assert.equal(latest.report.trigger,'manual')
  assert.equal(latest.report.analysis.status,'ready')
  assert(latest.report.entries.every(row => !row.summary))
  assert((await report.innerText()).includes('$950.00'))
  assert.deepEqual(latest.tickers,state.tickers)
  assert.deepEqual(latest.times,state.times)
  assert.equal(latest.revision,state.revision)
  assert.equal(latest.due,state.due)
  assert.equal(latest.next,state.next)
  const finalAudit = await page.request.get(fixture + '/audit').then(response=>response.json())
  assert.deepEqual(finalAudit.reports.map(row=>row.slot),[...audit.reports.map(row=>row.slot),firstCutoff,latestCutoff])
  assert.deepEqual(finalAudit.summaries.slice(2).map(row=>row.cutoff),[firstCutoff,latestCutoff])
  assert.deepEqual(finalAudit.decisions.slice(16).sort(),['IBM','IBM','TGT','TGT'])
  assert(finalAudit.saved.every(row=>!row.eligible))
  const desktop = await browser.newPage({viewport:{width:1280,height:760}})
  desktop.on('pageerror', e=>errors.push(e.message))
  await desktop.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Test microphone denied', 'NotAllowedError') }
  })
  await desktop.route('**/api/voice/decisions', route=>route.fulfill({json:[]}))
  await desktop.route('**/api/market-analysis', async route => {
    const response = await route.fetch()
    const body = await response.json()
    for (const row of body.report?.entries ?? []) {
      if (row.chart_decision) delete row.chart_decision.image_url
      if (row.ticker === 'TGT') {
        for (const key of ['daily_evidence', 'weekly_evidence', 'relative_pct', 'relative_to_market_pct', 'resistance', 'quote']) {
          delete row[key]
        }
      }
    }
    await route.fulfill({response, json:body})
  })
  await desktop.goto(base)
  const desktopChrome = () => desktop.evaluate(() => [
    '.masthead', '.masthead .mode-select', '.masthead .paper-entry', '.rail-heading', '.collapse-rail',
    '.market-desk', '.ticker-form input', '#timeframe button[aria-pressed="true"]', '.chart',
  ].map(selector => {
    const style = getComputedStyle(document.querySelector(selector))
    return [style.backgroundColor, style.color, style.borderColor]
  }))
  const originalChrome = await desktopChrome()
  const tabUnderline = tab => tab.evaluate(el => {
    const style = getComputedStyle(el, '::after')
    return [style.backgroundColor, style.height]
  })
  assert.deepEqual(await tabUnderline(desktop.getByRole('tab', {selected:true})), ['rgb(197, 225, 210)', '3px'])
  const desktopAI = desktop.getByRole('tab', {name:'AI', exact:true})
  await desktopAI.click()
  const desktopCard = desktop.getByRole('button', {name:'Market analysis', exact:true})
  await desktopCard.getByText('As of Dec 2 at 1:10 p.m.', {exact:true}).waitFor()
  await desktop.locator('.rail-track').evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)))
  const desktopOverview = await fullPreview(desktopCard)
  assert.deepEqual(await desktopChrome(), originalChrome)
  const desktopSurfaces = await desktop.locator('.study-rail, .rail-ai, .market-analysis-card, .chart-chat, .decision-research')
    .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor))
  assert.deepEqual(desktopSurfaces, [
    'rgb(8, 76, 61)', 'rgb(121, 174, 209)', 'rgb(255, 253, 248)', 'rgb(255, 254, 250)', 'rgb(8, 76, 61)',
  ])
  assert.equal(await desktopAI.getAttribute('aria-selected'), 'true')
  assert.deepEqual(await tabUnderline(desktopAI), ['rgb(170, 219, 241)', '3px'])
  const facets = desktop.locator('.pane-ai .desktop-ai-facets')
  await facets.waitFor()
  const sampleFacets = el => {
    const ctx = el.getContext('2d')
    return [17, 34, 51, 68, 85, 102, 119].map((x, i) =>
      Array.from(ctx.getImageData(x, 21 + i * 73, 1, 1).data))
  }
  const firstFacets = await facets.evaluate(sampleFacets)
  await desktop.waitForFunction(first => {
    const ctx = document.querySelector('.pane-ai .desktop-ai-facets').getContext('2d')
    return first.some((rgba, i) => ctx.getImageData(17 + i * 17, 21 + i * 73, 1, 1)
      .data.some((channel, j) => channel !== rgba[j]))
  }, firstFacets)
  await desktop.screenshot({path:resolve(process.argv[2],'ai-desktop.png')})
  await desktop.keyboard.press('Tab')
  await desktop.keyboard.press('Shift+Tab')
  assert(await desktopAI.evaluate(el => el.matches(':focus-visible')))
  assert.deepEqual(await tabUnderline(desktopAI), ['rgb(255, 255, 255)', '5px'])
  const drawer = desktop.locator('#market-analysis-view')
  const reportFacets = drawer.locator('.desktop-ai-facets')
  const railWidth = (await desktop.locator('.study-rail').boundingBox()).width
  const originalStrip = await desktop.locator('.rail-heading').evaluate(el => ({
    height: el.getBoundingClientRect().height,
    color: getComputedStyle(el).backgroundColor,
  }))
  const chart = desktop.locator('.market-desk .chart')
  const chartBounds = await chart.boundingBox()
  const measureSlide = () => drawer.evaluate(el => {
    el.slideFrames = []
    function startSlide(event) {
      if (event.target !== el || event.propertyName !== 'width') return
      el.removeEventListener('transitionrun', startSlide)
      function sample() {
        const report = el.querySelector('.market-analysis-page')
        const extension = getComputedStyle(el, '::after')
        const facets = el.querySelector('.desktop-ai-facets')
        const railFacets = document.querySelector('.pane-ai .desktop-ai-facets')
        const [pattern, railPattern] = [facets, railFacets].map(canvas => {
          const bounds = canvas.getBoundingClientRect()
          return { x: bounds.x, y: bounds.y, scale: bounds.width / canvas.width,
            pixel: canvas.getContext('2d').getImageData(82, 202, 1, 1).data.join() }
        })
        const outgoing = el.querySelector('.analysis-outgoing-cards')
        const incoming = report?.querySelector('.analysis-scroll')
        el.slideFrames.push({
          width: el.getBoundingClientRect().width,
          green: extension.backgroundColor,
          extensionWidth: parseFloat(extension.width),
          tabOpacity: Number(getComputedStyle(document.querySelector('.rail-tabs')).opacity),
          report: report ? Number(getComputedStyle(report).opacity) : 0,
          sameFrame: pattern.pixel === railPattern.pixel && Math.abs(pattern.scale - railPattern.scale) < .001 &&
            Math.abs(pattern.x - railPattern.x) < 1 && Math.abs(pattern.y - railPattern.y) < 1,
          facetWidth: facets.getBoundingClientRect().width,
          outgoing: outgoing ? Number(getComputedStyle(outgoing).opacity) : 0,
          outgoingX: outgoing ? new DOMMatrix(getComputedStyle(outgoing).transform).m41 : 0,
          incomingX: incoming ? new DOMMatrix(getComputedStyle(incoming).transform).m41 : 0,
        })
        if (el.getAnimations().length) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }
    el.addEventListener('transitionrun', startSlide)
  })
  const drawerWidth = 1280 * .7
  const checkSlide = async (from, to) => {
    await desktop.waitForFunction(([start, end]) => {
      const drawer = document.querySelector('#market-analysis-view')
      return Math.abs(drawer.getBoundingClientRect().width - end) < .5 &&
        drawer.slideFrames.some(({width}) => width > Math.min(start, end) + 10 && width < Math.max(start, end) - 10)
    }, [from, to])
  }
  await measureSlide()
  await desktopCard.press('Enter')
  const desktopReport = desktop.getByRole('region', {name:'Market Analysis', exact:true})
  await desktopReport.waitFor()
  await desktopReport.getByRole('region', {name:'Market summary'}).getByText(desktopOverview, {exact:true}).waitFor()
  await checkSlide(railWidth, drawerWidth)
  await drawer.evaluate(el => Promise.all(el.getAnimations({ subtree: true })
    .filter(animation => ['width', 'opacity'].includes(animation.transitionProperty))
    .map(animation => animation.finished)))
  assert.equal((await drawer.boundingBox()).x, 0)
  const slideFrames = await drawer.evaluate(el => el.slideFrames)
  assert(slideFrames.every(frame => frame.green === originalStrip.color &&
    Math.abs(frame.extensionWidth - (frame.width - railWidth)) < .1))
  assert(slideFrames.some(frame => frame.width > railWidth + 10 && frame.width < drawerWidth - 10 &&
    frame.tabOpacity > 0 && frame.tabOpacity < 1 && frame.report > 0 && frame.report < 1),
    'The green strip extends as the tabs and report crossfade')
  assert(slideFrames.every(frame => frame.sameFrame && frame.facetWidth > frame.width) &&
    new Set(slideFrames.map(frame => frame.facetWidth)).size === 1,
    'The drawer clips a fixed-scale expansion of the same animated frame')
  assert(slideFrames.some(frame => frame.outgoing > .25 && frame.outgoingX > 1 && frame.incomingX > 1 && frame.report > 0),
    'The AI cards slide out while the report cards are already sliding in')
  await drawer.locator('.analysis-outgoing-cards').waitFor({state:'detached'})
  const drawerBox = await drawer.boundingBox()
  const facetBox = await reportFacets.boundingBox()
  assert(Math.abs(facetBox.y - (drawerBox.y + originalStrip.height - 10)) < .1)
  assert(Math.abs(facetBox.height - (drawerBox.height - originalStrip.height + 10)) < .1)
  assert(await reportFacets.evaluate(el => el.height >= Math.floor(el.getBoundingClientRect().height)))
  assert.equal(await desktop.locator('.masthead').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(242, 225, 190)')
  const reportBox = await desktopReport.boundingBox()
  const reportContent = desktopReport.getByRole('region', {name:'Report content'})
  const scrollBox = await reportContent.boundingBox()
  const resizeBox = await drawer.getByRole('separator', {name:'Resize Market Analysis width'}).boundingBox()
  assert(Math.abs(scrollBox.x + scrollBox.width - resizeBox.x) < .1)
  assert(Math.abs(resizeBox.x + resizeBox.width - (drawerBox.x + drawerBox.width)) < .1)
  const header = desktopReport.locator('.analysis-header')
  const headerBox = await header.boundingBox()
  assert.equal(headerBox.x, drawerBox.x)
  assert.equal(headerBox.y, drawerBox.y)
  assert.equal(headerBox.width, drawerBox.width)
  assert.equal(scrollBox.y, headerBox.y + headerBox.height)
  const strip = await header.evaluate(el => ({
    height: el.getBoundingClientRect().height,
    color: getComputedStyle(el).backgroundColor,
  }))
  assert.deepEqual(strip, { height: originalStrip.height - 10, color: originalStrip.color })
  assert.deepEqual(await desktopReport.locator('.analysis-header .analysis-icon').evaluateAll(icons =>
    icons.map(icon => getComputedStyle(icon).color)), ['rgb(250, 248, 242)', 'rgb(250, 248, 242)'])
  assert.equal(await desktopReport.locator('.analysis-header h2').evaluate(el => getComputedStyle(el).fontSize), '21px')
  const backgrounds = () => desktop.evaluate(() => [
    getComputedStyle(document.querySelector('.pane-ai .rail-ai')).background,
    getComputedStyle(document.querySelector('#market-analysis-view'), '::before').background,
  ])
  const colors = await backgrounds()
  assert.equal(colors[0], colors[1])
  const gradient = await desktop.addStyleTag({content: ':root { --desktop-ai-background: linear-gradient(120deg, #79aed1, #e0f1f9); }'})
  const gradientBackgrounds = await backgrounds()
  assert(gradientBackgrounds[0].includes('linear-gradient') && gradientBackgrounds.every(value => value === gradientBackgrounds[0]))
  await gradient.evaluate(el => el.remove())
  assert.deepEqual(await chart.boundingBox(), chartBounds)
  assert(chartBounds.x + chartBounds.width > drawerWidth)
  assert(await desktopReport.getByRole('heading', {name:'Market Analysis', exact:true}).evaluate(el => el === document.activeElement))
  const desktopPreview = desktopReport.locator('.analysis-stock').first().locator('img[src^="data:image/png"]')
  await desktopPreview.waitFor()
  assert((await chartColors(desktopPreview)).candles > 0)
  const tickerRow = ticker => desktopReport.locator('.analysis-stock').filter({has:desktop.getByText(ticker,{exact:true})})
  const ibm = tickerRow('IBM')
  const ibmData = latest.report.entries.find(row => row.ticker === 'IBM')
  const metrics = ibm.locator('.analysis-row-metrics')
  assert.deepEqual(await metrics.locator('dt').allTextContents(), ['13w vs SPY', 'Weekly vol. vs 4w', 'Breakout level', 'Close vs 50/200D'])
  assert.deepEqual(await metrics.locator('dd').allTextContents(), [
    '0.00%', '0.80×', '$' + ibmData.resistance.toFixed(2), 'Above both',
  ])
  assert.equal(await ibm.locator('.analysis-sector').innerText(), ibmData.sector)
  const sessionMove = ibm.locator('.analysis-session-change strong')
  assert.equal(await sessionMove.innerText(), '+' + ibmData.quote.change_pct.toFixed(2) + '%')
  assert(await sessionMove.evaluate(el => el.classList.contains('analysis-up')))
  const tgt = tickerRow('TGT')
  assert.deepEqual(await tgt.locator('.analysis-row-metrics dd').allTextContents(), Array(4).fill('—'))
  assert.equal(await tgt.locator('.analysis-session-change strong').innerText(), '—')
  await checkRowSlide(ibm, () => ibm.locator('summary').click(), true)
  const leadBlock = ibm.locator('.analysis-detail-lead')
  await leadBlock.waitFor()
  const [frame, plot, paragraph, details] = await Promise.all([leadBlock, leadBlock.locator('.analysis-chart'),
    leadBlock.locator('.analysis-ticker-summary'), ibm.locator('.analysis-chart-decision')].map(el => el.boundingBox()))
  assert(Math.abs(plot.width / frame.width - .45) < .005 && plot.x + plot.width <= paragraph.x)
  assert(Math.abs(plot.y - paragraph.y) < 2 && details.y >= frame.y + frame.height)
  await checkRowSlide(ibm, () => ibm.locator('summary').press('Enter'), false)
  await checkRowSlide(ibm, () => ibm.locator('summary').press('Space'), true)
  const desktopConversation = desktopReport.getByRole('region', {name:'Report chat'})
  const desktopChat = await desktopConversation.boundingBox()
  assert(Math.abs(desktopChat.y + desktopChat.height - desktop.viewportSize().height) <= 2)
  assert(desktopChat.height <= 100)
  await checkComposer(desktopConversation, 'Question about this report')
  const mastheadParchment = await desktop.locator('.masthead').evaluate(el => getComputedStyle(el).backgroundColor)
  assert.equal(mastheadParchment, 'rgb(242, 225, 190)')
  await checkReportChatColors(desktopConversation)
  await desktop.route('**/api/market-analysis/chat', route => route.fulfill({json:{answer:'Saved report reply.'}}))
  await desktopConversation.getByRole('textbox').fill('What did the report find?')
  const desktopSend = desktopConversation.getByRole('button', {name:'Send'})
  await desktop.keyboard.press('Tab')
  await desktopSend.focus()
  assert(await desktopSend.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid'))
  await desktopSend.click()
  await desktopConversation.getByText('Saved report reply.', {exact:true}).waitFor()
  const desktopCollapse = desktopConversation.getByRole('button', {name:'Collapse replies'})
  await desktopConversation.locator('#report-chat-replies').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  await checkReportControl(desktopCollapse, {mouse:true})
  await desktopCollapse.click()
  const desktopExpand = desktopConversation.getByRole('button', {name:'Expand replies'})
  await checkReportControl(desktopExpand, {mouse:true})
  await desktopExpand.press('Enter')
  await desktopCollapse.waitFor()
  await desktopConversation.locator('#report-chat-replies').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const expandedChatBox = await desktopConversation.boundingBox()
  const checkScrollFrame = async () => {
    assert.deepEqual(await header.boundingBox(), headerBox)
    assert.deepEqual(await desktopConversation.boundingBox(), expandedChatBox)
    assert.equal(await desktopReport.evaluate(el => el.scrollTop), 0)
    assert.equal(await desktop.evaluate(() => window.scrollY), 0)
  }
  await reportContent.focus()
  await desktop.keyboard.press('Home')
  await reportContent.evaluate(el => el.scrollTo(0, 0))
  await desktop.mouse.move(scrollBox.x + 40, scrollBox.y + 40)
  await desktop.mouse.wheel(0, -4500)
  await desktop.screenshot({path:resolve(process.argv[2], 'market-analysis-scroll-top.png')})
  assert.equal(await reportContent.evaluate(el => el.scrollTop), 0)
  await checkScrollFrame()
  const runButton = reportContent.getByRole('button', {name:'Run fresh analysis'})
  await runButton.scrollIntoViewIfNeeded()
  assert(await reportContent.evaluate(el => el.scrollTop > 0))
  await desktop.mouse.wheel(0, 4500)
  await desktop.waitForFunction(() => {
    const scroll = document.querySelector('.analysis-scroll')
    return Math.abs(scroll.scrollTop - (scroll.scrollHeight - scroll.clientHeight)) < 1
  })
  await desktop.mouse.wheel(0, 4500)
  await desktop.screenshot({path:resolve(process.argv[2], 'market-analysis-scroll-bottom.png')})
  await checkScrollFrame()
  const desktopRunBox = await runButton.boundingBox()
  assert(desktopRunBox.y + desktopRunBox.height <= expandedChatBox.y)
  await reportContent.evaluate(el => el.scrollTo(0, 0))
  const scrollbarWidth = await reportContent.evaluate(el => el.offsetWidth - el.clientWidth)
  assert.equal(scrollbarWidth, 8)
  const thumb = { x: Math.floor(resizeBox.x - scrollbarWidth / 2), y: Math.floor(scrollBox.y + 8), width: 1, height: 1 }
  async function paintedThumb() {
    const pixel = await desktop.screenshot({clip: thumb})
    return desktop.evaluate(async png => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + png
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), {width: 1, height: 1})
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3)
    }, pixel.toString('base64'))
  }
  const hoverColor = [83, 117, 133]
  await desktop.mouse.move(reportBox.x + 40, reportBox.y + 140)
  assert.notDeepEqual(await paintedThumb(), hoverColor)
  await desktop.mouse.move(resizeBox.x + resizeBox.width / 2, reportBox.y + 140)
  assert.notDeepEqual(await paintedThumb(), hoverColor)
  await desktop.mouse.move(thumb.x, thumb.y)
  assert.deepEqual(await paintedThumb(), hoverColor)
  const desktopGear = desktopReport.getByRole('button', {name:'Market analysis settings'})
  const desktopBack = desktopReport.getByRole('button', {name:'Back to AI', exact:true})
  await checkReportControl(desktopGear, {mouse:true})
  await checkReportControl(desktopBack, {mouse:true})
  await desktopGear.click()
  await desktopReport.getByRole('heading', {name:'Settings', exact:true}).waitFor()
  await checkSettingsFit(desktop)
  assert.equal(await desktopReport.evaluate(el => el.scrollTop), 0)
  assert.equal(await desktopReport.getByRole('textbox', {name:'Tickers to include',exact:true})
    .evaluate(el => getComputedStyle(el).fontSize), '13px')
  const removePill = desktopReport.getByRole('button', {name:'Remove IBM', exact:true})
  const removeBackground = () => removePill.evaluate(el => getComputedStyle(el).backgroundColor)
  const idleBackground = await removeBackground()
  await removePill.hover()
  assert.equal(await removeBackground(), idleBackground)
  await desktop.keyboard.press('Escape')
  assert(await desktopGear.evaluate(el => el === document.activeElement))
  await desktop.screenshot({path:resolve(process.argv[2],'market-analysis-desktop-drawer.png')})
  await measureSlide()
  await desktopBack.click()
  await checkSlide(drawerWidth, railWidth)
  assert(await desktopCard.evaluate(el => el === document.activeElement))
  await desktop.emulateMedia({reducedMotion:'reduce'})
  await desktopCard.press('Enter')
  const frozenFacets = await reportFacets.evaluate(sampleFacets)
  await reportFacets.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.deepEqual(await reportFacets.evaluate(sampleFacets), frozenFacets)
  assert.equal((await drawer.boundingBox()).width, drawerWidth)
  assert.equal(await drawer.evaluate(el => el.getAnimations().length), 0)
  const widthGrip = desktop.getByRole('separator', {name:'Resize Market Analysis width'})
  assert.equal(await widthGrip.evaluate(el => getComputedStyle(el, '::after').content), 'none')
  const edge = await widthGrip.boundingBox()
  await desktop.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await desktop.mouse.down()
  await desktop.mouse.move(edge.x + edge.width / 2 - 130, edge.y + edge.height / 2, {steps:6})
  await desktop.mouse.up()
  assert.equal((await drawer.boundingBox()).width, drawerWidth - 130)
  await widthGrip.press('ArrowRight')
  assert.equal((await drawer.boundingBox()).width, drawerWidth - 106)
  await widthGrip.press('Escape')
  await desktopCard.press('Enter')
  assert.equal((await drawer.boundingBox()).width, drawerWidth - 106)
  await desktop.keyboard.press('Escape')
  await desktopCard.waitFor()
  assert(await desktopCard.evaluate(el => el === document.activeElement))
  await desktop.getByRole('button', {name:'Start voice', exact:true}).click()
  await desktop.getByRole('button', {name:'Choose voice context', exact:true}).click()
  const voiceContext = desktop.getByRole('combobox', {name:'Voice context'})
  assert.equal(await voiceContext.inputValue(), '')
  assert.deepEqual(await voiceContext.getByRole('option').allTextContents(), ['Current chart'])
  await desktop.close()
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({saved:state.tickers,cutoff:state.report.slot,week:state.report.week,
    times:state.times, manualCutoffs:[firstCutoff,latestCutoff], decisionCalls:finalAudit.decisions.length,
    summaryCalls:finalAudit.summaries.length,
    checked:['animated reply caret, black sent text and cream chat inside a parchment frame on desktop and phone', 'touch reply-height drag and desktop report-width drag',
      'report voice over local WebRTC, captions retained after stop and shared context with typed follow-ups',
      'keyboard resizing and remembered width on reopen', 'report-specific chat, Markdown reply, follow-ups, stale cutoff and report reset', 'report chat available before ticker paragraphs', 'desktop 45% chart beside the paragraph, continuous chart and row motion in both directions on desktop and phone', 'dated report header','15 ranked rows and the saved PNG candle previews','sticky icon header',
      'pending overview and three complete sentences matching SQLite','visible breadth and overall recommendation','on-demand ticker summary and reuse after reload',
      'cutoff SMA and volume evidence and grounded stage language','directional calls checked against setup evidence',
      'darker SMA colors and thicker 200-day line in saved, prior and fallback charts','full-width chart with matching legend swatches',
      'AI preview matches the report and opens from its summary on touch and by keyboard on desktop',
      'shared rounded composer, one action slot at 320 and 390 px, chat animations and conversation retention',
      'the voice context picker offers the current chart when no record is available',
      'left-edge report swipe returns to AI on release at 320 and 390 px',
      'Watchlist edge navigation, vertical workspace and horizontal table scrolling',
      'Back returns focus to the AI preview, and the active AI tab also closes the report',
      'animated diamond-blue desktop AI cards area, emerald rail ends, ice-blue AI selection and white keyboard focus',
      'desktop drawer uncovers fixed-scale facets, cards slide during the handoff, cream header controls and compact strip',
      'desktop ticker rows show sector, session move and cutoff metrics, with dashes for missing evidence',
      'desktop drawer renders fallback candle previews, keeps the full-width header and expanded chat anchored at both scroll limits, and restores focus on Escape',
      'cream phone AI background and light-blue navigation highlight at 320 and 390 px',
      'Enter adds ticker pills, remove buttons edit the list, and invalid, duplicate and empty inputs are handled',
      'connected ticker field with small text and no hover fill, and watchlist group imports with deduplication and a 50-ticker limit',
      'saved pills and sector override on reload','weekly and intraday cutoff','settings validation and reload persistence',
      'complete settings actions on desktop and phone with scrolling contained within long lists',
      'borderless report controls on hover, pointer press and keyboard focus',
      'blue bottom button','manual progress and persistence across reload','duplicate requests share a run',
      'updated prices and model calls at the manual cutoff','failed manual run preserves prior report and can be retried',
      'manual report storage and scheduled settings remain intact']}))
}
try {
  if (process.env.ARBITRADE_COMPOSER_SMOKE) await checkComposerOnly()
  else if (process.env.ARBITRADE_REPORT_VOICE_SMOKE) await checkReportVoiceOnly()
  else await checkMarketAnalysis()
} catch (error) {
  await page.screenshot({path:resolve(process.argv[2],'failure.png')})
  throw error
} finally { await browser.close() }
