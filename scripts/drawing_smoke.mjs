import assert from 'node:assert/strict'

async function drag(page, x, y, dx, dy, steps = 6) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps })
  await page.mouse.up()
}

export async function checkStrokeEditing(page) {
  const tab = page.getByRole('tab', { name: 'Drawing Tools' })
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click()
  const layer = page.locator('.drawing-layer')
  const plot = await layer.boundingBox()
  const button = name => page.getByRole('button', { name, exact: true })
  const eraser = button('Eraser')
  const y = Math.round(plot.height / 2)
  const clickPoint = ([x, y]) => page.mouse.click(plot.x + x, plot.y + y)
  const readPoints = async drawing => (await drawing.getAttribute('points')).split(' ')
    .map(pair => pair.split(',').map(Number))

  await eraser.click()
  assert.equal(await eraser.getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await eraser.getAttribute('aria-pressed'), 'false')
  assert.equal(await layer.evaluate(svg => svg.classList.contains('armed')), false)

  for (const [label, type] of [['Freehand', 'freehand'], ['Zigzag', 'zigzag']]) {
    await button(label).click()
    if (type === 'freehand') {
      await drag(page, plot.x + 80, plot.y + y, 90, -40)
    } else {
      for (const vertex of [[80, y], [125, y - 40], [180, y + 5]]) await clickPoint(vertex)
      await page.keyboard.press('Escape')
    }
    const drawing = layer.locator('polyline[data-drawing="' + type + '"]')
    const original = await readPoints(drawing)
    const midpoint = original[0].map((value, i) => (value + original[1][i]) / 2)
    assert.equal(await drawing.getAttribute('stroke-width'), '2')
    await clickPoint(midpoint)
    assert.equal(await drawing.getAttribute('stroke-width'), '4')
    assert.deepEqual(await readPoints(drawing), original)
    const dx = 47, dy = 26
    await drag(page, plot.x + midpoint[0], plot.y + midpoint[1], dx, dy)
    const moved = await readPoints(drawing)
    assert.equal(moved.length, original.length)
    for (const [i, [x, y]] of moved.entries()) {
      assert(Math.hypot(x - original[i][0] - dx, y - original[i][1] - dy) < 1)
    }
    assert.equal(await drawing.getAttribute('stroke-width'), '4')
    await page.keyboard.press('Control+z')
    assert.deepEqual(await readPoints(drawing), original)

    await eraser.click()
    await page.mouse.move(plot.x + midpoint[0], plot.y + midpoint[1] + 12)
    await page.mouse.down()
    await page.mouse.move(plot.x + midpoint[0], plot.y + midpoint[1] - 12)
    assert.equal(await drawing.count(), 0)
    await page.keyboard.press('Escape')
    assert.equal(await eraser.getAttribute('aria-pressed'), 'false')
    await page.mouse.up()
    assert.deepEqual(await readPoints(drawing), original)
    await clickPoint(midpoint)
    const key = type === 'freehand' ? 'Delete' : 'Backspace'
    await page.keyboard.press(key)
    assert.equal(await drawing.count(), 0)
    await page.keyboard.press('Control+z')
    assert.deepEqual(await readPoints(drawing), original)
    await clickPoint(midpoint)
    await page.keyboard.press('Delete')
    assert.equal(await drawing.count(), 0)
  }
}

