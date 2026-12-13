import { formatDay, formatEasternTimestamp, inlineDate } from './display-time.js'
import { computed, h, ref, shallowRef, watch } from 'vue'
import { readBacktest } from './backtest-data.js'
import './backtest.css'

const ruleNames = ['All eligible stock-weeks', 'Trend + breakout', 'Context + volume', 'Full weekly screen']
const explanations = ['', 'Price cleared its prior 12-week high above a flat or rising 30-week average.',
  'Adds favorable market and sector trends, improving strength against SPY, and weekly volume confirmation.',
  'Also requires a close within 5% of the pivot and clearance from overhead supply.']
const dailyNames = ['20/50 baseline', 'Close above SMA 200', 'Close above EMA 200']
const percent = n => (n < 0 ? '−' : '+') + Math.abs(n).toFixed(1) + '%'
const dollars = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const value = n => h('b', { class: n < 0 ? 'bt-loss' : 'bt-gain' }, percent(n))
const fact = (label, result) => h('div', [h('dt', label), h('dd', result)])
const button = (label, click, attrs={}) => h('button', { type:'button', onClick:click, ...attrs }, label)
const option = (v, label) => h('option', { value:v }, label)

function sparkline(row) {
  const low=Math.min(...row.path), span=Math.max(...row.path)-low || 1
  const points=row.path.map((price,i)=>(2+i*9)+','+(22-19*(price-low)/span)).join(' ')
  return h('svg',{class:['bt-spark',row.gain<0?'bt-loss':'bt-gain'],viewBox:'0 0 40 25','aria-hidden':'true'},
    h('polyline',{points,fill:'none',stroke:'currentColor','stroke-width':1.6}))
}

function candles(signal, revealed) {
  const bars = revealed ? signal.candles : signal.candles.slice(0,13)
  const low = Math.min(signal.pivot, ...bars.map(b=>b[3]))
  const high = Math.max(signal.pivot, ...bars.map(b=>b[2]))
  const y = n => 140 - (n-low)/(high-low || 1)*115
  const x = i => 48+i*16
  const text = (x,y,content,anchor='start') => h('text',{x,y,'text-anchor':anchor},content)
  const line = (x1,y1,x2,y2,attrs={}) => h('line',{x1,y1,x2,y2,...attrs})
  return h('svg',{class:'bt-candles',viewBox:'0 0 332 171',role:'img',
    'aria-label':signal.ticker+' weekly prices in dollars, '+(revealed?'four subsequent weeks revealed':'future prices hidden')},[
    h('rect',{x:249,y:10,width:78,height:140,fill:'#e1e9de'}),text(4,12,'USD'),
    ...[low,(high+low)/2,high].flatMap(n=>[line(40,y(n),327,y(n),{stroke:'#cfd7c9'}),text(37,y(n)+4,n.toFixed(0),'end')]),
    line(41,y(signal.pivot),327,y(signal.pivot),{stroke:'#96703b','stroke-dasharray':'4 3'}),
    ...bars.map(([day,o,hi,lo,c],i)=>{const color=c>=o?'#21684f':'#894354';return h('g',{key:day},[
      h('title',formatDay(day)+' · '+dollars(c)),line(x(i),y(hi),x(i),y(lo),{stroke:color}),
      h('rect',{x:x(i)-3.8,y:Math.min(y(o),y(c)),width:7.6,height:Math.max(1.3,Math.abs(y(c)-y(o))),fill:color})])}),
    line(249,10,249,151,{stroke:'#72816d','stroke-dasharray':'2 3'}),
    text(41,164,formatDay(bars[0][0])),text(244,164,'Signal close','end'),text(326,164,'+4 wk','end'),
    !revealed && text(288,85,'Hidden','middle'),
  ])
}

