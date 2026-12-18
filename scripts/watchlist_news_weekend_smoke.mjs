import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const endpoint = '/api/watchlist/news'
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  for (const width of [1440, 390]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone })
    await seedOpeningChart(page)
    assert((await page.request.post(`${origin}/api/fixture/watchlist-news/weekend-before`)).ok())
    const before = await (await page.request.post(origin + endpoint)).json()
    const earlier = [...before.items, ...before.more_items]
    assert.equal(earlier.length, 7)
    assert((await page.request.post(`${origin}/api/fixture/watchlist-news/weekend`)).ok())
    const restored = await page.request.get(`${origin}${endpoint}/${earlier[0].id}`)
    assert(restored.ok(), 'A cached headline opens after the service resets and before the next refresh')
    await page.goto(origin)
    const response = page.waitForResponse(res => new URL(res.url()).searchParams.has('manual') && res.ok())
    const ai = phone
      ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
      : page.getByRole('tab', { name: 'AI', exact: true })
    await ai.click()
    await page.locator('.watchlist-news-header .market-preview-arrow').click()
    await page.locator('.watchlist-news-refresh').click()
    await page.locator('.watchlist-news-headlines').getByRole('button', { name: 'Back to AI' }).click()
    await page.locator('.watchlist-news-headlines').waitFor({ state: 'detached' })
    const result = await (await response).json()
    assert.equal(result.status, 'partial')
    const stories = [...result.items, ...result.more_items]
    const newer = stories.slice(0, 2)
    assert.deepEqual(newer.map(story => story.tickers), [['NVDA'], ['JNJ']])
    assert.deepEqual(newer.map(story => story.event_at), ['2026-12-10T19:17:01+00:00', '2026-12-12T13:30:43+00:00'])
    assert.deepEqual(stories.slice(2), earlier)
    const card = page.locator('section.watchlist-news-frame')
    await card.locator('li strong').last().waitFor()
    assert.deepEqual(await card.locator('li strong').allTextContents(), stories.slice(0, 5).map(story => story.headline))
    const heading = card.getByRole('button', { name: 'Watchlist news', exact: true })
    await heading.click()
    const list = page.locator('.watchlist-news-headlines')
    await list.locator('li strong').last().waitFor()
    assert.deepEqual(await list.locator('li strong').allTextContents(), stories.map(story => story.headline))
    for (const [index, story] of [...newer, earlier.at(-1)].entries()) {
      await list.getByRole('button').filter({ hasText: story.headline }).click()
      const reader = page.locator('.watchlist-news-reader')
      await reader.getByRole('heading', { name: story.headline, exact: true }).waitFor()
      const source = ['www.axios.com', 'www.jnj.com', 'www.example.com'][index]
      assert.equal(await reader.locator(`a[href^="https://${source}/"]`).count(), 1)
      await reader.getByRole('button', { name: 'Back to headlines' }).click()
    }
    await page.close()
    console.log(`${width}px: seven earlier stories survived reset, NVIDIA and J&J opened, and stale CVS stayed out`)
  }
} finally {
  await browser.close()
}