export async function checkDrawings(page, screenshot) {
  await checkStrokeEditing(page)
  const layer = page.locator('.drawing-layer')
  const plot = await layer.boundingBox()
  const button = name => page.getByRole('button', { name, exact: true })
  let previousBottom = 0
  for (const name of ['Trend Line', 'Zigzag', 'Freehand', 'Eraser']) {
    const row = button(name)
    const bounds = await row.boundingBox()
    assert(bounds.y >= previousBottom && await row.locator('svg').isVisible())
    previousBottom = bounds.y + bounds.height
  }
  const overlays = page.getByRole('region', { name: 'Overlays', exact: true })
  const parentHeading = overlays.getByRole('heading', { name: 'Overlays', level: 3 })
  const riskGroup = overlays.getByRole('group', { name: 'Risk/Reward', exact: true })
  const tool = overlays.getByRole('button', { name: 'Fibonacci Retracement', exact: true })
  assert((await parentHeading.boundingBox()).y >= previousBottom)
  assert(await tool.locator('svg').isVisible())
  assert.equal(await tool.innerText(), 'Fibonacci Retracement')
  assert.equal(await overlays.getByRole('heading', { name: 'Fibonacci Retracement', exact: true }).count(), 0)
  assert.deepEqual(await riskGroup.getByRole('button').allTextContents(), ['1:2', '1:3', '1:4'])
  const headingSize = heading => heading.evaluate(node => parseFloat(getComputedStyle(node).fontSize))
  assert(await headingSize(riskGroup.getByRole('heading', { level: 4 })) < await headingSize(parentHeading))
  const drawingButtonSize = await headingSize(button('Trend Line'))
  for (const ratio of ['1:2', '1:3', '1:4']) assert.equal(await headingSize(button(ratio)), drawingButtonSize)
  const handles = layer.locator('[data-handle]')
  const cornerNames = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
  async function dragHandle(name, dx, dy) {
    const bounds = await layer.locator('[data-handle="' + name + '"]').boundingBox()
    await drag(page, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, dx, dy)
  }
  async function checkCorners() {
    assert.deepEqual((await handles.evaluateAll(nodes => nodes.map(node => node.dataset.handle)))
      .filter(name => cornerNames.includes(name)), cornerNames)
  }
  const zigzagTool = button('Zigzag')
  const zigzag = layer.locator('polyline[data-drawing="zigzag"]')
  const vertices = [[45, 0], [112, -30], [170, 15], [220, -45]]
    .map(([x, y]) => [x, Math.round(plot.height / 2) + y])
  const clickVertex = ([x, y]) => page.mouse.click(plot.x + x, plot.y + y)
  for (const finish of ['Enter', 'Escape']) {
    await zigzagTool.click()
    await clickVertex(vertices[0])
    assert.equal(await zigzag.count(), 0)
    for (const [index, vertex] of vertices.slice(1).entries()) {
      await clickVertex(vertex)
      assert(await zigzag.isVisible())
      const points = (await zigzag.getAttribute('points')).split(' ').map(pair => pair.split(',').map(Number))
      assert.equal(points.length, index + 2)
      for (const [i, [x, y]] of points.entries()) {
        assert(Math.hypot(x - vertices[i][0], y - vertices[i][1]) < 2)
      }
    }
    const points = await zigzag.getAttribute('points')
    await page.keyboard.press(finish)
    assert.equal(await zigzagTool.getAttribute('aria-pressed'), 'false')
    await clickVertex([250, vertices[0][1]])
    assert.equal(await zigzag.getAttribute('points'), points)
    await page.keyboard.press('Control+z')
    assert.equal(await zigzag.count(), 0)
  }
  await zigzagTool.click()
  await clickVertex(vertices[0])
  await page.keyboard.press('Escape')
  assert.equal(await zigzagTool.getAttribute('aria-pressed'), 'false')
  assert.equal(await zigzag.count(), 0)
  for (const [label, type] of [['Trend Line', 'line'], ['Freehand', 'freehand']]) {
    await button(label).click()
    await drag(page, plot.x + 50, plot.y + plot.height / 2, 70, -20)
    const points = (await layer.locator('[data-drawing="' + type + '"]').getAttribute('points')).split(' ')
    assert(type === 'line' ? points.length === 2 : points.length > 2)
    assert.notEqual(points[0], points.at(-1))
    if (type === 'line') {
      const line = layer.locator('[data-drawing="line"]')
      const readPoints = async () => (await line.getAttribute('points')).split(' ').map(pair => pair.split(',').map(Number))
      const original = await readPoints()
      assert.equal(await handles.count(), 0)
      await page.mouse.click(plot.x + 85, plot.y + plot.height / 2 - 7)
      assert.deepEqual(await handles.evaluateAll(nodes => nodes.map(node => node.dataset.handle)), ['start', 'end'])
      for (const [endpoint, name] of ['start', 'end'].entries()) {
        const dx = endpoint === 0 ? -16 : 23
        const dy = endpoint === 0 ? 14 : -11
        await dragHandle(name, dx, dy)
        const moved = await readPoints()
        assert(Math.abs(moved[endpoint][0] - original[endpoint][0] - dx) < 1)
        assert(Math.abs(moved[endpoint][1] - original[endpoint][1] - dy) < 1)
        assert.deepEqual(moved[1 - endpoint], original[1 - endpoint])
        await page.keyboard.press('Control+z')
        assert.deepEqual(await readPoints(), original)
      }
      await page.mouse.click(plot.x + 160, plot.y + plot.height / 2)
      assert.equal(await handles.count(), 0)
    }
  }
  for (const [i, ratio] of [2, 3, 4].entries()) {
    await button('1:' + ratio).click()
    const x = plot.x + 50 + 150 * i, y = plot.y + plot.height / 2
    await page.mouse.click(x, y)
    assert.equal(await layer.locator('[data-drawing="box"]').count(), i)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 100, y + (i === 1 ? -80 : 80), { steps: 5 })
    await page.waitForFunction(r => {
      const rects = document.querySelectorAll('[aria-label="Risk/reward 1:' + r + '"] rect')
      if (rects.length !== 2) return false
      const [profit, stop] = Array.from(rects, node => node.getBBox())
      return Math.abs(profit.width - 100) < 1 && Math.abs(profit.height + stop.height - 80) < 1
    }, ratio, { timeout: 3000 })
    await page.mouse.up()
    const box = layer.locator('[aria-label="Risk/reward 1:' + ratio + '"]')
    const region = box.locator('rect').first()
    const initial = await region.boundingBox()
    assert.equal(await handles.count(), 0)
    await page.mouse.click(initial.x + 15, initial.y + 15)
    await checkCorners()
    async function dimensions() {
      const [profit, risk] = await box.locator('rect').evaluateAll(rects => rects.map(r => ({
        height: r.getBBox().height, width: r.getBBox().width, opacity: r.getAttribute('fill-opacity'), fill: r.getAttribute('fill'),
      })))
      assert(Math.abs(profit.height / risk.height - ratio) < 0.001)
      assert.equal(profit.opacity, '0.5'); assert.equal(risk.opacity, '0.5')
      assert.equal(profit.fill, '#047857'); assert.equal(risk.fill, '#800020')
      return risk
    }
    for (const name of cornerNames) {
      const before = await box.boundingBox()
      const dx = name.endsWith('left') ? -12 : 12
      const dy = name.startsWith('top') ? -8 : 8
      await dragHandle(name, dx, dy)
      const after = await box.boundingBox()
      assert(Math.abs(after.x - before.x - Math.min(dx, 0)) < 1)
      assert(Math.abs(after.y - before.y - Math.min(dy, 0)) < 1)
      assert(Math.abs(after.width - before.width - Math.abs(dx)) < 1)
      assert(Math.abs(after.height - before.height - Math.abs(dy)) < 1)
      await dimensions()
      await page.keyboard.press('Control+z')
    }
    for (const [handle, dx, dy] of [['stop', 0, 8], ['target', 0, -8], ['width', 12, 0]]) {
      const before = await dimensions()
      await dragHandle(handle, dx, dy)
      const after = await dimensions()
      assert(handle === 'width' ? after.width > before.width : after.height > before.height)
    }
    const before = await region.boundingBox()
    await drag(page, before.x + 15, before.y + 15, 9, 7)
    const moved = await region.boundingBox()
    assert(Math.abs(moved.x - before.x - 9) < 1 && Math.abs(moved.y - before.y - 7) < 1)
    assert(Math.abs(moved.height - before.height) < 1 && Math.abs(moved.width - before.width) < 1)

  }
  await page.screenshot({path: screenshot})
  const last = layer.locator('[aria-label="Risk/reward 1:4"]')
  const before = await last.boundingBox()
  const replayStart = page.locator('#replay-start')
  const originalStart = await replayStart.inputValue()
  await replayStart.selectText()
  await page.keyboard.press('Delete')
  assert.equal(await replayStart.inputValue(), '')
  assert.equal(await last.count(), 1)
  await replayStart.fill(originalStart)
  await replayStart.selectText()
  await page.keyboard.press('Backspace')
  assert.equal(await replayStart.inputValue(), '')
  assert.equal(await last.count(), 1)
  await replayStart.fill(originalStart)
  await page.mouse.click(before.x + 10, before.y + 10)
  await checkCorners()
  const focus = await layer.evaluate(node => ({
    focused: document.activeElement === node, outline: getComputedStyle(node).outlineStyle,
  }))
  assert.deepEqual(focus, { focused: true, outline: 'none' })
  await page.keyboard.press('Delete')
  assert.equal(await last.count(), 0)
  assert.equal(await layer.locator('[data-drawing="box"]').count(), 2)
  assert.equal(await handles.count(), 0)
  await page.keyboard.press('Control+z')
  assert.equal(await last.count(), 1)
  await page.keyboard.press('Delete')
  assert.equal(await last.count(), 1)
  await button('Eraser').click()
  await page.mouse.move(before.x + 10, before.y + 10)
  assert.equal(await last.count(), 1)
  await page.mouse.click(before.x + 10, before.y + 10)
  assert.equal(await last.count(), 1)
  await drag(page, before.x - 8, before.y + 10, 30, 0)
  assert.equal(await last.count(), 0)
  await page.keyboard.press('Meta+z')
  assert.equal(await last.count(), 1)
  await page.mouse.move(before.x + 10, before.y + 10)
  assert.equal(await last.count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await button('Eraser').getAttribute('aria-pressed'), 'false')
  await page.keyboard.press('Control+z') // move
  const restored = await last.boundingBox()
  assert(Math.abs(before.x - restored.x - 9) < 1)
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z') // three resizes and creation
  assert.equal(await last.count(), 0)
  assert.equal(await layer.locator('[data-drawing="box"]').count(), 2)
  await button('Eraser').click()
  await drag(page, plot.x + 30, plot.y + plot.height / 2 - 10, 120, 0, 1)
  assert.equal(await layer.locator('polyline[data-drawing]').count(), 0)
  await page.keyboard.press('Control+z')
  assert.equal(await layer.locator('polyline[data-drawing]').count(), 2)

  const fibonacci = layer.locator('[data-drawing="fibonacci"]')
  const left = plot.x + 70, right = plot.x + 350
  const top = plot.y + 42, bottom = top + 170
  await tool.click()
  assert.equal(await overlays.getByText('Drag from the start of a price swing to its end.', { exact: true }).count(), 0)
  await page.mouse.click(left, bottom)
  assert.equal(await fibonacci.count(), 0)
  assert.equal(await tool.getAttribute('aria-pressed'), 'true')
  await page.mouse.move(left, bottom)
  await page.mouse.down()
  await page.mouse.move(right, top, { steps: 6 })
  await fibonacci.waitFor({ state: 'visible' })
  await page.mouse.up()
  assert.equal(await tool.getAttribute('aria-pressed'), 'false')

  async function checkLevels(startY, endY, leftEdge = left, rightEdge = right) {
    const levels = await fibonacci.locator('line').evaluateAll(nodes => nodes.map(node => ({
      percent: Number(node.dataset.level), y: Number(node.getAttribute('y1')),
    })))
    const expected = [0, 23.6, 38.2, 50, 61.8, 78.6, 100]
    assert.deepEqual(levels.map(level => level.percent), expected)
    const labels = await fibonacci.locator('text').allTextContents()
    assert(labels.every((label, i) => label.startsWith(expected[i] + '% · ')))
    const bands = await fibonacci.locator('rect').evaluateAll(nodes => nodes.map(node => ({
      fill: node.getAttribute('fill'), opacity: Number(node.getAttribute('fill-opacity')),
      ...Object.fromEntries(['x', 'y', 'width', 'height'].map(name => [name, Number(node.getAttribute(name))])),
    })))
    assert.equal(bands.length, 6)
    assert.equal(new Set(bands.map(band => band.fill)).size, 6)
    for (const [i, level] of levels.entries()) {
      assert(Math.abs(level.y - (endY + (startY - endY) * level.percent / 100 - plot.y)) < 1)
      if (i === bands.length) break
      const next = levels[i + 1]
      assert(Math.abs(bands[i].x - (leftEdge - plot.x)) < 1 && Math.abs(bands[i].width - (rightEdge - leftEdge)) < 1)
      assert(Math.abs(bands[i].y - Math.min(level.y, next.y)) < 1)
      assert(Math.abs(bands[i].height - Math.abs(level.y - next.y)) < 1 && bands[i].opacity > 0 && bands[i].opacity < 1)
    }
  }

  await checkLevels(bottom, top)
  assert.equal(await handles.count(), 0)
  await page.mouse.click(right - 18, top + 22)
  await checkCorners()
  await dragHandle('top-left', -12, -10)
  await checkLevels(bottom, top - 10, left - 12, right)
  await page.keyboard.press('Control+z')
  await checkLevels(bottom, top)
  await page.screenshot({ path: screenshot.replace('drawing-tools.png', 'fibonacci-retracement.png') })
  await page.keyboard.press('Backspace')
  assert.equal(await fibonacci.count(), 0)
  assert.equal(await handles.count(), 0)
  await page.keyboard.press('Meta+z')
  await checkLevels(bottom, top)
  await page.mouse.click(right - 18, top + 22)
  await checkCorners()
  await page.mouse.click(right + 18, top + 22)
  assert.equal(await handles.count(), 0)
  await button('Eraser').click()
  await page.mouse.click(right - 18, top + 22)
  assert.equal(await fibonacci.count(), 1)
  await drag(page, right + 12, top + 22, -30, 0)
  assert.equal(await fibonacci.count(), 0)
  await page.keyboard.press('Control+z')
  await fibonacci.waitFor({ state: 'visible' })
  await page.keyboard.press('Control+z')
  assert.equal(await fibonacci.count(), 0)

  await tool.click()
  await drag(page, right, top, left - right, bottom - top)
  await checkLevels(top, bottom)
  await page.mouse.click(right - 18, top + 22)
  await checkCorners()
  await dragHandle('bottom-right', 12, 10)
  await checkLevels(top, bottom + 10, left, right + 12)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  assert.equal(await fibonacci.count(), 0)
}