export default {
  props:{active:Boolean, context:Object, chartSymbol:String, replayMode:Boolean, replayCutoff:String},
  setup(props) {
    const scope=ref(''), strategy=ref('weekly'), reportCutoff=ref(''), view=ref('outcomes')
    const measure=ref(2), rule=ref(3), variant=ref(0), signal=ref(null), revealed=ref(false)
    const summary=shallowRef(null), detail=shallowRef(null), failure=ref(''), detailError=ref('')
    const loading=ref(false), retry=ref(0), detailRetry=ref(0)
    const cutoff=computed(()=>props.replayMode ? props.replayCutoff : reportCutoff.value)
    watch(()=>props.active,(active,_,onCleanup)=>{
      if(!active)return
      const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'})
      let checked=formatter.format(new Date())
      function checkDay(){
        const day=formatter.format(new Date())
        if(day!==checked){checked=day;retry.value++}
      }
      const timer=setInterval(checkDay,30000)
      document.addEventListener('visibilitychange',checkDay)
      onCleanup(()=>{clearInterval(timer);document.removeEventListener('visibilitychange',checkDay)})
    },{immediate:true})
    watch(()=>props.context,ctx=>{
      if (!ctx)return
      scope.value=ctx.ticker; reportCutoff.value=ctx.cutoff; strategy.value='weekly'; view.value='outcomes'; signal.value=null
    },{immediate:true})
    watch([()=>props.active,scope,strategy,cutoff,()=>props.replayMode,retry],async ([active],_,onCleanup)=>{
      signal.value=null; failure.value=''; summary.value=null; loading.value=false
      if (!active)return
      if(props.replayMode && !cutoff.value){failure.value='Select a replay receipt to set the historical cutoff.';return}
      const controller=new AbortController()
      onCleanup(()=>controller.abort())
      const query=new URLSearchParams({strategy:strategy.value})
      if(scope.value)query.set('symbol',scope.value)
      if(cutoff.value)query.set('cutoff',cutoff.value)
      loading.value=true
      try {const body=await readBacktest('/api/backtests/outcomes?'+query,controller.signal)
        if(!controller.signal.aborted)summary.value=body
      } catch(e){if(!controller.signal.aborted)failure.value=e.message}
      finally{if(!controller.signal.aborted)loading.value=false}
    },{immediate:true})
    watch([signal,detailRetry], async ([row],_,onCleanup)=>{
      detail.value=null;detailError.value='';revealed.value=false
      if(!row)return
      const controller=new AbortController();onCleanup(()=>controller.abort())
      const query=new URLSearchParams({revision:summary.value.revision})
      if(cutoff.value)query.set('cutoff',cutoff.value)
      try{const body=await readBacktest('/api/backtests/signal/'+encodeURIComponent(row.ticker)+'/'+row.signal+'?'+query,controller.signal)
        if(!controller.signal.aborted)detail.value=body
      }catch(e){if(!controller.signal.aborted){if(e.status===409)retry.value++;else detailError.value=e.message}}
    })
    function selector(label, selected, change, options) {
      return h('label',[h('span',label),h('select',{'aria-label':label,value:selected,onChange:e=>change(e.target.value)},options)])
    }
    function methods(s) {
      return h('details',{class:'bt-method'},[h('summary','Method & coverage'),h('p',
        'Window begins '+inlineDate(formatDay(s.floor))+'. Completed sessions through '+inlineDate(formatDay(s.through))+'. '+
        (strategy.value==='weekly'?'Requires 52 complete weeks of stock, SPY and sector history. Returns use the next week’s open and fourth weekly close. Only completed outcomes count.':
          'Each ticker starts with $1,000 and buys one share after a daily 20/50 cross. Orders fill at the next session open. A gap restarts the 200-session warm-up and account.')+
        ' Yahoo historical prices. Returns exclude fees, slippage and dividends.')])
    }
    function results(s) {
      const [n,up,beat]=s.counts[3]
      return [n ? h('div',{class:'bt-score'},[h('small','Full weekly screen'),h('div',[h('strong',String(beat)), ' of '+n+' beat SPY']),
        h('p',up+' of '+n+' finished higher after four weeks.')]) :
        h('div',{class:'bt-score'},[h('h3',s.tested?'No qualifying signals':'Insufficient history'),
          h('p',s.tested?s.counts[0][0]+' eligible stock-weeks were tested.':'A completed weekly comparison needs aligned stock, market and sector history.')]),
        n>0 && h('div',[h('h3','Signal returns'),h('div',{class:'bt-signals'},[
          h('div',{class:'bt-columns'},[h('span','Signal week'),h('span'),h('span','Stock'),h('span','SPY'),h('span')]),
          ...s.signals.map(row=>button([h('span',[h('b',row.ticker),h('small',formatDay(row.signal))]),sparkline(row),value(row.gain),value(row.spy),h('span','›')],
            ()=>{signal.value=row},{class:'bt-signal',key:row.ticker+row.signal,'aria-label':'Inspect '+row.ticker+' on '+inlineDate(formatDay(row.signal))}))])]),
        h('p',{class:'bt-caption'},s.tested+' of '+(scope.value?1:s.tickers.filter(x=>x.kind==='stock').length)+' tickers tested'+(s.last_outcome?' · Latest measured close '+inlineDate(formatDay(s.last_outcome)):''))]
    }
    function compare(s) {
      return [h('div',{class:'bt-segment'},['Gained','Beat SPY'].map((label,i)=>button(label,()=>{measure.value=i+1},{'aria-pressed':measure.value===i+1}))),
        ...[1,2,3].map(v=>{const row=s.counts[v],wins=row[measure.value],rate=row[0]?100*wins/row[0]:null
          return button([h('span',{class:'bt-between'},[h('b',ruleNames[v]),h('strong',rate===null?'—':Math.round(rate)+'%')]),
            h('span',{class:'bt-track'},h('i',{style:{width:(rate||0)+'%'}})),h('small',wins+' of '+row[0]+(measure.value===1?' finished higher':' beat SPY'))],
            ()=>{rule.value=v},{class:'bt-rule','aria-pressed':rule.value===v})}),
        h('p',{class:'bt-caption'},'All eligible stock-weeks · '+s.counts[0][measure.value]+' of '+s.counts[0][0]),
        h('h3',ruleNames[rule.value]),h('p',explanations[rule.value])]
    }
    function accounts(s) {
      if(!scope.value) return [h('h3','Daily crossover accounts'),h('p',{class:'bt-caption'},'One independent $1,000 account per ticker. Baseline return.'),
        ...s.accounts.map(a=>button([h('b',a.ticker),a.runs?value((a.runs[0][0]/1000-1)*100):h('small','Insufficient history'),h('span','›')],
          ()=>{scope.value=a.ticker},{class:'bt-account'}))]
      const a=s.accounts[0]
      if(!a?.runs)return [h('h3','Insufficient daily history'),h('p','This strategy needs 200 consecutive completed sessions.')]
      const [equity,drawdown,fills,skipped]=a.runs[variant.value]
      return [h('div',{class:'bt-score'},[h('small',a.ticker+' · Simulated account'),h('div',[h('strong',percent((equity/1000-1)*100))]),
        h('p','$1,000 start → '+dollars(equity)+' ending equity')]),h('h3','Entry filters'),
        ...a.runs.map((r,i)=>button([h('b',dailyNames[i]),value((r[0]/1000-1)*100)],()=>{variant.value=i},{class:'bt-rule bt-between','aria-pressed':variant.value===i})),
        h('dl',{class:'bt-facts'},[fact('Maximum drawdown',drawdown.toFixed(1)+'%'),fact('Simulated fills',String(fills)),fact('Entries skipped',String(skipped)),fact('Position size','1 share')]),
        h('p',{class:'bt-caption'},formatDay(a.start)+' – '+formatDay(a.day))]
    }
    function replay(s) {
      const d=detail.value
      return [button('‹ Signal returns',()=>{signal.value=null},{class:'bt-link'}),h('h2','Signal replay'),
        !d ? h('p',{role:'status'},detailError.value?[detailError.value,' ',button('Retry',()=>detailRetry.value++)]:'Loading signal…') :
          h('div',[h('div',{class:'bt-between'},[h('b',d.ticker+' / '+d.sector),h('small',formatDay(d.signal))]),candles(d,revealed.value),
            h('h3',revealed.value?'Four weeks later':'At the signal close'),h('dl',{class:'bt-facts'},revealed.value?[
              fact('Stock return',value(d.gain)),fact('SPY return',value(d.spy)),fact('Worst move from entry',percent(d.worst)),
              fact('Weekly close below pivot',d.below?'Week '+d.below:'None'),fact('Next week’s open',dollars(d.entry)),fact('Week 4 close',dollars(d.candles[16][4]))]:
              [fact('Signal close',dollars(d.candles[12][4])),fact('12-week pivot',dollars(d.pivot)),fact('Volume / 4-week average',d.volume.toFixed(2)+'×'),fact('13-week strength vs SPY',percent(d.strength))]),
            button(revealed.value?'Return to signal close':'Reveal next 4 weeks',()=>{revealed.value=!revealed.value},{class:'primary bt-wide'}),
            s.signals.length>1 && h('div',{class:'bt-pager'},[-1,1].map((step,i)=>{const next=s.signals[s.signals.indexOf(signal.value)+step];return button(i?'Next ›':'‹ Previous',()=>{signal.value=next},{disabled:!next})}))])]
    }
    return ()=>{const s=summary.value
      const benchmark = strategy.value === 'weekly' && s?.tickers.some(item => item.ticker === scope.value && item.kind === 'benchmark')
      return h('section',{class:'bt-page','aria-label':'Backtest','data-opening-pending':loading.value||undefined},[
        h('div',{class:'bt-eyeline'},[h('b','BACKTEST'),h('span','30-month maximum')]),
        cutoff.value && h('div',{class:'bt-cutoff'},['Through '+inlineDate(formatEasternTimestamp(cutoff.value)),
          !props.replayMode && button('Use latest',()=>{reportCutoff.value=''},{class:'bt-link'})]),
        signal.value && s ? replay(s) : [
          h('h2',strategy.value==='daily'?'Daily crossover':!benchmark && view.value==='filters'?'Filter comparison':'Setup outcomes'),
          h('div',{class:'bt-selectors'},[
            selector('Ticker',scope.value,v=>{scope.value=v},[option('','All tickers'),...(s?.tickers || (scope.value?[{ticker:scope.value}]:[])).map(t=>option(t.ticker,t.name && t.name!==t.ticker?t.ticker+' · '+t.name:t.ticker))]),
            selector('Strategy',strategy.value,v=>{strategy.value=v},[option('weekly','Weekly breakout'),option('daily','Daily 20/50')])]),
          props.chartSymbol && !scope.value && s?.tickers.some(t=>t.ticker===props.chartSymbol) && button('Use chart ticker · '+props.chartSymbol,()=>{scope.value=props.chartSymbol},{class:'bt-link'}),
          loading.value?h('p',{role:'status'},'Loading Backtest…'):failure.value?h('p',{role:'alert'},[failure.value,' ',button('Retry',()=>retry.value++)]):
          s && [strategy.value==='weekly' && !benchmark && h('div',{class:'bt-tabs'},[['outcomes','Outcomes'],['filters','Compare filters']].map(([k,l])=>
            button(l,()=>{view.value=k},{'aria-pressed':view.value===k}))),
            benchmark ? h('div', { class: 'bt-score' }, [h('h3', 'Weekly benchmark'),
              h('p', scope.value + ' provides comparison prices for stock setups. Choose Daily 20/50 to test its own prices.')])
              : strategy.value==='daily'?accounts(s):view.value==='filters'?compare(s):results(s)]],
        s && methods(s)])
    }
  },
}
