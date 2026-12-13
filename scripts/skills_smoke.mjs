import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || `http://127.0.0.1:${process.env.ARBITRADE_FRONTEND_PORT}`
const readOnly = process.argv.includes('--read-only')
const prompt = '  Read the latest chart and describe nearby levels.\n\n' + 'Use the visible timeframe. '.repeat(20)
const revised = prompt + '\nMention the next earnings date if available.'
const builtinRevised = 'Assess the visible chart snapshot and explain the nearest support level.'
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })

async function enterSkills(page, mobile) {
  if (mobile) await page.getByRole('navigation', { name: 'Mobile workspace' }).getByRole('button', { name: 'AI', exact: true }).click()
  else await page.getByRole('tab', { name: 'AI', exact: true }).click()
  assert.equal(await page.getByRole('region', { name: 'Chart assessment', exact: true }).count(), 0)
  const entry = page.getByRole('button', { name: 'Skills', exact: true })
  assert.equal(await page.getByRole('heading', { name: 'Skills', exact: true }).count(), 0)
  const rail = page.locator('.study-rail')
  const coordinates = await rail.boundingBox()
  await entry.click()
  await page.getByRole('heading', { name: 'Skills', exact: true }).waitFor()
  const current = await rail.boundingBox()
  assert.equal(current.width, coordinates.width)
  assert.equal(current.x, coordinates.x)
  if (!mobile) assert.equal(current.width, 292)
  assert(await page.locator('.ai-skills-page').evaluate(el => el.scrollWidth === el.clientWidth))
  return entry
}

async function fillSkill(dialog, command, text) {
  await dialog.getByLabel('Command').fill(command)
  await dialog.getByLabel('Prompt').fill(text)
  await dialog.getByRole('button', { name: 'Save skill' }).click()
}

async function seedSlashSkills(page) {
  const api = origin + '/api/skills'
  const commands = ['alpha', 'bravo', 'charlie', 'delta', 'echo']
  const addOns = []
  if (!readOnly) {
    for (const name of commands) {
      const command = '/slash-' + name
      const response = await page.request.post(api, { data: { command, prompt: 'Read the chart and check volume.' } })
      assert.equal(response.status(), 201)
      addOns.push(await response.json())
    }
    assert.equal(addOns[4].description, 'Read the chart and check volume.')
  }
  return addOns
}

