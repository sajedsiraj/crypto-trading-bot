import { finite, utcDay, timestamp, accountMetrics, tradeMetrics, runnerHealth, equityHistory, csvCell } from './core.mjs?v=2.4';
const pineSource="//@version=6\nstrategy(\"Roux | EUR/USD London retest\", overlay = true, initial_capital = 1000, currency = currency.AUD, pyramiding = 0, margin_long = 100, margin_short = 100, commission_type = strategy.commission.percent, commission_value = 0.004, process_orders_on_close = true, calc_on_every_tick = false, max_labels_count = 200)\n\n// Use standard 5-minute EUR/USD candles. Paste this file into a blank Pine strategy.\n// The Strategy Report logs simulated fills. It cannot send orders to a broker or Paper Trading.\n// To receive signals, create a TradingView alert using \"alert() function calls only\".\n// All times are London local. The script adjusts for British Summer Time.\n// Fills at the signal close are a modelling assumption. The 0.004% charge per side is\n// illustrative. Edit Properties to test different costs and slippage. Limits on position\n// size and planned risk are before commissions, slippage, spread and price gaps.\n\nfloat riskPct = input.float(0.5, \"Risk budget per trade (%)\", minval = 0.01, maxval = 2.0, step = 0.05, group = \"Trade plan\")\nfloat targetR = input.float(2.0, \"Target in risk units (R)\", minval = 0.5, maxval = 6, step = 0.25, group = \"Trade plan\")\nint maxAttempts = input.int(30, \"Maximum entries per London day\", minval = 1, maxval = 30, group = \"Trade plan\")\nint waitBars = input.int(6, \"Candles allowed for a retest\", minval = 1, maxval = 24, group = \"Trade plan\")\nfloat bufferPips = input.float(1.0, \"Stop beyond retest (pips)\", minval = 1, step = 1, group = \"Trade plan\")\nbool showPanel = input.bool(true, \"Show session summary\", group = \"Display\")\nbool showNotes = input.bool(true, \"Show entry plans\", group = \"Display\")\n\nif not (chart.is_standard and timeframe.isminutes and timeframe.multiplier == 5 and syminfo.basecurrency == \"EUR\" and syminfo.currency == \"USD\")\n    runtime.error(\"Open EUR/USD on a standard 5-minute candlestick chart.\")\n\nstring tz = \"Europe/London\"\nint londonDay = year(time, tz) * 10000 + month(time, tz) * 100 + dayofmonth(time, tz)\nint clock = hour(time, tz) * 60 + minute(time, tz)\nint weekday = dayofweek(time, tz)\nbool businessDay = weekday >= dayofweek.monday and weekday <= dayofweek.friday\nbool newDay = barstate.isfirst or londonDay != londonDay[1]\nbool building = businessDay and clock < 480\n// Entries are stamped at candle close. The last possible entry closes at 11:00.\nbool window = businessDay and clock >= 480 and clock < 660\nbool cutoff = clock >= 955\nfloat pip = 0.0001\nvar float top = na\nvar float bottom = na\nvar int bars = 0\nvar int entries = 0\nvar int pending = 0\nvar int breakIndex = na\nvar float activeStop = na\nvar float activeTarget = na\nvar float plannedRisk = na\nvar string status = \"Waiting\"\nbool buy = false\nbool sell = false\nbool upBreak = false\nbool downBreak = false\nbool justExited = ta.change(strategy.closedtrades) > 0\nif newDay\n    top := na\n    bottom := na\n    bars := 0\n    entries := 0\n    pending := 0\n    breakIndex := na\n    status := \"Waiting\"\nif building\n    top := na(top) ? high : math.max(high, top)\n    bottom := na(bottom) ? low : math.min(low, bottom)\n    bars += 1\nif justExited\n    activeStop := na\n    activeTarget := na\n    plannedRisk := na\nbool ready = bars == 96 and top > bottom\nbool holding = strategy.position_size != 0\nif holding and (cutoff or newDay)\n    strategy.close_all(comment = \"Session close\")\nif not window or not ready or holding or entries >= maxAttempts or justExited\n    pending := 0\n    breakIndex := na\n    status := not businessDay ? \"Weekend\" : holding ? (cutoff or newDay ? \"Closing\" : \"In trade\") : building ? \"Building range\" : not ready ? \"Incomplete range\" : entries >= maxAttempts ? \"Daily limit\" : not window ? \"Window closed\" : \"Trade closed\"\nelse if barstate.isconfirmed\n    int signal = 0\n    if pending == 0\n        status := \"Watching range\"\n        if close > top and close[1] <= top\n            pending := 1\n            upBreak := true\n            breakIndex := bar_index\n            status := \"Wait for high retest\"\n        else if close < bottom and close[1] >= bottom\n            pending := -1\n            downBreak := true\n            breakIndex := bar_index\n            status := \"Wait for low retest\"\n    else\n        bool failed = pending == 1 ? close <= top : close >= bottom\n        bool confirmed = pending == 1 ? low <= top and close > top and close > open : high >= bottom and close < bottom and close < open\n        if failed\n            pending := 0\n            status := \"Break failed\"\n        else if bar_index - breakIndex <= waitBars and confirmed\n            signal := pending\n            pending := 0\n        else if bar_index - breakIndex >= waitBars\n            pending := 0\n            status := \"Retest expired\"\n    if signal != 0\n        float stopPrice = math.round_to_mintick(signal == 1 ? low - bufferPips * pip : high + bufferPips * pip)\n        float distance = math.abs(close - stopPrice)\n        float riskPerUnit = strategy.convert_to_account(distance * syminfo.pointvalue)\n        float valuePerUnit = strategy.convert_to_account(close * syminfo.pointvalue)\n        float budget = strategy.equity * riskPct / 100.0\n        // Reserve 2% of equity as a buffer and cap notional exposure below equity.\n        float stepQty = math.max(1.0, syminfo.mincontract)\n        float units = riskPerUnit > 0 and valuePerUnit > 0 and budget > 0 ? math.floor(math.min(budget / riskPerUnit, strategy.equity * 0.98 / valuePerUnit) / stepQty) * stepQty : 0\n        if units >= stepQty\n            activeStop := stopPrice\n            activeTarget := math.round_to_mintick(close + signal * distance * targetR)\n            plannedRisk := units * riskPerUnit\n            buy := signal == 1\n            sell := signal == -1\n            entries += 1\n            string side = buy ? \"Long\" : \"Short\"\n            string plan = side + \" EUR/USD | \" + str.tostring(units, \"#.##\") + \" units\" + \"\\nEntry \" + str.tostring(close, format.mintick) + \" | Stop \" + str.tostring(activeStop, format.mintick) + \"\\nTarget \" + str.tostring(activeTarget, format.mintick) + \" | Risk \" + strategy.account_currency + \" \" + str.tostring(plannedRisk, \"#.##\")\n            if buy\n                strategy.entry(\"Long\", strategy.long, qty = units, comment = \"High retest\")\n                strategy.exit(\"Long exit\", \"Long\", stop = activeStop, limit = activeTarget, comment_profit = \"Target\", comment_loss = \"Stop\")\n            else\n                strategy.entry(\"Short\", strategy.short, qty = units, comment = \"Low retest\")\n                strategy.exit(\"Short exit\", \"Short\", stop = activeStop, limit = activeTarget, comment_profit = \"Target\", comment_loss = \"Stop\")\n            alert(\"SIMULATION | London retest | \" + plan, alert.freq_once_per_bar_close)\n            if showNotes\n                label.new(bar_index, buy ? low : high, plan, style = buy ? label.style_label_up : label.style_label_down, color = buy ? #086758 : #a13d39, textcolor = color.white, size = size.small)\n            status := side + \" signal\"\n        else\n            status := \"Check size / FX rate\"\n\nbool displayRange = businessDay and (building or ready) and clock < 960 and not newDay\nrangeHigh = plot(displayRange ? top : na, \"Range high\", color = #14ad9a, style = plot.style_linebr)\nrangeLow = plot(displayRange ? bottom : na, \"Range low\", color = #6787de, style = plot.style_linebr)\nfill(rangeHigh, rangeLow, color = building ? color.new(#7186cc, 89) : color.new(#7186cc, 96), fillgaps = false)\nplot(activeStop, \"Planned stop\", color = #ed6454, linewidth = 2, style = plot.style_linebr)\nplot(activeTarget, \"Planned target\", color = #15b78d, linewidth = 2, style = plot.style_linebr)\nplotshape(upBreak, title = \"High broken\", style = shape.triangleup, location = location.abovebar, color = #14ad9a, size = size.tiny)\nplotshape(downBreak, title = \"Low broken\", style = shape.triangledown, location = location.belowbar, color = #6787de, size = size.tiny)\n\nvar table desk = table.new(position.top_right, 2, 8, bgcolor = #112036, frame_color = #354966, frame_width = 1)\nrow(int i, string key, string val, color accent) =>\n    table.cell(desk, 0, i, key, text_color = #a8b9d4, text_halign = text.align_left, text_size = size.small)\n    table.cell(desk, 1, i, val, text_color = accent, text_halign = text.align_right, text_size = size.small)\nif barstate.islast and showPanel\n    row(0, \"ROUX  /  SIM\", \"EUR/USD   5m\", #63e2c5)\n    row(1, \"London\", str.format_time(time_close, \"HH:mm\", tz), color.white)\n    row(2, \"Setup\", status, #f2cd84)\n    row(3, \"Range\", ready ? str.tostring((top - bottom) / pip, \"#.#\") + \" pips\" : str.tostring(bars) + \" / 96 bars\", color.white)\n    row(4, \"Entries today\", str.tostring(entries) + \" / \" + str.tostring(maxAttempts), color.white)\n    row(5, \"Planned risk\", na(plannedRisk) ? \"\u2014\" : strategy.account_currency + \" \" + str.tostring(plannedRisk, \"#.##\"), color.white)\n    row(6, \"Closed trades\", str.tostring(strategy.closedtrades), color.white)\n    row(7, \"Net \" + strategy.account_currency, str.tostring(strategy.netprofit, \"#.##\"), strategy.netprofit >= 0 ? #63e2c5 : #ff8c86)\n";

