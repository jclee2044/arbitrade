import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { easternTimestamp } from '../frontend/src/chart-data.js'
import { currentEasternDay, formatClock, formatDay, formatEasternTimestamp } from '../frontend/src/display-time.js'
import { renderChatMarkdown } from '../frontend/src/chat-markdown.js'
import { seedOpeningChart } from './chart-browser.mjs'

assert.equal(formatDay('2026-03-07', '2026-03-09'), '2 days ago')
assert.equal(formatDay('2026-10-31', '2026-11-03'), '3 days ago')
assert.equal(formatDay('2026-12-30', '2027-01-01'), '2 days ago')
assert.equal(formatDay('2026-02-30'), '—')
assert.equal(formatEasternTimestamp(null), '—')
assert.equal(formatClock(Date.parse('2026-11-01T05:30Z')), '1:30 a.m.')
assert.equal(formatClock(Date.parse('2026-11-01T06:30Z')), '1:30 a.m.')
assert.equal(easternTimestamp('2026-11-01T06:30:01.123456Z'), '2026-11-01T01:30:01.123456-05:00')

const actualDay = currentEasternDay.value
currentEasternDay.value = '2026-12-12'
const paragraph = renderChatMarkdown('2026-12-12. As of **2026-12-12T21:02Z**. Checked 2026-12-11 09:04 ET. Since 2026-12-08.')[0]
assert.equal(paragraph.children.map(node => typeof node === 'string' ? node : node.children).join(''),
  'Today. As of today at 4:02 p.m. Checked yesterday at 9:04 a.m. Since Dec 8.')
currentEasternDay.value = actualDay

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const rows = [
  ['2026-12-13T05:00:00Z', 'Dec 13 at 12:00 a.m.'],
  ['2026-12-12T21:02:00Z', 'Today at 4:02 p.m.'],
  ['2026-12-11T17:00:00Z', 'Yesterday at 12:00 p.m.'],
  ['2026-12-10T21:02:59.999999Z', '2 days ago at 4:02 p.m.'],
  ['2026-12-09T21:02:00Z', '3 days ago at 4:02 p.m.'],
  ['2026-12-08T16:02:01-05:00', 'Dec 8 at 4:02 p.m.'],
]
const items = rows.map(([published_at], index) => ({
  published_at, headline: 'Date display ' + index, id: 'story-' + index, tickers: ['AAPL'],
}))
const source = { ...items[1], title: 'Source article', publisher: 'Fixture', url: 'https://example.org/story' }

try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.clock.install({ time: new Date('2026-12-13T04:58:00Z') })
    await seedOpeningChart(page)
    await page.route('**/api/replay/selections', route => route.fulfill({ json: [{
      symbol: 'AAPL', start: '2026-12-08T21:02:59.123456Z', end: '2026-12-09T21:02:59.654321Z',
    }] }))
    await page.route('**/api/watchlist/news', route => route.fulfill({ json: { status: 'ok', updated_at: items[1].published_at, items } }))
    await page.route('**/api/watchlist/news/story-1', route => route.fulfill({ json: {
      ...items[1], sources: [source], summary: 'Fixture summary.', why: 'Fixture reason.',
    } }))
    await page.goto(origin)
    const ai = width < 700 ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
      : page.getByRole('tab', { name: 'AI', exact: true })
    await ai.click()
    const preview = page.locator('section.watchlist-news-frame')
    const previewDate = preview.locator('header time')
    await previewDate.waitFor()
    assert.equal(await previewDate.innerText(), 'As of today at 4:02 p.m.')
    assert.deepEqual(await preview.locator('li time').allTextContents(), rows.slice(0, 5).map(row => row[1]))
    await preview.getByRole('button', { name: 'Watchlist news', exact: true }).click()
    const headlines = page.locator('.watchlist-news-headlines')
    const list = headlines.locator('.watchlist-news-list')
    const asOf = headlines.locator('header time')
    await asOf.waitFor()
    assert.equal(await asOf.innerText(), 'As of today at 4:02 p.m.')
    assert.deepEqual(await list.locator('time').allTextContents(), rows.map(row => row[1]))
    assert.deepEqual(await list.locator('time').evaluateAll(nodes => nodes.map(el => el.dateTime)), rows.map(row => row[0]))
    await list.getByRole('button', { name: /Date display 1/ }).click()
    const reader = page.locator('.watchlist-news-reader')
    const sourceTime = reader.getByRole('region', { name: 'Story sources' }).locator('time')
    await sourceTime.waitFor()
    assert.equal(await sourceTime.innerText(), rows[1][1])
    await page.clock.fastForward(120000)
    await reader.locator('.watchlist-news-story-meta time').getByText('Yesterday at 4:02 p.m.', { exact: true }).waitFor()
    assert.equal(await sourceTime.innerText(), 'Yesterday at 4:02 p.m.')
    await reader.getByRole('button', { name: 'Back to headlines' }).click()
    assert.equal(await asOf.innerText(), 'As of yesterday at 4:02 p.m.')
    assert.deepEqual(await list.locator('time').allTextContents(), [
      'Today at 12:00 a.m.', 'Yesterday at 4:02 p.m.', '2 days ago at 12:00 p.m.',
      '3 days ago at 4:02 p.m.', 'Dec 9 at 4:02 p.m.', 'Dec 8 at 4:02 p.m.',
    ])
    if (width === 1280) {
      await page.locator('#mode').selectOption('replay')
      const start = page.locator('#replay-start')
      await start.waitFor()
      assert.equal(await start.inputValue(), 'Dec 8 at 4:02 p.m.')
      await start.focus()
      assert.equal(await start.inputValue(), '2026-12-08T16:02:59.123456-05:00')
      await start.blur()
      await start.fill('2026-12-10T12:31:01.234567-05:00')
      await start.blur()
      assert.equal(await start.inputValue(), '3 days ago at 12:31 p.m.')
      await start.focus()
      assert.equal(await start.inputValue(), '2026-12-10T12:31:01.234567-05:00')
      console.log('Replay fields display friendly labels and retain entered receipt precision.')
    }
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width + 'px: preview, expanded banner, story, source and midnight rollover passed in a Tokyo browser.')
  }
} finally {
  await browser.close()
}
