import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

// Each visit gets an empty browser cache. Times are relative to navigation start.
const url = process.argv[2] || 'http://127.0.0.1:5173/'
const latency = Number(process.argv[3] || 0)
const runs = Number(process.argv[4] || 3)
if (!Number.isInteger(runs) || runs < 1 || !Number.isFinite(latency) || latency < 0) {
  throw new Error('Expected nonnegative latency in milliseconds and a positive integer visit count')
}
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
try {
  for (let run = 1; run <= runs; run++) {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    if (latency) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Network.enable')
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency, downloadThroughput: 1250000, uploadThroughput: 1250000,
      })
    }
    await page.addInitScript(() => {
      // The benchmark only observes the real desk, even if an automation run exists.
      const read = window.fetch.bind(window)
      window.fetch = (input, options) => {
        const method = options?.method || input.method || 'GET'
        if (!['GET', 'HEAD'].includes(method.toUpperCase())) return Promise.reject(Error('Read-only benchmark'))
        return read(input, options)
      }
      const timings = window.startupTimes = {}
      function sample() {
        const chart = document.querySelector('.chart canvas')
        if (chart && document.querySelector('#timeframe button') && !timings.controls) {
          timings.controls = Math.round(performance.now())
        }
        if (chart && performance.getEntriesByName('arbitrade-first-chart').length && !document.querySelector('.chart-empty, .chart-preview')) {
          requestAnimationFrame(() => { timings.chart = Math.round(performance.now()) })
        } else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.goto(url, {waitUntil: 'commit'})
    await page.waitForFunction(() => window.startupTimes.chart, null, {timeout: 45000})
    await page.getByRole('tab', {name:'Indicators', exact:true}).click()
    await page.locator('.feed-details summary').click()
    await page.getByRole('button', {name:'Check connection'}).click()
    await page.getByText('Backend connected:', {exact:false}).waitFor()
    await page.getByText(/This visit · HTML response.*First chart data [0-9.]+ s/).waitFor()
    await page.waitForLoadState('load')
    const result = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0]
      const resources = performance.getEntriesByType('resource')
      const modules = resources.filter(row => /\.(js|css)$/.test(new URL(row.name).pathname))
      return {html: Math.round(nav.responseStart), loaded: Math.round(nav.loadEventEnd), firstPaint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
        ...window.startupTimes, modules: modules.length, moduleBytes: modules.reduce((sum, row) => sum + row.encodedBodySize, 0),
        api: resources.filter(row => new URL(row.name).pathname.startsWith('/api/')).map(row => [new URL(row.name).pathname.replace(/[a-f0-9-]{36}$/i, ':id'), Math.round(row.duration)])}
    })
    console.log(JSON.stringify({run, latency, ...result, errors}))
    if (result.loaded > 5000 || result.chart > 5000 || errors.length) process.exitCode = 1
    await page.context().close()
  }
} finally {
  await browser.close()
}