const fxOn=()=>document.body.classList.contains('fxtab');
const fxPages={fxcompare:['Compare','Compare strategies','EUR/USD · Five independent paper accounts · AUD'],forex:['Overview','Forex overview','Closed trades in AUD · Perth time'],journal:['Journal','Trade journal','Record the setup, the outcome and what you learned.'],returns:['Calendar','P&L calendar','Daily results after fees · Perth dates'],planner:['Planner','Trade planner','Size a paper trade using the Roux EUR/USD rules.'],playbook:['Strategy','Strategy lab','Explore a setup and compare how it performed in your journal.']};
const fxKey='roux-trade-desk-v2', fxOld='roux-journal-v1', fxToday=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Australia/Perth'}), fxDate=(d,offset)=>new Date(Date.parse(d+'T12:00:00Z')+86400000*offset).toISOString().slice(0,10);
const fxNames=['S/R','VWAP','Order zones','London retest','Session effect'];
let fxBook={balance:1000,trades:[]},fxDemo=false,fxMode='forex',fxRange=30,fxMonth=fxToday().slice(0,7),fxDay='',fxFilter='All',fxSetup=3,fxText='',fxErr=false;
const fxCash=(n,sign=false)=>(sign&&n>0?'+':'')+Number(n).toLocaleString('en-AU',{style:'currency',currency:'AUD'}),fxTone=n=>n>0?'positive':n<0?'negative':'',fxNet=t=>Math.round((t.gross-t.fees)*100)/100,fxSum=a=>Math.round(a.reduce((s,t)=>s+fxNet(t),0)*100)/100;
function fxValid(o){
 if(!o||!Array.isArray(o.trades)||new Set(o.trades.map(t=>t.id)).size!==o.trades.length||!o.trades.every(t=>t&&typeof t.id==='string'&&t.id&&/^\d{4}-\d\d-\d\d$/.test(t.date)&&fxDate(t.date,0)===t.date&&typeof t.market==='string'&&['Long','Short'].includes(t.direction)&&Number.isFinite(t.gross)&&Number.isFinite(t.fees)&&t.fees>=0&&(!t.planned||Number.isFinite(+t.planned)&&+t.planned>=0)&&(!t.tags||Array.isArray(t.tags)&&t.tags.every(v=>fxNames.includes(v)))))throw Error('Invalid journal');
 return {balance:Number.isFinite(o.balance)&&o.balance>0?o.balance:1000,trades:o.trades.map(t=>({...t,tags:t.tags||(/london/i.test(t.setup)?[fxNames[3]]:[])}))};
}
try{let raw=localStorage.getItem(fxKey),old=raw?null:localStorage.getItem(fxOld);if(raw||old)fxBook=fxValid(raw?JSON.parse(raw):{trades:JSON.parse(old)});else fxDemo=true}catch{fxErr=true}
function fxSave(){try{localStorage.setItem(fxKey,JSON.stringify(fxBook));fxErr=false}catch{fxErr=true;toast('Storage is unavailable. Export a backup before closing.')}} 
function fxSamples(){
 let d=fxToday(),a=[],v=[2.6,-3.9,1.5,3.7,-2.6,4.1,-1.7,-3.4,5.1,2.9,-3.1,1.7,3.7,-2.1,-1.5,2.1,3.4,-2.9,1.5,4.3,-1.6,-1.1,2,1.8,-3.3,2.7,-0.8,3.6];
 for(let i=v.length-1;i>=0;i--){while([0,6].includes(new Date(d+'T12:00Z').getUTCDay()))d=fxDate(d,-1);let tags=i%5===0?['S/R','VWAP']:[fxNames[i%4]];a.unshift({id:'sample'+i,date:d,market:'EUR/USD',direction:i%3?'Long':'Short',setup:tags.join(' + '),tags,planned:2.5,gross:v[i],fees:0.1,rules:i%7?'Yes':'No',notes:'Illustrative trade for testing the journal.'});d=fxDate(d,-1)}return a
}
let fxAuto=true,fxRemote=null,fxOffline=false,fxLoading=false;
fxDemo=false;
const fxBots={
 london:{name:'London retest',color:'#bdf3a6'},
 sr:{name:'S/R',color:'#87c0ff'},
 vwap:{name:'VWAP',color:'#e7aeff'},
 zones:{name:'Order zones',color:'#ffc581'},
 session:{name:'Session effect',color:'#6ee7ff'}
};
let fxKeyBot='london',fxRoot=null;
const fxHidden=new Set();
const fxLedger=k=>k==='london'?fxRoot:(fxRoot?.peers?.[k]||{trades:[],status:'Waiting for first run',entries:0,limit:30,position:null,start:fxRoot?.start||0});
const fxStamp=t=>new Date(t*1000).toLocaleString('en-GB',{timeZone:'Australia/Perth',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hour12:false});
function fxPick(k){
 fxAuto=Object.hasOwn(fxBots,k);fxDemo=k==='demo';
 if(fxAuto){fxKeyBot=k;fxRemote=fxLedger(k);fxSetup=fxNames.indexOf(fxBots[k].name)}
 fxDay='';fxText='';fxFilter='All';fxMonth=fxToday().slice(0,7)
}
function fxCompare(){
 const cards=Object.entries(fxBots).map(([k,b])=>{
  const s=fxLedger(k),{n,w,l,net,wr,dd,pf}=fxStats(s.trades);
  return `<article class="panel fxpad fxbcard" style="--series:${b.color}">
   <h2><i></i>${b.name}</h2><p>${esc(s.status)}</p>
   <div class="fxbamount">${fxCash(1000+net)}</div>
   ${fxLine('Net after fees',fxCash(net,true),fxTone(net))}
   ${fxLine('Closed trades',n)}
   ${fxLine('Win rate',wr)}
   ${fxLine('Wins / losses',w+' / '+l)}
   ${fxLine('Profit factor',pf)}
   ${fxLine('Max drawdown',n?fxCash(dd):'—')}
   <div class="fxbrule"></div>
   ${fxLine('Entries today',s.entries+' / '+s.limit)}
   ${fxLine('Position',s.position?(s.position.side===1?'Long':'Short'):'Flat')}
   <div class="fxbactions"><button class="text-link" data-bot="${k}" data-go="forex">Overview ↗</button><button class="text-link" data-bot="${k}" data-go="journal">Journal ↗</button></div>
  </article>`
 }).join('');
 const legend=Object.entries(fxBots).map(([k,b])=>`<button class="fxpill" style="--series:${b.color}" data-series="${k}" aria-pressed="${!fxHidden.has(k)}"><i></i>${b.name}</button>`).join('');
 const late=Date.now()/1000-fxRoot.checked>1200;
 return `<article class="panel fxpanel">
  ${fxHead('Realised equity','A$1,000 per strategy · Closed trades after simulated fees',fxLink('playbook','Rules'))}
  <div class="fxblegend">${legend}</div><div id="fxoverlay" class="fxchart"></div>
  <div class="botcaption ${fxOffline||late?'fxwarning':''}">${fxOffline?'Refresh failed · Saved data':late?'Last saved check':'Checked'} ${fxStamp(fxRoot.checked)} AWST · Last candle closed ${fxStamp(fxRoot.last+300)} AWST</div>
 </article><div class="fxbcards">${cards}</div>
 <article class="panel fxpad"><h2>Shared paper trading rules</h2>
 <p>Kraken EUR/USD · Five-minute candles. S/R, VWAP, Order zones and London retest trade Weekdays 08:00–11:00 London, one position each, with a 30-entry daily cap and at most 18 possible entries in the three-hour window. Session effect trades on a different, published-research schedule instead: short 07:00–13:00 UTC (European-only hours), long 13:00–21:00 UTC (US hours incl. the London/NY overlap), one position per session, closed at the session boundary rather than by signal.</p>
 <p>Each trade uses a 0.5% risk budget and a 98% position value cap. The target is twice the initial stop distance (Session effect's is set far away instead, since its exit is the session close, not a target). Fees are 0.004% per side. These simulations omit bid–ask spreads and slippage. Drawdown measures the largest drop from a previous closed balance peak.</p></article>`
}
function fxOverlay(){
 const el=$('fxoverlay'),keys=Object.keys(fxBots).filter(k=>!fxHidden.has(k));
 if(!keys.length||!keys.some(k=>fxLedger(k).trades.length)){
  el.classList.add('fxbempty');
  el.innerHTML=empty(keys.length?'Waiting for closed trades':'Select a strategy',keys.length?'Each line updates when its bot closes a position.':'Use the labels above to show the equity lines.','performance');return
 }
 el.classList.remove('fxbempty');
 const W=el.clientWidth,H=el.clientHeight,L=10,R=W-72;
 let lo=1000,hi=1000,from=Math.min(...keys.map(k=>fxLedger(k).start)),to=fxRoot.checked;
 const data=keys.map(k=>{
  const s=fxLedger(k),points=[[s.start,1000]];let cents=100000;
  for(const t of s.trades){
   const v=(cents+=Math.round(100*fxNet(t)))/100;
   lo=Math.min(lo,v);hi=Math.max(hi,v);points.push([t.closed,v])
  }
  return {k,points}
 });
 const pad=Math.max(.04,(hi-lo)*.12);lo-=pad;hi+=pad;
 const x=t=>L+(R-L)*(t-from)/Math.max(1,to-from),y=v=>14+(H-46)*(hi-v)/(hi-lo);
 const grid=Array.from({length:5},(_,i)=>{
  const v=lo+i*(hi-lo)/4;
  return `<path d="M${L} ${y(v)}H${R}" stroke="var(--line)" stroke-dasharray="3 4"/><text x="${W-2}" text-anchor="end" y="${y(v)+4}">${v.toFixed(2)}</text>`
 }).join('');
 const lines=data.map(({k,points})=>{
  let d='M'+x(points[0][0])+' '+y(1000);
  for(const [t,v] of points.slice(1))d+='H'+x(t)+'V'+y(v);
  return `<path d="${d}H${R}" fill="none" stroke="${fxBots[k].color}" stroke-width="2" stroke-linejoin="round"><title>${fxBots[k].name} · ${fxCash(points.at(-1)[1])}</title></path>`
 }).join('');
 el.innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Closed balances in AUD over Perth time">${grid}${lines}<text x="${L}" y="${H-10}">${fxStamp(from)}</text><text x="${W-2}" text-anchor="end" y="${H-10}">${fxStamp(to)} AWST</text></svg>`
}


function botPanel(){
 if(!fxRemote)return '<section class="panel fxpanel fxpad"><h2>EUR/USD paper bot</h2><p>'+ (fxOffline?'Ledger unavailable. Try refreshing.':'Loading the paper ledger…')+'</p></section>';
 const s=fxRemote,p=s.position,price=n=>n==null?'—':Number(n).toFixed(5);
 const format=t=>new Date(t*1000).toLocaleString('en-AU',{timeZone:'Australia/Perth',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hour12:false});
 const dt=new Date(),hour=Number(dt.toLocaleTimeString('en-GB',{timeZone:'UTC',hour:'2-digit',hourCycle:'h23'})),day=dt.getUTCDay();
 const active=day>0&&day<6&&hour>=6&&hour<17;
 const late=active&&Date.now()/1000-s.checked>1200;
 const when=fxOffline?'Refresh failed · last saved data':late?'Delayed · check workflow':!active?'Outside check hours':'Last check';
 const rows=[['EUR/USD close',price(s.price)],['London range',price(s.low)+' – '+price(s.high)],['Entries · '+s.day,s.entries+' / 30'],['Position',p?(p.side===1?'Long ':'Short ')+p.units+' EUR':'Flat']];
 const ctx=s.context||{},z=ctx.zone;
 if(s.key==='sr')rows[1]=['Support / resistance',price(ctx.support)+' / '+price(ctx.resistance)];
 if(s.key==='vwap')rows[1]=['Session VWAP',ctx.missing?'Volume missing':price(ctx.vwap)];
 if(s.key==='zones')rows[1]=[z?(z[0]===1?'Demand zone':'Supply zone'):'Active zone',z?price(z[1])+' – '+price(z[2]):'—'];
 if(!p&&s.key==='london')rows.push(['Breakouts',s.breakouts||0],['Failed breaks',s.failed||0],['Expired retests',s.expired||0],['Range candles',s.count+' / 96']);
 if(p)rows.push(['Entry',price(p.entry)],['Stop',price(p.stop)],['Target',price(p.target)],['Planned risk',fxCash(p.risk)]);
 return '<article class="panel fxpanel"><div class="panel-heading"><div><h2>'+esc(s.strategy)+' · '+esc(s.status)+'</h2><p class="'+(late||fxOffline?'fxwarning':'')+'">'+when+' · '+format(s.checked)+' AWST · Candle closed '+format(s.last+300)+'</p></div><div class="fxtools"><a class="text-link" href="#fxcompare">Compare all ↗</a><a class="text-link" target="_blank" rel="noopener" href="https://github.com/sajedsiraj/crypto-trading-bot/actions/workflows/eurusd.yml">Run history ↗</a></div></div><div class="botgrid">'+rows.map(([k,v])=>'<div><span>'+esc(k)+'</span><b>'+esc(v)+'</b></div>').join('')+'</div><div class="botcaption">Kraken · 5 min candles · Entries 08:00–11:00 London weekdays · 0.5% risk budget · 2R target · Simulated fees 0.004% per side. Checks can run late. Results use closed trades.</div></article>';
}
async function botRefresh(){
 if(fxLoading)return;
 fxLoading=true;
 try{
  const s=await fetchJson(RAW+'eurusd_paper.json?check='+Math.floor(Date.now()/60000));
  if(!Number.isFinite(s.checked)||!Number.isFinite(s.last)||!Array.isArray(s.trades)||s.trades.some(t=>t.market!=='EUR/USD'))throw Error();
  for(const k of Object.keys(fxBots)){
   const record=k==='london'?s:s.peers?.[k];
   if(record?.key!==k||!Array.isArray(record.trades)||record.trades.some(t=>t.market!=='EUR/USD'||!Number.isFinite(t.closed)))throw Error();
  }
  fxRoot=s;fxRemote=fxLedger(fxKeyBot);fxOffline=false;
 }catch{fxOffline=true}
 fxLoading=false;
 if(fxOn()&&fxAuto&&(fxMode!=='planner'||!$('fxplan'))&&!$('fxdialog').open&&document.activeElement?.id!=='fxsearch')fxDraw();
}


