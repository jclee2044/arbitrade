import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const cases = [
  ['ergo-launch', 'Amazon introduces Ergo-1.0', 'AMZN', '2026-12-01', ['docs.aws.amazon.com']],
  ['astra-launch', 'OpenAI introduces GPT‑6.3 Astra', 'OpenAI', '2026-12-11', ['openai.com', 'help.openai.com']],
]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  for (const [scenario, headline, label, day, domains] of cases) {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 700, hasTouch: width < 700 })
      await seedOpeningChart(page)
      assert((await page.request.post(`${origin}/api/fixture/watchlist-news/${scenario}?seed=false`)).ok())
      await page.goto(origin)
      await (width < 700 ? page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
        : page.getByRole('tab', { name: 'AI', exact: true })).click()
      const card = page.locator('.watchlist-news-frame')
      const refresh = page.waitForResponse(r => new URL(r.url()).searchParams.has('manual') && r.ok())
      await page.locator('.watchlist-news-header .market-preview-arrow').click()
      await page.locator('.watchlist-news-refresh').click()
      await page.locator('.watchlist-news-headlines').getByRole('button', { name: 'Back to AI' }).click()
      await page.locator('.watchlist-news-headlines').waitFor({ state: 'detached' })
      await refresh
      const saved = await (await page.request.get(origin + '/api/watchlist/news')).json()
      const [story, ...others] = [...saved.items, ...saved.more_items]
      assert.equal(others.length, 0)
      assert.equal(story.headline, headline)
      assert.equal(story.event_at.slice(0, 10), day)
      assert.deepEqual(story.tickers, label === 'AMZN' ? ['AMZN'] : [])
      const row = card.getByRole('button').filter({ hasText: headline })
      assert((await row.innerText()).includes(label))
      await row.click()
      const links = page.locator('.watchlist-news-reader .watchlist-news-sources a')
      await links.first().waitFor()
      assert.deepEqual(await links.evaluateAll(nodes => nodes.map(a => a.hostname)), domains)
      console.log(width, headline, day, domains.join(', '))
      await page.close()
    }
  }
} finally {
  await browser.close()
}
