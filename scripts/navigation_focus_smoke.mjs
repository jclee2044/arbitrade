import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const urls = process.argv.slice(2).filter(value => value.startsWith('http'))
if (!urls.length) urls.push(`http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}/`)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
const results = []
const unexpectedOutlines = []

async function focusState(locator) {
  await locator.waitFor()
  return locator.evaluate(element => {
    const { outlineStyle, outlineWidth, outlineColor, backgroundColor } = getComputedStyle(element)
    return {
      focused: document.activeElement === element,
      focusVisible: element.matches(':focus-visible'),
      outline: outlineStyle === 'none' ? null : `${outlineStyle} ${outlineWidth} ${outlineColor}`,
      backgroundColor,
    }
  })
}

async function landing(locator, name) {
  const state = await focusState(locator)
  assert(state.focused, `${name} receives focus`)
  if (state.outline) unexpectedOutlines.push({ name, ...state })
  return state
}

async function visibleControl(locator, name, unfocusedBackground) {
  const state = await focusState(locator)
  const tinted = unfocusedBackground && state.backgroundColor !== unfocusedBackground
  assert(state.focused && state.focusVisible && (state.outline || tinted),
    `${name} shows keyboard focus: ${JSON.stringify(state)}`)
}

try {
  for (const url of urls) {
    for (const mobile of [true, false]) {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
      })
      try {
        await page.goto(url)
        const button = name => page.getByRole('button', { name, exact: true })
        const heading = name => page.getByRole('heading', { name, exact: true })
        const pointer = locator => mobile ? locator.tap() : locator.click()
        const activate = async (locator, key) => {
          await locator.focus()
          await page.keyboard.press(key)
        }
        await pointer(mobile ? button('AI') : page.getByRole('tab', { name: 'AI', exact: true }))
        const preview = button('Market analysis')
        await pointer(preview)
        const reportTap = await landing(heading('Market Analysis'), 'Market Analysis after pointer activation')
        await pointer(button('Back to AI'))
        await activate(preview, 'Enter')
        const reportKey = await landing(heading('Market Analysis'), 'Market Analysis after Enter')
        const settings = button('Market analysis settings')
        const settingsBackground = (await focusState(settings)).backgroundColor
        await page.keyboard.press('Tab')
        await visibleControl(settings, 'Market Analysis settings button', settingsBackground)
        await page.keyboard.press('Enter')
        const settingsKey = await landing(heading('Settings'), 'Settings after Enter')
        await activate(button('Strong setup alerts'), 'Enter')
        const setupKey = await landing(heading('Strong setup alerts'), 'Strong setup alerts after Enter')
        await pointer(button('Back to settings'))
        await pointer(button('Back to report'))
        await pointer(button('Back to AI'))
        const result = { url, mobile, reportTap, reportKey, settingsKey, setupKey }
        if (mobile) {
          await pointer(button('Chart'))
          const bell = page.getByRole('button', { name: /^Chart alerts for / })
          const dialog = page.getByRole('dialog', { name: 'Chart alerts', exact: true })
          await pointer(bell)
          result.alertTap = await landing(dialog, 'Chart alerts after tap')
          await pointer(bell)
          await activate(bell, 'Enter')
          result.alertKey = await landing(dialog, 'Chart alerts after Enter')
          await page.keyboard.press('Tab')
          await visibleControl(dialog.getByRole('button', { name: '1m', exact: true }), 'Alert timeframe button')
          await page.keyboard.press('Escape')
          await dialog.waitFor({ state: 'hidden' })
          await visibleControl(bell, 'Chart alerts button after Escape')
        }
        results.push(result)
      } finally {
        await page.close()
      }
    }
  }
  console.log(JSON.stringify({ results }))
  assert.deepEqual(unexpectedOutlines, [], 'Navigation focus should leave headings and dialog frames clear')
} finally {
  await browser.close()
}
