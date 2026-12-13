import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { chooseDeskAgent } from './desk-agent-browser.mjs'
import { seedOpeningChart } from './chart-browser.mjs'

const origin = process.env.ARBITRADE_SMOKE_ORIGIN || 'http://127.0.0.1:' + process.env.ARBITRADE_FRONTEND_PORT
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 700, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    if (!process.env.ARBITRADE_SMOKE_ORIGIN) await seedOpeningChart(page)
    const panel = page.getByRole('region', { name: 'Desk Assistant' })
    async function open() {
      await page.goto(origin)
      if (width < 700) await page.locator('.mobile-nav button[value="ai"]').click()
      else await page.locator('#tab-ai').click()
    }
    async function expand() {
      if (await panel.getAttribute('data-expanded') === null) await panel.locator('.desk-agent-gem').click()
      assert.equal(await panel.locator('.desk-agent-select').count(), 0)
    }
    async function ask(text) {
      const response = page.waitForResponse(r => r.url().endsWith('/api/desk-agent') && r.request().postDataJSON()?.question === text)
      await panel.getByRole('textbox').fill(text)
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      const http = await response
      assert.equal(http.status(), 200)
      await panel.locator('.desk-chat-turn').last().locator('.desk-chat-answer').waitFor()
      return http.request().postDataJSON().conversation_id
    }
    const questions = { orchestrator: '/check-earnings MSFT', desk: '/check-earnings IBM',
      stock_research: '/check-earnings AAPL', trade_strategist: '/check-earnings AMD' }
    const ids = []
    await open()
    for (const [owner, text] of Object.entries(questions)) {
      await chooseDeskAgent(panel, owner)
      ids.push(await ask(text))
    }
    assert.equal(new Set(ids).size, 4)
    await open()
    assert.equal(await panel.locator('.desk-agent-select').inputValue(), 'trade_strategist')
    for (const [owner, text] of Object.entries(questions)) {
      await chooseDeskAgent(panel, owner)
      await expand()
      await panel.getByText(text, { exact: true }).waitFor()
      assert.equal(await panel.locator('.desk-chat-turn').count(), 1)
      await panel.locator('.desk-activity > summary').click()
      assert.deepEqual(await panel.locator('.desk-activity code').allInnerTexts(), ['get_reported_earnings'])
      await panel.getByText('Sources', { exact: true }).click()
      assert.ok(await panel.locator('.desk-research-evidence a').count())
    }
    await chooseDeskAgent(panel, 'orchestrator')
    await panel.getByRole('button', { name: 'New chat' }).click()
    await open()
    await expand()
    assert.equal(await panel.locator('.desk-chat-turn').count(), 0)
    await panel.getByText('Past chats', { exact: true }).click()
    if (process.env.ARBITRADE_HISTORY_SCREENSHOTS) {
      await panel.screenshot({ path: process.env.ARBITRADE_HISTORY_SCREENSHOTS + '/past-chats-' + width + '.png' })
    }
    await panel.getByRole('button', { name: /check-earnings MSFT/ }).click()
    const followup = process.env.ARBITRADE_SMOKE_ORIGIN ? '/check-earnings GOOG' : 'What did it report?'
    assert.equal(await ask(followup), ids[0])
    // Age just one turn to the retention boundary. This is an isolated browser profile.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const req = indexedDB.open('arbitrade-desk-chats')
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('turns', 'readwrite')
        const cursor = tx.objectStore('turns').openCursor()
        cursor.onsuccess = () => {
          const row = cursor.result
          if (!row) return
          if (row.value.message.question === '/check-earnings MSFT') row.update({ ...row.value, createdAt: Date.now() - 604800000 })
          row.continue()
        }
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onabort = () => reject(tx.error)
      }
    }))
    await open()
    await expand()
    await panel.getByText(followup, { exact: true }).waitFor()
    assert.equal(await panel.locator('.desk-chat-turn').count(), 1)
    await chooseDeskAgent(panel, 'desk')
    await panel.getByText('/check-earnings IBM', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log(JSON.stringify({ widths: [1440, 390], separateAgents: 4, reload: true, pastChats: true, followup: true, expiredTurnRemoved: true }))
} finally {
  await browser.close()
}
