import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { seedOpeningChart } from './chart-browser.mjs'
const output=process.argv[2], base='http://127.0.0.1:15262'
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,chromiumSandbox:true})
const page=await browser.newPage({viewport:{width:1400,height:1100}}), errors=[], checks=[], ids=[]
page.on('pageerror',e=>errors.push(e.message))
async function assess(browserPage) {
 const panel = browserPage.getByRole('region', {name:'Desk Assistant', exact:true})
 const pending = browserPage.waitForResponse(r=>r.url().endsWith('/api/desk-agent')&&r.request().method()==='POST')
 await panel.getByRole('textbox').fill('/assess-chart')
 await panel.getByRole('button', {name:'Send', exact:true}).click()
 const response = await pending
 const request = response.request().postDataJSON(), reply = await response.json()
 assert.equal(reply.status, 'ok')
 assert.deepEqual(reply.tool_results.map(t=>t.name), ['assess_visible_chart'])
 const result = reply.tool_results[0].result
 const turn = panel.locator('.desk-chat-turn').last()
 if (reply.activity) await turn.locator('.desk-activity > summary').click()
 await turn.getByText('Tools and results',{exact:true}).click()
 assert.deepEqual(JSON.parse(await turn.locator('pre').innerText()), result)
 return {request, result, turn}
}
try {
 await page.clock.setFixedTime(new Date('2026-11-10T21:05:00Z'))
 await seedOpeningChart(page, message => {
     if (message.type === 'snapshot' && message.interval === '1m' && message.candles?.length) {
       const shift = Date.parse('2026-11-10T20:59:00Z') - Date.parse(message.candles.at(-1).timestamp)
       const moved = stamp => new Date(Date.parse(stamp) + shift).toISOString()
       for (const candle of message.candles) candle.timestamp = moved(candle.timestamp)
       for (const coverage of message.coverage) {
         coverage.timestamp = moved(coverage.timestamp)
         coverage.interval_end = moved(coverage.interval_end)
       }
     }
     return message
 })
 await page.goto(base,{waitUntil:'networkidle'})
 await page.getByRole('tab', {name:'AI', exact:true}).click()
 assert.equal(await page.getByRole('region', {name:'Chart assessment', exact:true}).count(), 0)
 await page.locator('[data-frame="1m"]').click()
 await page.waitForFunction(() => document.querySelector('.chart-visible-range time:last-child')?.dateTime === '2026-11-10T20:59:00.000Z')
 for(const [index,expected] of ['long','short','wait',null,null,null].entries()) {
   const {request, result, turn} = await assess(page)
   assert.deepEqual(Object.keys(request.capture).sort(), ['ticker','interval','captured_at','candle_timestamp','image','visible_candles','last_quote_at','last_source_at','is_stale','volume_status','data_mode'].sort())
   assert(request.capture.visible_candles>0)
   assert.equal(result.kind,'classroom_chart'); assert.equal(result.choice,expected); assert.equal(result.paper_order_eligible,false)
   const status=['valid','valid','valid','malformed_answer','timeout','provider_error'][index]
   assert.equal(result.status,status)
   assert.equal(request.data_mode, 'live')
   assert.equal(request.capture.is_stale, true)
   assert.equal(result.context.market_status, 'closed')
   assert.equal(result.context.is_stale, false)
   const summary = await turn.locator('.desk-chat-assessment').innerText()
   assert.match(summary, /Regular session closed/)
   assert(summary.includes(expected?.toUpperCase() ?? 'Chart decision unavailable'))
   assert((await turn.locator('.desk-chat-tools').innerText()).includes(status))
   if(index===0) await page.screenshot({path:resolve(output,'success.png'),fullPage:true})
   assert.deepEqual((await page.request.get(base+'/api/decisions/'+result.id).then(r=>r.json())),result)
   const image=await page.request.get(base+result.image_url)
   assert.equal(Buffer.compare(await image.body(),Buffer.from(request.capture.image.split(',')[1],'base64')),0)
   ids.push(result.id)
 }
 checks.push('Chat shows long, short, wait and distinct malformed/timeout/provider failures; errors have no substitute choice')
 checks.push('The saved image is byte-identical to the visible chart capture submitted by Vue')
 checks.push('A closed session with the last expected candle displays Regular session closed')
 const invalid=await page.request.post(base+'/api/decisions',{data:{capture:{image:'invalid',candles:[]}}})
 assert.equal(invalid.status(),422)
 assert.equal(await page.getByRole('region', {name:'Chart assessment', exact:true}).count(), 0)
 await page.screenshot({path:resolve(output,'desktop.png'),fullPage:true})
 assert.equal(await page.getByText(/Compare tickers and market|Market overview/).count(), 0)
 const sample = await browser.newPage({viewport:{width:760,height:460}})
 await sample.setContent(`<style>body{background:white;color:black;padding:40px;font:700 44px sans-serif}div{margin-bottom:12px}</style>
   <div>AAPL</div><div>AMD</div><div>IBM</div><div>MSFT</div><div>FIG</div>`)
 const png = await sample.screenshot()
 await sample.close()
 const extraction = await page.request.post(base+'/api/decisions/screenshot-tickers',
   {data:{image:'data:image/png;base64,'+png.toString('base64')}})
 const selected = await extraction.json()
 assert.deepEqual(selected,{tickers:['AAPL','AMD','IBM','MSFT','FIG']})
 const ranking = await page.request.post(base+'/api/decisions/compare',{data:selected})
 const compared = await ranking.json()
 assert.equal(compared.session,'2026-11-09')
 assert.equal(compared.leader,'AMD')
 assert.deepEqual(compared.results.map(row=>[row.ticker,row.rank,row.status,row.confirmations??null]),[
   ['AMD',1,'entry',3],['AAPL',2,'entry',3],['IBM',3,'entry',1],['MSFT',null,'wait',0],['FIG',null,'unavailable',null],
 ])
 const noEntry = await page.request.post(base+'/api/decisions/compare',{data:{tickers:['MSFT','FIG']}})
 assert.equal((await noEntry.json()).leader,null)
 assert.equal((await page.request.post(base+'/api/decisions/compare',{data:{tickers:['AAPL','aapl']}})).status(),422)
 assert.equal((await page.request.post(base+'/api/decisions/screenshot-tickers',{data:{image:'invalid'}})).status(),422)
 checks.push('Chart research endpoints extract ticker labels with local OCR and rank qualifying entries using completed fixture history')

 const phone = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'})
 await phone.bringToFront()
 phone.on('pageerror',e=>errors.push(e.message))
 await seedOpeningChart(phone)
 await phone.goto(base)
 await phone.getByRole('navigation',{name:'Mobile workspace'}).getByRole('button',{name:'AI',exact:true}).tap()
 const mobile = await assess(phone)
 assert.equal(await phone.getByRole('region', {name:'Chart assessment', exact:true}).count(), 0)
 const box=await mobile.turn.locator('.desk-chat-tools').boundingBox()
 assert(box.x>=0&&box.x+box.width<=391)
 await phone.close()
 checks.push('Tools and results expands on desktop and phone without a standalone assessment frame')
 const market = await page.request.get(base+'/api/decisions/market-overview')
 assert.equal(market.status(),200)
 const benchmarks = await market.json()
 assert.equal(benchmarks.status,'broadly higher')
 assert.equal(benchmarks.benchmarks.length,4)
 assert.equal(Math.round(benchmarks.benchmarks.find(row=>row.label==='RUT').change_pct),-1)
 checks.push('Chart research market endpoint returns four dated benchmark moves')
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({ids,checks}))
} catch(error){await page.screenshot({path:resolve(output,'failure.png'),fullPage:true}).catch(()=>{});throw error}
finally{await browser.close()}
