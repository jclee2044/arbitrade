import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from '../frontend/node_modules/playwright-core/index.mjs'
import {checkRowSlide} from './market_analysis_row_check.mjs'
import roster from '../frontend/src/watchlist-roster.json' with {type:'json'}
const base = 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const fixture = 'http://127.0.0.1:' + process.env.ARBITRADE_BACKEND_PORT + '/fixture/market-analysis'
const browser = await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true,
  ignoreDefaultArgs:['--hide-scrollbars']})
const page = await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true})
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
async function checkReportControl(control, {mouse = false, text = false} = {}) {
  const page = control.page()
  const label = await control.getAttribute('aria-label') || await control.innerText()
  const appearance = () => control.evaluate(el => {
    const style = getComputedStyle(el)
    return {
      border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      outline: style.outlineStyle, highlight: style.webkitTapHighlightColor,
      fill: style.backgroundColor, shadow: style.boxShadow, transform: style.transform,
      decoration: style.textDecorationLine, animations: el.getAnimations({subtree: true}).length,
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
  if (text) assert.equal(focused.decoration, 'underline', label)
  else assert.notEqual(focused.fill, idle.fill, label)
  await control.evaluate(el => el.blur())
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
try {
  await page.goto(base)
  const ticker = page.getByRole('textbox', {name:'Ticker',exact:true})
  await ticker.fill('MSFT')
  await ticker.press('Enter')
  await nav('Watchlist').tap()
  const link = button('Market analysis')
  assert.equal(await link.count(),0)
  await nav('AI').tap()
  await link.getByText('New report').waitFor()
  await link.getByText('Session breadth · 12 up · 2 down · 0 flat · 1 unavailable').waitFor()
  assert.equal(await link.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(224, 241, 249)')
  assert.equal(await page.locator('.study-rail').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(250, 248, 242)')
  const chat = page.getByRole('region', {name:'Desk Assistant', exact:true})
  const question = chat.getByRole('textbox', {name:'Message for Desk Assistant'})
  const send = chat.getByRole('button', {name:'Send', exact:true})
  const voice = chat.getByRole('button', {name:'Start voice', exact:true})
  for (const width of [320, 390]) {
    await page.setViewportSize({width,height:844})
    const aiNav = page.locator('.mobile-nav').filter({has: page.locator('button[value="ai"][data-highlight]')})
    await page.waitForFunction(() =>
      getComputedStyle(document.querySelector('.mobile-nav'), '::before').backgroundColor === 'rgb(211, 234, 244)')
    assert.equal(await aiNav.evaluate(el => getComputedStyle(el, '::before').backgroundColor), 'rgb(211, 234, 244)')
    assert.equal(await page.locator('.rail-ai').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
    const [cardBox, chatBox, fieldBox, sendBox, voiceBox] = await Promise.all(
      [link, chat, question, send, voice].map(element => element.boundingBox()))
    assert(cardBox.y + cardBox.height < chatBox.y && chatBox.x + chatBox.width <= width)
    assert(fieldBox.x + fieldBox.width <= sendBox.x && sendBox.x + sendBox.width <= voiceBox.x)
    assert(Math.abs(fieldBox.y - sendBox.y) <= 1 && sendBox.y === voiceBox.y && voiceBox.height >= 44)
  }
  assert(!(await chat.locator('.voice-panel').isVisible()))
  assert(await send.isDisabled())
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
  await link.locator('.market-preview-summary').tap()
  const report = page.getByRole('region',{name:'Market Analysis',exact:true})
  const heading = report.getByRole('heading',{name:'Market Analysis',exact:true})
  assert(await heading.evaluate(el => el === document.activeElement))
  assert(!(await chat.isVisible()))
  const gear = button('Market analysis settings')
  const cards = report.locator('.analysis-stock')
  await report.getByText('Dec 2, 2026, 1:07 PM EST',{exact:true}).waitFor()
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
  assert.equal(previewText, 'Most watched stocks advanced and SPY’s weekly trend was supportive. ' +
    'MSFT and AAPL led the breakout screen with Stage 2 characteristics. AMZN and NVDA weakened during the session.')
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
  assert.deepEqual(await reportChat.locator('form > :is(input, button)').evaluateAll(controls =>
    controls.map(el => [getComputedStyle(el).fontSize, el.getBoundingClientRect().height])), [['16px', 44], ['15px', 44]])
  const chatBottom = await reportChat.boundingBox()
  const navTop = (await page.locator('.mobile-nav').boundingBox()).y
  assert(chatBottom.y > 0 && Math.abs(chatBottom.y + chatBottom.height - navTop) <= 2)
  await reportInput.fill('Which volume reading supported MSFT?')
  await reportInput.press('Enter')
  await reportChat.getByText('MSFT weekly volume was 2.4 times its prior four-week mean.').waitFor()
  await reportInput.fill('What did the agent decide for it?')
  const reportSend = reportChat.getByRole('button', {name:'Send'})
  await checkReportControl(reportSend, {text:true})
  await reportSend.tap()
  await reportChat.getByText('The saved MSFT chart decision was long.').waitFor()
  const toggle = reportChat.getByRole('button', {name:'Collapse replies'})
  assert.equal(await toggle.innerText(), '')
  assert.equal(await toggle.locator('svg').count(), 1)
  assert.equal(await toggle.getAttribute('title'), 'Collapse replies')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await reportChat.locator('.outgoing').first().evaluate(el => getComputedStyle(el).color), 'rgb(0, 0, 0)')
  assert.equal(await reportChat.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(241, 235, 221)')
  const grip = reportChat.getByRole('separator', {name:'Resize chat height'})
  assert.equal(await grip.evaluate(el => getComputedStyle(el, '::after').content), 'none')
  const gripBox = await grip.boundingBox()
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
    await page.waitForFunction(([el, height, opening]) =>
      Math.abs(el.offsetHeight - (opening ? height : 0)) <= 1 &&
      el.heights.some(h => h > 2 && h < height - 2), [await replies.elementHandle(), height, opening], {timeout:3000}).catch(async error => {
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
  await drag(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2, 0, -76)
  await touch('touchEnd')
  const adjusted = (await replies.boundingBox()).height
  assert(Math.abs(adjusted - naturalHeight - 76) < 2, 'Upward touch drag increases the replies height')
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
  await lead.getByRole('status').getByText('Generating ticker summary…').waitFor()
  assert((await page.request.post(fixture + '/release-ticker')).ok())
  await lead.getByText(/Weekly candles broke above the prior range/).waitFor()
  await lead.getByText(/daily close was above both SMAs/).waitFor()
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
  await page.locator('#desk').evaluate(el=>el.scrollTo(0,0))
  assert.equal(await page.locator('.watch-group:visible').count(),0)
  const market = page.getByRole('heading', {name:'Market',exact:true})
  for (const width of [390, 320]) {
    await page.setViewportSize({width,height:844})
    assert(await overviewText.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth))
    const [first, second] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()])
    assert(first.x === second.x && first.y + first.height < second.y && second.x + second.width <= width)
    if (width === 320) {
      await lead.locator('summary').tap()
      await lead.locator('details:not([data-animating])').waitFor()
      const plot = await leadChart.boundingBox()
      assert(plot.width > first.width * .85 && plot.x + plot.width <= width)
      await lead.locator('summary').tap()
      await page.locator('#desk').evaluate(el=>el.scrollTo(0,0))
    }
    for (const [x, dx] of [[8, 110], [width - 8, -110]]) {
      await drag(x,280,dx)
      await touch('touchEnd')
      assert(await report.isVisible(), 'Swiping inward from either edge keeps the report open')
      assert.equal(await nav('AI').getAttribute('aria-current'), 'page')
    }
    // Use the keyboard after the CDP swipes, which can suppress the next synthetic tap.
    await back.press('Enter')
    await link.waitFor({timeout:2500})
    assert.equal(await nav('AI').getAttribute('aria-current'), 'page')
    assert(await link.evaluate(el => el === document.activeElement))
    assert.equal(await link.locator('.market-preview-summary').textContent(), previewText)
    await chat.getByText(reply, {exact:true}).waitFor()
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
  assert.equal(await pills.first().evaluate(el => getComputedStyle(el).fontSize), '12px')
  await tickerField.focus()
  assert.deepEqual(await tickerField.evaluate(el => [getComputedStyle(el).outlineStyle,
    getComputedStyle(el).borderTopWidth, getComputedStyle(el.parentElement).borderTopColor]), ['none', '0px', 'rgb(52, 114, 144)'])
  const initialPills = await pills.allTextContents()
  assert(await groupPicker.getByRole('option', {name:'Starred (no eligible tickers)'}).isDisabled())
  await page.evaluate(() => {
    const key = 'arbitrade.mobile.favorites.v1'
    localStorage.setItem(key, JSON.stringify({IBM:false, TGT:false, '^GSPC':false}))
    window.dispatchEvent(new StorageEvent('storage', {key}))
  })
  await groupPicker.selectOption('starred')
  await addGroup.tap()
  assert.deepEqual(await pills.allTextContents(), [...initialPills, 'IBM'])
  await addGroup.tap()
  await report.getByText('All available tickers from Starred are already included.', {exact:true}).waitFor()
  await groupPicker.selectOption('sector-etfs')
  await addGroup.tap()
  const withEtfs = [...initialPills, 'IBM', ...roster.sectors.map(group => group.symbol)]
  assert.deepEqual(await pills.allTextContents(), withEtfs)
  const financials = roster.sectors.find(group => group.symbol === 'XLF')
  await groupPicker.selectOption(financials.symbol)
  await addGroup.tap()
  const members = financials.stocks.map(stock => stock.symbol).filter(symbol => !withEtfs.includes(symbol))
  assert.deepEqual(await pills.allTextContents(), [...withEtfs, ...members])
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
  assert.equal(await pills.last().innerText(), 'IBM')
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
  await tickerField.fill('ibm')
  await tickerField.press('Enter')
  await tickerField.fill('tgt/xlp')
  await tickerField.press('Enter')
  assert.deepEqual(await pills.allTextContents(), ['IBM', 'TGT/XLP'])
  await button('Remove run time 3').tap()
  await button('Add time').tap()
  await page.getByLabel('Run time 3',{exact:true}).fill('10:00')
  await button('Save').tap()
  await report.getByText('Use a different time for each run.',{exact:true}).waitFor()
  await page.getByLabel('Run time 2',{exact:true}).fill('12:58')
  await page.getByLabel('Run time 3',{exact:true}).fill('16:22')
  await button('Save').tap()
  await cards.locator('strong').filter({hasText:/^IBM$/}).waitFor()
  await summary.getByText('Both stocks advanced during the session. Their weekly charts still lack a confirmed breakout.').waitFor()
  await summary.getByText('Wait',{exact:true}).waitFor()
  await cards.locator('summary').filter({hasText:'TGT'}).tap()
  await report.locator('.analysis-evidence').getByText('XLP',{exact:true}).waitFor()
  await cards.filter({hasText:'TGT'}).getByText(/latest candle stayed within the prior range/).waitFor()
  const state = await page.request.get(base+'/api/market-analysis').then(r=>r.json())
  assert.equal(await reportChat.getByRole('log', {includeHidden:true}).count(),0)
  assert.deepEqual(state.tickers,['IBM','TGT/XLP'])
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
  await targetRow.getByText(/latest candle stayed within the prior range/).waitFor()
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
  assert.deepEqual(audit.summaries.map(run=>[run.tickers.length,run.images.length]),[[15,14],[2,2]])
  assert.equal(audit.reports[0].summary, previewText)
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
  await report.getByText('Dec 2, 2026, 1:08 PM EST',{exact:true}).waitFor()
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
  await desktopCard.getByText('Dec 2, 2026, 1:10 PM EST', {exact:true}).waitFor()
  await desktop.locator('.rail-track').evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)))
  assert.deepEqual(await desktopChrome(), originalChrome)
  const desktopSurfaces = await desktop.locator('.study-rail, .rail-ai, .market-analysis-card, .chart-chat, .decision-research')
    .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor))
  assert.deepEqual(desktopSurfaces, [
    'rgb(8, 76, 61)', 'rgb(121, 174, 209)', 'rgb(224, 241, 249)', 'rgb(255, 254, 250)', 'rgb(8, 76, 61)',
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
        const incoming = report?.querySelector('.analysis-overview')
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
  const resizeBox = await drawer.getByRole('separator', {name:'Resize Market Analysis width'}).boundingBox()
  assert(Math.abs(reportBox.x + reportBox.width - resizeBox.x) < .1)
  assert(Math.abs(resizeBox.x + resizeBox.width - (drawerBox.x + drawerBox.width)) < .1)
  const strip = await desktopReport.locator('.analysis-header').evaluate(el => ({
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
  assert(desktopChat.height <= 78)
  assert.deepEqual(await desktopConversation.locator('form > :is(input, button)').evaluateAll(controls =>
    controls.map(el => [getComputedStyle(el).fontSize, el.getBoundingClientRect().height])), [['9.6px', 28], ['9px', 28]])
  await desktop.route('**/api/market-analysis/chat', route => route.fulfill({json:{answer:'Saved report reply.'}}))
  await desktopConversation.getByRole('textbox').fill('What did the report find?')
  const desktopSend = desktopConversation.getByRole('button', {name:'Send'})
  await checkReportControl(desktopSend, {mouse:true, text:true})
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
  await desktopReport.getByRole('button', {name:'Run fresh analysis'}).scrollIntoViewIfNeeded()
  assert(await desktopReport.evaluate(el => el.scrollTop > 0))
  assert.equal(await desktop.evaluate(() => window.scrollY), 0)
  await desktopReport.evaluate(el => el.scrollTo(0, 0))
  const scrollbarWidth = await desktopReport.evaluate(el => el.offsetWidth - el.clientWidth)
  assert.equal(scrollbarWidth, 8)
  const thumb = { x: Math.floor(resizeBox.x - scrollbarWidth / 2), y: Math.floor(reportBox.y + 24), width: 1, height: 1 }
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
  await desktop.getByText('No saved decisions. Review a paper proposal first.', {exact:true}).waitFor()
  await desktop.close()
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({saved:state.tickers,cutoff:state.report.slot,week:state.report.week,
    times:state.times, manualCutoffs:[firstCutoff,latestCutoff], decisionCalls:finalAudit.decisions.length,
    summaryCalls:finalAudit.summaries.length,
    checked:['animated reply caret with expansion tooltips, black sent text and parchment chat', 'touch reply-height drag and desktop report-width drag',
      'keyboard resizing and remembered width on reopen', 'report-specific chat, follow-ups, stale cutoff and report reset', 'report chat available before ticker paragraphs', 'desktop 45% chart beside the paragraph, continuous chart and row motion in both directions on desktop and phone', 'new report badge','15 ranked rows and the assessed PNG candle previews','sticky icon header',
      'pending overview and three complete sentences matching SQLite','visible breadth and overall recommendation','on-demand ticker summary and reuse after reload',
      'cutoff SMA and volume evidence and grounded stage language','directional calls checked against setup evidence',
      'darker SMA colors and thicker 200-day line in saved, prior and fallback charts','full-width chart with matching legend swatches',
      'AI preview matches the report and opens from its summary on touch and by keyboard on desktop',
      'inline Send and Voice at 320 and 390 px, outgoing and incoming chat animations and conversation retention',
      'voice opens the decision picker when no record is available',
      'both report edge swipes keep the report open at 320 and 390 px',
      'Watchlist edge navigation, vertical workspace and horizontal table scrolling',
      'Back returns focus to the AI preview, and the active AI tab also closes the report',
      'animated diamond-blue desktop AI cards area, emerald rail ends, ice-blue AI selection and white keyboard focus',
      'desktop drawer uncovers fixed-scale facets, cards slide during the handoff, cream header controls and compact strip',
      'desktop ticker rows show sector, session move and cutoff metrics, with dashes for missing evidence',
      'desktop drawer renders fallback candle previews, scrolls independently and restores focus on Escape',
      'cream phone AI background and light-blue navigation highlight at 320 and 390 px',
      'Enter adds ticker pills, remove buttons edit the list, and invalid, duplicate and empty inputs are handled',
      'connected ticker field with small text and no hover fill, and watchlist group imports with deduplication and a 50-ticker limit',
      'saved pills and sector override on reload','weekly and intraday cutoff','settings validation and reload persistence',
      'complete settings actions on desktop and phone with scrolling contained within long lists',
      'borderless report controls on hover, pointer press and keyboard focus',
      'blue bottom button','manual progress and persistence across reload','duplicate requests share a run',
      'updated prices and model calls at the manual cutoff','failed manual run preserves prior report and can be retried',
      'manual report storage and scheduled settings remain intact']}))
} catch (error) {
  await page.screenshot({path:resolve(process.argv[2],'failure.png')})
  throw error
} finally { await browser.close() }
