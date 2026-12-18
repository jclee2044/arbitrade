import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from '../frontend/node_modules/playwright-core/index.mjs'
const output=process.argv[2],base='http://127.0.0.1:15173',backend='http://127.0.0.1:18000'
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,chromiumSandbox:true,
 args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required']})
const context=await browser.newContext({viewport:{width:1400,height:1100},permissions:['microphone']})
await context.addInitScript(()=>{
 window.__streams=[];window.__peers=[];window.__NativePeer=window.RTCPeerConnection
 window.RTCPeerConnection=class extends window.__NativePeer {constructor(...a){super(...a);window.__peers.push(this)}}
 const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
 navigator.mediaDevices.getUserMedia=async(options)=>{
  if(window.__deny)throw new DOMException('Denied by test','NotAllowedError')
  const stream=await get(options);window.__streams.push(stream)
  if(window.__delay)return new Promise(done=>{window.__resolveMic=()=>done(stream)})
  return stream
 }
})
const page=await context.newPage(),errors=[],checks=[]
// Keep the unrelated news refresh out of the voice test's read-only database audit.
await page.route('**/api/watchlist/news', route => route.fulfill({ json: { status: 'ok', items: [] } }))
let listAttempts=0
await page.route('**/api/voice/decisions',async route=>{
 if(++listAttempts===1)await route.fulfill({status:503,json:{detail:'Temporary test outage'}})
 else await route.continue()
})
page.on('pageerror',e=>errors.push(e.message))
const button=name=>page.getByRole('button',{name,exact:true})
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await new Promise(done=>setTimeout(done,100))}throw Error('Voice UI timed out')}
async function released(){assert.equal(await page.locator('#voice-microphone').textContent(),'Mic off');assert(await page.evaluate(()=>window.__streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))));assert(await page.evaluate(()=>window.__peers.every(p=>p.connectionState==='closed')))}
await page.route('**/api/voice/sessions',async route=>{
 const r=await route.fetch()
 if(!r.ok()){await route.fulfill({response:r});return}
 const body=route.request().postDataJSON(),result=await r.json()
 // Actual in-browser WebRTC pair and media tracks; provider answers/transcripts mocked.
 const answer=await page.evaluate(async({offer,id})=>{
  const peer=new window.__NativePeer();window.__remotePeer=peer;window.__sent=[];window.__receivedAudio=0
  const ac=new AudioContext();await ac.resume();const osc=ac.createOscillator(),gain=ac.createGain(),dest=ac.createMediaStreamDestination()
  gain.gain.value=.001;osc.connect(gain).connect(dest);osc.start();window.__remoteAudio={ac,osc,dest}
  peer.addTrack(dest.stream.getAudioTracks()[0],dest.stream)
  peer.ontrack=()=>window.__receivedAudio++
  peer.ondatachannel=e=>{
   const dc=e.channel;window.__remoteDc=dc
   dc.onopen=()=>dc.send(JSON.stringify({type:'session.started',session:{id}}))
   dc.onmessage=e=>{const m=JSON.parse(e.data);window.__sent.push(m);if(m.type==='session.close')dc.send(JSON.stringify({type:'session.closed'}))}
  }
  await peer.setRemoteDescription({type:'offer',sdp:offer});await peer.setLocalDescription(await peer.createAnswer())
  if(peer.iceGatheringState!=='complete')await new Promise(done=>{peer.onicegatheringstatechange=()=>{if(peer.iceGatheringState==='complete')done()}})
  return peer.localDescription.sdp
 },{offer:body.sdp,id:result.session.id})
 result.transport.sdp=answer;await route.fulfill({response:r,json:result})
})
async function closeRemote(){await page.evaluate(()=>{window.__remotePeer?.close();window.__remoteAudio?.dest.stream.getTracks().forEach(t=>t.stop());window.__remoteAudio?.osc.stop();window.__remoteAudio?.ac.close()})}
try{
 await page.goto(base,{waitUntil:'networkidle'})
 await page.locator('#timeframe').getByRole('button',{name:'1m',exact:true}).click()
 await page.setViewportSize({width:390,height:844})
 await page.getByRole('navigation',{name:'Mobile workspace'}).getByRole('button',{name:'AI',exact:true}).click()
 await page.getByRole('combobox',{name:'Choose agent'}).selectOption('desk')
 await button('Start voice').click()
 await until(async()=>(await page.locator('#voice-status').textContent()).startsWith('Connected'))
 assert.equal(await page.locator('#voice-selected').innerText(),'AAPL · 1m · Chart snapshot')
 assert.equal(await page.locator('#voice-selected').getAttribute('data-decision-id'),null)
 assert.equal(listAttempts,0)
 const voiceCalls=async()=>(await page.request.get(backend+'/fixture/voice-calls')).json()
 const [chartCall]=await voiceCalls()
 assert.equal(chartCall.record,null)
 const chart=JSON.parse(chartCall.configuration.input[0].content[0].text.split('\n')[1])
 assert.equal(chart.ticker,'AAPL');assert.equal(chart.interval,'1m')
 assert(chart.visible_candles>1)
 assert(chart.recent_candles.some(bar=>bar.close===19))
 assert.equal(chart.range.high,19)
 if (chart.market_status) assert.equal(chart.market_status,'closed_older_chart')
 else assert.equal(chart.feed_status,'delayed_or_unavailable')
 const chartQuestion='What can you help me with on this chart? What can you see right now?'
 const chartAnswer='I have the AAPL one-minute chart snapshot and can describe the price range and recent candles.'
 await page.evaluate(question=>{
  window.__remoteDc.send(JSON.stringify({type:'session.input_transcript.delta',item_id:'chart-input',delta:question}))
  window.__remoteDc.send(JSON.stringify({type:'session.delegation.created',delegation:{target:'client',id:'chart-question'}}))
 },chartQuestion)
 await until(()=>page.evaluate(()=>window.__sent.some(event=>event.type==='session.commentary.append')))
 const [update]=await page.evaluate(()=>window.__sent)
 assert.equal(update.delegation_id,'chart-question')
 assert.match(update.content,/supplied chart snapshot/)
 await page.evaluate(answer=>window.__remoteDc.send(JSON.stringify({type:'session.output_transcript.delta',item_id:'chart-reply',delta:answer})),chartAnswer)
 await page.getByRole('button',{name:/^Transcript/,expanded:false}).click()
 assert(await page.getByText(chartQuestion,{exact:true}).isVisible())
 assert(await page.getByText(chartAnswer,{exact:true}).isVisible())
 await button('End voice').click();await until(async()=>(await page.locator('#voice-status').textContent()).includes('Voice ended'));await released()
 await closeRemote()
 checks.push('Phone chart voice opens without fetching saved decisions, passes visible AAPL OHLC, returns an immediate response to provider delegation, and shows the question and mock answer')
 await page.setViewportSize({width:1400,height:1100})
 await page.getByRole('tab', {name:'AI', exact:true}).click()
 const chat = page.getByRole('region',{name:'Desk Assistant',exact:true})
 const startVoice = chat.getByRole('button',{name:'Start voice',exact:true})
 // The completed mobile call has moved into chat history. Reveal the desktop context without a provider call.
 await page.evaluate(()=>window.__deny=true)
 await startVoice.click()
 await until(async()=>(await page.locator('#voice-status').textContent()).includes('permission denied'))
 await released()
 await page.evaluate(()=>window.__deny=false)
 await button('Choose voice context').click()
 await until(async()=>listAttempts>=2&&await page.locator('#voice-decision option').count()===3)
 assert(!(await chat.getByText('Cannot load saved decisions',{exact:true}).isVisible()))
 checks.push('Opening the context list retries its first HTTP 503 and keeps Current chart selected')
 const list=await(await page.request.get(base+'/api/voice/decisions')).json();const [selected, earlier]=list
 assert.equal(await page.locator('#voice-decision').inputValue(),'')
 await page.locator('#voice-decision').selectOption(selected.id)
 await until(async()=>await page.locator('#voice-selected').getAttribute('data-decision-id') === selected.id)
 assert.equal(await startVoice.evaluate(el=>el.form.querySelector('textarea').id),'desk-chat-question')
 const record=await(await page.request.get(base+'/api/voice/decisions/'+selected.id)).json()
 assert.equal(record.paper_outcome.trade_recorded,false);assert.equal(record.current_recorded_account.cash,'948')
 await startVoice.click();await until(async()=>(await page.locator('#voice-status').textContent()).startsWith('Voice connected'))
 assert.equal(await page.locator('#voice-microphone').textContent(),'Mic on')
 await button('Trade').click()
 await page.getByRole('button', { name: 'Voice active', exact: true }).click()
 assert.equal(await page.locator('#voice-microphone').innerText(), 'Mic on')
 assert(await page.evaluate(()=>window.__receivedAudio>0&&document.querySelector('audio').srcObject.getAudioTracks().length===1))
 const heard=[] // Mocked captions, not a live listening result.
 for(const [question,reply] of [
  ['What did the agents decide for this symbol?','For AAPL the analyst proposed hold, the reviewer accepted, and Python validation was valid. '],
  ['What happened to the paper account?','No fill is linked to this decision. The recorded account has 948 cash and 4 AAPL shares. '],
 ]){
  await page.evaluate(({question,reply})=>{
   for(const [speaker,text] of [['input',question],['output',reply]]) {
    const midpoint=Math.floor(text.length/2)
    for(const delta of [text.slice(0,midpoint),text.slice(midpoint)]) {
     window.__remoteDc.send(JSON.stringify({type:'session.'+speaker+'_transcript.delta',item_id:question+speaker,delta}))
    }
   }
  },{question,reply})
  await until(async()=>(await page.locator('#voice-transcript [data-speaker="Assistant"]').last().textContent()).includes(reply));heard.push({question,mocked_reply:reply})
 }
 assert.equal((await voiceCalls()).length,2)
 assert.equal((await voiceCalls())[1].record.decision_id,selected.id)
 assert.equal(await page.locator('#voice-chooser').isVisible(),false)
 assert.equal(await page.locator('audio').isVisible(),false)
 assert.equal(await page.locator('#voice-transcript [data-speaker="Assistant"]').last().isVisible(),false)
 await page.locator('.voice-panel').screenshot({path:resolve(output,'two-way-session.png')})
 await page.locator('#voice-transcript summary').click()
 assert(await page.locator('#voice-transcript [data-speaker="Assistant"]').last().isVisible())
 assert.deepEqual(await page.locator('#voice-transcript .chat-bubble').evaluateAll(nodes => nodes.map(node=>node.dataset.speaker)), ['You','Assistant','You','Assistant'])
 await page.locator('.voice-panel').screenshot({path:resolve(output,'voice-bubbles.png')})
 await page.locator('#voice-transcript summary').click()
 await page.setViewportSize({width:390,height:844})
 if(await button('Close paper trading').isVisible())await button('Close paper trading').click()
 await page.getByRole('navigation',{name:'Mobile workspace'}).getByRole('button',{name:'AI',exact:true}).click()
 await page.locator('.voice-panel').screenshot({path:resolve(output,'active-phone.png')})
 await page.setViewportSize({width:1380,height:900})
 await button('End voice').click();await until(async()=>(await page.locator('#voice-status').textContent()).includes('Voice ended'));await released()
 assert.deepEqual(await page.evaluate(()=>window.__sent.map(e=>e.type)),['session.close']);await closeRemote()
 checks.push('Explicit saved decision voice uses its own SQL record. Mocked provider, real local WebRTC media pair: two questions and captions, audio tracks and End releases microphone, peer and audio')
 await button('Choose voice context').click()
 await page.locator('#voice-decision').selectOption(earlier.id)
 await until(async()=>await page.locator('#voice-selected').getAttribute('data-decision-id') === earlier.id)
 assert.equal((await voiceCalls()).length,2)
 checks.push('An earlier saved decision can be selected inside chat without opening the microphone')
 await page.evaluate(()=>window.__deny=true);await button('Start voice').click()
 await until(async()=>(await page.locator('#voice-status').textContent()).includes('permission denied'));await released()
 assert.equal((await voiceCalls()).length,2)
 await page.locator('.voice-panel').screenshot({path:resolve(output,'permission-denied.png')});await page.evaluate(()=>window.__deny=false)
 await page.request.post(backend+'/fixture/voice-fail',{data:{fail:true}});await button('Start voice').click()
 await until(async()=>(await page.locator('#voice-status').textContent()).includes('controlled_voice_failure'));await released()
 await page.request.post(backend+'/fixture/voice-fail',{data:{fail:false}})
 await button('Start voice').click();await until(async()=>(await page.locator('#voice-status').textContent()).startsWith('Voice connected'))
 await closeRemote();await until(async()=>(await page.locator('#voice-microphone').textContent()).includes('off'));await released()
 await page.evaluate(()=>window.__delay=true);await button('Start voice').click();await until(async()=>page.evaluate(()=>!!window.__resolveMic))
 await button('End voice').click();await page.evaluate(()=>window.__resolveMic());await until(async()=>page.evaluate(()=>window.__streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))));await released()
 checks.push('Denied microphone makes no provider call; failed provider, RTC disconnect and End during pending permission release all tracks and peers')
 await page.setViewportSize({width:390,height:844})
 if(await button('Close paper trading').isVisible())await button('Close paper trading').click()
 await page.getByRole('navigation', {name:'Mobile workspace'}).getByRole('button', {name:'AI',exact:true}).click()
 await page.locator('.voice-panel').screenshot({path:resolve(output,'voice-mobile.png')})
 const box=await page.locator('.voice-panel').boundingBox();assert(box.x>=0&&box.x+box.width<=391);assert.deepEqual(errors,[])
 console.log(JSON.stringify({checks,decision_id:selected.id,mocked_conversation:heard,record,provider_calls:await(await page.request.get(backend+'/fixture/voice-calls')).json()}))
}catch(e){await page.screenshot({path:resolve(output,'failure.png'),fullPage:true}).catch(()=>{});throw e}
finally{await browser.close()}
