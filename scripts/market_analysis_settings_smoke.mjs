import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import roster from '../frontend/src/watchlist-roster.json' with { type: 'json' }
import { seedOpeningChart } from './chart-browser.mjs'

const target = process.argv[2]
const hosted = target.startsWith('http')
const origin = hosted ? target : `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const scheduleSmoke = process.env.ARBITRADE_SCHEDULE_SMOKE === '1'
const fixture = `http://127.0.0.1:${process.env.ARBITRADE_BACKEND_PORT}/fixture/market-analysis`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const symbol = entry => entry.split('/')[0]
const sorted = entries => entries.toSorted((a, b) => symbol(a).localeCompare(symbol(b), 'en-US'))
const results = []

try {
  for (const width of [1440, 390]) {
    const phone = width === 390
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone })
    page.setDefaultTimeout(15000)
    const button = name => page.getByRole('button', { name, exact: true })
    const click = locator => phone ? locator.tap() : locator.click()
    const ai = page.getByRole(phone ? 'button' : 'tab', { name: 'AI', exact: true })
    const settings = button('Market analysis settings')
    const homeSettings = page.locator('.market-analysis-card').getByRole('button', { name: 'Market analysis settings', exact: true })
    const homeRun = page.locator('.analysis-run-home').getByRole('button', { name: 'Run fresh analysis', exact: true })
    const pills = page.locator('.analysis-ticker-pill > span')
    const field = page.getByRole('textbox', { name: 'Tickers to include' })
    const readState = async () => {
      const response = await page.request.get(`${origin}/api/market-analysis`)
      assert(response.ok())
      return response.json()
    }
    const readSettings = async () => {
      const { tickers, times } = await readState()
      return { tickers, times }
    }
    const openSettings = async () => {
      if (!(await settings.isVisible())) await click(button('Market analysis'))
      await click(settings)
      await field.waitFor()
    }
    const save = async () => {
      const update = page.waitForResponse(response => response.url().endsWith('/api/market-analysis/settings') &&
        response.request().method() === 'PUT')
      await click(button('Save'))
      const response = await update
      assert(response.ok())
      await field.waitFor({ state: 'hidden' })
      return response.json()
    }
    try {
      const saved = await readSettings()
      if (scheduleSmoke) await seedOpeningChart(page)
      if (scheduleSmoke && !hosted) await page.clock.install({ time: new Date('2026-12-03T13:06:00-05:00') })
      if (scheduleSmoke && hosted) {
        const live = await readState()
        if (live.schedule_enabled === false && live.report) {
          await page.clock.install({ time: Date.parse(live.report.generated_at) + 1000 })
        }
      }
      await page.goto(origin)
      await click(ai)
      if (scheduleSmoke) {
        await page.locator('#market-preview-title').waitFor()
        if ((await readState()).schedule_enabled === false) await homeRun.waitFor()
        assert.equal(await homeSettings.count(), 0)
      }
      await openSettings()
      assert.deepEqual(await pills.allTextContents(), sorted(saved.tickers))

      if (scheduleSmoke) {
        const toggle = page.getByRole('switch', { name: 'Daily run times', exact: true })
        const original = await readState()
        const savedValue = String(original.schedule_enabled)
        const push = page.getByRole('switch', { name: 'Push notifications', exact: true })
        assert.equal(await push.count(), phone ? 1 : 0)
        assert.equal(typeof original.schedule_enabled, 'boolean')
        assert.equal(await toggle.getAttribute('aria-checked'), savedValue)
        assert.equal(await page.locator('.analysis-schedule').getByText(/Eastern/i).count(), 0)
        assert.deepEqual(await page.locator('.analysis-run-time input').evaluateAll(inputs => inputs.map(input => input.value)),
          original.times)
        const thumb = () => toggle.evaluate(element => getComputedStyle(element, '::after').insetInlineStart)
        const initialThumb = await thumb()
        if (phone) await toggle.tap()
        else await toggle.press('Space')
        assert.notEqual(await toggle.getAttribute('aria-checked'), savedValue)
        assert.notEqual(await thumb(), initialThumb)
        assert.equal((await readState()).schedule_enabled, original.schedule_enabled)
        await click(button('Cancel'))
        await field.waitFor({ state: 'hidden' })
        await openSettings()
        assert.equal(await toggle.getAttribute('aria-checked'), savedValue)

        if (!hosted) {
          assert.equal(original.schedule_enabled, true)
          assert(original.report?.slot)
          const generatedAt = Date.parse(original.report.generated_at)
          const lifetime = 24 * 60 * 60 * 1000
          const editedTimes = phone ? ['08:10', ...original.times.slice(0, -1)] : original.times
          if (phone) {
            const inputs = page.locator('.analysis-run-time input')
            await inputs.last().fill('08:10')
            await inputs.last().press('Tab')
            assert.deepEqual(await inputs.evaluateAll(elements => elements.map(input => input.value)), editedTimes)
          }
          await click(toggle)
          assert.equal(await toggle.getAttribute('aria-checked'), 'false')
          const paused = await save()
          assert.equal(paused.schedule_enabled, false)
          assert.equal(paused.due, null)
          assert.equal(paused.next, null)
          assert.equal(paused.revision, original.revision)
          assert.equal(paused.report?.slot, original.report?.slot)
          assert.deepEqual(paused.times, editedTimes)

          if (!(await button('Market analysis').isVisible())) await click(button('Back to AI'))
          await button('Market analysis').waitFor()
          assert.equal(await page.locator('#market-preview-date').getAttribute('datetime'), original.report.generated_at)
          await homeRun.waitFor()
          assert.equal(await homeSettings.count(), 0)

          await page.clock.setSystemTime(generatedAt + lifetime + 1000)
          await page.reload()
          await click(ai)
          await homeRun.waitFor()
          assert.equal(await button('Market analysis').count(), 0)
          assert.equal(await page.locator('#market-analysis-panel').count(), 0)
          assert.equal(await homeSettings.count(), 0)
          assert.deepEqual(await readSettings(), { ...saved, times: editedTimes })

          const prepared = await page.request.post(fixture + '/manual')
          assert(prepared.ok())
          const { cutoff } = await prepared.json()
          const accepted = page.waitForResponse(response => response.url().endsWith('/api/market-analysis/run'))
          await click(homeRun)
          assert.equal((await accepted).status(), 202)
          await page.getByText('Running fresh market analysis…', { exact: true }).waitFor()
          await page.clock.setSystemTime(Date.parse(cutoff) + 1000)
          assert((await page.request.post(fixture + '/release')).ok())
          await page.getByText('Market analysis updated.', { exact: true }).waitFor()
          await button('Market analysis').waitFor()
          const manual = await readState()
          assert.equal(manual.schedule_enabled, false)
          assert.equal(manual.report.trigger, 'manual')
          const audit = await page.request.get(fixture + '/audit')
          assert(audit.ok())
          assert((await audit.json()).reports.some(report => report.trigger === 'manual' && report.slot === manual.report.slot))
          await page.reload()
          await click(ai)
          await homeRun.waitFor()
          await openSettings()
          assert.equal(await toggle.getAttribute('aria-checked'), 'false')
          await click(toggle)
          const resumed = await save()
          assert.equal(resumed.schedule_enabled, true)
          assert.equal(resumed.due, null)
          assert.equal(resumed.next, phone ? '2026-12-03T08:10:00-05:00' : original.next)
          assert.deepEqual(resumed.times, editedTimes)
        }
        const checkHostedExpiration = hosted && original.schedule_enabled === false && Boolean(original.report)
        if (checkHostedExpiration) {
          await click(button('Cancel'))
          await page.clock.setSystemTime(Date.parse(original.report.generated_at) + 24 * 60 * 60 * 1000 + 1000)
          await page.reload()
          await click(ai)
          await homeRun.waitFor()
          assert.equal(await button('Market analysis').count(), 0)
          assert.equal(await page.locator('#market-analysis-panel').count(), 0)
          assert.equal(await homeSettings.count(), 0)
        }
        results.push({ width, cancelRestored: true, savedRoundTrip: !hosted, editedTimesWhilePaused: !hosted && phone,
          manualWhilePaused: !hosted, expirationChecked: !hosted || checkHostedExpiration })
        continue
      }

      const early = 'AAAA/XLF', late = 'ZZZZ'
      assert(!saved.tickers.some(entry => [symbol(early), late].includes(symbol(entry))))
      await field.fill(`${late.toLowerCase()}, ${early.toLowerCase()}`)
      await field.press('Enter')
      const withManual = sorted([...saved.tickers, early, late])
      assert.deepEqual(await pills.allTextContents(), withManual)
      assert.equal(await pills.first().innerText(), early)
      assert.equal(await pills.last().innerText(), late)
      await click(button(`Remove ${early}`))
      const afterRemoval = withManual.filter(entry => entry !== early)
      assert.deepEqual(await pills.allTextContents(), afterRemoval)

      const etfs = roster.sectors.map(group => group.symbol).filter(etf => !afterRemoval.some(entry => symbol(entry) === etf))
      await page.getByLabel('Add from watchlist').selectOption('sector-etfs')
      await click(button('Add group'))
      assert.deepEqual(await pills.allTextContents(), sorted([...afterRemoval, ...etfs]))
      await click(button('Cancel'))
      await field.waitFor({ state: 'hidden' })
      assert.deepEqual(await readSettings(), saved)

      if (!hosted && phone) {
        await click(settings)
        await field.waitFor()
        assert.deepEqual(await pills.allTextContents(), sorted(saved.tickers))
        await field.fill(`${late} ${early}`)
        await field.press('Enter')
        await save()
        assert.deepEqual(await readSettings(), { ...saved, tickers: [...saved.tickers, late, early] })
        await click(settings)
        await field.waitFor()
        assert.deepEqual(await pills.allTextContents(), withManual)
      }
      results.push({ width, savedTickers: saved.tickers.length, importedEtfs: etfs.length, savedRoundTrip: !hosted && phone })
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify({ origin, results }))
