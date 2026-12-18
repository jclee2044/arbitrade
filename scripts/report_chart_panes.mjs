import assert from 'node:assert/strict'

export async function checkReportChartPanes(image) {
  const rows = await image.evaluate(async img => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(img, 0, 0)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    const strength = new Set(), volume = new Set(), strengthShades = new Set()
    for (let i = 0; i < pixels.length; i += 4) {
      const color = pixels[i] << 16 | pixels[i + 1] << 8 | pixels[i + 2]
      const y = Math.floor(i / (4 * canvas.width))
      // Count the green stroke and its partially covered edge pixels over cream.
      const alpha = (246 - pixels[i]) / (246 - 24)
      if (alpha >= .15 && alpha <= 1 &&
          Math.abs(pixels[i + 1] - (244 + (87 - 244) * alpha)) <= 2 &&
          Math.abs(pixels[i + 2] - (237 + (72 - 237) * alpha)) <= 2) {
        strength.add(y)
        strengthShades.add(pixels[i])
      }
      if (color === 0x608b78 || color === 0xa36f7e) volume.add(y)
    }
    return { size: [canvas.width, canvas.height], strength: [...strength], volume: [...volume], strengthShades: strengthShades.size }
  })
  assert.deepEqual(rows.size, [384, 344])
  assert(rows.strength.length && rows.strength.every(y => y >= 216 && y < 280), 'Relative strength in the middle pane')
  assert(rows.strengthShades > 1, 'Relative strength has antialiased edges')
  assert(rows.volume.length && rows.volume.every(y => y >= 280), 'Volume in the bottom pane')
  return { strengthRows: [rows.strength[0], rows.strength.at(-1)], volumeRows: [rows.volume[0], rows.volume.at(-1)], strengthShades: rows.strengthShades }
}

// Measure the two blue strokes over the plain chart background, including their blended edges.
export async function reportChartColors(img) {
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const context = canvas.getContext('2d')
  context.drawImage(img, 0, 0)
  const data = context.getImageData(0, 0, canvas.width, 216).data
  const shades50 = new Set(), shades200 = new Set()
  let candles = 0
  function collect(r, g, b, red, green, blue, shades) {
    const coverage = (246 - r) / (246 - red)
    if (coverage < 0.15 || coverage > 1) return
    if (Math.abs(g - (244 + (green - 244) * coverage)) <= 2 &&
        Math.abs(b - (237 + (blue - 237) * coverage)) <= 2) shades.add(r)
  }
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2]
    if (r === 25 && g === 125 && b === 102) candles++
    if (b > g && g > r) {
      collect(r, g, b, 58, 96, 208, shades50)
      collect(r, g, b, 40, 70, 168, shades200)
    }
  }
  return { candles, sma50: shades50.size, sma200: shades200.size }
}
