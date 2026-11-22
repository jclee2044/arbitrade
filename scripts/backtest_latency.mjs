import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const output = process.argv[2]
const reference = JSON.parse(readFileSync(join(output, 'reference.json'), 'utf8'))
const selected = reference.facts.findLast(row => row.crossover && row.reason !== 'warmup')
const browser = await chromium.launch({
  ...(process.env.ARBITRADE_CHROMIUM === 'playwright' ? {} : { executablePath: process.env.ARBITRADE_CHROMIUM || '/usr/bin/chromium' }),
  chromiumSandbox: !process.env.CI,
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1120 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))

try {
  await page.goto('http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT)
  const tab = page.getByRole('button', { name: 'Backtest', exact: true })
  const review = page.locator('.backtest-result')
  await tab.waitFor()
  await page.evaluate(({ cutoff, verdict }) => {
    document.addEventListener('click', event => {
      const button = event.target.closest('button')
      if (button?.textContent !== 'Backtest' || button.getAttribute('aria-pressed') !== 'false') return
      const start = performance.now()
      window.backtestPaint = new Promise((resolve, reject) => {
        function check() {
          if (performance.now() - start > 12000) return reject(new Error('Timed out waiting for correct backtest display'))
          const chart = document.querySelector('.trade-plot canvas')
          const box = chart?.getBoundingClientRect()
          const cutoffPicker = document.querySelector('.signal-heading select')
          const correct = document.querySelector('.backtest-result b')?.textContent === '$1,000 → $1,043.70'
            && document.querySelector('#backtest-verdict')?.textContent === 'Rule decision · ' + verdict.toUpperCase()
            && cutoffPicker?.value === cutoff && box?.width > 0 && box.height > 0
            && box.top < innerHeight && box.bottom > 0 && box.left < innerWidth && box.right > 0
            && !chart.closest('[inert], [aria-hidden="true"]') && getComputedStyle(chart).visibility === 'visible'
          if (!correct) return requestAnimationFrame(check)
          // Paint opportunity after Vue mounted the chart and bound the correct result.
          requestAnimationFrame(() => resolve(performance.now() - start))
        }
        requestAnimationFrame(check)
      })
    }, true)
  }, selected)

  const samples = []
  for (let index = 0; index <= 30; index++) {
    await page.evaluate(() => performance.clearResourceTimings())
    const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/backtests/daily')
    await tab.click()
    const paint = await page.evaluate(() => window.backtestPaint)
    const http = await response
    assert.equal(http.status(), index === 0 ? 200 : 304)
    const sample = await page.evaluate(() => {
      const requests = performance.getEntriesByType('resource')
        .filter(row => new URL(row.name).pathname === '/api/backtests/daily')
      const sum = read => requests.reduce((total, row) => total + read(row), 0)
      return {
        body_bytes: sum(row => row.encodedBodySize),
        transfer_bytes: sum(row => row.transferSize),
        fetch_ms: sum(row => row.responseEnd - row.startTime),
        server_ms: sum(row => row.serverTiming.find(t => t.name === 'endpoint')?.duration ?? 0),
        facts: JSON.parse(document.querySelector('.backtest-reading pre').textContent),
      }
    })
    assert.deepEqual(sample.facts, selected)
    delete sample.facts
    samples.push({ paint_ms: paint, status: http.status(), ...sample })
    await tab.click()
    await review.waitFor({ state: 'hidden' })
  }
  // Verify the complete API result independently of the timed browser interactions.
  const raw = await page.request.get(new URL('/api/backtests/daily?variant=baseline', page.url()).href)
  assert.deepEqual(await raw.json(), reference)
  assert.deepEqual(errors, [])
  const warm = samples.slice(1)
  writeFileSync(join(output, 'samples.json'), JSON.stringify(samples, null, 2))
  assert(warm.every(sample => sample.body_bytes === 0), 'A warm 304 must transfer zero body bytes')
  const summary = {}
  for (const field of Object.keys(warm[0])) {
    const sorted = warm.map(row => row[field]).sort((a, b) => a - b)
    summary[field] = Object.fromEntries([['p50', .5], ['p95', .95]].map(([key, p]) =>
      [key, sorted[Math.ceil(sorted.length * p) - 1]]))
  }

  // Simulate a server version change after the timed samples. One validation in
  // flight survives closing and reopening the tab, and both mounts share it.
  const failover = await browser.newPage()
  await failover.goto(page.url())
  const open = failover.getByRole('button', { name: 'Backtest', exact: true })
  const result = failover.locator('.backtest-result b')
  await open.click()
  await result.waitFor()
  await open.click()
  let requests = 0
  let release
  const held = new Promise(resolve => { release = resolve })
  const replacement = structuredClone(reference)
  replacement.rule_version = 'benchmark-rule-v2'
  replacement.comparisons[0].equity = '1111'
  replacement.facts = replacement.facts.map(row => ({ ...row, rule_version: replacement.rule_version }))
  await failover.route('**/api/backtests/daily?variant=baseline', async route => {
    const tag = await route.request().headerValue('if-none-match')
    assert(tag, 'Every validation must include the last successful ETag')
    requests++
    if (requests === 1) {
      await held
      await route.fulfill({ status: 503 })
    } else {
      await route.fulfill({ json: replacement, headers: { ETag: '"benchmark-rule-v2"' } })
    }
  })
  const validate = failover.waitForRequest(req => req.url().includes('/api/backtests/daily'))
  await open.click()
  await validate
  assert.equal(await result.isVisible(), false, 'A pending validation hides the previous result')
  await open.click()
  await open.click()
  release()
  await failover.getByRole('button', { name: 'Retry' }).waitFor()
  assert.equal(requests, 1)
  assert.equal(await result.count(), 0, 'Failed validation cannot present a cached result as current')
  await failover.getByRole('button', { name: 'Retry' }).click()
  await result.waitFor()
  assert.equal(await result.innerText(), '$1,000 → $1,111.00')
  assert.equal(JSON.parse(await failover.locator('.backtest-reading pre').textContent()).rule_version, replacement.rule_version)
  assert.equal(requests, 2)
  await failover.close()
  console.log(JSON.stringify({ cold: samples[0], warm: summary, warm_count: warm.length,
    checks: ['reference equality', 'zero warm body bytes', 'overlapping opens coalesced', '503 retry loaded changed version'] }))
} finally {
  await browser.close()
}
