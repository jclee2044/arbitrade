import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const origins = process.argv.slice(3)
if (!origins.length) origins.push('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const checks = []
try {
  for (const origin of origins) {
    for (const [width, height] of [[390, 844], [320, 675]]) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true })
      try {
        await page.goto(origin)
        const ticker = page.getByRole('textbox', { name: 'Ticker', exact: true })
        await ticker.tap({ timeout: 15000 })
        assert.equal(await ticker.getAttribute('autocorrect'), 'off', 'The ticker field should disable autocorrect')
        await page.keyboard.type('msft')
        assert.equal(await ticker.inputValue(), 'MSFT')
        await page.keyboard.press('Enter')
        assert.equal(await ticker.evaluate(el => el === document.activeElement), false,
          'Enter should dismiss mobile ticker editing')
        assert.equal(await ticker.getAttribute('enterkeyhint'), 'go')
        await page.getByRole('heading', { name: /Microsoft/i }).waitFor()
        assert.equal(await page.evaluate(() => localStorage.getItem('arbitrade.lastLiveSymbol')), 'MSFT')
        assert(await page.locator('.chart canvas').first().isVisible())
        const actions = page.locator('.mobile-chart-actions')
        for (const label of ['Indicators', 'Draw', 'Trade']) {
          assert(await actions.getByRole('button', { name: label, exact: true }).evaluate(el => {
            const box = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
          }), label + ' should be reachable after Enter')
        }
        await actions.getByRole('button', { name: 'Indicators', exact: true }).tap()
        await page.getByRole('button', { name: 'Close chart tools' }).tap()

        for (const replace of [false, true]) {
          await ticker.tap()
          if (replace) await page.keyboard.press('Backspace')
          await page.keyboard.press('Enter')
          assert.equal(await ticker.evaluate(el => el === document.activeElement), false)
          assert.equal(await ticker.inputValue(), 'MSFT')
        }
        checks.push({ origin, width, height, ticker: 'MSFT', chartAndActionsReachable: true })
      } finally {
        await page.context().close()
      }
    }
  }
  console.log(JSON.stringify({ checks }))
} finally {
  await browser.close()
}
