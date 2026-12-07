import assert from 'node:assert/strict'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'

const fixturePort = process.env.ARBITRADE_FRONTEND_PORT
const origin = fixturePort ? `http://127.0.0.1:${fixturePort}` : process.argv[2]
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })

try {
  const opening = await browser.newPage({ javaScriptEnabled: false })
  await opening.goto(origin)
  assert.equal(await opening.title(), 'arbitrade')
  assert(await opening.getByRole('status').getByRole('heading', { name: 'Opening Arbitrade' }).isVisible())
  assert.equal(await opening.locator('meta[name="apple-mobile-web-app-title"]').getAttribute('content'), 'Arbitrade')
  const manifestUrl = await opening.locator('link[rel=manifest]').getAttribute('href')
  const response = await opening.request.get(new URL(manifestUrl, origin).href)
  assert(response.ok())
  const manifest = await response.json()
  assert.equal(manifest.name, 'Arbitrade')
  assert.equal(manifest.short_name, 'Arbitrade')
  assert.equal(manifest.id, '/')
  const appleIcon = await opening.locator('link[rel=apple-touch-icon]').getAttribute('href')
  const tabIcon = await opening.locator('link[rel=icon]').getAttribute('href')
  const favicon = await opening.request.get(new URL(tabIcon, origin).href)
  assert(favicon.ok())
  assert.match(await favicon.text(), /<title>arbitrade diamond<\/title>/)
  await opening.close()

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await phone.goto(origin)
  const navigation = phone.getByRole('navigation', { name: 'Mobile workspace' })
  const watchlist = navigation.getByRole('button', { name: 'Watchlist', exact: true })
  const chart = navigation.getByRole('button', { name: 'Chart', exact: true })
  const home = phone.getByRole('link', { name: 'arbitrade home', exact: true })
  await home.getByRole('img', { name: 'arbitrade', exact: true }).waitFor()
  await watchlist.tap()
  await watchlist.and(phone.locator('[aria-current=page]')).waitFor()
  await home.tap()
  await chart.and(phone.locator('[aria-current=page]')).waitFor()
  assert.equal(await phone.title(), 'arbitrade')

  const sizes = await phone.evaluate(async urls => Promise.all(urls.map(async url => {
    const icon = new Image()
    icon.src = url
    await icon.decode()
    return `${icon.naturalWidth}x${icon.naturalHeight}`
  })), [appleIcon, ...manifest.icons.map(icon => new URL(icon.src, response.url()).href)])
  assert.deepEqual(sizes, ['180x180', '192x192', '512x512'])

  const desktop = await browser.newPage()
  await desktop.goto(origin)
  await desktop.getByRole('link', { name: 'arbitrade home', exact: true })
    .getByRole('img', { name: 'arbitrade', exact: true }).waitFor()
  if (fixturePort) {
    const schema = await desktop.request.get(`http://127.0.0.1:${process.env.ARBITRADE_BACKEND_PORT}/openapi.json`)
    assert(schema.ok())
    assert.equal((await schema.json()).info.title.toLowerCase(), 'arbitrade')
  }
  console.log(JSON.stringify({ title: 'arbitrade', pwaName: manifest.name, icons: sizes, homeNavigation: 'passed' }))
} finally {
  await browser.close()
}
