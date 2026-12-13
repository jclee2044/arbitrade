import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN ?? `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })

async function slide(page, trigger, destination, direction, surface, activate = () => trigger.click()) {
  await page.waitForFunction(() => !document.documentElement.dataset.pageSlide)
  await trigger.click({ trial: true })
  const label = await trigger.getAttribute('aria-label') || await trigger.innerText()
  const sample = await page.evaluateHandle(({ direction, surface }) => ({ value: new Promise(resolve => {
    const root = document.documentElement
    const target = document.querySelector(surface)
    const width = target.getBoundingClientRect().width
    const started = performance.now()
    const fragments = []
    const offset = which => {
      const value = getComputedStyle(root, `::view-transition-${which}(workspace-page)`).transform
      return new DOMMatrixReadOnly(value === 'none' ? undefined : value).m41
    }
    function measure(now) {
      const incoming = offset('new'), outgoing = offset('old')
      if (target.dataset.pageSlide && fragments.length < 12) fragments.push({
        name: target.dataset.pageSlide, incoming, outgoing,
        animations: document.getAnimations().map(animation => animation.animationName),
      })
      if (target.dataset.pageSlide && incoming * -direction > width / 8 && outgoing * direction > width / 8) {
        resolve({ width, incoming, outgoing })
      } else if (now - started > 3500) resolve({ fragments, support: typeof document.startViewTransition,
        hidden: document.hidden, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        connected: target.isConnected })
      else requestAnimationFrame(measure)
    }
    requestAnimationFrame(measure)
  }) }), { direction, surface })
  await activate()
  await destination.waitFor()
  const frame = await sample.evaluate(state => state.value)
  await sample.dispose()
  assert(frame.width, label + ' expected both pages to pass through an intermediate slide position ' + JSON.stringify(frame))
  assert(Math.abs((frame.outgoing - frame.incoming) * direction - frame.width) < 2)
}

async function desktopReportSlide(page, trigger, open) {
  const drawer = page.locator('#market-analysis-view')
  const railWidth = await drawer.evaluate(node => parseFloat(getComputedStyle(node).width))
  const result = await page.evaluateHandle(({ railWidth, open }) => {
    const drawer = document.querySelector('#market-analysis-view')
    return { movement: new Promise(resolve => {
      const start = performance.now()
      function sample(now) {
        const content = drawer.querySelector('.analysis-scroll')
        const x = content && new DOMMatrixReadOnly(getComputedStyle(content).transform).m41
        const width = drawer.getBoundingClientRect().width
        if (drawer.hasAttribute('data-open') === open && x > 2 && x < 42 && Math.abs(width - railWidth) > 8) resolve(true)
        else if (now - start > 2400) resolve(false)
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }) }
  }, { railWidth, open })
  await trigger.click()
  assert(await result.evaluate(state => state.movement), 'Expected the desktop report contents and rail to slide together')
  await result.dispose()
  await drawer.waitFor({ state: open ? 'visible' : 'hidden' })
}

async function reportSwipe(page, width, report, market, back, motion) {
  const touch = await page.context().newCDPSession(page)
  const send = (type, x, y) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: x === undefined ? [] : [{ x, y }],
  })
  async function drag(x, distance) {
    await send('touchStart', x, 231)
    for (const step of [.25, .6, 1]) await send('touchMove', x + distance * step, 231)
  }
  try {
    for (const [x, distance, end] of [
      [width - 12, -105, 'touchEnd'],
      [55, 105, 'touchEnd'],
      [12, 35, 'touchEnd'],
      [12, 105, 'touchCancel'],
    ]) {
      await drag(x, distance)
      await send(end)
      assert(await report.isVisible(), 'Only a completed left-edge swipe closes Market Analysis')
    }
    const finish = async () => {
      await drag(12, 105)
      assert(await report.isVisible(), 'Market Analysis stays visible until release')
      assert.equal(await page.locator('html').getAttribute('data-page-slide'), null)
      await send('touchEnd')
    }
    if (motion) await slide(page, back, market, 1, '#desk', finish)
    else await finish()
    await market.waitFor()
    await report.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector('.mobile-nav button[value="ai"]')?.ariaCurrent === 'page')
  } finally {
    await touch.detach()
  }
}

try {
  for (const width of [390, 1440, 320]) {
    const mobile = width < 700
    const reduced = width === 320
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile,
      reducedMotion: reduced ? 'reduce' : 'no-preference' })
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    await page.locator('#app:not([inert]) > #desk').waitFor({ timeout: 30000 })
    const nav = name => page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name, exact: true })
    const selected = name => nav(name).and(page.locator('[aria-current="page"]'))
    const button = name => page.getByRole('button', { name, exact: true })
    const report = name => page.locator('#market-analysis-view').getByRole('heading', { name, exact: true })
    const market = button('Market analysis')
    const skills = button('Skills')
    const skillsPage = page.getByRole('heading', { name: 'Skills', exact: true })
    if (reduced) {
      await nav('AI').click()
      await market.click()
      await report('Market Analysis').waitFor()
      await reportSwipe(page, width, report('Market Analysis'), market, button('Back to AI'), false)
      await skills.click()
      await skillsPage.waitFor()
      await button('Back to AI tab').click()
      await skills.waitFor()
      assert.equal(await page.locator('html').getAttribute('data-page-slide'), null)
    } else {
      if (mobile) {
        const touch = await page.context().newCDPSession(page)
        await slide(page, nav('Chart'), selected('Watchlist'), 1, '#desk', async () => {
          for (const [type, x] of [['touchStart', 12], ['touchMove', 41], ['touchMove', 112], ['touchEnd']]) {
            await touch.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: 231 }] : [] })
          }
        })
        await touch.detach()
        for (const [from, to, direction] of [['Watchlist', 'Chart', -1], ['Chart', 'Watchlist', 1], ['Watchlist', 'AI', -1],
          ['AI', 'Backtest', -1], ['Backtest', 'AI', 1]]) {
          await selected(from).waitFor()
          await slide(page, nav(to), selected(to), direction, '#desk')
        }
        await slide(page, market, report('Market Analysis'), -1, '#desk')
      } else {
        await page.getByRole('tab', { name: 'AI', exact: true }).click()
        await desktopReportSlide(page, market, true)
        await page.waitForFunction(() => !document.querySelector('#market-analysis-view').getAnimations().length)
      }
      const reportSurface = mobile ? '#desk' : '#market-analysis-view'
      await slide(page, button('Market analysis settings'), report('Settings'), -1, reportSurface)
      await slide(page, button('Strong setup alerts'), report('Strong setup alerts'), -1, reportSurface)
      await slide(page, button('Back to settings'), report('Settings'), 1, reportSurface)
      await slide(page, button('Back to report'), report('Market Analysis'), 1, reportSurface)
      await page.waitForFunction(() => !document.documentElement.dataset.pageSlide)
      if (mobile) await reportSwipe(page, width, report('Market Analysis'), market, button('Back to AI'), true)
      else await desktopReportSlide(page, button('Back to AI'), false)
      const skillsSurface = mobile ? '#desk' : '#rail-content'
      await slide(page, skills, skillsPage, -1, skillsSurface)
      await slide(page, button('Back to AI tab'), skills, 1, skillsSurface)
      assert(await skills.evaluate(el => el === document.activeElement))
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
  const fallback = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await fallback.addInitScript(() => Object.defineProperty(document, 'startViewTransition', { value: undefined }))
  await fallback.goto(origin)
  await fallback.locator('#app:not([inert]) > #desk').waitFor({ timeout: 30000 })
  const ai = fallback.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true })
  await ai.click()
  await fallback.waitForFunction(() => {
    const desk = document.getElementById('desk')
    return desk.getAnimations().some(animation => animation.effect.getKeyframes().some(frame => frame.translate === '24%'))
  })
  await ai.and(fallback.locator('[aria-current="page"]')).waitFor()
  await fallback.waitForFunction(() => !document.getElementById('desk').getAnimations().length)
  await fallback.close()
  console.log(JSON.stringify({ widths: [390, 1440, 320], checked: ['four mobile tabs and edge swipe', 'Market Analysis entry and left-edge return to AI',
    'report settings and alerts', 'Skills entry and exit', 'fallback, reduced motion and focus restoration'] }))
} finally {
  await browser.close()
}