async function checkSlashMenu(page, mobile, addOns) {
  const panel = page.getByRole('region', { name: 'Desk Assistant', exact: true })
  const field = panel.getByRole('textbox', { name: 'Message for Desk Assistant' })
  const menu = page.locator('.slash-skill-menu')
  const builtin = menu.getByRole('option', { name: /\/assess-chart/ })
  await field.fill('/')
  await builtin.waitFor()
  assert.match(await builtin.innerText(), /Assess the visible chart in Chart Evaluator/)
  assert.deepEqual(await menu.evaluate(el =>
    ['.slash-skill-header strong', '.slash-skill-header span', 'code', '.slash-skill-description']
      .map(selector => getComputedStyle(el.querySelector(selector)).fontSize)), ['11px', '11px', '12px', '11px'])
  assert(!await panel.getByRole('button', { name: 'Send', exact: true }).isEnabled())
  assert(await menu.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight &&
      getComputedStyle(el).backgroundColor === 'rgb(32, 38, 46)'
  }))

  if (!readOnly) {
    await field.pressSequentially('slash')
    const list = menu.getByRole('listbox', { name: 'Skills' })
    const options = list.getByRole('option')
    assert.equal(await options.count(), 5)
    assert.equal(await list.evaluate(el => el.clientHeight / el.firstElementChild.offsetHeight), 4)
    assert.match(await options.first().innerText(), /Summarize evidence for \/slash-alpha\./)
    await list.hover()
    await page.mouse.wheel(0, 75)
    await page.waitForFunction(() => document.querySelector('.slash-skill-list').scrollTop > 0)
    await field.press('Backspace')
    for (let n = 0; n < 5; n++) await field.press('ArrowDown')
    assert(await list.evaluate(el => el.scrollTop > 0))
    await field.press('Enter')
    assert.equal(await field.inputValue(), '/slash-echo ')
    assert.equal(await field.evaluate(el => document.activeElement === el && el.selectionStart === el.value.length), true)
    await menu.waitFor({ state: 'hidden' })
    await field.fill('/slash-missing')
    await menu.getByRole('status').getByText('No matching skills').waitFor()
    await field.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }

  await field.fill('/ass')
  await builtin.waitFor()
  assert.equal(await menu.getByRole('option').count(), 1)
  if (mobile) await builtin.tap()
  else await builtin.click()
  assert.equal(await field.inputValue(), '/assess-chart ')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await panel.getByRole('log').count(), 0, 'Selecting a skill does not submit the draft')
  await field.fill('')

  await field.fill('/conte')
  const contextualize = menu.getByRole('option', { name: /\/contextualize/ })
  await contextualize.click()
  assert.equal(await field.inputValue(), '/contextualize ')
  await menu.waitFor({ state: 'hidden' })
  if (!readOnly || process.argv.includes('--contextualize-live')) {
    const override = readOnly || mobile
    const symbol = override ? 'XOM' : 'AAPL'
    const etf = override ? 'XLE' : 'XLK'
    if (override) await field.fill('/contextualize XOM')
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/desk-agent') &&
        r.request().postDataJSON().question.startsWith('/contextualize'), { timeout: 45000 }),
      panel.getByRole('button', { name: 'Send', exact: true }).click(),
    ])
    assert.equal(response.status(), 200)
    const reply = await response.json()
    assert.equal(reply.activity.routing, 'command')
    assert.deepEqual(reply.contributors.map(part => [part.specialist, part.ticker]), [['Chart Evaluator', symbol]])
    const [tool] = reply.tool_results
    assert.equal(tool.name, 'contextualize_chart')
    assert.deepEqual([tool.result.status, tool.result.market, tool.result.sector.benchmark], ['ok', 'SPY', etf])
    const answer = panel.locator('.desk-chat-answer').last()
    await answer.getByText(symbol + ' chart context', { exact: true }).waitFor()
    const text = await answer.innerText()
    assert.equal(Object.keys(tool.result.weekly_trends).length, 3)
    assert.equal((text.match(/30-week SMA/g) || []).length, 3)
    assert.equal((text.match(/13-week relative strength/g) || []).length, 2)
    for (const benchmark of ['SPY', etf]) {
      const reading = tool.result.comparisons[benchmark]
      assert.deepEqual(reading.windows.map(row => row.sessions), [1, 20])
      assert.ok(reading.relative_strength)
      assert.ok(text.includes(symbol + '/' + benchmark))
      assert.ok(text.includes(reading.relative_strength.change_pct.toFixed(2) + '%'))
    }
    const traces = panel.locator('.desk-activity').last()
    await traces.locator('summary').first().click()
    assert.equal(await traces.locator('.desk-activity-branch strong').innerText(), 'Chart Evaluator · ' + symbol)
    await panel.getByRole('button', { name: 'New chat', exact: true }).click()
    console.log(`PASS: /contextualize ${symbol} compared SPY and ${etf} at ${page.viewportSize().width}px`)
  } else {
    await field.fill('')
  }

  const selector = panel.getByRole('combobox', { name: 'Choose agent' })
  await selector.selectOption('trade_strategist')
  const strategistField = panel.getByRole('textbox', { name: 'Message for Trade Strategist' })
  await strategistField.fill('/check')
  await menu.getByRole('option', { name: /\/check-earnings/ }).click()
  assert.equal(await strategistField.inputValue(), '/check-earnings ')
  await strategistField.fill('/check-earnings AAPL')
  if (!readOnly || process.argv.includes('--earnings-live')) {
    await panel.getByRole('button', { name: 'Send', exact: true }).click()
    const reply = panel.getByRole('log')
    if (readOnly) {
      await reply.getByText(/Fiscal quarter ended/).waitFor()
      assert.match(await reply.innerText(), /Prior year/)
    } else {
      await reply.getByText(/Fiscal quarter ended Sep 26/).waitFor()
      assert.match(await reply.innerText(), /\$100,000,000.*\$90,000,000 \(derived from fiscal year minus nine months\)/)
      assert.match(await reply.innerText(), /Diluted EPS.*unavailable.*\$1.50/)
      assert.match(await reply.innerText(), /Next earnings date.*unavailable/)
    }
    await reply.getByRole('link', { name: /10-[KQ]/ }).first().waitFor()
    assert.equal(await reply.getByRole('link', { name: 'AAPL earnings on Earnings Hub' }).getAttribute('href'),
      'https://earningshub.com/quote/AAPL/earnings')
  }
  if (!readOnly || process.argv.includes('--nintendo-live')) {
    await strategistField.fill('/check-earnings NTDOY')
    await panel.getByRole('button', { name: 'Send', exact: true }).click()
    const reply = panel.getByRole('log')
    await reply.getByText(/Nintendo publishes its results in Japan/).first().waitFor()
    const official = reply.getByRole('link', { name: 'Nintendo earnings releases', exact: true }).first()
    assert.equal(await official.getAttribute('href'), 'https://www.nintendo.co.jp/ir/en/events/yearindex.html')
  }
  if (!readOnly) {
    const company = await page.request.post(origin + '/api/desk-agent', { data: {
      question: '/CHECK-EARNINGS', agent: 'stock_research', data_mode: 'live', ticker: 'MSFT',
    } })
    const companyResult = await company.json()
    assert.match(companyResult.answer, /\*\*MSFT\*\*.*Fiscal quarter ended/)
    assert.equal(companyResult.tool_results[0].result.sources.find(source => source.publisher === 'Earnings Hub').url,
      'https://earningshub.com/quote/MSFT/earnings')
    const chart = await page.request.post(origin + '/api/desk-agent', { data: { question: '/check-earnings NVDA' } })
    assert.match((await chart.json()).answer, /\*\*NVDA\*\*.*Fiscal quarter ended/)
    const invalid = await page.request.post(origin + '/api/desk-agent', { data: { question: '/check-earnings AAPL MSFT' } })
    assert.match((await invalid.json()).answer, /Enter one supported stock ticker/)
  }

  for (const { id } of addOns) {
    assert.equal((await page.request.delete(origin + '/api/skills/' + id)).status(), 204)
  }
}

