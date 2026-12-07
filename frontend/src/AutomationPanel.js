import { controlIcon } from './control-icon.js'
import { formatEastern } from './chart-data.js'
import PaperOutcome, { readable } from './PaperOutcome.js'
import DeskAgentChat from './DeskAgentChat.js'
import './paper-outcome.css'
import { h,ref,shallowRef,computed,Teleport,watch,onBeforeUnmount,nextTick } from 'vue'
import { chartPng,renderFrozenChart } from './chart-capture.js'

export default {
 props:{accountId:String,symbol:String,interval:String,shortWindow:Number,longWindow:Number,completed:Array,
   active:Boolean, mobile:Boolean, panelOpen:Boolean, market:Object},
 emits:['running','ledger','selection','voice'],
 setup(props,{emit,expose}){
  const status=shallowRef({run:null,attempts:[],state:null}),error=ref(''),working=ref(false),stopRequested=ref(false),container=ref(null)
  const progress=ref(''),reused=shallowRef(null),connectionError=ref('')
  const handled=new Set()
  let chart,disposed=false,processing=false,polling=false,timer,version=0,openingRun,startRequest
  const chartKey=()=>[props.accountId,props.symbol,props.interval,props.shortWindow,props.longWindow].join(':')
  async function api(path,body,timeout=8000){
   const options={signal:AbortSignal.timeout(timeout)}
   if(body!==undefined)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
   const r=await fetch('/api/paper/automation'+path,options)
   const data=await r.json().catch(()=>null)
   if(!r.ok||!data)throw Error(typeof data?.detail==='string'?data.detail:'Automation request failed')
   return data
  }
  async function load(){
   if(polling||disposed||working.value)return;polling=true;const token=version
   const request=startRequest, id=request?.id||status.value.run?.id
   try{
    const result=await api(id?'?run_id='+id:'')
    if(disposed||token!==version)return
    if(request){
     if(!result.run||request!==startRequest||request.key!==chartKey())return
     confirmStart(result.run)
    }
    status.value=result;connectionError.value=''
   }catch(e){if(!disposed&&token===version)connectionError.value='Could not refresh paper automation. Retrying…'}
   finally{polling=false}
  }
  function confirmStart(run){
   handled.clear();reused.value=null;openingRun=run.id;stopRequested.value=false;startRequest=null;error.value=''
   status.value={run,attempts:status.value.attempts,state:status.value.state}
  }
  async function start(){
   error.value='';connectionError.value='';working.value=true
   const token=++version, key=chartKey()
   if(startRequest?.key!==key)startRequest={id:crypto.randomUUID(),key}
   try{
    const {run}=await api('/start',{account_id:props.accountId,symbol:props.symbol,interval:props.interval,short_window:props.shortWindow,long_window:props.longWindow,run_only:true,request_id:startRequest.id})
    if(disposed||token!==version||key!==chartKey()){
     await api('/'+run.id+'/stop',{});return
    }
    confirmStart(run)
   }catch(e){
    if(!disposed&&token===version)error.value=e.name==='TimeoutError'?'Start is unconfirmed. Checking the server…':e.message
   }finally{working.value=false}
   process()
  }
  async function stop(){
   version++;stopRequested.value=true;error.value='';const run=status.value.run
   if(run){try{status.value=await api('/'+run.id+'/stop',{})}catch(e){error.value='The server did not confirm Stop. Try Stop again.'}}
  }
  async function process(){
   if(processing||disposed||working.value||startRequest||stopRequested.value||!status.value.run?.enabled)return
   const run=status.value.run
   if(props.accountId!=='live'||props.symbol!==run.symbol||props.interval!==run.interval||props.shortWindow!==run.short_window||props.longWindow!==run.long_window)return
   const started=Date.parse(run.started_at)
   const rows=(props.completed||[]).filter(row=>!row.session_phase||row.session_phase==='regular')
   const latest=rows.reduce((newest,row)=>!newest||Date.parse(row.interval_end)>Date.parse(newest.interval_end)?row:newest,null)
   if(!latest||handled.has(latest.timestamp))return
   const initial=Date.parse(latest.interval_end)<=started
   if(initial&&openingRun!==run.id)return
   processing=true;const token=version
   try{
    progress.value=initial?'Reviewing the latest closed candle…':'Preparing the closed candle…'
    const claimed=await api('/claim',{run_id:run.id,candle_timestamp:latest.timestamp,initial},25000)
    if(disposed||token!==version)return
    if(claimed.preparing)return
    handled.add(latest.timestamp);openingRun=null
    if(!claimed.claimed||!claimed.snapshot||claimed.attempt.status!=='capturing'){
     if(initial&&claimed.attempt)reused.value=claimed.attempt
     await load()
     return
    }
    let capture=null,capture_error=null
    if(claimed.snapshot.snapshot.completeness.complete){
     try{
      await nextTick();chart?.remove()
      chart=await renderFrozenChart(container.value,claimed.snapshot)
      if(!container.value?.isConnected)throw Error('Chart unavailable')
      capture=chartPng(chart,claimed.snapshot)
     }catch(e){capture_error='chart_unavailable'}
    }
    if(disposed||token!==version)return
    progress.value='Analyzing and reviewing the chart…'
    await api('/attempts/'+claimed.attempt.id+'/analyze',{capture,capture_error},55000)
    if(token===version)error.value=''
    await load()
   }catch(e){
    if(!disposed&&token===version)error.value=e.name==='TimeoutError'?'The chart review did not respond in time. Check Decision history for the result.':e.message
   }finally{processing=false;progress.value=''}
  }
  expose({stop})
  watch(()=>Boolean(status.value.run?.enabled),enabled=>emit('running',enabled))
  watch(chartKey,()=>{
   if(startRequest){startRequest=null;version++;error.value=''}
   if(status.value.run?.enabled)stop()
  })
  watch(()=>[props.completed,status.value.run?.enabled],()=>process(),{deep:true})
  load();timer=setInterval(async()=>{await load();process()},800)
  onBeforeUnmount(()=>{disposed=true;version++;clearInterval(timer);chart?.remove();const r=status.value.run;if(r?.enabled)fetch('/api/paper/automation/'+r.id+'/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',keepalive:true}).catch(()=>{})})
  const run = computed(() => status.value.run)
  const sameChart = computed(() => run.value?.requested_account === props.accountId &&
    run.value?.symbol === props.symbol && run.value?.interval === props.interval)
  const ledger = computed(() => sameChart.value && status.value.state?.account.id === run.value?.account_id
    ? status.value.state : null)
  watch(() => props.active ? ledger.value : null, snapshot => emit('ledger', snapshot), { immediate: true })
  const attempts = computed(() => ledger.value ? status.value.attempts.filter(row =>
    row.symbol === props.symbol && row.interval === props.interval && row.account_id === ledger.value.account.id) : [])
  const pinned = shallowRef(null)
  const selected = computed(() => pinned.value
    ? attempts.value.find(row => row.id === pinned.value.id) ?? pinned.value
    : attempts.value.find(row => row.run_id === run.value?.id) ??
      attempts.value.find(row => row.id === reused.value?.id))
  watch([() => run.value?.id, () => props.symbol, () => props.interval, () => props.accountId], () => {
    pinned.value = null
  }, { flush: 'sync' })
  watch(selected, row => { if (pinned.value && row) pinned.value = row })
  watch(() => props.active && ledger.value ? selected.value?.candle_timestamp ?? null : null,
    stamp => emit('selection', stamp), { immediate: true })
  const pin = () => { pinned.value = selected.value }
  const discuss = id => { pin(); emit('voice', id) }
  return () => {
    const attempt = selected.value
    const decision = attempt?.decision
    const state = ledger.value
    const running = Boolean(run.value?.enabled && sameChart.value && props.shortWindow === run.value.short_window && props.longWindow === run.value.long_window)
    const current = attempts.value.find(row => row.run_id === run.value?.id)
    const activity = stopRequested.value ? '' : progress.value ||
      ({capturing:'Preparing the closed candle…',analyzing:'Analyzing and reviewing the chart…'}[current?.status]) ||
      (openingRun === run.value?.id ? 'Waiting for chart data to review.' : 'Watching for the next candle close.')
    const source = [
      { constructed: 'Demo data', recorded: 'Recorded data' }[decision?.market_data_kind],
      { controlled: 'Mock model', live: 'Live model' }[decision?.model_call_kind],
    ].filter(Boolean).join(' · ')
    const pnl = state?.pnl_summary.find(row => row.symbol === props.symbol)
    return h('section', { class: 'automation-panel', 'aria-label': 'Paper automation' }, [
      h('div', { class: 'automation-controls' }, [
        h('div', [
          h('strong', { id: 'automation-status', class: { running }, role: 'status' },
            working.value ? 'Starting…' : running ? (stopRequested.value && !error.value ? 'Stopping…' : 'Running') : 'Stopped'),
          h('small', [props.symbol, props.interval, source].filter(Boolean).join(' · ')),
        ]),
        running
          ? h('button', { class: 'control-icon stop-control', title: 'Stop paper automation', 'aria-label': 'Stop paper automation', onClick: stop }, controlIcon('stop'))
          : h('button', { class: 'control-icon play-control', title: 'Start paper automation', 'aria-label': 'Start paper automation',
            disabled: working.value || props.accountId !== 'live', onClick: start }, controlIcon('play')),
      ]),
      error.value && h('p', { role: 'alert' }, error.value),
      connectionError.value && h('p', { role: 'status' }, connectionError.value),
      // A chart export needs measured dimensions even with the Trade drawer closed.
      h('div', { ref: container, class: 'automation-renderer', inert: true, 'aria-hidden': 'true' }),
      props.active && state && attempt && h(Teleport, { to: '#paper-outcome-slot', disabled: props.mobile && props.panelOpen }, [
        h(PaperOutcome, { key: attempt.id, attempt, ledger: state, onPin: pin }),
      ]),
      props.active && decision && h(DeskAgentChat, {
        key: decision.id, market: props.market, decisionId: decision.id, idPrefix: 'paper-chat',
        onPin: pin, onVoice: () => discuss(decision.id),
      }),
      running && activity && h('p', { class: 'automation-wait', role: 'status' }, activity),
      attempts.value.length > 0 && h('details', { class: 'automation-history' }, [
        h('summary', 'Decision history'),
        pinned.value && h('button', { class: 'text-button', onClick: () => { pinned.value = null } }, 'Follow latest decision'),
        h('ul', { id: 'automation-history' }, attempts.value.map(row => h('li', { key: row.id, 'data-attempt-id': row.id }, [
          h('button', { 'aria-pressed': row.id === attempt?.id, onClick: () => { pinned.value = row } }, [
            h('strong', [formatEastern(Date.parse(row.candle_timestamp) / 1000), readable(row.decision?.proposal)].join(' · ')),
            h('small', [readable(row.status), row.fill_id != null && 'Fill ' + row.fill_id,
              row.decision?.error_code || row.reason].filter(Boolean).join(' · ')),
          ]),
        ]))),
      ]),
      state && h('details', { class: 'automation-account' }, [
        h('summary', 'Account'),
        state && h('p', { id: 'automation-balances' }, `Automation cash: ${state.account.cash} · Shares: ${state.positions.find(p => p.symbol === props.symbol)?.shares ?? 0}`),
        state && h('p', { id: 'automation-pnl' }, `Realized P&L: ${pnl?.realized ?? '0'} · Unrealized P&L: ${pnl?.unrealized ?? 'Unavailable'}`),
      ]),
    ])
  }
 }
}
