import assert from 'node:assert/strict'
import { expect } from '../frontend/node_modules/@playwright/test/index.mjs'

export async function checkChartSwipe(page, card) {
  const plot = card.locator('.analysis-chart-swipe')
  const track = plot.locator('.analysis-chart-track')
  const session = await page.context().newCDPSession(page)
  const touch = (type, points = []) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
  const position = () => track.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41 / el.clientWidth)
  const settled = x => expect.poll(async () => Math.abs((await position()) - x)).toBeLessThan(.005)
  const plotBox = async () => {
    await plot.scrollIntoViewIfNeeded()
    return plot.boundingBox()
  }
  const daily = card.getByRole('button', { name: 'Daily', exact: true })
  const weekly = card.getByRole('button', { name: 'Weekly', exact: true })
  try {
    await expect(daily).toHaveText('D')
    await expect(weekly).toHaveText('W')
    await expect(daily).toHaveAttribute('aria-pressed', 'true')
    await track.evaluate(el => {
      el.dataset.animated = 'false'
      el.addEventListener('transitionrun', event => {
        if (event.propertyName === 'transform') el.dataset.animated = 'true'
      }, { once: true })
    })
    for (const [from, distance, destination, pressed, cancel] of [
      [0, .25, 0, daily], [0, -.08, 0, daily], [0, -.35, 0, daily, true],
      [0, -.35, -1, weekly], [-1, -.25, -1, weekly], [-1, .35, 0, daily],
    ]) {
      const { x, y, width, height } = await plotBox()
      const start = { x: x + width / 2, y: y + height / 2 }
      await touch('touchStart', [start])
      await touch('touchMove', [{ x: start.x + width * distance, y: start.y }])
      const dragged = Math.max(-1, Math.min(0, from + distance))
      await expect.poll(async () => Math.abs((await position()) - dragged)).toBeLessThan(.015)
      await touch(cancel ? 'touchCancel' : 'touchEnd')
      await expect(pressed).toHaveAttribute('aria-pressed', 'true')
      await settled(destination)
    }
    const { x, y, width, height } = await plotBox()
    const scroll = card.locator('xpath=ancestor::*[contains(@class,"analysis-scroll")][1]')
    const top = await scroll.evaluate(el => el.scrollTop)
    const start = { x: x + width / 2, y: y + height / 2 }
    await touch('touchStart', [start])
    for (const dy of [15, 35, 55, 80]) {
      await touch('touchMove', [{ x: start.x + 4, y: start.y - dy }])
    }
    await touch('touchEnd')
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(top)
    await expect(daily).toHaveAttribute('aria-pressed', 'true')
    await settled(0)
    assert.equal(await plot.getByRole('img').count(), 1)
    await expect(track).toHaveAttribute('data-animated', 'true')
  } finally { await session.detach() }
}
