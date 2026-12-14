import { finite, utcDay, timestamp, accountMetrics, tradeMetrics, runnerHealth, equityHistory, csvCell } from './core.mjs?v=2.0';

const REPO = 'sajedsiraj/crypto-trading-bot';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const API = `https://api.github.com/repos/${REPO}`;
const REFRESH = 300000;
const CACHE_KEY = 'trade-desk-data-v2';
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
const empty = (title, text, name = 'trades') => `<div class="empty-state"><span class="empty-icon">${icon(name)}</span><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;
const PLACEHOLDER = '—';
const pages = {
  overview: ['YOUR TRADING WORKSPACE', 'A clearer view of your edge.', 'The market, your portfolio, and every decision. All in one place.'],
  performance: ['THE BIGGER PICTURE', 'Measure what matters.', 'Your account’s progress, built from recorded results.'],
  trades: ['YOUR EXECUTION HISTORY', 'Every move, accounted for.', 'Find an order, review a fill, or export your trading history.'],
  strategy: ['THE LOGIC BEHIND THE TRADES', 'Know your system.', 'Understand the signals, safeguards, and reviews behind each decision.'],
  activity: ['BEHIND THE SCENES', 'Keep a pulse on the desk.', 'Check the runner, data connections, and the latest market checks.'],
};
let route = 'overview', marketPeriod = '1D', equityPeriod = 'ALL', page = 0, busy = false, toastTimer;
let calendarOffset = 0, selectedDay = null;
let data = { account: null, config: null, snapshot: null, llm: null, runs: [], quote: null, candles: [], marketAt: null };
let sources = Object.fromEntries(['account', 'config', 'snapshot', 'llm', 'runs', 'market'].map(key => [key, { status: 'loading', at: null }]));
let metrics = null, stats = tradeMetrics(), history = [];

function switchPage() {
  if (location.hash === '#main') { $('main').focus(); return; }
  const next = location.hash.slice(1);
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
  if (route === 'overview') { renderOverview(); renderMarket(); renderDecision(); renderRecent(); }
  if (route === 'performance') renderPerformance();
  if (route === 'trades') renderTrades();
  if (route === 'strategy') renderStrategy();
  if (route === 'activity') renderActivity();
}

function health() { if (sources.runs.status === 'loading') return {kind: 'muted', label: 'Connecting', detail: 'Loading the latest runner status.'}; return runnerHealth(data.runs, Date.now(), sources.runs.status === 'ok'); }
function updateCommon() {
  metrics = accountMetrics(data.account, data.config, data.quote, data.snapshot);
  stats = tradeMetrics(data.account?.trades, data.config?.taker_fee_pct);
  history = equityHistory(data.account, data.snapshot, metrics);
  const h = health();
  for (const id of ['side-dot', 'nav-health-dot', 'account-dot']) $(id).className = `status-dot ${h.kind}`;
  setText('side-status', h.label); setText('side-last-check', data.runs[0] ? `Last check ${relative(data.runs[0].created_at).toLowerCase()}` : 'No completed run yet');
  setText('nav-trade-count', String(stats.trades.length));
  setText('header-date', new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }));
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone?.split('/').pop()?.replaceAll('_', ' ') || 'Local time';
  setText('footer-clock', `${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} ${tz}`);
  const problems = [];
  if (!busy && !data.account && sources.account.status !== 'loading') problems.push('Portfolio data could not be loaded. Use Refresh to try again.');
  else if (!busy && !['ok','loading'].includes(sources.account.status)) problems.push('Showing the last saved portfolio. The current account could not be reached.');
  if (!busy && !data.config && sources.config.status !== 'loading') problems.push('Strategy configuration is unavailable; metrics that need it are left blank.');
  else if (!busy && !['ok','loading'].includes(sources.config.status)) problems.push('Using the last saved strategy configuration.');
  if (sources.market.status === 'error') problems.push(data.quote ? 'The price feed is unavailable. Prices show the last received quote.' : 'The price feed is unavailable. The rest of your account still works.');
  $('notice').hidden = !problems.length;
  $('notice').textContent = problems.join(' ');
  setText('sync-label', busy ? 'Refreshing sources…' : sources.account.at ? `Synced ${relative(sources.account.at).toLowerCase()}` : 'Unable to sync');
  renderView();
}

function renderOverview() {
  const m = metrics, state = data.account, cfg = data.config;
  setText('equity', usd(m?.equity));
  change('total-return', m?.totalPct ?? null, pct);
  setText('equity-note', m?.qty && !m.priceCurrent ? m.price ? `Valued at ${dateTime(m.priceAt)} · USD` : 'Current price unavailable · USD' : 'Cash + current position value · USD');
  change('day-pnl', m?.dayPnl ?? null);
  change('day-return', m?.dayPct ?? null, pct);
  setText('day-note', m?.dayCurrent ? 'since UTC open' : 'Awaiting today’s bot check');
  setText('cash', usd(m?.cash));
  setText('cash-percent', m?.equity > 0 ? `${(m.cash / m.equity * 100).toFixed(1)}%` : PLACEHOLDER);
  setText('position-value', usd(m?.positionValue));
  setText('position-qty', m ? m.qty ? `${qtyFormat(m.qty)} ${cfg?.symbol?.split('/')[0] || 'units'}` : 'No open position' : PLACEHOLDER);
  setText('position-note', m?.qty > 0 ? 'held' : '');
  setText('position-tag', m ? m.qty > 0 ? 'Long' : 'Flat' : PLACEHOLDER);
  const h = health();
  setText('account-status', m ? `${h.label} · ${cfg?.symbol || 'Account loaded'}` : 'Waiting for portfolio data');
  const last = data.runs[0];
  $('check-age').innerHTML = `Last check ${esc(last ? relative(last.created_at).toLowerCase() : 'not recorded')} <span>↗</span>`;
  const allocation = m?.allocation;
  $('allocation-ring').style.setProperty('--allocation', `${allocation ?? 0}%`);
  setText('allocation-value', allocation !== null && allocation !== undefined ? `${allocation.toFixed(1)}%` : PLACEHOLDER);
  setText('mix-cash', usd(m?.cash)); setText('mix-asset', usd(m?.positionValue));
  setText('mix-asset-name', cfg?.symbol?.startsWith('BTC/') ? 'Bitcoin' : cfg?.symbol?.split('/')[0] || 'Asset');
  setText('allocation-note', !m ? 'Your allocation appears when the account connects.' : !m.qty ? 'Capital is in cash. A position appears after an approved buy.' : `Entry ${usd(state.entry_price)} · stop threshold ${usd(m.stop)}. Checked when the bot runs.`);
  const maxLoss = finite(cfg?.max_daily_loss_pct) !== null ? cfg.max_daily_loss_pct * 100 : null;
  setText('risk-used', m?.drawdown !== null && m?.drawdown !== undefined ? `${m.drawdown.toFixed(2)}%` : PLACEHOLDER);
  setText('risk-limit', maxLoss !== null ? `/ ${maxLoss}% limit` : '');
  const riskFraction = maxLoss > 0 && finite(m?.drawdown) !== null ? Math.min(100, m.drawdown / maxLoss * 100) : 0;
  $('risk-meter').style.width = `${riskFraction}%`;
  $('risk-meter').style.background = riskFraction >= 100 ? 'var(--red)' : riskFraction >= 75 ? 'var(--amber)' : 'var(--green)';
  setText('risk-caption', !cfg?.council_enabled && cfg ? 'Council review is disabled, so the daily loss gate does not veto new buys.' : m && !m.dayCurrent ? 'A current UTC-day baseline is needed to measure today’s risk.' : 'New buys stop at the loss limit. Exits remain available.');
}

function renderDecision() {
  const snap = data.snapshot;
  if (!snap) {
    setText('decision-outcome', 'Awaiting snapshot');
    setText('decision-reason', 'The next bot check will record its signal, indicators, and review here.');
    setText('decision-time', 'Decision data will appear after the next successful run');
    setText('decision-sma', PLACEHOLDER); setText('decision-rsi', PLACEHOLDER); setText('decision-review', 'Not recorded');
    return;
  }
  const d = snap.decision || {};
  const labels = { hold: 'Holding steady', bought: 'Buy executed', sold: 'Position closed', blocked: 'Buy blocked', already_positioned: 'Already invested', no_position: 'No position to exit', stop_loss: 'Stop loss executed', no_new_candle: 'Candle already checked' };
  setText('decision-outcome', labels[d.action] || 'Check completed');
  $('decision-outcome').className = d.action === 'blocked' ? 'amber' : ['bought', 'sold'].includes(d.action) ? 'green' : '';
  setText('decision-reason', d.reason || 'No decision detail was recorded.');
  setText('decision-time', `${dateTime(snap.updated_at)} · ${relative(snap.updated_at).toLowerCase()}`);
  const i = snap.indicators || {};
  setText('decision-sma', finite(i.sma_short) !== null && finite(i.sma_long) !== null ? `${usd(i.sma_short)} / ${usd(i.sma_long)}` : PLACEHOLDER);
  setText('decision-rsi', finite(i.rsi) !== null ? i.rsi.toFixed(1) : PLACEHOLDER);
  setText('rsi-period-label', data.config?.rsi_period ?? '');
  setText('decision-review', snap.council?.evaluated ? snap.council.approved ? 'Approved' : 'Vetoed' : data.config?.council_enabled === false ? 'Disabled' : 'No candidate trade');
}

function renderMarket() {
  const quote = data.quote, cfg = data.config;
  const symbol = cfg?.symbol || 'BTC/USD', base = symbol.split('/')[0];
  $('market-name').innerHTML = `${esc(base === 'BTC' ? 'Bitcoin' : base)} <span>${esc(symbol.replace('/', ' / '))}</span>`;
  const current = sources.market.status === 'ok' && data.marketAt && Date.now() - data.marketAt < 600000;
  $('market-dot').className = `status-dot ${current ? 'green' : 'muted'}`;
  setText('market-source', `${cfg?.exchange ? cfg.exchange[0].toUpperCase() + cfg.exchange.slice(1) : 'Kraken'} · ${current ? 'updated ' + relative(data.marketAt).toLowerCase() : quote ? 'last received quote' : sources.market.status === 'loading' ? 'connecting' : 'feed unavailable'}`);
  setText('market-price', usd(quote?.price));
  change('market-change', quote?.change24 ?? null, pct);
  setText('market-high', usd(quote?.high)); setText('market-low', usd(quote?.low));
  setText('market-volume', finite(quote?.volume) !== null ? `${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(quote.volume)} ${base}` : PLACEHOLDER);
  if (!data.candles.length) {
    $('market-chart').innerHTML = sources.market.status === 'loading' ? '<div class="chart-placeholder"><span class="chart-loader"></span>Connecting to the market</div>' : '<div class="chart-placeholder"><strong>Market feed unavailable</strong><p>Refresh to reconnect. Your portfolio and trading history are loaded separately.</p></div>';
    return;
  }
  const count = { '1D': 25, '1W': 169, '1M': 721 }[marketPeriod];
  drawChart('market-chart', data.candles.slice(-count).map(c => ({ at: c.at, value: c.close, volume: c.volume })), { market: true });
}

function drawChart(id, points, options = {}) {
  const el = $(id);
  if (points.length < 2) { el.innerHTML = '<div class="chart-placeholder"><span class="empty-icon">' + icon('performance') + '</span><strong>Building your track record</strong><p>At least two recorded values are needed to draw a performance chart. Future checks add real history here.</p></div>'; return; }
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
  const label = options.market ? 'Market price in USD. Hourly candles; the latest candle may still be forming.' : 'Portfolio equity in USD from recorded snapshots.';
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
  const asset = data.config?.symbol?.split('/')[0] || 'units';
  const symbol = data.config?.symbol || '—';
  return `<div class="table-wrap"><table><thead><tr><th>Order / market</th><th>Execution price</th><th>Quantity</th><th>Value</th><th>Reason</th>${compact ? '' : '<th>Net exit P&amp;L*</th>'}<th>Time · local</th></tr></thead><tbody>${trades.map(t => `<tr><td><span class="side-pill ${esc(t.side)}">${esc(t.side)}</span><small>${esc(symbol)}</small></td><td>${esc(usd(t.price))}</td><td>${esc(qtyFormat(t.qty))}<small>${esc(asset)}</small></td><td>${esc(usd(t.gross))}</td><td class="reason">${esc(t.reason === 'stop_loss' ? 'Stop loss' : t.reason === 'signal' ? 'Strategy signal' : t.reason || 'Not recorded')}</td>${compact ? '' : `<td class="${tone(t.pnl)}">${esc(usd(t.pnl))}</td>`}<td>${esc(dateTime(t.timestamp))}<small>${esc(relative(t.timestamp))}</small></td></tr>`).join('')}</tbody></table></div>`;
}
function renderRecent() {
  $('recent-trades').innerHTML = stats.trades.length ? tableHtml(stats.trades.slice(-5).reverse(), true) : empty('Your first move is still ahead.', 'Orders appear here when the strategy acts. Staying in cash is a position, too.');
}
const stat = (label, value, detail, color = '') => `<article class="stat-card"><div class="stat-label">${esc(label)}</div><div class="stat-value ${color}">${esc(value)}</div><div class="stat-detail">${esc(detail)}</div></article>`;
function renderPerformance() {
  $('performance-stats').innerHTML = stat('Net account return', usd(metrics?.totalPnl), finite(metrics?.totalPct) !== null ? `${pct(metrics.totalPct)} since the starting balance` : 'Starting balance not available', tone(metrics?.totalPnl)) + stat('Completed exits', String(stats.closed), 'Matched buy / sell cycles') + stat('Win rate', stats.winRate === null ? PLACEHOLDER : `${stats.winRate.toFixed(1)}%`, stats.closed ? `${stats.wins} profitable exits · fee estimate` : 'Available after the first completed exit') + stat('Estimated fees', usd(stats.fees), 'Calculated using the current fee rate');
  let points = history;
  if (equityPeriod !== 'ALL') { const cutoff = Date.now() - (equityPeriod === '1W' ? 7 : 30) * 86400000; points = points.filter(p => p.at >= cutoff); }
  drawChart('equity-chart', points);
  setText('equity-history-note', history.length ? `${history.length} recorded value${history.length === 1 ? "" : "s"} · chart times are local · no values are interpolated for missing days` : 'The next successful checks will start building an equity history.');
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
  setText('calendar-detail', chosen ? `${dateOnly(chosen.date)}: ${usd(chosen.pnl)} P&L${finite(chosen.pnl_pct) !== null ? ' (' + pct(chosen.pnl_pct) + ')' : ''} · closing equity ${usd(chosen.end_equity)}` : 'Select a recorded day to see its result.');
  const monthly = rows.filter(r => r.date.startsWith(prefix)), total = monthly.reduce((sum, r) => sum + r.pnl, 0), values = monthly.map(r => r.pnl);
  const summary = [['Net P&L', monthly.length ? usd(total) : PLACEHOLDER], ['Recorded days', monthly.length], ['Positive days', monthly.filter(r => r.pnl > 0).length], ['Daily average', monthly.length ? usd(total / monthly.length) : PLACEHOLDER], ['Best day', monthly.length ? usd(Math.max(...values)) : PLACEHOLDER], ['Worst day', monthly.length ? usd(Math.min(...values)) : PLACEHOLDER]];
  $('month-summary').innerHTML = summary.map(([label, value]) => `<div class="summary-row"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
}

