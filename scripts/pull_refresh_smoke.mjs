import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const port = process.env.ARBITRADE_FRONTEND_PORT
const sites = port ? ['http://127.0.0.1:' + port] : process.argv.slice(2)
assert(sites.length)

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const checked = []
try {
  for (const site of sites) {
    for (const [width, height] of [[390, 844], [320, 568]]) {
      const deviceScaleFactor = width === 390 ? 3 : 2
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor, hasTouch: true, isMobile: true })
      await page.route('**/brand/reload-wheel.svg', route => route.abort())
      await page.goto(site)
      const opening = page.locator('#arbitrade-opening')
      const wheel = page.locator('.pull-reveal .reload-wheel')
      const masthead = page.locator('.masthead')
      const chart = page.locator('.chart canvas').first()
      await opening.waitFor({ state: 'hidden' })
      await chart.waitFor({ state: 'visible' })
      // Exercise the safe-area gap even without a browser status bar.
      await page.addStyleTag({ content: ':root { --app-safe-top: 59px }' })
      const session = await page.context().newCDPSession(page)
      const touch = (type, ...points) => session.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y]) => ({ x, y })),
      })
      const selectors = ['.masthead', '#desk', '.plot-wrap', '.chart canvas', '#timeframe', '.mobile-nav']
      const measure = () => page.evaluate(selectors => selectors.map(selector => {
        const { y, height } = document.querySelector(selector).getBoundingClientRect()
        return { y, height }
      }), selectors)
      await page.waitForFunction(() => document.querySelector('.chart canvas').getBoundingClientRect().height > 1)
      const initial = await measure()
      const mastheadPosition = () => masthead.evaluate(el => getComputedStyle(el).position)
      assert.equal(await mastheadPosition(), 'sticky')
      const checkPosition = (bounds, offset, indexes = selectors.keys()) => {
        for (const index of indexes) {
          const { y, height } = bounds[index]
          const selector = selectors[index]
          const expectedOffset = selector === '.mobile-nav' ? 0 : offset
          assert(Math.abs(height - initial[index].height) < 1, selector + ' height changed: ' + height + ' vs ' + initial[index].height)
          assert(Math.abs(y - initial[index].y - expectedOffset) < 1,
            selector === '.mobile-nav' ? 'Bottom navigation should stay fixed' : selector + ' did not share the pull offset')
        }
      }
      const x = width / 2
      const y = initial[0].y + 20
      async function pull(distance) {
        await touch('touchStart', [x, y])
        await touch('touchMove', [x, y + distance])
        await wheel.waitFor({ state: 'visible', timeout: 1500 })
        checkPosition(await measure(), Math.min(90, distance) * .74)
        const offset = (await masthead.boundingBox()).y - initial[0].y
        assert(Number.isInteger(offset), 'Keep the masthead at its resting pixel alignment')
        assert(await page.locator('.mobile-nav').evaluate(nav => [...nav.querySelectorAll('button')].every(button => {
          const { x, y, width, height } = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        })), 'Bottom navigation should stay above the sliding workspace')
        const tray = await wheel.evaluate(el => {
          const tray = el.closest('.pull-reveal')
          const { top, bottom } = tray.getBoundingClientRect()
          const wheelBounds = el.getBoundingClientRect()
          return { top, bottom, clipsWheel: getComputedStyle(tray).overflowY === 'hidden',
            coversWheelCenter: wheelBounds.top + wheelBounds.height / 2 >= top &&
              wheelBounds.top + wheelBounds.height / 2 <= bottom }
        })
        assert(tray.clipsWheel && tray.coversWheelCenter && tray.top === initial[0].y &&
          Math.abs(tray.bottom - (await masthead.boundingBox()).y) < 1,
        'The wheel should paint inside the tray above the masthead')
      }
      async function release({ remount = false } = {}) {
        await page.evaluate(selectors => {
          const wheel = document.querySelector('.pull-wheel-fade')
          const strip = wheel.parentElement
          window.refreshFrames = []
          function sample() {
            if (!wheel.isConnected) return
            window.refreshFrames.push({
              offset: strip.getBoundingClientRect().height,
              opacity: Number(getComputedStyle(wheel).opacity),
              bounds: selectors.map(selector => {
                const { y, height } = document.querySelector(selector).getBoundingClientRect()
                return { y, height }
              }),
            })
            requestAnimationFrame(sample)
          }
          sample()
        }, selectors)
        await touch('touchEnd')
        await wheel.waitFor({ state: 'detached' })
        const frames = await page.evaluate(() => window.refreshFrames)
        frames.forEach(({ bounds, offset }) => {
          // Refresh can briefly clear the legend while the replacement chart loads.
          checkPosition(bounds, offset, [0, 1, 4, 5])
        })
        assert(frames.some(({ offset, opacity }) => offset > 1 && offset < frames[0].offset - 1 && opacity > 0 && opacity < 1),
          'Release should paint intermediate positions with a fading wheel')
        assert(frames.at(-1).offset < 1, 'The last frame should nearly reach the resting position')
        if (remount) {
          // Live chart presets can populate after the wheel has settled.
          await page.waitForFunction(expected => {
            const plot = document.querySelector('.plot-wrap')
            return plot && Math.abs(plot.getBoundingClientRect().height - expected) < 1
          }, initial[2].height, { timeout: 10000 })
        }
        checkPosition(await measure(), 0)
        assert.equal(await mastheadPosition(), 'sticky')
      }
      const original = await chart.elementHandle()
      await pull(46)
      assert.match(await wheel.evaluate(el => getComputedStyle(el).maskImage), /^url\("data:image\/svg\+xml/,
        'The wheel should render without a separate network request')
      await release()
      assert.equal(await original.evaluate(el => el.isConnected), true, 'A short pull must keep the current chart')
      await pull(95)
      await release({ remount: true })
      assert.equal(await original.evaluate(el => el.isConnected), false, 'A full pull must refresh the workspace')
      await pull(46)
      await touch('touchEnd')
      await page.waitForFunction(() => {
        const height = document.querySelector('.pull-reveal').getBoundingClientRect().height
        return height > 1 && height < 32
      }, null, { polling: 'raf' })
      const secondStart = initial[0].y + 2
      await touch('touchStart', [x, secondStart])
      await touch('touchMove', [x, secondStart + 46])
      assert((await masthead.boundingBox()).y > initial[0].y + 33, 'A second pull from the green tray should take over the return')
      await touch('touchCancel')
      await wheel.waitFor({ state: 'detached' })
      checkPosition(await measure(), 0)
      await pull(46)
      await masthead.evaluate((header, point) => {
        const move = new TouchEvent('touchmove', { bubbles: true, cancelable: false,
          touches: [new Touch({ identifier: 0, target: header, clientX: point.x, clientY: point.y })] })
        header.dispatchEvent(move)
      }, { x, y: y + 95 })
      await wheel.waitFor({ state: 'detached' })
      await touch('touchEnd')
      assert.equal(await chart.count(), 1)
      checkPosition(await measure(), 0)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await pull(46)
      assert.equal(await wheel.evaluate(el => getComputedStyle(el).animationName), 'none')
      await touch('touchCancel')
      await wheel.waitFor({ state: 'detached' })
      checkPosition(await measure(), 0)
      await page.getByRole('button', { name: 'Watchlist', exact: true }).tap()
      const desk = page.locator('#desk')
      await desk.evaluate(el => { el.scrollTop = el.scrollHeight })
      const anchor = await desk.evaluateHandle(el => {
        const marker = document.createElement('div')
        marker.style.cssText = 'position:fixed;top:10px;left:10px;pointer-events:none'
        el.append(marker)
        return marker
      })
      const scrollTop = await desk.evaluate(el => el.scrollTop)
      assert(scrollTop > 0, 'The Watchlist should be scrolled before pulling its masthead')
      await touch('touchStart', [x, y])
      await touch('touchMove', [x, y + 46])
      await wheel.waitFor({ state: 'visible', timeout: 1500 })
      assert.equal(await desk.evaluate(el => el.scrollTop), scrollTop)
      assert.equal(await anchor.evaluate(el => el.getBoundingClientRect().top), 10,
        'Fixed overlays in the workspace should keep their viewport coordinates')
      assert(Math.abs((await masthead.boundingBox()).y - initial[0].y - 46 * .74) < 1)
      await touch('touchCancel')
      await wheel.waitFor({ state: 'detached' })
      assert.equal(await desk.evaluate(el => el.scrollTop), scrollTop)
      await desk.evaluate(el => { el.scrollTop = 0 })
      await touch('touchStart', [x, 275])
      await touch('touchMove', [x, 200])
      await touch('touchMove', [x, 135])
      await touch('touchEnd')
      await page.waitForFunction(() => document.querySelector('#desk').scrollTop > 0)
      await page.getByRole('button', { name: 'AI', exact: true }).tap()
      const assistant = page.locator('.chart-chat')
      await assistant.locator('.desk-agent-gem').tap()
      await assistant.locator('.chat-composer-field').blur()
      await page.waitForFunction(() => !!document.querySelector('.chart-chat[data-expanded]'))
      const aiMastheadY = (await masthead.boundingBox()).y
      await touch('touchStart', [x, aiMastheadY + 20])
      await touch('touchMove', [x, aiMastheadY + 66])
      await wheel.waitFor({ state: 'visible', timeout: 1500 })
      const aiWheel = await wheel.boundingBox()
      assert(aiWheel.y + aiWheel.height <= (await masthead.boundingBox()).y,
        'The expanded AI masthead must slide below the wheel')
      await touch('touchCancel')
      await wheel.waitFor({ state: 'detached' })
      assert.equal((await masthead.boundingBox()).y, aiMastheadY)
      checked.push({ site, width, height })
      await page.close()
    }
  }
  console.log(JSON.stringify({ pullRefresh: checked }))
} finally {
  await browser.close()
}
