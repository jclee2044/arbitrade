import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { hoverCandle, hoverValues } from './chart-browser.mjs'

const output = process.argv[2]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
const readCache = () => JSON.parse(readFileSync(process.env.ARBITRADE_DATABASE.replace(/\.sqlite3$/, '-AAP.history.json')))
try {
  await page.goto(`http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}/`)
  await page.locator('[data-frame="1d"]').click()
  const ticker = page.getByRole('textbox', { name: 'Ticker' })
  await ticker.fill('AAP')
  await ticker.press('Enter')
  const waitForClose = stamp => page.waitForFunction(stamp => {
    const market = document.querySelector('.market-column')?.__vueParentComponent.props.market
    return market?.symbol === 'AAP' && market.latest?.timestamp === stamp
  }, stamp)
  await waitForClose('2026-11-11T14:30:00Z')
  assert.equal(readCache().rows.at(-1).date, '2026-11-11')
  const closing = await page.request.post(`http://127.0.0.1:${process.env.ARBITRADE_BACKEND_PORT}/fixture/closing-quote`)
  assert(closing.ok())
  const { price } = await closing.json()
  const date = '2026-11-12'
  const stamp = `${date}T14:30:00Z`
  await waitForClose(stamp)
  const card = await hoverCandle(page, stamp)
  assert.equal((await hoverValues(card)).Close, `$${price.toFixed(2)}`)
  const cached = readCache().rows.at(-1)
  assert.deepEqual([cached.date, cached.close], [date, price])
  await page.screenshot({ path: resolve(output, 'daily-close.png') })
  console.log(JSON.stringify({ last_session: date, displayed_close: price, preserved_volume: cached.volume }))
} finally {
  await browser.close()
}