function filteredTrades() {
  const query = $('trade-search').value.trim().toLowerCase(), side = $('trade-side').value;
  return stats.trades.slice().reverse().filter(t => (side === 'all' || t.side === side) && `${t.side} ${t.reason} ${t.timestamp} ${dateTime(t.timestamp)}`.toLowerCase().includes(query));
}
function renderTrades() {
  $('trade-stats').innerHTML = stat('Total executions', String(stats.trades.length), 'All recorded buys and sells') + stat('Buy orders', String(stats.trades.filter(t => t.side === 'buy').length), 'Entries into the market') + stat('Sell orders', String(stats.trades.filter(t => t.side === 'sell').length), 'Signal exits and stop losses') + stat('Estimated net exits', usd(stats.realized), 'Matched fills · current fee rate estimate', tone(stats.realized));
  const filtered = filteredTrades(), totalPages = Math.ceil(filtered.length / 10);
  page = Math.max(0, Math.min(page, totalPages - 1));
  const displayed = filtered.slice(page * 10, page * 10 + 10);
  $('trade-table').innerHTML = displayed.length ? tableHtml(displayed) + '<div class="panel-foot">* Exit P&amp;L includes estimated entry and exit fees at the current configured rate. Buy fills have no realized P&amp;L. CSV exports the current filter.</div>' : empty(stats.trades.length ? 'No matching orders' : 'Nothing to reconcile yet.', stats.trades.length ? 'Try a different search or order side.' : 'Your first execution will start this ledger. Every entry and exit is recorded automatically.');
  setText('filter-count', `${filtered.length} order${filtered.length === 1 ? '' : 's'}`);
  setText('trade-page-note', filtered.length ? `${page * 10 + 1}–${Math.min(filtered.length, page * 10 + 10)} of ${filtered.length} orders` : 'No orders to show');
  $('trade-prev').disabled = page === 0; $('trade-next').disabled = page + 1 >= totalPages;
  $('export-trades').disabled = !filtered.length;
}