try {
  for (const width of [1440, 390, 320]) {
    const mobile = width < 700
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile,
      reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    if (!readOnly) await seedOpeningChart(page)
    const addOns = await seedSlashSkills(page)
    const startup = page.waitForResponse(response => response.url() === origin + '/api/skills' && response.ok())
    await page.goto(origin)
    await startup
    const entry = await enterSkills(page, mobile)
    const add = page.getByRole('button', { name: 'Add skill', exact: true })
    const back = page.getByRole('button', { name: 'Back to AI tab' })
    assert.equal((await back.innerText()).trim(), '')
    assert.equal(await back.locator('svg').count(), 1)
    const header = await page.locator('.ai-skills-header').boundingBox()
    const title = await page.getByRole('heading', { name: 'Skills', exact: true }).boundingBox()
    const backBox = await back.boundingBox()
    const addBox = await add.boundingBox()
    assert(Math.abs((header.x + header.width / 2) - (title.x + title.width / 2)) < 1)
    assert(backBox.x + backBox.width <= title.x && addBox.x >= title.x + title.width)
    const dialog = page.getByRole('dialog')
    await page.waitForFunction(() => !document.querySelector('.ai-skills-header button:last-child').disabled)
    const builtin = page.getByRole('region', { name: 'Prompt for /assess-chart' })
    await builtin.waitFor()
    await page.getByRole('region', { name: 'Prompt for /check-earnings' }).getByText(/SEC EDGAR/).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Edit skill /check-earnings' }).count(), 0)
    await page.getByRole('region', { name: 'Prompt for /contextualize' }).getByText(/13-week relative strength/).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Edit skill /contextualize' }).count(), 0)
    assert((await builtin.textContent()).trim())
    const builtinRow = page.getByRole('listitem').filter({ has: builtin })
    assert(await builtin.evaluate(el => {
      const sheet = el.closest('.ai-skills-sheet')
      const inset = getComputedStyle(el.parentElement)
      return sheet?.contains(el.closest('ul')) && sheet.previousElementSibling?.matches('.ai-skills-header') &&
        getComputedStyle(sheet).backgroundColor === 'rgb(238, 245, 247)' && inset.paddingTop === '8px' &&
        getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'
    }))
    const editBuiltin = builtinRow.getByRole('button', { name: 'Edit skill /assess-chart' })
    const deleteBuiltin = builtinRow.getByRole('button', { name: 'Delete skill /assess-chart' })
    assert((await deleteBuiltin.boundingBox()).y > (await editBuiltin.boundingBox()).y)
    assert(await page.locator('.ai-skills-header').evaluate(el =>
      [el.querySelector('h2'), ...el.querySelectorAll('button, button svg')].every(part =>
        getComputedStyle(part).color === 'rgb(250, 248, 242)') &&
      [el, ...el.querySelectorAll('button')].every(part => getComputedStyle(part).backgroundColor === 'rgba(0, 0, 0, 0)')))
    for (const control of [back, add]) {
      const { width, height } = await control.locator('svg').boundingBox()
      assert.deepEqual([width, height], [21, 21])
    }
    assert.equal(await add.locator('svg').evaluate(el => getComputedStyle(el).strokeWidth), '1.8px')
    for (const control of [back, add]) {
      await control.focus()
      if (!mobile) await control.hover()
      assert(await control.evaluate(el => {
        const style = getComputedStyle(el)
        return document.activeElement === el && style.borderTopWidth === '0px' && style.outlineStyle === 'none' &&
          style.boxShadow === 'none' && getComputedStyle(el.querySelector('svg')).strokeWidth === '2.5px'
      }))
    }
    await deleteBuiltin.click()
    await dialog.getByRole('heading', { name: 'Delete skill?' }).waitFor()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await editBuiltin.click()
    await dialog.getByRole('heading', { name: 'Edit skill' }).waitFor()
    assert.equal(await dialog.getByLabel('Command').inputValue(), '/assess-chart')
    assert.equal(await dialog.getByLabel('Command').evaluate(el => el.readOnly), true)
    if (!readOnly && width === 1440) {
      await dialog.getByLabel('Prompt').fill(builtinRevised)
      await dialog.getByRole('button', { name: 'Save skill' }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await builtin.textContent(), builtinRevised)
      await page.reload()
      await enterSkills(page, mobile)
      await builtin.waitFor()
      assert.equal(await builtin.textContent(), builtinRevised)
      assert.equal((await page.request.put(origin + '/api/skills/0', {
        data: { command: '/renamed', prompt: builtinRevised },
      })).status(), 403)
      await deleteBuiltin.click()
      await dialog.getByRole('button', { name: 'Delete skill', exact: true }).click()
      await builtin.waitFor({ state: 'detached' })
      await page.reload()
      await enterSkills(page, mobile)
      await page.getByRole('region', { name: 'Prompt for /check-earnings' }).waitFor()
      assert.equal((await page.request.put(origin + '/api/skills/0', {
        data: { command: '/assess-chart', prompt: builtinRevised },
      })).status(), 404)
      await add.click()
      await fillSkill(dialog, '/assess-chart', builtinRevised)
      await builtin.waitFor()
      assert.equal(await builtin.textContent(), builtinRevised)
    } else {
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      if (!readOnly) assert.equal(await builtin.textContent(), builtinRevised)
    }
    if (!readOnly) {
      if (width === 1440) {
        const endpoint = origin + '/api/skills'
        const data = { command: '/CONTEXTUALIZE', prompt: 'Reserved command.' }
        assert.equal((await page.request.post(endpoint, { data })).status(), 409)
        assert.equal((await page.request.put(endpoint + '/-2', { data })).status(), 403)
        assert.equal((await page.request.delete(endpoint + '/-2')).status(), 403)
      }
      await add.click()
      await fillSkill(dialog, '/ASSESS-CHART', 'Attempt to replace the built-in skill')
      await dialog.getByRole('alert').getByText('This command already exists.').waitFor()
      await dialog.getByRole('button', { name: 'Cancel' }).click()

      const command = '/smoke-' + width
      const preview = page.getByRole('region', { name: 'Prompt for ' + command })
      await add.click()
      await fillSkill(dialog, 'Smoke-' + width, prompt)
      await preview.waitFor()
      assert.equal(await preview.textContent(), prompt)
      assert(await preview.evaluate(el => {
        el.scrollTop = 32
        return el.scrollTop > 0 && el.clientWidth < el.closest('.ai-skill-row').clientWidth
      }))

      await add.click()
      await fillSkill(dialog, command.toUpperCase(), 'Duplicate command')
      await dialog.getByRole('alert').getByText('This command already exists.').waitFor()
      await dialog.getByRole('button', { name: 'Cancel' }).click()

      await page.getByRole('button', { name: 'Edit skill ' + command }).click()
      await fillSkill(dialog, command, revised)
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await preview.textContent(), revised)

      await page.reload()
      await enterSkills(page, mobile)
      await preview.waitFor()
      assert.equal(await preview.textContent(), revised)

      const remove = page.getByRole('button', { name: 'Delete skill ' + command })
      await remove.click()
      await dialog.getByRole('heading', { name: 'Delete skill?' }).waitFor()
      assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).evaluate(el => document.activeElement === el), true)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await preview.waitFor()
      await remove.click()
      await dialog.getByRole('button', { name: 'Delete skill', exact: true }).click()
      await preview.waitFor({ state: 'detached' })

      // Keep one row to check directly in SQLite after Chromium exits.
      if (width === 320) {
        await add.click()
        await fillSkill(dialog, '/persisted', 'Verify the saved prompt.')
        await page.getByRole('region', { name: 'Prompt for /persisted' }).getByText('Verify the saved prompt.').waitFor()
      }
    }
    await page.getByRole('button', { name: 'Back to AI tab' }).click()
    await entry.waitFor()
    // A refresh on a slow connection must leave previously known commands usable.
    let resumeRefresh
    const hold = new Promise(resolve => { resumeRefresh = resolve })
    let reads = 0
    await page.route('**/api/skills', async route => {
      reads++
      await hold
      await route.continue()
    })
    await page.reload()
    await enterSkills(page, mobile)
    await builtin.waitFor()
    await page.getByRole('button', { name: 'Back to AI tab' }).click()
    const field = page.getByRole('region', { name: 'Desk Assistant', exact: true })
      .getByRole('textbox', { name: 'Message for Desk Assistant' })
    await field.fill('/check')
    await page.getByRole('option', { name: /\/check-earnings/ }).waitFor()
    if (width === 320 && !readOnly) {
      await field.fill('/persisted')
      await page.getByRole('option', { name: /\/persisted/ }).waitFor()
    }
    await field.fill('')
    assert.equal(reads, 1)
    resumeRefresh()
    await page.unrouteAll({ behavior: 'wait' })
    await checkSlashMenu(page, mobile, addOns)
    assert((await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)))
    assert.deepEqual(errors, [])
    console.log(`PASS: Skills ${readOnly ? 'navigation and read' : 'navigation, prompt scroll, duplicate, edit, reload and delete'} at ${width}px`)
    await page.close()
  }
  if (!readOnly) {
    const response = await (await browser.newContext()).request.get(origin + '/api/skills-fixture/description-calls')
    const calls = await response.json()
    assert.equal(Object.keys(calls).length, 9)
    assert.equal(calls['/persisted'], 1)
    assert.equal(calls['/assess-chart'], undefined)
    assert.equal(calls['/check-earnings'], undefined)
    assert.equal(calls['/contextualize'], undefined)
    assert.equal(calls['/slash-echo'], 3)
    assert.deepEqual([1440, 390, 320].map(width => calls['/smoke-' + width]), [1, 1, 1])
    for (const name of ['alpha', 'bravo', 'charlie', 'delta']) assert.equal(calls['/slash-' + name], 3)
    console.log('PASS: one description request per new skill across add, duplicate rejection, edit, and menu reads')
  }
} finally {
  await browser.close()
}
