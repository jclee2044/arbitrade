// Exercise the same weekly screenshot renderer the dashboard uses.
import { readFile } from 'node:fs/promises'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const fixture = JSON.parse(Buffer.concat(chunks))
const renderer = await readFile(new URL('../frontend/src/weekly-capture.js', import.meta.url), 'utf8')
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
try {
  const page = await browser.newPage()
  await page.addScriptTag({content: renderer.replace('export function weeklyCapture', 'function weeklyCapture')})
  const result = await page.evaluate(async ({ image, bars }) => {
    const img = new Image()
    img.src = image
    await img.decode()
    const visible = bars.map(b => ({...b, timestamp: b.time, time: Date.parse(b.time)/1000}))
    const coverage = Object.fromEntries(visible.map(b => [b.time, {complete:true, ended:true, volume_known:b.volume != null,
      provenance:'constructed'}]))
    const { chart, readings } = weeklyCapture(img, visible, coverage)
    return { image: chart.toDataURL('image/png'), weekly_readings: readings }
  }, fixture)
  process.stdout.write(JSON.stringify(result))
} finally {
  await browser.close()
}
