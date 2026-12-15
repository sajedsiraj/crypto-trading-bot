import { finite, utcDay, timestamp, accountMetrics, tradeMetrics, runnerHealth, equityHistory, csvCell } from './core.mjs?v=2.4';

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
  compare: ['PAPER TRADING', 'Compare bots', 'Three strategies, the same markets and risk settings.'],
  strategy: ['PAPER TRADING', 'Strategy & risk', 'These settings come from the bot’s configuration file.'],
  activity: ['PAPER TRADING', 'Bot activity', 'The bot is scheduled to run every 15 minutes on GitHub Actions.'],
};
let route = 'overview', marketPeriod = '1D', equityPeriod = 'ALL', page = 0, busy = false, toastTimer;
let calendarOffset = 0, selectedDay = null, marketSymbol = null;
let data = {
  account: null, config: null, snapshot: null, llm: null, runs: [], quote: null, candles: [], marketAt: null, quotes: {},
  ifvgAccount: null, ifvgSnapshot: null, crtAccount: null, crtSnapshot: null,
};
let sources = Object.fromEntries(['account', 'config', 'snapshot', 'llm', 'runs', 'market', 'ifvgAccount', 'ifvgSnapshot', 'crtAccount', 'crtSnapshot'].map(key => [key, { status: 'loading', at: null }]));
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
function botSummary(stateKey, snapshotKey, label, color) {
  const state = data[stateKey], snapshot = data[snapshotKey];
  if (!state) return { label, color, available: false };
  const m = accountMetrics(state, data.config, data.quotes[data.config?.symbol], snapshot, Date.now(), data.quotes);
  const t = tradeMetrics(state.trades, data.config?.taker_fee_pct);
  const h = equityHistory(state, snapshot, m);
  return { label, color, available: true, metrics: m, stats: t, history: h };
}
function renderCompare() {
  const bots = [
    botSummary('account', 'snapshot', 'SMA/RSI', '#c1f3ab'),
    botSummary('ifvgAccount', 'ifvgSnapshot', 'IFVG', '#9fbded'),
    botSummary('crtAccount', 'crtSnapshot', 'CRT', '#e7a197'),
  ];
  $('compare-cards').innerHTML = bots.map(b => {
    if (!b.available) return `<article class="compare-card"><div class="compare-card-head"><i class="legend-dot" style="background:${b.color}"></i><h3>${esc(b.label)}</h3></div><p class="quiet-note">No data yet — waiting for its first scheduled run.</p></article>`;
    const m = b.metrics, t = b.stats;
    return `<article class="compare-card"><div class="compare-card-head"><i class="legend-dot" style="background:${b.color}"></i><h3>${esc(b.label)}</h3></div>` +
      `<div class="compare-stat"><span>Equity</span><strong>${esc(usd(m?.equity))}</strong></div>` +
      `<div class="compare-stat"><span>Total P&amp;L</span><strong class="${tone(m?.totalPnl)}">${esc(usd(m?.totalPnl))}${finite(m?.totalPct) !== null ? ` (${esc(pct(m.totalPct))})` : ''}</strong></div>` +
      `<div class="compare-stat"><span>Open positions</span><strong>${esc(m?.openPositions ?? 0)}</strong></div>` +
      `<div class="compare-stat"><span>Closed trades</span><strong>${esc(t.closed)}</strong></div>` +
      `<div class="compare-stat"><span>Win rate</span><strong>${t.winRate === null ? PLACEHOLDER : esc(`${t.winRate.toFixed(1)}%`)}</strong></div></article>`;
  }).join('');
  drawMultiChart('compare-chart', bots.filter(b => b.available).map(b => ({ label: b.label, color: b.color, points: b.history })));
}

function settings(id, rows) { $(id).innerHTML = rows.map(([name, value, detail]) => `<div class="setting"><dt>${esc(name)}${detail ? `<small>${esc(detail)}</small>` : ''}</dt><dd>${esc(value ?? PLACEHOLDER)}</dd></div>`).join(''); }
function renderStrategy() {
  const c = data.config;
  if (!c) { $('signal-config').innerHTML = empty('Settings unavailable', 'Refresh to try again.', 'strategy'); $('risk-config').innerHTML = ''; return; }
  const ratio = n => finite(n) !== null ? `${n}:1` : PLACEHOLDER;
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
restoreCache(); switchPage(); updateCommon(); refresh();
setInterval(() => { if (!document.hidden) refresh(); }, REFRESH);
document.addEventListener('visibilitychange', () => { if (!document.hidden && (!sources.account.at || Date.now() - sources.account.at > REFRESH)) refresh(); });