const fxExamples=fxSamples(),fxData=()=>fxAuto?(fxRemote?.trades||[]):fxDemo?fxExamples:[...fxBook.trades].sort((a,b)=>a.date.localeCompare(b.date)),fxBalance=()=>fxAuto||fxDemo?1000:fxBook.balance;
function fxSwitch(next){
 let was=fxOn(),is=Object.hasOwn(fxPages,next);document.body.classList.toggle('fxtab',is);document.querySelector('.brand').href=is?'#forex':'#overview';
 $('fxcurrency').textContent=is?'Forex · AUD · Paper trading':'Crypto · USD';
 if(!is){if(was&&!busy&&!sources.account.at)refresh();return false}
 fxMode=next;if(next==='fxcompare'&&!fxAuto)fxPick(fxKeyBot);if(fxAuto&&!fxRemote)botRefresh();document.querySelectorAll('[data-route]').forEach(a=>{let on=a.dataset.route===next;a.classList.toggle('active',on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 fxDraw();window.scrollTo(0,0);return true
}
function fxClock(){const str=new Date().toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'});$('fxclock').textContent=str+' London'}
function fxDraw(){
 const a=fxData(),p=fxPages[fxMode];fxClock();document.title='Trade Desk · '+p[1];setText('breadcrumb',p[0]);setText('page-title',p[1]);setText('page-kicker',fxDemo?'FOREX  /  EXAMPLE DATA':'FOREX  /  PAPER TRADING');$('page-kicker').classList.toggle('fxexample',fxDemo);
 setText('page-description',fxDemo?'Sample trades only · Switch to your journal to track your results.':p[2]);
 $('fxmode').hidden=fxMode==='fxcompare';$('fxmode').value=fxAuto?fxKeyBot:fxDemo?'demo':'own';setText('fxadd',fxAuto?'↻ Refresh':fxDemo?'＋ Log my trade':'＋ Log trade');
 $('fxpage').innerHTML=(fxErr?'<p class="fxwarning">Browser storage unavailable or invalid. Back up any unsaved trades.</p>':'')+(fxAuto&&fxMode==='forex'?botPanel():'')+(fxAuto&&!fxRemote&&fxMode!=='playbook'?(fxMode==='forex'?'':botPanel()):({fxcompare:fxCompare,forex:fxHome,journal:fxJournal,returns:fxCalendarPage,planner:fxPlanner,playbook:fxLab}[fxMode])(a));
 if($('fxoverlay'))fxOverlay();
 if($('fxchart'))fxChart(a);
 if($('fxplan'))fxCalc();
}
function fxStats(a){
 const n=a.length,w=a.filter(t=>fxNet(t)>0),l=a.filter(t=>fxNet(t)<0),win=fxSum(w),loss=-fxSum(l),net=fxSum(a),wr=n?(100*w.length/n).toFixed(1)+'%':'—',pf=loss?(win/loss).toFixed(2):'—',ok=a.filter(t=>t.rules==='Yes').length;
 let peak=0,run=0,dd=0;for(let t of a){run+=fxNet(t);peak=Math.max(peak,run);dd=Math.max(dd,peak-run)}
 return {n,w:w.length,l:l.length,win,loss,net,wr,pf,ok,dd}
}
const fxLine=(label,value,cl='')=>`<div class="fxline"><span class="fxmuted">${label}</span><strong class="${cl}">${value}</strong></div>`;
const fxHead=(name,sub='',right='')=>`<div class="panel-heading"><div><h2>${name}</h2>${sub?' <p>'+sub+'</p>':''}</div>${right}</div>`;
const fxLink=(url,label)=>`<a class="text-link" href="#${url}">${label} ${icon('arrow')}</a>`;
function fxHome(a){
 const {n,w,l,win,loss,net,wr,pf,ok}=fxStats(a),b=fxBalance();
 return `<div class="kpi-grid">${[['Paper balance',fxCash(b+net),'Start '+fxCash(b),'overview'],['Net P&L',fxCash(net,true),pct(net/b*100)+' all time','performance'],['Win rate',wr,w+(w===1?' win · ':' wins · ')+l+(l===1?' loss':' losses'),'trades'],['Profit factor',pf,n?'Net wins ÷ net losses':'Awaiting results','strategy']].map(([title,value,note,ic],i)=>`<article class="kpi-card ${i?'':'primary-kpi'}"><div class="kpi-top">${title}${icon(ic)}</div><div class="kpi-number ${i===1?fxTone(net):''}">${value}</div><div class="kpi-bottom">${note}</div></article>`).join('')}</div>
 <div class="fxrow"><article class="panel">${fxHead('Account equity','After recorded fees · AUD','<div class="fxtools">'+[7,30,0].map(r=>`<button class="fxpill ${r===fxRange?'on':''}" data-range="${r}">${r?r+'D':'All'}</button>`).join('')+'</div>')}<div class="fxchart" id="fxchart"></div><div class="fxstats" id="fxstats"></div></article>
 <article class="panel">${fxHead('Trade outcomes','All closed trades')}<div class="fxdonut" style="background:conic-gradient(var(--green) ${n?w/n*100:0}%,var(--red) 0 ${n?(w+l)/n*100:0}%,var(--line) 0)"><div><b>${n}</b><span class="fxsub">Trades</span></div></div><div class="fxlegend">${[['Wins',w,'green'],['Losses',l,'red'],['Break-even',n-w-l,'muted']].map(([t,v,c])=>fxLine('<i style="background:var(--'+c+')"></i>'+t,v)).join('')}</div></article></div>
 <div class="fxrow"><section class="panel">${fxHead('Recent trades','Latest five entries',fxLink('journal','Journal'))}${fxRows(a.slice(-5))}</section><section class="panel">${fxHead('Daily P&L',fxMonthTitle(),fxLink('returns','Calendar'))}${fxCalendar(a,true)}</section></div>
 <div class="fxrow equal"><article class="panel fxpad"><h2>Rule adherence</h2><div class="fxbig">${n?Math.round(100*ok/n)+'%':'—'}</div><div class="fxbar"><div style="width:${n?100*ok/n:0}%"></div></div><p>${ok} of ${n} entries marked as following the plan.</p></article><article class="panel fxpad"><div class="fxline"><h2>Strategy lab</h2>${fxLink('playbook','Explore')}</div>${fxNames.map(k=>{let list=a.filter(t=>t.tags.includes(k));return fxLine(k,list.length+' trades')}).join('')}</article></div>`
}
function fxChart(a){
 let el=$('fxchart'),start=fxRange?fxDate(fxToday(),1-fxRange):a[0]?.date||fxToday(),list=a.filter(t=>t.date>=start),b=fxBalance()+fxSum(a.filter(t=>t.date<start)),{n,dd,net}=fxStats(list);
 $('fxstats').innerHTML=`<span>Period P&L<b>${fxCash(net,true)}</b></span><span>Avg. per trade<b>${n?fxCash(net/n,true):'—'}</b></span><span>Max. drawdown<b>${fxCash(dd)}</b></span>`;
 if(!n){el.innerHTML=empty('No entries in this period',fxAuto?'The equity chart updates after the bot closes trades.':'Log a closed trade or change the date range.','performance');return}
 let dates=[...new Set(list.map(t=>t.date))],vals=[b],run=b;
 for(const d of dates){run+=fxSum(list.filter(t=>t.date===d));vals.push(run)}dates.unshift('Opening');
 const W=Math.max(el.clientWidth,240),H=el.clientHeight,L=7,R=W-64,m=Math.min(...vals),M=Math.max(...vals),pad=(M-m)*.1||1,lo=m-pad,hi=M+pad,x=i=>L+(R-L)*i/(vals.length-1),y=v=>14+(H-47)*(hi-v)/(hi-lo),line=vals.map((v,i)=>x(i)+','+y(v)).join(' '),c=net<0?'var(--red)':'var(--green)';
 el.innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Balance by active trading day"><defs><linearGradient id="fxgrad" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".24"/><stop offset="1" stop-color="${c}" stop-opacity=".01"/></linearGradient></defs>${Array.from({length:5},(_,i)=>{let v=lo+i*(hi-lo)/4;return `<path d="M${L} ${y(v)}H${R}" stroke="var(--line)" stroke-dasharray="3 4"/><text x="${W-1}" text-anchor="end" y="${y(v)+4}">${v.toFixed(2)}</text>`}).join('')}<polygon points="${L},${H-33} ${line} ${R},${H-33}" fill="url(#fxgrad)"/><polyline points="${line}" fill="none" stroke="${c}" stroke-width="2.3"/><circle cx="${R}" cy="${y(run)}" r="4" fill="${c}"/>${dates.map((d,i)=>i&&((dates.length-1-i)%Math.ceil((dates.length-1)/(W>460?6:3))===0)?`<text x="${x(i)}" y="${H-10}" text-anchor="middle">${dateOnly(d)}</text>`:'').join('')}<circle id="fxpoint" r="4" fill="${c}" visibility="hidden"/></svg><span class="tip" hidden></span>`;
 const tip=el.querySelector('.tip');el.onpointermove=e=>{let i=Math.max(0,Math.min(vals.length-1,Math.round((e.clientX-el.getBoundingClientRect().left-L)/(R-L)*(vals.length-1))));tip.hidden=false;tip.textContent=(i?dateOnly(dates[i]):dates[i])+' · '+fxCash(vals[i]);tip.style.left=Math.min(W-76,Math.max(76,x(i)))+'px';for(let [k,v] of Object.entries({cx:x(i),cy:y(vals[i]),visibility:'visible'}))$('fxpoint').setAttribute(k,v)};el.onpointerleave=()=>{tip.hidden=true;$('fxpoint').setAttribute('visibility','hidden')}
}


function fxRows(a){return a.length?[...a].reverse().map(t=>`<button class="fxitem" data-open="${esc(t.id)}"><span><b>${esc(t.market)}</b><small>${dateOnly(t.date)} · ${t.date.slice(0,4)}</small></span><span title="${esc(t.tags.join(' + '))}">${esc(t.tags.join(' + ')||t.setup||'Other')}<small>${esc(t.direction)}</small></span><span>${t.planned>0?(fxNet(t)/t.planned).toFixed(2)+'R':'—'}<small>${t.rules==='Yes'?'On plan':t.rules==='No'?'Off plan':'Unrated'}</small></span><span class="right ${fxTone(fxNet(t))}">${fxCash(fxNet(t),true)}</span>${icon('chevron')}</button>`).join(''):empty('No trades here','Entries matching your filters will appear here.')}
function fxFiltered(a){return a.filter(t=>(fxFilter==='All'||t.tags.includes(fxFilter))&&[t.date,t.market,t.setup,t.notes,t.direction,...t.tags].join(' ').toLowerCase().includes(fxText.toLowerCase()))}
function fxJournal(a){return `<section class="panel fxpanel">${fxHead('Closed trades','Select a row to review the trade.',`<input class="fxsearch" id="fxsearch" value="${esc(fxText)}" placeholder="Search journal" aria-label="Search journal">`)}<div class="fxtools" style="padding:0 20px 18px">${(fxAuto?['All']:['All',...fxNames]).map(v=>`<button class="fxpill ${v===fxFilter?'on':''}" data-filter="${v}">${v}</button>`).join('')}</div><div id="fxrows">${fxRows(fxFiltered(a))}</div></section>${fxAuto?'<section class="panel fxpad"><h2>Paper ledger</h2><p>Completed bot trades appear automatically. Switch to My journal for manual entries.</p><button class="button button-secondary" data-act="ledger">Download ledger</button></section>':`<section class="panel fxpad"><h2>My journal</h2><p>Saved in this browser. Backups include your own trades and starting balance. Restore also accepts the earlier Roux journal JSON file.</p><div class="fxtools" style="margin-top:15px"><button class="button button-secondary" data-act="export">Export backup</button><button class="button button-secondary" data-act="import">Restore backup</button><button class="button button-secondary" data-act="balance">Starting balance</button></div></section>`}
`}
const fxMonthTitle=()=>new Date(fxMonth+'-01T12:00Z').toLocaleDateString('en-AU',{month:'long',year:'numeric',timeZone:'UTC'});
function fxCalendar(a,mini=false){
 let date=fxMonth+'-01',o=(new Date(date+'T12:00Z').getUTCDay()+6)%7,html='<div class="fxcal '+(mini?'mini':'')+'">'+'MTWTFSS'.split('').map(t=>'<span>'+t+'</span>').join('')+'<span></span>'.repeat(o);
 while(date.startsWith(fxMonth)){let list=a.filter(t=>t.date===date),net=fxSum(list);html+=`<button ${!list.length?'disabled':''} data-fxday="${date}" class="${fxTone(net)} ${date===fxDay?'chosen':''} ${date===fxToday()?'today':''}" title="${date} · ${list.length} trades">${+date.slice(-2)}<b>${list.length?(net>0?'+':'')+net.toFixed(2):''}</b></button>`;date=fxDate(date,1)}return html+'</div>'
}
function fxCalendarPage(a){
 let month=a.filter(t=>t.date.startsWith(fxMonth)),list=month.filter(t=>!fxDay||t.date===fxDay);
 return `<article class="panel fxpanel">${fxHead(fxMonthTitle(),month.length+' trades · '+fxCash(fxSum(month),true)+' AUD','<div class="fxtools"><button class="fxpill" data-month="-1" aria-label="Previous month">‹</button><button class="fxpill" data-month="0">Today</button><button class="fxpill" data-month="1" aria-label="Next month">›</button></div>')}${fxCalendar(a)}</article><article class="panel">${fxHead(fxDay?dateOnly(fxDay):'Month activity',fxCash(fxSum(list),true),fxDay?'<button class="fxpill" data-act="all">Full month</button>':'')}${fxRows(list)}</article>`
}
const fxField=(title,k,v='',type='text',attrs='')=>`<label>${title}<input name="${k}" type="${type}" ${type==='number'?'step="any"':''} value="${esc(v)}" ${attrs}></label>`;
function fxPlanner(a){
 return `<div class="fxrow equal"><article class="panel fxpad"><h2>EUR/USD · Position size</h2><p>Illustrative prices and exchange rate. Enter your own values.</p><form class="fxfields" id="fxplan">${[['Paper balance (AUD)','balance',Math.max(0,fxBalance()+fxSum(a))],['Risk budget (%)','risk',0.5],['Entry (USD)','entry',1.08],['Stop (USD)','stop',1.079],['USD to AUD','fx',1.55],['Target (R)','target',2]].map(([l,k,v])=>fxField(l,k,Number(v.toFixed(5)),'number','min="0" required')).join('')}</form><p>Uses whole EUR units and caps the position at 98% of the balance, as in the Roux script. Fees, gaps and slippage can change the final loss.</p></article><article class="panel fxpad" id="fxresult"></article></div>`
}
let fxDraft=null;
function fxCalc(){
 let {balance:b,risk:r,entry:e,stop:s,fx:f,target:t}=Object.fromEntries([...new FormData($('fxplan'))].map(([k,v])=>[k,+v])),d=Math.abs(e-s),limit=b*.98/(e*f),budget=b*r/100,units=Math.floor(Math.min(budget/(d*f),limit)),loss=units*d*f,target=e+(e-s)*t;
 fxDraft=null;if(![b,r,e,s,f,t,d,units,target].every(v=>Number.isFinite(v)&&v>0)||r>2||t>6){$('fxresult').innerHTML='<p>Enter positive values, a different stop, risk up to 2% and a target up to 6R. The position must fit at least one unit.</p>';return}
 fxDraft={direction:e>s?'Long':'Short',planned:loss.toFixed(2),notes:units+' EUR · Entry '+e.toFixed(5)+' · Stop '+s.toFixed(5)+' · Target '+target.toFixed(5)};
 $('fxresult').innerHTML=`<span class="eyebrow">${fxDraft.direction.toUpperCase()} · SIMULATION</span><div class="fxbig">${units.toLocaleString()} EUR</div>${fxLine('Risk budget',fxCash(budget))}${fxLine('Planned loss',fxCash(loss),'negative')}${fxLine('Stop distance',(d*10000).toFixed(1)+' pips')}${fxLine('Target price',target.toFixed(5))}${fxLine('Target gain',fxCash(loss*t),'positive')}${fxLine('Position value',fxCash(units*e*f))}<p style="margin:14px 0">${limit<budget/(d*f)?'The exposure cap reduced this position.':'The risk budget sets this position size.'}</p><button class="button fxcta" data-act="draft">Log in my journal ↗</button>`
}
const fxGuides=[
 ['Support & resistance','The bot confirms a swing low or high with two candles on each side. It tests the most recent confirmed level on the first revisit.','A bullish five-minute candle touches or crosses support from above and closes above it. For resistance, reverse the test.','A close below support before confirmation cancels the long idea. Record the level before the revisit.','Support'],
 ['VWAP pullback','The bot weights each candle’s average high, low and close by Kraken EUR/USD volume, starting at London midnight.','After a close above VWAP, a bullish candle touches a rising VWAP and closes above it. Reverse the conditions for shorts.','The bot skips entries if volume is missing. Other data feeds may give different readings.','VWAP'],
 ['Order zones','After a close above the previous 12 candles’ highs, the bot marks the last bearish candle in that range as a demand zone. This chart pattern cannot confirm resting orders.','Mark it only after the break. Watch the first return into the zone and a close above its top. Reverse for a supply zone.','Discard this example if price closes below the zone first. Record both boundaries and the breakout time.','Demand zone'],
 ['London breakout & retest','Mark the high and low from midnight to 08:00 in London. The entry window ends at 11:00.','After a close above the high, wait up to six candles for a bullish retest that closes above the high. Reverse for shorts.','A close back inside cancels the idea. The script uses a one-pip buffer, a 2R target and a ceiling of 30 qualifying entries per day.','Range high']
];
function fxIllustration(i){
 let vals=[[9,7,5,3,4,6,8,7,6,4,3,5,6,8,7,9],[3,4,3,5,6,5,7,8,7,6,5.3,6.8,8,7,9,10],[5,7,6,4,3,6,9,10,9,7,5,4,6,7,9,10],[3,4,6,4,5,3,5,6,5,8,9,7,6.4,8,9,10]][i],j=[11,11,12,13][i],Y=v=>202-16*v,X=k=>20+k*29;
 let bars=vals.map((v,k)=>{let o=vals[k-1]??v+.5,top=Math.max(o,v)+.45,low=Math.min(o,v)-.45,c=v>o?'var(--green2)':'var(--red)';return `<path d="M${X(k)} ${Y(top)}V${Y(low)}" stroke="${c}"/><rect x="${X(k)-6}" y="${Y(Math.max(o,v))}" width="12" height="${Math.abs(o-v)*16}" fill="${c}"/>`}).join('');
 let sum=0,vol=0,vwap=vals.map((v,k)=>{let w=k%3+1;sum+=w*(v+(vals[k-1]??v+.5)+v)/3;vol+=w;return X(k)+','+Y(sum/vol)}).join(' ');
 return `<svg style="width:100%;height:auto;stroke:none;display:block;margin:14px 0;background:#0b1016;border-radius:10px" viewBox="0 0 480 240" role="img" aria-label="Illustrative five minute candles, ${fxGuides[i][0]}"><path d="M0 50H480 M0 100H480 M0 150H480 M0 200H480" stroke="#212b30" stroke-dasharray="4 5"/>${i===1?`<polyline points="${vwap}" fill="none" stroke="#a8bcff" stroke-width="2.5"/>`:`<rect x="${i===2?130:5}" width="${i===2?342:468}" y="${Y([3,0,4.45,6.45][i])}" height="${i===2?30.4:8}" fill="#90b0fc35" stroke="#9fbded"/>`}${bars}<path d="M${X(j)} ${Y(vals[j])-11}v-20" stroke="var(--green)"/><text x="${X(j)}" text-anchor="middle" y="${Y(vals[j])-36}" fill="var(--green)" font-size="13">Retest</text><text x="15" y="225" font-size="13" fill="#a8bcff">${fxGuides[i][4]} · 5 min</text><text x="465" y="225" text-anchor="end" font-size="12" fill="#99a8b0">Illustration</text></svg>`
}
function fxLab(a){
 let g=fxGuides[fxSetup],groups=new Map();for(let t of a){let tag=fxNames.filter(k=>t.tags.includes(k)).join(' + ')||'Other';if(!groups.has(tag))groups.set(tag,[]);groups.get(tag).push(t)}
 return `<div class="fxtools" style="margin-bottom:18px">${fxNames.map((n,i)=>`<button class="fxpill ${fxSetup===i?'on':''}" data-setup="${i}">${n}</button>`).join('')}</div><div class="fxrow equal"><article class="panel fxpad"><h2>${g[0]}</h2><p>${g[1]}</p>${fxIllustration(fxSetup)}<a href="https://www.tradingview.com/chart/?symbol=OANDA%3AEURUSD&interval=5" target="_blank" rel="noopener" class="text-link">Open EUR/USD in TradingView ↗</a></article><article class="panel fxpad"><span class="eyebrow">PRACTICE RULES</span><h3>What to look for</h3><p>${g[2]}</p><h3>What to check</h3><p>${g[3]}</p><h3>Review the trade</h3><p>Log the risk, result after fees and whether you followed your plan. These examples are untested hypotheses.</p><div class="fxtools" style="margin-top:18px"><button class="button fxcta" data-act="tagged">Log in my journal</button>${fxSetup===3?'<button class="button button-secondary" data-act="pine">Download Pine script</button>':''}</div></article></div>
 <article class="panel fxpad fxpanel"><div class="fxline"><h2>Setup comparison</h2>${fxLink('fxcompare','Compare all bots')}</div><p>Grouped by exact combinations. Each trade counts once. Average R uses entries with a recorded risk amount. ${fxDemo?'Illustrative data only.':''}</p>${[...groups].map(([name,list])=>{let s=fxStats(list),risks=list.filter(t=>+t.planned>0),avg=risks.length?risks.reduce((sum,t)=>sum+fxNet(t)/t.planned,0)/risks.length:null;return fxLine(name+' · '+s.n+(s.n===1?' trade':' trades'),s.wr+' wins · '+(avg===null?'':avg.toFixed(2)+'R avg · ')+fxCash(s.net,true),fxTone(s.net))}).join('')||'<p>Tag a trade to start comparing setups.</p>'}</article>`
}


function fxOwn(){fxAuto=false;fxDemo=false;fxSave();fxText='';fxFilter='All';fxDay='';fxMonth=fxToday().slice(0,7);fxDraw()}
function fxModal(t={},id=null){
 const dlg=$('fxdialog'),sample=(fxAuto||fxDemo)&&id,formTitle=sample?(fxAuto?'Bot trade':'Sample trade'):id?'Edit trade':'Log a closed trade';
 dlg.innerHTML=`<div class="fxline"><h2>${formTitle}</h2><button class="fxpill" id="fxclose" aria-label="Close">✕</button></div><form id="fxform"><fieldset class="fxfields" style="border:0;padding:0" ${sample?'disabled':''}>
 ${fxField('Perth date','date',t.date||fxToday(),'date','required max="'+fxToday()+'"')}${fxField('Market','market',t.market||'EUR/USD','text','required maxlength="30"')}
 <label>Direction<select name="direction"><option>Long</option><option ${t.direction==='Short'?'selected':''}>Short</option></select></label>
 <label>Followed rules<select name="rules">${['Unsure','Yes','No'].map(r=>`<option ${r===t.rules?'selected':''}>${r}</option>`).join('')}</select></label>
 <div class="fxwide"><p>Setups · Choose any that apply</p><div class="fxtools" style="margin-top:8px">${fxNames.map(n=>`<label class="fxpill"><input style="display:inline;width:auto;margin:0 5px 0 0;accent-color:#9cd490" type="checkbox" name="tags" value="${n}" ${t.tags?.includes(n)?'checked':''}>${n}</label>`).join('')}</div></div>
 ${fxField('Gross P&L (AUD)','gross',t.gross??'','number','required placeholder="10 or -5"')}${fxField('Fees (AUD)','fees',t.fees??0,'number','required min="0"')}${fxField('Planned risk (AUD)','planned',t.planned??'','number','min="0"')}${fxField('Setup name (optional)','setup',t.setup||'')}
 <label class="fxwide">Trade notes<textarea name="notes" rows="3" placeholder="What did price do at the level? What would you change?">${esc(t.notes||'')}</textarea></label></fieldset>
 ${sample?'<p>Read only. Your personal journal is separate.</p>':`<div class="fxline"><button class="button fxcta">Save to my journal</button>${id?'<button class="button fxdanger" type="button" id="fxremove">Delete trade</button>':''}</div>`}</form>`;
 $('fxclose').onclick=()=>dlg.close();
 if($('fxremove'))$('fxremove').onclick=()=>{if(confirm('Delete this journal entry?')){fxBook.trades=fxBook.trades.filter(v=>v.id!==id);fxSave();dlg.close();fxDraw()}};
 $('fxform').onsubmit=e=>{e.preventDefault();if(sample)return;const f=new FormData(e.target),trade={...Object.fromEntries(f),tags:f.getAll('tags'),id:id||Date.now().toString(36)+Math.random().toString(36).slice(2),gross:+f.get('gross'),fees:+f.get('fees')};
 if(id)fxBook.trades=fxBook.trades.map(v=>v.id===id?trade:v);else fxBook.trades.push(trade);
 dlg.close();fxOwn();fxMonth=trade.date.slice(0,7);fxDraw();if(!fxErr)toast('Trade saved to your journal.')};dlg.showModal()
}
function fxDownload(filename,data){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/plain'}));a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)}
window.addEventListener('DOMContentLoaded',()=>{
 $('fxmode').onchange=e=>{fxPick(e.target.value);fxDraw();if(fxAuto)botRefresh()};
 $('fxadd').onclick=async()=>{if(!fxAuto)return fxModal();await botRefresh();if(fxMode==='planner'&&!$('fxplan'))fxDraw();toast(fxOffline?'Unable to refresh the paper ledger.':'Paper ledger refreshed.')};
 setInterval(()=>{if(fxOn()&&fxAuto&&!document.hidden)botRefresh()},120000);
 document.addEventListener('visibilitychange',()=>{if(fxOn()&&fxAuto&&!document.hidden)botRefresh()});
 $('fxpage').oninput=e=>{if(e.target.id==='fxsearch'){fxText=e.target.value;$('fxrows').innerHTML=fxRows(fxFiltered(fxData()))}else if(fxMode==='planner')fxCalc()};
 $('fxpage').onsubmit=e=>e.preventDefault();
 $('fxpage').onclick=e=>{const el=e.target.closest('button');if(!el)return;const d=el.dataset;
 if('bot'in d){fxPick(d.bot);location.hash=d.go;return}
 if('series'in d){
  if(fxHidden.has(d.series))fxHidden.delete(d.series);else fxHidden.add(d.series);
  el.setAttribute('aria-pressed',String(!fxHidden.has(d.series)));fxOverlay();return
 }
 if('open'in d)return fxModal(fxData().find(t=>t.id===d.open),d.open);
 if('range'in d)fxRange=+d.range;
 if('filter'in d)fxFilter=d.filter;
 if('setup'in d)fxSetup=+d.setup;
 if('fxday'in d){fxDay=fxDay===d.fxday?'':d.fxday;if(fxMode!=='returns'){location.hash='returns';return}}
 if('month'in d){let m=new Date(fxMonth+'-01T12:00Z');m.setUTCMonth(m.getUTCMonth()+Number(d.month));fxMonth=+d.month?m.toISOString().slice(0,7):fxToday().slice(0,7);fxDay=''}
 if(d.act==='all')fxDay='';
 if(d.act==='draft'&&fxDraft)return fxModal({...fxDraft,tags:[]});
 if(d.act==='tagged')return fxModal({tags:[fxNames[fxSetup]]});
 if(d.act==='pine')return fxDownload('Roux_EURUSD.txt',pineSource);
 if(d.act==='ledger')return fxDownload('EURUSD_'+fxKeyBot+'.json',JSON.stringify({...fxRemote,peers:undefined},null,2));
 if(d.act==='export')return fxDownload('Roux_backup_'+fxToday()+'.json',JSON.stringify({version:2,...fxBook},null,2));
 if(d.act==='import')return $('fxfile').click();
 if(d.act==='balance'){let b=prompt('Starting balance for your own journal (AUD)',fxBook.balance);if(b===null)return;if(!Number.isFinite(+b)||+b<=0)return toast('Enter a positive amount.');fxBook.balance=+b;fxOwn()}
 fxDraw()
 };
 $('fxfile').onchange=async e=>{let f=e.target.files[0];if(!f)return;try{let book=fxValid(JSON.parse(await f.text()));if(confirm('Replace your journal with '+book.trades.length+' trades from this backup?')){fxBook=book;fxOwn();if(!fxErr)toast('Backup restored.')}}catch{toast('Invalid backup. Your journal has not changed.')}e.target.value=''};
 setInterval(fxClock,30000);let timer;addEventListener('resize',()=>{clearTimeout(timer);timer=setTimeout(()=>{if(fxOn()&&$('fxoverlay'))fxOverlay();if(fxOn()&&$('fxchart'))fxChart(fxData())},120)})
});



const REPO = 'sajedsiraj/crypto-trading-bot';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const API = `https://api.github.com/repos/${REPO}`;
const REFRESH = 300000;
const CACHE_KEY = 'trade-desk-data-v3';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const usd = n => finite(n) === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(n);
const shortUsd = n => finite(n) === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(n);
const pct = n => finite(n) === null ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
const qtyFormat = n => finite(n) === null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 6 });
const percent = n => finite(n) === null ? '—' : `${(n * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const tone = n => finite(n) === null || n === 0 ? 'neutral' : n > 0 ? 'positive' : 'negative';
const dateTime = value => { const at = timestamp(value); return at === null ? 'Not recorded' : new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
const dateOnly = value => new Date(value + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const relative = value => { const at = timestamp(value); if (at === null) return 'Not recorded'; const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000)); return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`; };
const setText = (id, text) => { $(id).textContent = text; };
const change = (id, n, formatter = usd) => { const el = $(id); el.textContent = formatter(n); el.classList.remove('positive', 'negative', 'neutral'); el.classList.add(tone(n)); };
const empty = (title, text, name = 'trades') => `<div class="empty-state"><span class="empty-icon">${icon(name)}</span><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}</div>`;
const PLACEHOLDER = '—';
const crystalToggle = $('crystal-toggle');
const root = document.documentElement;
crystalToggle.setAttribute('aria-pressed', String(root.dataset.theme === 'crystal'));
crystalToggle.addEventListener('click', () => {
  const enabled = root.dataset.theme !== 'crystal';
  root.dataset.theme = enabled ? 'crystal' : 'classic';
  crystalToggle.setAttribute('aria-pressed', String(enabled));
  try { localStorage.setItem('trade-desk-theme', root.dataset.theme); } catch { /* Keep this tab usable without storage. */ }
});

const pages = {
  overview: ['PAPER TRADING', 'Portfolio overview', 'Prices refresh every 5 minutes. Bot checks are scheduled every 15 minutes.'],
  performance: ['PAPER TRADING', 'Account performance', 'Daily returns use UTC. Chart times are local.'],
  trades: ['PAPER TRADING', 'Trade history', 'Order times are local. CSV exports use UTC.'],
  compare: ['PAPER TRADING', 'Compare bots', 'Five strategies, the same markets and risk settings — IFVG and CRT are retired and kept for reference.'],
  strategy: ['PAPER TRADING', 'Strategy & risk', 'These settings come from the bot’s configuration file.'],
  activity: ['PAPER TRADING', 'Bot activity', 'The bot is scheduled to run every 15 minutes on GitHub Actions.'],
};
let route = 'overview', marketPeriod = '1D', equityPeriod = 'ALL', page = 0, busy = false, toastTimer;
let calendarOffset = 0, selectedDay = null, marketSymbol = null;
let data = {
  account: null, config: null, snapshot: null, llm: null, runs: [], quote: null, candles: [], marketAt: null, quotes: {},
  ifvgAccount: null, ifvgSnapshot: null, crtAccount: null, crtSnapshot: null,
  momentumAccount: null, momentumSnapshot: null, fundingCarryAccount: null, fundingCarrySnapshot: null,
};
let sources = Object.fromEntries(['account', 'config', 'snapshot', 'llm', 'runs', 'market', 'ifvgAccount', 'ifvgSnapshot', 'crtAccount', 'crtSnapshot', 'momentumAccount', 'momentumSnapshot', 'fundingCarryAccount', 'fundingCarrySnapshot'].map(key => [key, { status: 'loading', at: null }]));
let metrics = null, stats = tradeMetrics(), history = [];

function switchPage() {
  if (location.hash === '#main') { $('main').focus(); return; }
  const next = location.hash.slice(1) || 'forex';
  if (fxSwitch(next)) { route = next; return; }
  route = Object.hasOwn(pages, next) ? next : 'overview';
  for (const [name] of Object.entries(pages)) $(`view-${name}`).hidden = name !== route;
  document.querySelectorAll('[data-route]').forEach(a => {
    const active = a.dataset.route === route;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const title = route[0].toUpperCase() + route.slice(1);
  setText('breadcrumb', title); document.title = `Trade Desk · ${title}`;
  setText('page-kicker', pages[route][0]); setText('page-title', pages[route][1]); setText('page-description', pages[route][2]);
  renderView();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function renderView() {
  if (route === 'overview') { renderOverview(); renderMarket(); renderMarkets(); renderDecision(); renderRecent(); }
  if (route === 'performance') renderPerformance();
  if (route === 'trades') renderTrades();
  if (route === 'compare') renderCompare();
  if (route === 'strategy') renderStrategy();
  if (route === 'activity') renderActivity();
}

function health() { if (sources.runs.status === 'loading') return {kind: 'muted', label: 'Connecting', detail: 'Checking bot status…'}; return runnerHealth(data.runs, Date.now(), sources.runs.status === 'ok'); }
function symbolList() { return data.config?.symbols?.length ? data.config.symbols : [data.config?.symbol || 'BTC/USD']; }
function baseOf(symbol) { return (symbol || '').split('/')[0] || '?'; }
function coinName(symbol) { const base = baseOf(symbol); return base === 'BTC' ? 'Bitcoin' : base === 'ETH' ? 'Ethereum' : base === 'NEAR' ? 'NEAR Protocol' : base === 'TAO' ? 'Bittensor' : base; }
function updateCommon() {
  metrics = accountMetrics(data.account, data.config, data.quotes[data.config?.symbol], data.snapshot, Date.now(), data.quotes);
  stats = tradeMetrics(data.account?.trades, data.config?.taker_fee_pct);
  history = equityHistory(data.account, data.snapshot, metrics);
  const h = health();
  for (const id of ['side-dot', 'nav-health-dot', 'account-dot']) $(id).className = `status-dot ${h.kind}`;
  setText('side-status', h.label); setText('side-last-check', data.runs[0] ? `Last check ${relative(data.runs[0].created_at).toLowerCase()}` : sources.runs.status === 'error' ? 'Run history unavailable' : 'No runs yet');
  setText('nav-trade-count', String(stats.trades.length));
  setText('header-date', new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }));
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone?.split('/').pop()?.replaceAll('_', ' ') || 'Local time';
  setText('footer-clock', `${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} ${tz}`);
  const problems = [];
  if (!busy && !data.account && sources.account.status !== 'loading') problems.push('Couldn’t load the portfolio. Try refreshing.');
  else if (!busy && !['ok','loading'].includes(sources.account.status)) problems.push('Couldn’t refresh balances. Showing the last saved portfolio.');
  if (!busy && !data.config && sources.config.status !== 'loading') problems.push('Some figures are missing because the strategy settings didn’t load.');
  else if (!busy && !['ok','loading'].includes(sources.config.status)) problems.push('Showing saved strategy settings.');
  if (sources.market.status === 'error') problems.push(data.quote ? 'Price feed offline. Showing the last quote.' : 'Price feed offline.');
  $('notice').hidden = !problems.length;
  $('notice').textContent = problems.join(' ');
  setText('sync-label', busy ? 'Refreshing…' : sources.account.at ? `Synced ${relative(sources.account.at).toLowerCase()}` : 'Unable to sync');
  renderView();
}

function renderOverview() {
  const m = metrics, state = data.account, cfg = data.config;
  setText('equity', usd(m?.equity));
  change('total-return', m?.totalPct ?? null, pct);
  setText('equity-note', m?.qty && !m.priceCurrent ? m.price ? `Valued at ${dateTime(m.priceAt)} · USD` : 'Current price unavailable · USD' : 'Cash + open position · USD');
  change('day-pnl', m?.dayPnl ?? null);
  change('day-return', m?.dayPct ?? null, pct);
  setText('day-note', m?.dayCurrent ? 'since midnight UTC' : 'No check today');
  setText('cash', usd(m?.cash));
  setText('cash-percent', m?.equity > 0 ? `${(m.cash / m.equity * 100).toFixed(1)}%` : PLACEHOLDER);
  const open = m?.positionsBreakdown || [];
  setText('position-value', usd(m?.positionValue));
  setText('position-qty', m ? open.length === 1 ? `${qtyFormat(open[0].qty)} ${baseOf(open[0].symbol)}` : open.length > 1 ? `Across ${open.length} coins` : 'No open position' : PLACEHOLDER);
  setText('position-note', open.length ? 'held' : '');
  setText('position-tag', m ? open.length > 1 ? `${open.length} open` : open.length === 1 ? 'Long' : 'Flat' : PLACEHOLDER);
  const h = health();
  const markets = symbolList();
  setText('account-status', m ? `${h.label} · ${markets.length > 1 ? `${markets.length} markets` : cfg?.symbol || 'Account loaded'}` : 'Waiting for balances');
  const last = data.runs[0];
  $('check-age').innerHTML = `Last check ${esc(last ? relative(last.created_at).toLowerCase() : 'not recorded')} <span>↗</span>`;
  const allocation = m?.allocation;
  $('allocation-ring').style.setProperty('--allocation', `${allocation ?? 0}%`);
  setText('allocation-value', allocation !== null && allocation !== undefined ? `${allocation.toFixed(1)}%` : PLACEHOLDER);
  $('allocation-legend').innerHTML = `<div><span><i class="legend-dot cash-dot"></i>Cash</span><strong>${esc(usd(m?.cash))}</strong></div>` +
    (open.length ? open.map(p => `<div><span><i class="legend-dot asset-dot"></i>${esc(coinName(p.symbol))}</span><strong>${esc(usd(p.value))}</strong></div>`).join('')
      : `<div><span><i class="legend-dot asset-dot"></i>Open positions</span><strong>${esc(usd(0))}</strong></div>`);
  setText('allocation-note', !m ? 'Balances unavailable' : !open.length ? 'All funds are in cash.' : open.length === 1 ? `Entry ${usd(open[0].entryPrice)} · Stop loss ${usd(m.stop)}` : `${open.length} positions open across ${markets.length} markets.`);
  const maxLoss = finite(cfg?.max_daily_loss_pct) !== null ? cfg.max_daily_loss_pct * 100 : null;
  setText('risk-used', m?.drawdown !== null && m?.drawdown !== undefined ? `${m.drawdown.toFixed(2)}%` : PLACEHOLDER);
  setText('risk-limit', maxLoss !== null ? `/ ${maxLoss}% limit` : '');
  const riskFraction = maxLoss > 0 && finite(m?.drawdown) !== null ? Math.min(100, m.drawdown / maxLoss * 100) : 0;
  $('risk-meter').style.width = `${riskFraction}%`;
  $('risk-meter').style.background = riskFraction >= 100 ? 'var(--red)' : riskFraction >= 75 ? 'var(--amber)' : 'var(--green)';
  setText('risk-caption', !cfg?.council_enabled && cfg ? 'Trade review is off. The daily limit won’t block buys.' : m && !m.dayCurrent ? 'Today’s opening balance is missing.' : 'At the limit, the bot can sell but can’t buy.');
}

function renderDecision() {
  const snap = data.snapshot;
  if (!snap) {
    setText('decision-outcome', sources.snapshot.status === 'loading' ? 'Loading…' : sources.snapshot.status === 'error' ? 'Decision unavailable' : 'No decision yet');
    setText('decision-reason', sources.snapshot.status === 'error' ? 'Try refreshing to load the last decision.' : '');
    setText('decision-time', '');
    setText('decision-sma', PLACEHOLDER); setText('decision-rsi', PLACEHOLDER); setText('decision-review', 'Not recorded');
    return;
  }
  const d = snap.decision || {};
  const labels = { hold: 'Hold', bought: 'Position opened', sold: 'Position closed', blocked: 'Buy blocked', already_positioned: 'Position already open', no_position: 'No open position', stop_loss: 'Stop loss triggered', no_new_candle: 'No new candle' };
  setText('decision-outcome', labels[d.action] || 'Check completed');
  $('decision-outcome').className = d.action === 'blocked' ? 'amber' : ['bought', 'sold'].includes(d.action) ? 'green' : '';
  setText('decision-reason', d.reason || 'No reason recorded.');
  setText('decision-time', `${dateTime(snap.updated_at)} · ${relative(snap.updated_at).toLowerCase()}`);
  const i = snap.indicators || {};
  setText('decision-sma', finite(i.sma_short) !== null && finite(i.sma_long) !== null ? `${usd(i.sma_short)} / ${usd(i.sma_long)}` : PLACEHOLDER);
  setText('decision-rsi', finite(i.rsi) !== null ? i.rsi.toFixed(1) : PLACEHOLDER);
  setText('rsi-period-label', data.config?.rsi_period ?? '');
  setText('decision-review', snap.council?.evaluated ? snap.council.approved ? 'Approved' : 'Blocked' : data.config?.council_enabled === false ? 'Disabled' : 'No review');
}

function renderSymbolTabs() {
  const symbols = symbolList();
  const el = $('market-symbol-tabs');
  if (symbols.length < 2) { el.innerHTML = ''; return; }
  el.innerHTML = symbols.map(s => `<button data-symbol="${esc(s)}" class="${s === marketSymbol ? 'selected' : ''}" aria-pressed="${s === marketSymbol}">${esc(baseOf(s))}</button>`).join('');
}
function renderMarket() {
  if (!marketSymbol) marketSymbol = data.config?.symbol || 'BTC/USD';
  renderSymbolTabs();
  const symbol = marketSymbol, base = baseOf(symbol), cfg = data.config;
  const quote = data.quotes[symbol];
  $('market-coin').textContent = base === 'BTC' ? '₿' : base[0];
  $('market-name').innerHTML = `${esc(coinName(symbol))} <span>${esc(symbol.replace('/', ' / '))}</span>`;
  const current = sources.market.status === 'ok' && quote && Date.now() - quote.at < 600000;
  $('market-dot').className = `status-dot ${current ? 'green' : 'muted'}`;
  setText('market-source', `${cfg?.exchange ? cfg.exchange[0].toUpperCase() + cfg.exchange.slice(1) : 'Kraken'} · ${current ? 'updated ' + relative(quote.at).toLowerCase() : quote ? 'last received quote' : sources.market.status === 'loading' ? 'connecting' : 'feed unavailable'}`);
  setText('market-price', usd(quote?.price));
  change('market-change', quote?.change24 ?? null, pct);
  setText('market-high', usd(quote?.high)); setText('market-low', usd(quote?.low));
  setText('market-volume', finite(quote?.volume) !== null ? `${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(quote.volume)} ${base}` : PLACEHOLDER);
  setText('market-timeframe', cfg?.timeframe ? `${cfg.timeframe} candles` : PLACEHOLDER);
  if (!data.candles.length || data.candleSymbol !== symbol) {
    $('market-chart').innerHTML = sources.market.status === 'loading' ? '<div class="chart-placeholder"><span class="chart-loader"></span>Loading prices…</div>' : '<div class="chart-placeholder"><strong>Market feed unavailable</strong><p>Refresh to try again.</p></div>';
    return;
  }
  const count = { '1D': 25, '1W': 169, '1M': 721 }[marketPeriod];
  drawChart('market-chart', data.candles.slice(-count).map(c => ({ at: c.at, value: c.close, volume: c.volume })), { market: true });
}
function renderMarkets() {
  const symbols = symbolList(), snap = data.snapshot;
  const labels = { hold: 'Hold', bought: 'Bought', sold: 'Sold', blocked: 'Blocked', already_positioned: 'Holding', no_position: 'No position', stop_loss: 'Stop loss', no_new_candle: 'Hold' };
  $('markets-list').innerHTML = symbols.map(symbol => {
    const quote = data.quotes[symbol];
    const current = quote && Date.now() - quote.at < 600000;
    const market = snap?.markets?.[symbol];
    const price = current ? quote.price : market?.price;
    const decision = snap?.decisions?.[symbol]?.decision || (symbol === symbolList()[0] ? snap?.decision : null);
    const rsi = finite(market?.indicators?.rsi);
    const action = decision?.action;
    const tone = ['bought', 'sold'].includes(action) ? 'green' : action === 'blocked' ? 'amber' : 'muted';
    return `<div class="market-row"><span class="market-row-coin">${esc(baseOf(symbol) === 'BTC' ? '₿' : baseOf(symbol)[0])}</span>` +
      `<div class="market-row-name"><strong>${esc(coinName(symbol))}</strong><small>${esc(symbol)}</small></div>` +
      `<div class="market-row-price"><strong>${esc(usd(price))}</strong><small>${esc(current ? 'live' : market ? 'last check' : 'no data')}</small></div>` +
      `<div class="market-row-stats"><div><span>RSI ${esc(data.config?.rsi_period ?? '')}</span><strong>${rsi !== null ? rsi.toFixed(1) : PLACEHOLDER}</strong></div></div>` +
      `<div class="market-row-action"><span class="pill ${tone}">${esc(labels[action] || 'Waiting')}</span></div></div>`;
  }).join('');
}

function drawChart(id, points, options = {}) {
  const el = $(id);
  if (points.length < 2) { el.innerHTML = '<div class="chart-placeholder"><span class="empty-icon">' + icon('performance') + '</span><strong>Not enough data</strong><p>The chart needs at least two data points.</p></div>'; return; }
  const W = Math.max(280, el.clientWidth - 24), H = Math.max(180, el.clientHeight), left = 12, right = 63, top = 18, bottom = options.market ? 44 : 33;
  const plotW = W - left - right, plotH = H - top - bottom;
  const values = points.map(p => p.value), min = Math.min(...values), max = Math.max(...values);
  const pad = Math.max((max - min) * .17, Math.abs(max) * .0005, .1);
  const low = min - pad, high = max + pad;
  const start = points[0].at, end = points.at(-1).at;
  const x = at => left + (at - start) / (end - start || 1) * plotW;
  const y = value => top + (high - value) / (high - low) * plotH;
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ');
  const bottomY = top + plotH;
  const area = `${path} L${x(end)},${bottomY} L${x(start)},${bottomY} Z`;
  const descending = values.at(-1) < values[0], color = descending ? '#e7a197' : '#c1f3ab';
  const grid = Array.from({ length: 4 }, (_, i) => { const value = high - (high - low) * i / 3, yy = y(value); return `<line class="gridline" x1="${left}" x2="${left + plotW}" y1="${yy}" y2="${yy}"/><text x="${left + plotW + 10}" y="${yy + 3}">${esc(value.toLocaleString('en-US', { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 0 }))}</text>`; }).join('');
  const timeLabels = Array.from({ length: 5 }, (_, i) => { const at = start + (end - start) * i / 4; const label = new Date(at).toLocaleString(undefined, end - start < 172800000 ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' }); return `<text x="${left + plotW * i / 4}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${esc(label)}</text>`; }).join('');
  let volume = '';
  if (options.market) {
    const maxV = Math.max(1, ...points.map(p => p.volume || 0));
    const barW = Math.max(.4, plotW / points.length * .5);
    volume = points.map(p => `<rect x="${x(p.at) - barW / 2}" y="${bottomY + 19 - (p.volume || 0) / maxV * 16}" width="${barW}" height="${(p.volume || 0) / maxV * 16}" rx=".4" fill="#5b75605c"/>`).join('');
  }
  const label = options.market ? 'Market price in USD. The current candle may still be open.' : 'Portfolio equity in USD from recorded snapshots.';
  el.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${label}"><defs><linearGradient id="${id}-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".13"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#${id}-fill)"/><path d="${path}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>${volume}<circle cx="${x(end)}" cy="${y(values.at(-1))}" r="3" fill="${color}" stroke="#12171b" stroke-width="2"/>${timeLabels}<g class="chart-cursor" visibility="hidden"><line x1="0" x2="0" y1="${top}" y2="${bottomY}" stroke="#8d999f" stroke-dasharray="3 4"/><circle r="3.5" fill="${color}" stroke="#12171b" stroke-width="2"/></g><rect class="chart-hit" x="${left}" y="${top}" width="${plotW}" height="${plotH}" fill="transparent"/></svg><div class="chart-tooltip" hidden><strong></strong><span></span></div>`;
  const svg = el.querySelector('svg'), cursor = el.querySelector('.chart-cursor'), tip = el.querySelector('.chart-tooltip');
  const hit = el.querySelector('.chart-hit');
  hit.addEventListener('pointermove', event => {
    const rect = svg.getBoundingClientRect(), cx = (event.clientX - rect.left) / rect.width * W;
    const target = start + Math.max(0, Math.min(1, (cx - left) / plotW)) * (end - start);
    const p = points.reduce((closest, current) => Math.abs(current.at - target) < Math.abs(closest.at - target) ? current : closest);
    const xx = x(p.at), yy = y(p.value);
    cursor.setAttribute('visibility', 'visible');
    const line = cursor.querySelector('line'); line.setAttribute('x1', xx); line.setAttribute('x2', xx);
    const dot = cursor.querySelector('circle'); dot.setAttribute('cx', xx); dot.setAttribute('cy', yy);
    tip.hidden = false; tip.querySelector('strong').textContent = usd(p.value); tip.querySelector('span').textContent = dateTime(p.at);
    tip.style.left = `${Math.min(el.clientWidth - 145, Math.max(16, xx / W * rect.width - 56))}px`;
  });
  hit.addEventListener('pointerleave', () => { cursor.setAttribute('visibility', 'hidden'); tip.hidden = true; });
}

function tableHtml(trades, compact = false) {
  return `<div class="table-wrap"><table><thead><tr><th>Order / market</th><th>Execution price</th><th>Quantity</th><th>Value</th><th>Reason</th>${compact ? '' : '<th>Net exit P&amp;L*</th>'}<th>Time · local</th></tr></thead><tbody>${trades.map(t => { const symbol = t.symbol || data.config?.symbol || '—'; const asset = baseOf(symbol); return `<tr><td><span class="side-pill ${esc(t.side)}">${esc(t.side)}</span><small>${esc(symbol)}</small></td><td>${esc(usd(t.price))}</td><td>${esc(qtyFormat(t.qty))}<small>${esc(asset)}</small></td><td>${esc(usd(t.gross))}</td><td class="reason">${esc(t.reason === 'stop_loss' ? 'Stop loss' : t.reason === 'signal' ? 'Strategy signal' : t.reason || 'Not recorded')}</td>${compact ? '' : `<td class="${tone(t.pnl)}">${esc(usd(t.pnl))}</td>`}<td>${esc(dateTime(t.timestamp))}<small>${esc(relative(t.timestamp))}</small></td></tr>`; }).join('')}</tbody></table></div>`;
}
function renderRecent() {
  $('recent-trades').innerHTML = stats.trades.length ? tableHtml(stats.trades.slice(-5).reverse(), true) : empty('No trades yet');
}
const stat = (label, value, detail, color = '') => `<article class="stat-card"><div class="stat-label">${esc(label)}</div><div class="stat-value ${color}">${esc(value)}</div><div class="stat-detail">${esc(detail)}</div></article>`;
function renderPerformance() {
  $('performance-stats').innerHTML = stat('Total P&L', usd(metrics?.totalPnl), finite(metrics?.totalPct) !== null ? `${pct(metrics.totalPct)} all time` : 'Starting balance not available', tone(metrics?.totalPnl)) + stat('Closed trades', String(stats.closed), 'Matched buys and sells') + stat('Win rate', stats.winRate === null ? PLACEHOLDER : `${stats.winRate.toFixed(1)}%`, stats.closed ? `${stats.wins} profitable after estimated fees` : 'No closed trades yet') + stat('Estimated fees', usd(stats.fees), 'At the current fee rate');
  let points = history;
  if (equityPeriod !== 'ALL') { const cutoff = Date.now() - (equityPeriod === '1W' ? 7 : 30) * 86400000; points = points.filter(p => p.at >= cutoff); }
  drawChart('equity-chart', points);
  setText('equity-history-note', history.length ? `${history.length} recorded value${history.length === 1 ? "" : "s"} · missing days excluded` : 'No equity history yet.');
  renderCalendar();
}

function renderCalendar() {
  const base = new Date(); base.setUTCDate(1); base.setUTCMonth(base.getUTCMonth() + calendarOffset);
  const year = base.getUTCFullYear(), month = base.getUTCMonth(), prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  const rows = (data.account?.daily_history || []).filter(r => /^\d{4}-\d\d-\d\d$/.test(r.date) && finite(r.pnl) !== null);
  const byDate = new Map(rows.map(r => [r.date, r]));
  setText('calendar-month', base.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' }));
  const totalDays = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(), offset = new Date(Date.UTC(year, month, 1)).getUTCDay();
  let cells = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => `<div class="cal-day-label" aria-label="${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][i]}">${d}</div>`).join('');
  cells += '<div class="cal-cell blank"></div>'.repeat(offset);
  for (let day = 1; day <= totalDays; day++) {
    const date = `${prefix}-${String(day).padStart(2, '0')}`, row = byDate.get(date);
    const cls = row ? row.pnl > 0 ? 'profit' : row.pnl < 0 ? 'loss' : 'flat' : '';
    const value = row ? (row.pnl > 0 ? '+' : '') + (Math.abs(row.pnl) >= 1000 ? shortUsd(row.pnl) : usd(row.pnl)) : '·';
    const label = `${date}: ${row ? usd(row.pnl) : 'no record'}`;
    cells += row ? `<button class="cal-cell ${cls}" data-day="${date}" aria-label="${esc(label)}" aria-pressed="${selectedDay === date}"><span>${day}</span><span class="cal-pnl">${esc(value)}</span></button>` : `<div class="cal-cell ${date === utcDay() ? 'today' : ''}" aria-label="${esc(label)}"><span>${day}</span><span class="cal-pnl">·</span></div>`;
  }
  $('calendar').innerHTML = `<div class="calendar-grid">${cells}</div>`;
  $('calendar').querySelectorAll('[data-day]').forEach(button => button.addEventListener('click', () => { selectedDay = button.dataset.day; renderCalendar(); }));
  const chosen = selectedDay && byDate.get(selectedDay);
  setText('calendar-detail', chosen ? `${dateOnly(chosen.date)}: ${usd(chosen.pnl)} P&L${finite(chosen.pnl_pct) !== null ? ' (' + pct(chosen.pnl_pct) + ')' : ''} · closing equity ${usd(chosen.end_equity)}` : 'Select a day to see P&L and closing equity.');
  const monthly = rows.filter(r => r.date.startsWith(prefix)), total = monthly.reduce((sum, r) => sum + r.pnl, 0), values = monthly.map(r => r.pnl);
  const summary = [['Net P&L', monthly.length ? usd(total) : PLACEHOLDER], ['Recorded days', monthly.length], ['Positive days', monthly.filter(r => r.pnl > 0).length], ['Daily average', monthly.length ? usd(total / monthly.length) : PLACEHOLDER], ['Best day', monthly.length ? usd(Math.max(...values)) : PLACEHOLDER], ['Worst day', monthly.length ? usd(Math.min(...values)) : PLACEHOLDER]];
  $('month-summary').innerHTML = summary.map(([label, value]) => `<div class="summary-row"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
}

function filteredTrades() {
  const query = $('trade-search').value.trim().toLowerCase(), side = $('trade-side').value;
  return stats.trades.slice().reverse().filter(t => (side === 'all' || t.side === side) && `${t.side} ${t.reason} ${t.symbol || ''} ${t.timestamp} ${dateTime(t.timestamp)}`.toLowerCase().includes(query));
}
function renderTrades() {
  $('trade-stats').innerHTML = stat('Total trades', String(stats.trades.length), 'Buys and sells') + stat('Buy orders', String(stats.trades.filter(t => t.side === 'buy').length), 'Positions opened') + stat('Sell orders', String(stats.trades.filter(t => t.side === 'sell').length), 'Includes stop losses') + stat('Realized P&L', usd(stats.realized), 'After estimated fees', tone(stats.realized));
  const filtered = filteredTrades(), totalPages = Math.ceil(filtered.length / 10);
  page = Math.max(0, Math.min(page, totalPages - 1));
  const displayed = filtered.slice(page * 10, page * 10 + 10);
  $('trade-table').innerHTML = displayed.length ? tableHtml(displayed) + '<div class="panel-foot">* P&amp;L on sales includes estimated fees for both orders at the current rate.</div>' : empty(stats.trades.length ? 'No matching orders' : 'No trades yet', stats.trades.length ? 'Try another search or clear the filters.' : '');
  setText('filter-count', `${filtered.length} order${filtered.length === 1 ? '' : 's'}`);
  setText('trade-page-note', filtered.length ? `${page * 10 + 1}–${Math.min(filtered.length, page * 10 + 10)} of ${filtered.length} orders` : 'No orders to show');
  $('trade-prev').disabled = page === 0; $('trade-next').disabled = page + 1 >= totalPages;
  $('export-trades').disabled = !filtered.length;
}

function drawMultiChart(id, series) {
  const el = $(id);
  const withData = series.filter(s => s.points.length >= 2);
  if (!withData.length) { el.innerHTML = '<div class="chart-placeholder"><span class="empty-icon">' + icon('performance') + '</span><strong>Not enough data</strong><p>Each bot needs at least two recorded equity values.</p></div>'; return; }
  const W = Math.max(280, el.clientWidth - 24), H = Math.max(180, el.clientHeight), left = 12, right = 63, top = 18, bottom = 33;
  const plotW = W - left - right, plotH = H - top - bottom;
  const allPoints = withData.flatMap(s => s.points);
  const values = allPoints.map(p => p.value), min = Math.min(...values), max = Math.max(...values);
  const pad = Math.max((max - min) * .17, Math.abs(max) * .0005, .1);
  const low = min - pad, high = max + pad;
  const start = Math.min(...withData.map(s => s.points[0].at)), end = Math.max(...withData.map(s => s.points.at(-1).at));
  const x = at => left + (at - start) / (end - start || 1) * plotW;
  const y = value => top + (high - value) / (high - low) * plotH;
  const bottomY = top + plotH;
  const grid = Array.from({ length: 4 }, (_, i) => { const value = high - (high - low) * i / 3, yy = y(value); return `<line class="gridline" x1="${left}" x2="${left + plotW}" y1="${yy}" y2="${yy}"/><text x="${left + plotW + 10}" y="${yy + 3}">${esc(value.toLocaleString('en-US', { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 0 }))}</text>`; }).join('');
  const timeLabels = Array.from({ length: 5 }, (_, i) => { const at = start + (end - start) * i / 4; const label = new Date(at).toLocaleString(undefined, end - start < 172800000 ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' }); return `<text x="${left + plotW * i / 4}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${esc(label)}</text>`; }).join('');
  const lines = withData.map(s => {
    const path = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ');
    const last = s.points.at(-1);
    return `<path d="${path}" fill="none" stroke="${s.color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/><circle cx="${x(last.at).toFixed(2)}" cy="${y(last.value).toFixed(2)}" r="3" fill="${s.color}" stroke="#12171b" stroke-width="2"/>`;
  }).join('');
  el.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Equity for each bot, overlaid">${grid}${lines}${timeLabels}</svg>` +
    `<div class="compare-chart-legend">${withData.map(s => `<span><i class="legend-dot" style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
}
function botSummary(stateKey, snapshotKey, label, color, retired = false) {
  const state = data[stateKey], snapshot = data[snapshotKey];
  if (!state) return { label, color, retired, available: false };
  const m = accountMetrics(state, data.config, data.quotes[data.config?.symbol], snapshot, Date.now(), data.quotes);
  const t = tradeMetrics(state.trades, data.config?.taker_fee_pct);
  const h = equityHistory(state, snapshot, m);
  // Benchmark: BTC bought when this bot started and held (recorded by bot/benchmark.py).
  const bench = state.meta?.benchmark, btcNow = data.quotes['BTC/USD']?.price;
  const btcHoldPct = finite(bench?.start_price) > 0 && finite(btcNow) > 0 ? (btcNow / bench.start_price - 1) * 100 : null;
  // Same P&L, with every simulated order charged 0.8% instead of the configured fee.
  const fee = finite(data.config?.taker_fee_pct) ?? 0.001;
  const traded = (state.trades || []).reduce((sum, x) => sum + (finite(x.qty) > 0 && finite(x.price) > 0 ? x.qty * x.price : 0), 0);
  const highFeePnl = finite(m?.totalPnl) !== null ? m.totalPnl - traded * Math.max(0, 0.008 - fee) : null;
  return { label, color, retired, available: true, metrics: m, stats: t, history: h, btcHoldPct, highFeePnl };
}
function renderCompare() {
  const bots = [
    botSummary('account', 'snapshot', 'SMA/RSI', '#c1f3ab'),
    botSummary('momentumAccount', 'momentumSnapshot', 'Momentum', '#f3d28a'),
    botSummary('fundingCarryAccount', 'fundingCarrySnapshot', 'Funding carry', '#b79cf0'),
    botSummary('ifvgAccount', 'ifvgSnapshot', 'IFVG', '#9fbded', true),
    botSummary('crtAccount', 'crtSnapshot', 'CRT', '#e7a197', true),
  ];
  $('compare-cards').innerHTML = bots.map(b => {
    const retiredTag = b.retired ? ' <span class="small-tag">Retired</span>' : '';
    if (!b.available) return `<article class="compare-card"><div class="compare-card-head"><i class="legend-dot" style="background:${b.color}"></i><h3>${esc(b.label)}${retiredTag}</h3></div><p class="quiet-note">No data yet — waiting for its first scheduled run.</p></article>`;
    const m = b.metrics, t = b.stats;
    return `<article class="compare-card"><div class="compare-card-head"><i class="legend-dot" style="background:${b.color}"></i><h3>${esc(b.label)}${retiredTag}</h3></div>` +
      `<div class="compare-stat"><span>Equity</span><strong>${esc(usd(m?.equity))}</strong></div>` +
      `<div class="compare-stat"><span>Total P&amp;L</span><strong class="${tone(m?.totalPnl)}">${esc(usd(m?.totalPnl))}${finite(m?.totalPct) !== null ? ` (${esc(pct(m.totalPct))})` : ''}</strong></div>` +
      `<div class="compare-stat"><span>Open positions</span><strong>${esc(m?.openPositions ?? 0)}</strong></div>` +
      `<div class="compare-stat"><span>Closed trades</span><strong>${esc(t.closed)}</strong></div>` +
      `<div class="compare-stat"><span>Win rate</span><strong>${t.winRate === null ? PLACEHOLDER : esc(`${t.winRate.toFixed(1)}%`)}</strong></div>` +
      `<div class="compare-stat"><span title="What simply buying BTC when this bot started and holding it would have returned">BTC buy &amp; hold, same period</span><strong class="${tone(b.btcHoldPct)}">${b.btcHoldPct === null ? PLACEHOLDER : esc(pct(b.btcHoldPct))}</strong></div>` +
      `<div class="compare-stat"><span title="Kraken reportedly raised entry-tier taker fees to 0.8% in July 2026 (unconfirmed). This re-prices every simulated order at that fee.">P&amp;L if fees were 0.8%</span><strong class="${tone(b.highFeePnl)}">${b.highFeePnl === null ? PLACEHOLDER : esc(usd(b.highFeePnl))}</strong></div></article>`;
  }).join('');
  drawMultiChart('compare-chart', bots.filter(b => b.available).map(b => ({ label: b.label, color: b.color, points: b.history })));
}

function settings(id, rows) { $(id).innerHTML = rows.map(([name, value, detail]) => `<div class="setting"><dt>${esc(name)}${detail ? `<small>${esc(detail)}</small>` : ''}</dt><dd>${esc(value ?? PLACEHOLDER)}</dd></div>`).join(''); }
function renderStrategy() {
  const c = data.config;
  if (!c) { $('signal-config').innerHTML = empty('Settings unavailable', 'Refresh to try again.', 'strategy'); $('risk-config').innerHTML = ''; return; }
  const ratio = n => finite(n) === null ? PLACEHOLDER : n > 0 ? `${n}:1` : 'Off';
  const markets = symbolList();
  $('strategy-tags').innerHTML = [...markets, `${c.timeframe} candles`, c.exchange, c.council_enabled ? 'Review on' : 'Review off'].filter(Boolean).map(s => `<span>${esc(s)}</span>`).join('');
  settings('signal-config', [['Markets', markets.join(', '), `Exchange: ${c.exchange} · one shared cash pool`], ['Fast / slow moving average', `${c.sma_short} / ${c.sma_long}`, 'Number of candles in each average'], ['RSI period', c.rsi_period, 'Candles used to calculate RSI'], ['RSI limits', `< ${c.rsi_buy_max} / > ${c.rsi_sell_min}`, 'Buy below the first value, sell above the second'], ['Candle length', c.timeframe, 'Uses the last closed candle']]);
  settings('risk-config', [['Position size', percent(c.position_size_pct), 'Share of cash used per buy'], ['Stop loss', percent(c.stop_loss_pct), 'Drop from the purchase price'], ['Minimum reward / risk', ratio(c.min_risk_reward), 'Required for buys when review is on'], ['Daily loss limit', percent(c.max_daily_loss_pct), 'With review on, buys stop at this loss'], ['Trading fee', percent(c.taker_fee_pct), 'Per simulated order']]);
  const enabled = c.council_enabled, council = data.snapshot?.council;
  setText('council-tag', enabled ? 'Enabled' : 'Disabled'); $('council-tag').className = `pill ${enabled ? 'green' : 'muted'}`;
  const members = [['Scout', 'Volume', `Checks for spikes of ${c.volume_spike_multiple}× average volume.`], ['News', 'Headlines', `Checks news from the last ${c.news_lookback_hours} hours.`], ['Sentiment', 'Fear & Greed Index', `Flags readings at either extreme (${c.fear_greed_extreme_low} and ${c.fear_greed_extreme_high}).`], ['Skeptic', 'Risk review', 'Checks daily losses, news and the reward-to-risk ratio.'], ['Chief', 'Summary', 'Summarizes the reasons for the decision.']];
  $('council-list').innerHTML = members.map(([name, role, fallback]) => { const message = council?.evaluated && council.transcript?.find(m => m.bot === name); return `<div class="council-member"><span class="council-avatar">${name.slice(0, 2).toUpperCase()}</span><div class="council-copy"><div class="council-name"><strong>${name}</strong><span>${esc(role)}</span></div><p>${esc(message ? message.text : fallback)}</p></div></div>`; }).join('');
  setText('council-description', council?.evaluated ? `Review from ${dateTime(data.snapshot.updated_at)}` : 'Checks for buy and sell signals');
  setText('council-foot', council?.evaluated ? 'Messages marked [rule-based] use only the bot’s rules.' : 'No review available.');
  const llm = data.llm, cap = finite(c.max_daily_cost_usd);
  const today = llm?.date === utcDay();
  const spend = llm ? today ? finite(llm.spent_usd) : 0 : sources.llm.status === 'missing' ? 0 : null;
  setText('llm-spend', usd(spend)); setText('llm-cap', usd(cap));
  $('llm-meter').style.width = `${cap > 0 && spend !== null ? Math.min(100, spend / cap * 100) : 0}%`;
  setText('llm-note', llm ? `${today ? 'Updated today.' : `Last recorded on ${llm.date}.`} The daily budget pauses Claude requests. Provider charges may differ.` : sources.llm.status === 'missing' ? 'No usage recorded.' : 'Couldn’t load usage.');
}

function renderActivity() {
  const h = health(), latest = data.runs[0];
  setText('runner-health-pill', h.label); $('runner-health-pill').className = `pill ${h.kind}`;
  $('runner-summary').innerHTML = `<strong>${esc(latest ? relative(latest.created_at) : sources.runs.status === 'error' ? 'Run history unavailable' : 'No check recorded')}</strong><p>${esc(h.detail)}</p>`;
  setText('schedule-status', data.runs.some(r => r.event === 'schedule') ? relative(data.runs.find(r => r.event === 'schedule').created_at) : sources.runs.status === 'ok' ? 'None in recent runs' : 'Unable to verify');
  const names = [['account', 'Portfolio', 'Balances, trades, and daily returns'], ['market', 'Market feed', 'Kraken prices and candles'], ['runs', 'Bot runs', 'Recent GitHub Actions checks'], ['snapshot', 'Latest decision', 'Indicators and trade review']];
  const labels = { loading: ['Connecting', 'muted'], ok: ['Connected', 'green'], error: ['Unavailable', 'amber'], cached: ['Saved data', 'amber'], missing: ['No data yet', 'muted'] };
  $('source-health').innerHTML = names.map(([key, name, desc]) => { const source = sources[key], [label, kind] = labels[source.status] || labels.error; return `<div class="source-row"><div><strong>${name}</strong><small>${desc}</small></div><span class="${kind}"><i class="status-dot"></i>${label}</span></div>`; }).join('');
  $('run-list').innerHTML = data.runs.length ? data.runs.map((r, index) => { const good = r.conclusion === 'success', pending = r.status !== 'completed', kind = pending ? 'blue' : good ? 'green' : 'red'; const link = typeof r.html_url === 'string' && r.html_url.startsWith(`https://github.com/${REPO}/actions/runs/`) ? r.html_url : `https://github.com/${REPO}/actions`; return `<div class="run-row"><span class="run-icon ${kind}">${icon(pending ? 'clock' : good ? 'check' : 'info')}</span><div class="run-info"><strong>${pending ? 'Check in progress' : good ? 'Market check completed' : 'Check ' + esc(r.conclusion || 'incomplete')}${index === 0 ? ' <span class="small-tag">Latest</span>' : ''}</strong><p>${esc(dateTime(r.created_at))} · ${r.event === 'schedule' ? 'Scheduled' : r.event === 'workflow_dispatch' ? 'Manual' : esc(r.event)} · ${esc(r.display_title || 'Paper Trading Bot')}</p></div><time datetime="${esc(r.created_at)}">${esc(relative(r.created_at))}</time><a class="text-link" href="${esc(link)}" target="_blank" rel="noopener" aria-label="Open run log from ${esc(dateTime(r.created_at))}">Run log ${icon('external')}</a></div>`; }).join('') : empty(sources.runs.status === 'error' ? 'Run history unavailable' : 'No checks recorded', sources.runs.status === 'error' ? 'Try refreshing in a minute.' : '', 'activity');
}

async function fetchJson(url, optional = false) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function loadSource(key, url, optional, validate) {
  try {
    const value = await fetchJson(url, optional);
    if (value !== null && validate && !validate(value)) throw new Error('Invalid data');
    data[key] = value;
    sources[key] = { status: value === null ? 'missing' : 'ok', at: Date.now() };
  } catch {
    sources[key].status = data[key] && (key !== 'runs' || data.runs.length) ? 'cached' : 'error';
  }
}
function krakenPair(symbol) { return symbol.replace('BTC', 'XBT').replace('/', ''); }
function krakenIntervalMinutes(timeframe) {
  const m = /^(\d+)(m|h|d)$/.exec(timeframe || '1h');
  if (!m) return 60;
  const n = Number(m[1]);
  return m[2] === 'm' ? n : m[2] === 'h' ? n * 60 : n * 1440;
}
async function loadMarket() {
  const cfg = data.config;
  if (cfg && (cfg.exchange !== 'kraken' || !cfg.symbol?.endsWith('/USD'))) { sources.market.status = 'error'; return; }
  if (!marketSymbol) marketSymbol = cfg?.symbol || 'BTC/USD';
  const symbols = symbolList();
  const [tickers, ohlc] = await Promise.all([
    Promise.allSettled(symbols.map(symbol => fetchJson(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(krakenPair(symbol))}`))),
    fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(krakenPair(marketSymbol))}&interval=${krakenIntervalMinutes(cfg?.timeframe)}`).catch(() => null),
  ]);
  let gotTicker = false;
  tickers.forEach((result, i) => {
    const symbol = symbols[i];
    if (result.status !== 'fulfilled' || result.value?.error?.length) return;
    const t = Object.values(result.value.result || {})[0];
    if (!t || !(Number(t.c?.[0]) > 0)) return;
    data.quotes[symbol] = { price: Number(t.c[0]), high: Number(t.h?.[1]), low: Number(t.l?.[1]), volume: Number(t.v?.[1]), at: Date.now(), change24: null };
    gotTicker = true;
  });
  let gotCandles = false;
  if (ohlc && !ohlc.error?.length) {
    const candles = Object.entries(ohlc.result || {}).find(([key, value]) => key !== 'last' && Array.isArray(value))?.[1];
    if (candles?.length) {
      data.candles = candles.map(c => ({ at: Number(c[0]) * 1000, close: Number(c[4]), volume: Number(c[6]) })).filter(c => Number.isFinite(c.at) && Number.isFinite(c.close));
      data.candleSymbol = marketSymbol;
      gotCandles = data.candles.length > 0;
    }
  }
  if (!data.quotes[marketSymbol] && gotCandles) { data.quotes[marketSymbol] = { price: data.candles.at(-1).close, at: Date.now(), high: null, low: null, volume: null, change24: null }; }
  if (data.quotes[marketSymbol] && gotCandles) {
    const target = Date.now() - 86400000;
    const reference = data.candles.filter(c => c.at <= target).at(-1);
    if (reference && target - reference.at < 3600001) data.quotes[marketSymbol].change24 = (data.quotes[marketSymbol].price / reference.close - 1) * 100;
  }
  const success = gotTicker || gotCandles;
  sources.market = { status: success ? 'ok' : 'error', at: success ? Date.now() : sources.market.at };
}
function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ account: data.account, config: data.config, snapshot: data.snapshot, llm: data.llm, runs: data.runs, savedAt: Date.now() }));
  } catch { /* Private browsing and full storage should never block the desk. */ }
}
function restoreCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (!saved || Date.now() - saved.savedAt > 7 * 86400000) return;
    for (const key of ['account', 'config', 'snapshot', 'llm', 'runs']) if (saved[key]) { data[key] = saved[key]; sources[key] = { status: 'cached', at: saved.savedAt }; }
  } catch { /* A malformed saved value is discarded. */ }
}
async function refresh(manual = false) {
  if (busy) return;
  busy = true; $('refresh').disabled = true; $('refresh').classList.add('is-loading'); setText('sync-label', 'Refreshing…');
  await Promise.allSettled([
    loadSource('account', RAW + 'state.json', false, v => finite(v.cash) !== null && finite(v.position_qty) !== null && Array.isArray(v.trades)),
    loadSource('config', RAW + 'config.json', false, v => typeof v.symbol === 'string'),
    loadSource('snapshot', RAW + 'dashboard_snapshot.json', true, v => typeof v.updated_at === 'string' && v.schema_version === 1),
    loadSource('llm', RAW + 'llm_usage.json', true, v => typeof v.date === 'string'),
    loadSource('ifvgAccount', RAW + 'ifvg_state.json', true, v => finite(v.cash) !== null && Array.isArray(v.trades)),
    loadSource('ifvgSnapshot', RAW + 'ifvg_dashboard_snapshot.json', true, v => typeof v.updated_at === 'string'),
    loadSource('crtAccount', RAW + 'crt_state.json', true, v => finite(v.cash) !== null && Array.isArray(v.trades)),
    loadSource('crtSnapshot', RAW + 'crt_dashboard_snapshot.json', true, v => typeof v.updated_at === 'string'),
    loadSource('momentumAccount', RAW + 'momentum_state.json', true, v => finite(v.cash) !== null && Array.isArray(v.trades)),
    loadSource('momentumSnapshot', RAW + 'momentum_dashboard_snapshot.json', true, v => typeof v.updated_at === 'string'),
    loadSource('fundingCarryAccount', RAW + 'funding_carry_state.json', true, v => finite(v.cash) !== null && Array.isArray(v.trades)),
    loadSource('fundingCarrySnapshot', RAW + 'funding_carry_dashboard_snapshot.json', true, v => typeof v.updated_at === 'string'),
    (async () => {
      try { const response = await fetchJson(API + '/actions/workflows/paper-trade.yml/runs?per_page=10'); if (!Array.isArray(response.workflow_runs)) throw new Error('Invalid runs'); data.runs = response.workflow_runs; sources.runs = { status: 'ok', at: Date.now() }; }
      catch { sources.runs.status = data.runs.length ? 'cached' : 'error'; }
    })(),
  ]);
  updateCommon();
  await loadMarket();
  busy = false; $('refresh').disabled = false; $('refresh').classList.remove('is-loading');
  saveCache(); updateCommon();
  if (manual) toast(sources.account.status === 'ok' ? 'Portfolio updated.' : 'Couldn’t refresh the portfolio.');
}
function toast(text) { setText('toast', text); $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500); }
function exportTrades() {
  const rows = filteredTrades(); if (!rows.length) return;
  const headers = ['Timestamp UTC', 'Market', 'Side', 'Price USD', 'Quantity', 'Gross value USD', 'Estimated fee USD', 'Estimated net exit P&L USD', 'Reason'];
  const csv = [headers.map(csvCell).join(','), ...rows.map(t => [t.timestamp, t.symbol || data.config?.symbol, t.side, t.price, t.qty, t.gross, t.fee, t.pnl, t.reason].map(csvCell).join(','))].join('\r\n');
  const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' }), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = `trade-desk-orders-${utcDay()}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`${rows.length} orders exported.`);
}
$('refresh').addEventListener('click', () => refresh(true));
$('market-periods').addEventListener('click', event => { const button = event.target.closest('[data-period]'); if (!button) return; marketPeriod = button.dataset.period; $('market-periods').querySelectorAll('button').forEach(b => { const selected = b === button; b.classList.toggle('selected', selected); b.setAttribute('aria-pressed', selected); }); renderMarket(); });
$('market-symbol-tabs').addEventListener('click', event => { const button = event.target.closest('[data-symbol]'); if (!button || button.dataset.symbol === marketSymbol) return; marketSymbol = button.dataset.symbol; renderMarket(); loadMarket().then(() => { renderMarket(); renderMarkets(); updateCommon(); }); });
$('equity-periods').addEventListener('click', event => { const button = event.target.closest('[data-period]'); if (!button) return; equityPeriod = button.dataset.period; $('equity-periods').querySelectorAll('button').forEach(b => { const selected = b === button; b.classList.toggle('selected', selected); b.setAttribute('aria-pressed', selected); }); renderPerformance(); });
for (const id of ['trade-search', 'trade-side']) $(id).addEventListener(id === 'trade-search' ? 'input' : 'change', () => { page = 0; renderTrades(); });
$('trade-prev').addEventListener('click', () => { page--; renderTrades(); }); $('trade-next').addEventListener('click', () => { page++; renderTrades(); });
$('export-trades').addEventListener('click', exportTrades);
$('cal-prev').addEventListener('click', () => { calendarOffset--; selectedDay = null; renderCalendar(); }); $('cal-next').addEventListener('click', () => { calendarOffset++; selectedDay = null; renderCalendar(); });
window.addEventListener('hashchange', switchPage);
let resizeTimer; window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (route === 'overview') renderMarket(); if (route === 'performance') renderPerformance(); }, 120); });
restoreCache(); switchPage(); updateCommon(); if(!fxOn()) refresh();
setInterval(() => { if (!document.hidden && !fxOn()) refresh(); }, REFRESH);
document.addEventListener('visibilitychange', () => { if (!fxOn() && !document.hidden && (!sources.account.at || Date.now() - sources.account.at > REFRESH)) refresh(); });