function settings(id, rows) { $(id).innerHTML = rows.map(([name, value, detail]) => `<div class="setting"><dt>${esc(name)}${detail ? `<small>${esc(detail)}</small>` : ''}</dt><dd>${esc(value ?? PLACEHOLDER)}</dd></div>`).join(''); }
function renderStrategy() {
  const c = data.config;
  if (!c) { $('signal-config').innerHTML = empty('Configuration unavailable', 'Refresh to load the strategy configuration.', 'strategy'); $('risk-config').innerHTML = ''; return; }
  const ratio = n => finite(n) !== null ? `${n}:1` : PLACEHOLDER;
  $('strategy-tags').innerHTML = [c.symbol, `${c.timeframe} candles`, c.exchange, c.council_enabled ? 'Council enabled' : 'Council disabled'].filter(Boolean).map(s => `<span>${esc(s)}</span>`).join('');
  settings('signal-config', [['Market', c.symbol, `Exchange: ${c.exchange}`], ['Fast / slow moving average', `${c.sma_short} / ${c.sma_long}`, 'A completed-candle crossover creates a signal'], ['RSI period', c.rsi_period, 'Momentum filter'], ['Buy / sell RSI bounds', `< ${c.rsi_buy_max} / > ${c.rsi_sell_min}`, 'Buy below the upper bound; sell above the lower bound'], ['Candle timeframe', c.timeframe, 'Signals use the most recently closed candle']]);
  settings('risk-config', [['Capital per entry', percent(c.position_size_pct), 'Share of available cash spent on a buy'], ['Stop loss', percent(c.stop_loss_pct), 'Below entry; checked when the runner executes'], ['Minimum reward / risk', ratio(c.min_risk_reward), 'Entry gate when council review is enabled'], ['Daily loss gate', percent(c.max_daily_loss_pct), 'Blocks new buys when council review is enabled'], ['Simulated fee per order', percent(c.taker_fee_pct), 'Applied by the portfolio simulator']]);
  const enabled = c.council_enabled, council = data.snapshot?.council;
  setText('council-tag', enabled ? 'Enabled' : 'Disabled'); $('council-tag').className = `pill ${enabled ? 'green' : 'muted'}`;
  const members = [['Scout', 'Volume context', `Flags volume at ${c.volume_spike_multiple}× its recent average.`], ['News', 'Headline risk', `Reviews the last ${c.news_lookback_hours} hours of headlines.`], ['Sentiment', 'Market mood', `Flags Fear & Greed extremes at ${c.fear_greed_extreme_low} / ${c.fear_greed_extreme_high}.`], ['Skeptic', 'Risk review', 'Checks loss, news, and reward / risk before a qualitative second opinion.'], ['Chief', 'Final verdict', 'Summarizes the review. Exit signals cannot be vetoed.']];
  $('council-list').innerHTML = members.map(([name, role, fallback]) => { const message = council?.evaluated && council.transcript?.find(m => m.bot === name); return `<div class="council-member"><span class="council-avatar">${name.slice(0, 2).toUpperCase()}</span><div class="council-copy"><div class="council-name"><strong>${name}</strong><span>${esc(role)}</span></div><p>${esc(message ? message.text : !enabled ? 'Council review is currently disabled.' : fallback)}</p></div></div>`; }).join('');
  setText('council-description', council?.evaluated ? `Actual review from ${dateTime(data.snapshot.updated_at)}` : 'Configured roles · no recorded candidate review yet');
  setText('council-foot', council?.evaluated ? 'Messages are saved directly from the bot’s review. [rule-based] means the LLM was not used for that message.' : 'The council runs only when there is a candidate buy or sell. These descriptions are roles, not live approvals.');
  const llm = data.llm, cap = finite(c.max_daily_cost_usd);
  const today = llm?.date === utcDay();
  const spend = llm ? today ? finite(llm.spent_usd) : 0 : sources.llm.status === 'missing' ? 0 : null;
  setText('llm-spend', usd(spend)); setText('llm-cap', usd(cap));
  $('llm-meter').style.width = `${cap > 0 && spend !== null ? Math.min(100, spend / cap * 100) : 0}%`;
  setText('llm-note', llm ? `${today ? 'Usage recorded for today.' : `Last usage record: ${llm.date}.`} The local budget pauses model calls; it is not an enforced provider billing limit.` : sources.llm.status === 'missing' ? 'No model usage file has been recorded. The dashboard cannot determine whether an API key is configured.' : 'Usage could not be reached. Model spend is unknown until the feed reconnects.');
}

