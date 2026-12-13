import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })

async function copyText(page, locator) {
  await locator.scrollIntoViewIfNeeded()
  // The range only measures the glyphs. The pointer creates the selection.
  const { text, left, right, y } = await locator.evaluate(el => {
    const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()
    const text = node.textContent.match(/^\S+(?: \S+)?/)[0]
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, text.length)
    const [rect] = range.getClientRects()
    return { text, left: rect.left + 0.25, right: rect.right - 0.25, y: rect.top + rect.height / 2 }
  })
  await page.mouse.move(left, y)
  await page.mouse.down()
  await page.mouse.move(right, y, { steps: 8 })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => String(getSelection())), text, 'Selection in ' + locator)
  await page.evaluate(() => navigator.clipboard.writeText(''))
  await page.keyboard.press('Control+c')
  await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), text)
}

async function chat(page, frame, response) {
  await frame.getByRole('textbox').fill('Which details are available?')
  await frame.getByRole('button', { name: 'Send', exact: true }).click()
  await frame.getByText(response, { exact: true }).waitFor()
  await copyText(page, frame.locator('.chat-bubble.outgoing').last())
  await copyText(page, frame.getByText(response, { exact: true }))
}

async function check(width) {
  const phone = width < 700
  const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] })
  try {
    await seedOpeningChart(page)
    const stamp = '2026-12-08T18:00:00Z'
    const story = { id: 'copy-story', tickers: ['AAPL'], published_at: stamp, headline: 'Supplier agreement confirmed' }
    const reply = 'Confirmed details'
    const json = data => route => route.fulfill({ json: data })
    await page.route('**/api/watchlist/news', json({ status: 'ok', updated_at: stamp, items: [story] }))
    await page.route('**/api/watchlist/news/copy-story', json({ ...story, summary: 'Apple agreed to acquire a supplier.',
      why: 'Supplier costs may change.', sources: [] }))
    await page.route('**/api/watchlist/news/copy-story/chat', json({ answer: reply }))
    await page.route('**/api/market-analysis', json({ revision: 1, labels: {}, report: { slot: stamp, generated_at: stamp,
      analysis: { status: 'ready', summary: 'Market breadth improved.' },
      entries: [{ ticker: 'AAPL', status: 'wait', checks: {}, summary: 'Weekly strength improved.' }] } }))
    await page.route('**/api/market-analysis/chat', json({ answer: reply }))
    await page.route('**/api/desk-agent', json({ status: 'ok', answer: '**Confirmed details** from the saved report.' }))
    await page.goto(origin)
    await page.locator(phone ? '.mobile-nav button[value="ai"]' : '#tab-ai').click()
    const headline = page.locator('.watchlist-news-row-text strong')
    await copyText(page, headline)
    assert.equal(await page.locator('.watchlist-news-reader').count(), 0)
    await headline.click()
    const reader = page.locator('.watchlist-news-reader')
    await copyText(page, reader.locator('.watchlist-news-reading article > p').first())
    await chat(page, reader.locator('.watchlist-story-chat'), reply)
    await reader.getByRole('button', { name: 'Back to headlines' }).click()

    await copyText(page, page.locator('.market-preview-summary'))
    await page.locator('.market-preview-open').press('Enter')
    const report = page.locator('.market-analysis-page')
    await copyText(page, report.locator('.analysis-overview > p').first())
    const row = report.locator('.analysis-stock details').first()
    await copyText(page, phone ? row.locator('.analysis-card-title strong') : row.locator('.analysis-row-metrics dt').first())
    assert.equal(await row.getAttribute('open'), null)
    await row.locator('summary').click()
    await copyText(page, row.locator('.analysis-ticker-summary'))
    await chat(page, report.locator('.analysis-chat'), reply)
    await report.getByRole('button', { name: 'Back to AI' }).click()

    const desk = page.locator('.desk-chat.chart-chat')
    await chat(page, desk, reply)
    const field = desk.getByRole('textbox')
    await field.focus()
    await page.keyboard.press('Control+v')
    assert.equal(await field.inputValue(), reply)
    if (phone) assert.equal(await page.locator('.masthead').evaluate(el => getComputedStyle(el).userSelect), 'none')
    console.log(width + 'px passed headline, article, preview, report, ticker row, three chat transcripts and paste.')
  } finally {
    await page.close()
  }
}

try {
  for (const width of [390, 1440]) await check(width)
} finally {
  await browser.close()
}
