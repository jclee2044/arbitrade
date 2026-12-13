import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.argv[2] || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  for (const width of [1440, 390, 320]) {
    const mobile = width < 700
    const reduced = width === 320
    const page = await browser.newPage({ viewport: { width, height: mobile ? 800 : 900 },
      isMobile: mobile, hasTouch: mobile, reducedMotion: reduced ? 'reduce' : 'no-preference' })
    try {
      if (!process.argv[2]) {
        await seedOpeningChart(page)
        assert((await page.request.post(origin + '/api/fixture/watchlist-news/selected')).ok())
      }
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(origin)
      const button = name => page.getByRole('button', { name, exact: true })
      await page.getByRole(mobile ? 'button' : 'tab', { name: 'AI', exact: true }).click()
      const selector = mobile ? '.mobile-ai-facets' : '.desktop-ai-facets'
      const rail = page.locator('.study-rail ' + selector)
      await rail.waitFor()
      const signature = canvas => {
        const ctx = canvas.getContext('2d')
        return [.12, .36, .67, .85].map((x, i) => Array.from(ctx.getImageData(
          Math.floor(canvas.width * x), Math.floor(canvas.height * (.12 + .22 * i)), 1, 1).data)).flat()
      }
      const before = await rail.evaluate(signature)
      assert(before.some(channel => channel > 0 && channel < 255))
      await page.waitForTimeout(350)
      const after = await rail.evaluate(signature)
      if (reduced) assert.deepEqual(before, after)
      else assert.notDeepEqual(before, after)

      if (!mobile) {
        await button('Skills').click()
        await page.locator('.ai-skills-page').waitFor()
        assert(await rail.isVisible())
        await button('Back to AI tab').click()
        await button('Expand chat').click()
        await page.locator('.chart-chat[data-expanded]').waitFor()
        assert(await rail.isVisible())
        await button('Collapse chat').click()
      }

      async function checkPanel(id) {
        const panel = page.locator(id)
        const field = panel.locator(selector)
        await field.waitFor()
        if (mobile) {
          const box = await field.boundingBox()
          assert(Math.abs(box.width - width) <= 1)
          assert((await field.evaluate(signature)).some(channel => channel > 0 && channel < 255))
          return
        }
        await page.waitForFunction(id => document.querySelector(id).clientWidth >
          document.querySelector('.study-rail').clientWidth * 1.3, id)
        // Sample the overlap and newly revealed area in a single animation frame.
        const result = await field.evaluate(canvas => {
          const rail = document.querySelector('.study-rail .desktop-ai-facets')
          const src = canvas.getContext('2d'), dst = rail.getContext('2d')
          const sample = (ctx, x, y) => ctx.getImageData(x, y, 4, 4).data.join()
          let equal = 0, distinct = 0
          for (let n = 1; n <= 7; n++) {
            const x = Math.floor(rail.width * n / 9), y = Math.floor(rail.height * n / 9)
            const left = sample(src, x, y)
            equal += left === sample(dst, x, y)
            distinct += left !== sample(src, x + rail.width, y)
          }
          const scale = el => el.getBoundingClientRect().width / el.width
          return { equal, distinct, scalesMatch: Math.abs(scale(canvas) - scale(rail)) < .001,
            fullWidth: canvas.clientWidth, clipWidth: canvas.parentElement.clientWidth }
        })
        assert.equal(result.equal, 7)
        assert.equal(result.distinct, 7)
        assert(result.scalesMatch && result.fullWidth >= result.clipWidth)
      }

      await button('Market analysis').click()
      await checkPanel('#market-analysis-view')
      await button('Back to AI').click()
      const news = page.getByRole('region', { name: 'Watchlist news', exact: true })
      await news.locator('button:has(strong)').first().click()
      await checkPanel('#watchlist-news-view')
      assert.deepEqual(errors, [])
      console.log(width + 'px passed AI, Market Analysis and Watchlist News' +
        (mobile ? reduced ? ' with reduced motion' : ' with motion' : ', Skills, expanded chat and shared-scale crops'))
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