function renderActivity() {
  const h = health(), latest = data.runs[0];
  setText('runner-health-pill', h.label); $('runner-health-pill').className = `pill ${h.kind}`;
  $('runner-summary').innerHTML = `<strong>${esc(latest ? relative(latest.created_at) : 'No check recorded')}</strong><p>${esc(h.detail)}</p>`;
  setText('schedule-status', data.runs.some(r => r.event === 'schedule') ? 'Scheduled runs observed' : sources.runs.status === 'ok' ? 'No scheduled run in recent history' : 'Unable to verify');
  const names = [['account', 'Portfolio', 'Balances, trades, and daily returns'], ['market', 'Market feed', 'Public Kraken price and hourly candles'], ['runs', 'Trading runner', 'Recent GitHub Actions checks'], ['snapshot', 'Decision snapshots', 'Indicators and council transcript']];
  const labels = { loading: ['Connecting', 'muted'], ok: ['Connected', 'green'], error: ['Unavailable', 'amber'], cached: ['Saved data', 'amber'], missing: ['Awaiting first record', 'muted'] };
  $('source-health').innerHTML = names.map(([key, name, desc]) => { const source = sources[key], [label, kind] = labels[source.status] || labels.error; return `<div class="source-row"><div><strong>${name}</strong><small>${desc}</small></div><span class="${kind}"><i class="status-dot"></i>${label}</span></div>`; }).join('');
  $('run-list').innerHTML = data.runs.length ? data.runs.map((r, index) => { const good = r.conclusion === 'success', pending = r.status !== 'completed', kind = pending ? 'blue' : good ? 'green' : 'red'; const link = typeof r.html_url === 'string' && r.html_url.startsWith(`https://github.com/${REPO}/actions/runs/`) ? r.html_url : `https://github.com/${REPO}/actions`; return `<div class="run-row"><span class="run-icon ${kind}">${icon(pending ? 'clock' : good ? 'check' : 'info')}</span><div class="run-info"><strong>${pending ? 'Check in progress' : good ? 'Market check completed' : 'Check ' + esc(r.conclusion || 'incomplete')}${index === 0 ? ' <span class="small-tag">Latest</span>' : ''}</strong><p>${esc(dateTime(r.created_at))} · ${r.event === 'schedule' ? 'Scheduled' : r.event === 'workflow_dispatch' ? 'Manual trigger' : esc(r.event)} · ${esc(r.display_title || 'Paper Trading Bot')}</p></div><time datetime="${esc(r.created_at)}">${esc(relative(r.created_at))}</time><a class="text-link" href="${esc(link)}" target="_blank" rel="noopener" aria-label="Open run log from ${esc(dateTime(r.created_at))}">Run log ${icon('external')}</a></div>`; }).join('') : empty(sources.runs.status === 'error' ? 'Run history unavailable' : 'No checks recorded', sources.runs.status === 'error' ? 'The portfolio and market feed work independently. Try refreshing shortly.' : 'The first trading run will appear here.', 'activity');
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
async function loadMarket() {
  const cfg = data.config;
  if (cfg && (cfg.exchange !== 'kraken' || !cfg.symbol?.endsWith('/USD'))) { sources.market.status = 'error'; return; }
  const pair = (cfg?.symbol || 'BTC/USD').replace('BTC', 'XBT').replace('/', '');
  const [ohlc, ticker] = await Promise.allSettled([fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=60`), fetchJson(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(pair)}`)]);
  let gotCandles = false, gotTicker = false;
  if (ohlc.status === 'fulfilled' && !ohlc.value.error?.length) {
    const candles = Object.entries(ohlc.value.result || {}).find(([key, value]) => key !== 'last' && Array.isArray(value))?.[1];
    if (candles?.length) {
      data.candles = candles.map(c => ({ at: Number(c[0]) * 1000, close: Number(c[4]), volume: Number(c[6]) })).filter(c => Number.isFinite(c.at) && Number.isFinite(c.close));
      gotCandles = data.candles.length > 0;
    }
  }
  if (ticker.status === 'fulfilled' && !ticker.value.error?.length) {
    const t = Object.values(ticker.value.result || {})[0];
    if (t && Number(t.c?.[0]) > 0) {
      const price = Number(t.c[0]);
      data.quote = { price, high: Number(t.h?.[1]), low: Number(t.l?.[1]), volume: Number(t.v?.[1]), at: Date.now(), change24: null };
      gotTicker = true;
    }
  }
  if (gotCandles && !gotTicker) { data.quote = { price: data.candles.at(-1).close, at: Date.now(), high: null, low: null, volume: null, change24: null }; }
  if (data.quote && gotCandles) {
    const target = Date.now() - 86400000;
    const reference = data.candles.filter(c => c.at <= target).at(-1);
    if (reference && target - reference.at < 3600001) data.quote.change24 = (data.quote.price / reference.close - 1) * 100;
  }
  const success = gotCandles || gotTicker;
  if (success) data.marketAt = Date.now();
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
  busy = true; $('refresh').disabled = true; $('refresh').classList.add('is-loading'); setText('sync-label', 'Refreshing sources…');
  await Promise.allSettled([
    loadSource('account', RAW + 'state.json', false, v => finite(v.cash) !== null && finite(v.position_qty) !== null && Array.isArray(v.trades)),
    loadSource('config', RAW + 'config.json', false, v => typeof v.symbol === 'string'),
    loadSource('snapshot', RAW + 'dashboard_snapshot.json', true, v => typeof v.updated_at === 'string' && v.schema_version === 1),
    loadSource('llm', RAW + 'llm_usage.json', true, v => typeof v.date === 'string'),
    (async () => {
      try { const response = await fetchJson(API + '/actions/workflows/paper-trade.yml/runs?per_page=10'); if (!Array.isArray(response.workflow_runs)) throw new Error('Invalid runs'); data.runs = response.workflow_runs; sources.runs = { status: 'ok', at: Date.now() }; }
      catch { sources.runs.status = data.runs.length ? 'cached' : 'error'; }
    })(),
  ]);
  updateCommon();
  await loadMarket();
  busy = false; $('refresh').disabled = false; $('refresh').classList.remove('is-loading');
  saveCache(); updateCommon();
  if (manual) toast(sources.account.status === 'ok' ? 'Portfolio refreshed. Source status is in Activity.' : 'Could not refresh the portfolio. Showing available data.');
}
function toast(text) { setText('toast', text); $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500); }
function exportTrades() {
  const rows = filteredTrades(); if (!rows.length) return;
  const headers = ['Timestamp UTC', 'Market', 'Side', 'Price USD', 'Quantity', 'Gross value USD', 'Estimated fee USD', 'Estimated net exit P&L USD', 'Reason'];
  const csv = [headers.map(csvCell).join(','), ...rows.map(t => [t.timestamp, data.config?.symbol, t.side, t.price, t.qty, t.gross, t.fee, t.pnl, t.reason].map(csvCell).join(','))].join('\r\n');
  const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' }), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = `trade-desk-orders-${utcDay()}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`${rows.length} orders exported.`);
}
$('refresh').addEventListener('click', () => refresh(true));
$('market-periods').addEventListener('click', event => { const button = event.target.closest('[data-period]'); if (!button) return; marketPeriod = button.dataset.period; $('market-periods').querySelectorAll('button').forEach(b => { const selected = b === button; b.classList.toggle('selected', selected); b.setAttribute('aria-pressed', selected); }); renderMarket(); });
$('equity-periods').addEventListener('click', event => { const button = event.target.closest('[data-period]'); if (!button) return; equityPeriod = button.dataset.period; $('equity-periods').querySelectorAll('button').forEach(b => { const selected = b === button; b.classList.toggle('selected', selected); b.setAttribute('aria-pressed', selected); }); renderPerformance(); });
for (const id of ['trade-search', 'trade-side']) $(id).addEventListener(id === 'trade-search' ? 'input' : 'change', () => { page = 0; renderTrades(); });
$('trade-prev').addEventListener('click', () => { page--; renderTrades(); }); $('trade-next').addEventListener('click', () => { page++; renderTrades(); });
$('export-trades').addEventListener('click', exportTrades);
$('cal-prev').addEventListener('click', () => { calendarOffset--; selectedDay = null; renderCalendar(); }); $('cal-next').addEventListener('click', () => { calendarOffset++; selectedDay = null; renderCalendar(); });
window.addEventListener('hashchange', switchPage);
let resizeTimer; window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (route === 'overview') renderMarket(); if (route === 'performance') renderPerformance(); }, 120); });
restoreCache(); switchPage(); updateCommon(); refresh();
setInterval(() => { if (!document.hidden) refresh(); }, REFRESH);
document.addEventListener('visibilitychange', () => { if (!document.hidden && (!sources.account.at || Date.now() - sources.account.at > REFRESH)) refresh(); });
