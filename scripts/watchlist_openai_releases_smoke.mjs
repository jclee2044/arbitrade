import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const endpoint = '/api/watchlist/news'
const hosted = Boolean(process.env.ARBITRADE_SMOKE_ORIGIN)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  for (const width of [1440, 390]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone })
    await seedOpeningChart(page)
    if (!hosted) assert((await page.request.post(origin + '/api/fixture/watchlist-news/openai-releases?seed=false')).ok())
    await page.goto(origin)
    await (phone ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
      : page.getByRole('tab', { name: 'AI', exact: true })).click()
    const card = page.locator('.watchlist-news-frame')
    if (!hosted) {
      const refreshed = page.waitForResponse(r => new URL(r.url()).searchParams.has('manual') && r.ok())
      await page.locator('.watchlist-news-header .market-preview-arrow').click()
      await page.locator('.watchlist-news-refresh').click()
      await page.locator('.watchlist-news-headlines').getByRole('button', { name: 'Back to AI' }).click()
      await page.locator('.watchlist-news-headlines').waitFor({ state: 'detached' })
      await refreshed
    }
    const saved = await (await page.request.get(origin + endpoint)).json()
    const stories = [...saved.items, ...saved.more_items].filter(item => item.subject === 'OpenAI')
    if (hosted) assert(stories.length > 0, 'A saved OpenAI release is available')
    else assert.deepEqual(stories.map(item => item.headline), ['Orchard in ChatGPT', 'Shared workspace'])
    await card.getByRole('button', { name: 'Watchlist news', exact: true }).click()
    const list = page.locator('.watchlist-news-headlines')
    for (const story of stories) {
      const row = list.getByRole('button').filter({ has: page.getByText(story.headline, { exact: true }) })
      assert.match(await row.innerText(), /OpenAI/)
      await row.click()
      const reader = page.locator('.watchlist-news-reader')
      await reader.getByRole('heading', { name: story.headline, exact: true }).waitFor()
      await reader.locator('.watchlist-news-sources a').first().waitFor()
      assert.match(await reader.locator('.watchlist-news-sources a').first().getAttribute('href'), /^https:\/\/(?:help\.)?openai\.com\//)
      if (!hosted) {
        assert.deepEqual(story.tickers, [])
        assert.equal(await reader.locator('.watchlist-news-sources a').count(), story.headline.startsWith('Orchard') ? 2 : 1)
      }
      await reader.getByRole('button', { name: 'Back to headlines' }).click()
    }
    console.log(width, stories.map(s => s.headline))
    await page.close()
  }
} finally {
  await browser.close()
}
