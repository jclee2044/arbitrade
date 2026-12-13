import { API_LIMIT_REACHED } from './api-billing.js'
import { claimMicrophone } from './microphone.js'

// Native WebRTC only. The server owns all credentials and conversation context.
export class VoiceConnection {
 constructor(audio,update,transcript){this.audio=audio;this.update=update;this.transcript=transcript;this.generation=0;this.phase='idle'}
 state(phase,message){this.phase=phase;this.update({phase,message,microphone:!!this.stream?.getAudioTracks().some(t=>t.readyState==='live')})}
 releaseMic(){this.stream?.getTracks().forEach(t=>t.stop());this.stream=null;this.releaseCapture?.();this.releaseCapture=null}
 cleanup(message='Voice ended',phase='idle'){
  this.generation++;clearTimeout(this.deadline);clearTimeout(this.closeDeadline);this.abort?.abort();this.abort=null
  const researchSession=this.researchSession;this.researchSession=null
  if(researchSession)void fetch('/api/voice/research',{method:'DELETE',keepalive:true,
   headers:{'X-Research-Session':researchSession}}).catch(()=>{})
  this.releaseMic();const dc=this.dc,pc=this.pc;this.dc=null;this.pc=null
  dc?.close();pc?.close();this.audio.pause();this.audio.srcObject=null
  this.state(phase,message)
 }
 disconnect(){
  try{
   if(this.phase==='active'&&this.dc?.readyState==='open')this.dc.send(JSON.stringify({type:'session.close'}))
  }finally{this.cleanup('')}
 }
 end(){
  this.releaseMic()
  if(this.phase==='active'&&this.dc?.readyState==='open'){
   this.state('ending','Ending voice · microphone released')
   this.dc.send(JSON.stringify({type:'session.close'}))
   this.closeDeadline=setTimeout(()=>this.cleanup('Voice ended; provider close confirmation unavailable'),15000)
  }else this.cleanup()
 }
 async ice(pc,signal){
  if(signal.aborted)throw new DOMException('Ended','AbortError')
  if(pc.iceGatheringState==='complete')return
  await new Promise((resolve,reject)=>{
   const finish=(error)=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',check);signal.removeEventListener('abort',cancel);error?reject(error):resolve()}
   const check=()=>{if(pc.iceGatheringState==='complete')finish()}
   const cancel=()=>finish(new DOMException('Ended','AbortError'))
   const timer=setTimeout(()=>finish(Error('ICE gathering timed out')),10000)
   pc.addEventListener('icegatheringstatechange',check);signal.addEventListener('abort',cancel,{once:true});check()
  })
 }
 async inspectChart(item,context,token,signal){
  let result
  try{
   const request=JSON.parse(item.arguments)
   const response=await fetch('/api/voice/chart-inspection',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(context.report?{report:context.report,request}:{chart:context.chart,request}),signal})
   if(!response.ok)throw Error()
   result=await response.json()
  }catch{
   result={status:'unavailable',reason:'This chart could not be inspected at the selected cutoff.'}
  }
  if(token!==this.generation||this.phase!=='active'||this.dc?.readyState!=='open')return
  const {image_url,...facts}=result
  const output=[{type:'input_text',text:JSON.stringify(facts)}]
  if(image_url)output.push({type:'input_image',image_url})
  this.dc.send(JSON.stringify({type:'response.item.create',item:{type:'function_call_output',call_id:item.call_id,output}}))
  this.dc.send(JSON.stringify({type:'response.create'}))
 }
 async researchStock(item,context,token,signal){
  let result
  try{
   const {ticker,query}=JSON.parse(item.arguments)
   const response=await fetch('/api/voice/research',{method:'POST',
    headers:{'Content-Type':'application/json','X-Research-Session':this.researchSession},
    body:JSON.stringify({name:item.name,ticker,query}),signal:AbortSignal.any([signal,AbortSignal.timeout(16000)])})
   if(!response.ok)throw Error()
   result=await response.json()
  }catch{
   result={status:'unavailable',ticker:context.research.ticker,error_code:'research_lookup_failed',sources:[]}
  }
  if(token!==this.generation||this.phase!=='active'||this.dc?.readyState!=='open')return
  this.update({researchEvidence:{name:item.name,result}})
  const output=[{type:'input_text',text:JSON.stringify(result)}]
  this.dc.send(JSON.stringify({type:'response.item.create',item:{type:'function_call_output',call_id:item.call_id,output}}))
  this.dc.send(JSON.stringify({type:'response.create'}))
 }
 async askSpecialist(item,context,token,signal,withinBudget){
  let result
  try{
   if(!withinBudget)throw Error()
   const args=JSON.parse(item.arguments)
   const endpoint=context.strategist?'/api/desk-agent':'/api/market-analysis/chat/specialist'
   const body=context.strategist?{agent:'trade_strategist',data_mode:'live',question:args.question}
    :{report:context.report,name:item.name,arguments:args}
   const response=await fetch(endpoint,{method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),
    signal:AbortSignal.any([signal,AbortSignal.timeout(45000)])})
   if(!response.ok)throw Error()
   result=await response.json()
  }catch{
   result={status:'unavailable',specialist:item.name==='ask_trade_strategist'?'Trade Strategist':'Company Reporter',
    reason:withinBudget?'The specialist lookup is unavailable.':'The voice call has reached its specialist lookup limit.',sources:[]}
  }
  if(token!==this.generation||this.phase!=='active'||this.dc?.readyState!=='open')return
  const {answer,evidence,...sources}=result
  if(withinBudget)this.update({researchEvidence:context.strategist?{name:item.name,result}:sources})
  const output=[{type:'input_text',text:JSON.stringify(result)}]
  this.dc.send(JSON.stringify({type:'response.item.create',item:{type:'function_call_output',call_id:item.call_id,output}}))
  this.dc.send(JSON.stringify({type:'response.create'}))
 }
 async askDesk(item,ask,token,withinBudget){
  let result
  try{
   if(!withinBudget)throw Error()
   result=await ask(JSON.parse(item.arguments).question)
  }catch{
   result={status:'unavailable',answer:'The lookup is unavailable.'}
  }
  if(token!==this.generation||this.phase!=='active'||this.dc?.readyState!=='open')return
  this.update({researchEvidence:{name:item.name,result}})
  const called=result.activity?.specialists.filter(branch=>branch.called)??[]
  const specialists=[...new Set(called.map(branch=>branch.specialist))]
  const output=[{type:'input_text',text:JSON.stringify({status:result.status,answer:result.answer,specialists})}]
  this.dc.send(JSON.stringify({type:'response.item.create',item:{type:'function_call_output',call_id:item.call_id,output}}))
  this.dc.send(JSON.stringify({type:'response.create'}))
 }
 async start(context,askDesk){
  this.cleanup('Requesting microphone','requesting');const token=this.generation
  try{
   if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia||!window.RTCPeerConnection)throw Error('Voice requires microphone support on localhost or HTTPS')
   this.releaseCapture=claimMicrophone('voice')
   if(!this.releaseCapture)throw Error('The microphone is already in use')
   const pc=new RTCPeerConnection();this.pc=pc;this.abort=new AbortController();const signal=this.abort.signal
   pc.addEventListener('track',e=>{
    if(token!==this.generation)return
    this.audio.srcObject=e.streams[0]||new MediaStream([e.track])
    this.audio.play().catch(()=>{if(token===this.generation)this.update({playbackBlocked:true})})
   })
   pc.addEventListener('connectionstatechange',()=>{
    if(token===this.generation&&['failed','disconnected','closed'].includes(pc.connectionState))this.cleanup('Voice disconnected; microphone released','error')
   })
   const stream=await navigator.mediaDevices.getUserMedia({audio:true})
   if(token!==this.generation){stream.getTracks().forEach(t=>t.stop());return}
   this.stream=stream
   for(const track of stream.getAudioTracks()){
    pc.addTrack(track,stream)
    track.addEventListener('ended',()=>{if(token===this.generation&&this.phase!=='ending')this.cleanup('Microphone disconnected','error')})
   }
   this.state('connecting','Microphone active · connecting')
   this.deadline=setTimeout(()=>this.cleanup('Voice startup timed out; microphone released','error'),35000)
   const dc=pc.createDataChannel('oai-events');this.dc=dc
   const toolCalls=new Set()
   let specialistCalls=0
   dc.addEventListener('message',({data})=>{
    if(token!==this.generation)return
    let e;try{e=JSON.parse(data)}catch{return}
    if(e.type==='session.started'){
     clearTimeout(this.deadline);this.state('active','Voice connected · ask your question and follow-up')
    }else if(e.type==='session.closed')this.cleanup('Voice ended · microphone released')
    else if(e.type==='response.event'&&e.event?.type==='response.output_item.done'&&this.phase==='active'){
     const item=e.event.item
     if(item?.type==='function_call'&&item.call_id&&!toolCalls.has(item.call_id)){
      const chartLookup=item.name==='inspect_chart'&&(context.chart?.mode==='live'||context.report)
      const stockLookup=this.researchSession&&['get_company_news','get_reported_earnings'].includes(item.name)
      const specialistLookup=(context.report&&item.name==='ask_company_research')||
       ((context.report||context.strategist)&&item.name==='ask_trade_strategist')
      const deskLookup=askDesk&&item.name==='ask_desk'
      if(chartLookup||stockLookup||specialistLookup||deskLookup){
       toolCalls.add(item.call_id)
       if(deskLookup)void this.askDesk(item,askDesk,token,++specialistCalls<=6)
       else if(chartLookup)void this.inspectChart(item,context,token,signal)
       else if(specialistLookup)void this.askSpecialist(item,context,token,signal,++specialistCalls<=6)
       else void this.researchStock(item,context,token,signal)
      }
     }
    }
    else if(e.type==='session.delegation.created'&&this.phase==='active'&&e.delegation?.target==='client'&&e.delegation.id){
     // Supply a result immediately if the provider asks for work this app does not perform.
     const evidence=context.story?'selected Watchlist story':context.report?'saved Market Analysis report':context.chart?'chart snapshot':'saved decision'
     dc.send(JSON.stringify({type:'session.commentary.append',event_id:crypto.randomUUID(),delegation_id:e.delegation.id,
      content:`The supplied ${evidence} is the available evidence. Answer the user's question from it now and identify any missing information.`}))
    }
    else if(['session.input_transcript.delta','session.output_transcript.delta'].includes(e.type)&&typeof e.delta==='string'){
     this.transcript({speaker:e.type==='session.input_transcript.delta'?'You':'Assistant',delta:e.delta,itemId:e.item_id,start_ms:e.start_ms,end_ms:e.end_ms})
    }else if(e.type==='error'){
     const billing=['insufficient_quota','credit_balance_exhausted','billing_hard_limit_reached']
      .some(code=>e.error?.code===code||e.error?.type===code)
     this.cleanup(billing?API_LIMIT_REACHED:'Voice session reported an error; microphone released','error')
    }
   })
   dc.addEventListener('close',()=>{if(token===this.generation&&this.dc===dc)this.cleanup('Voice disconnected; microphone released')})
   const offer=await pc.createOffer();await pc.setLocalDescription(offer);await this.ice(pc,signal)
   if(token!==this.generation)return
   const response=await fetch('/api/voice/sessions',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...context,sdp:pc.localDescription.sdp}),signal})
   const result=await response.json()
   if(token!==this.generation)return
   if(!response.ok)throw Error(typeof result.detail==='string'?result.detail:'Voice connection failed')
   if(result.decision_id!==(context.decision_id??null)||!result.session?.id||result.transport?.type!=='webrtc'||!result.transport.sdp)throw Error('Invalid voice session answer')
   if(context.research){
    if(typeof result.research_session!=='string'||result.research_session.length!==43)throw Error('Company Reporter voice session is unavailable')
    this.researchSession=result.research_session
   }
   this.sessionId=result.session.id;this.record=result.record
   this.update({sessionId:this.sessionId,record:this.record,providerMode:result.provider_mode})
   await pc.setRemoteDescription({type:'answer',sdp:result.transport.sdp})
   // Wait for session.started; HTTP creation already starts the provider session.
  }catch(e){
   if(token!==this.generation)return
   this.cleanup(e.name==='NotAllowedError'?'Microphone permission denied':e.message||'Voice startup failed','error')
  }
 }
}
