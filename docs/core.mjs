export const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
export const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export function timestamp(value) {
  if (!value) return null;
  const normalized = typeof value === 'string' && /^\d{4}-\d\d-\d\d /.test(value)
    ? value.replace(' ', 'T') + (/[Zz]|[+-]\d\d:\d\d$/.test(value) ? '' : 'Z') : value;
  const n = new Date(normalized).getTime();
  return Number.isFinite(n) ? n : null;
}

export function accountMetrics(state, config, quote, snapshot, now = Date.now()) {
  if (!state || finite(state.cash) === null || finite(state.position_qty) === null || state.position_qty < 0) return null;
  const qty = state.position_qty;
  const quoteCurrent = quote && finite(quote.price) !== null && quote.price > 0 && now - quote.at < 600000;
  const snapshotAt = timestamp(snapshot?.updated_at);
  const snapshotMatches = snapshot?.portfolio && snapshot.portfolio.cash === state.cash && snapshot.portfolio.position_qty === qty;
  const snapshotPrice = snapshotMatches && finite(snapshot?.market?.price) > 0 ? snapshot.market.price : null;
  const price = quoteCurrent ? quote.price : snapshotPrice;
  const priceAt = quoteCurrent ? quote.at : snapshotAt;
  const positionValue = qty === 0 ? 0 : price === null ? null : qty * price;
  const equity = positionValue === null ? null : state.cash + positionValue;
  const initial = finite(config?.initial_balance_usd);
  const totalPnl = equity !== null && initial > 0 ? equity - initial : null;
  const dayCurrent = state.day_date === utcDay(now);
  const dayStart = finite(state.day_start_equity);
  const dayPnl = dayCurrent && dayStart > 0 && equity !== null ? equity - dayStart : null;
  const fee = finite(config?.taker_fee_pct);
  const entryCost = qty && state.entry_price > 0 && fee !== null && fee >= 0 && fee < 1 ? qty * state.entry_price / (1 - fee) : null;
  const unrealized = qty === 0 ? 0 : positionValue !== null && entryCost !== null ? positionValue - entryCost : null;
  return {
    cash: state.cash, qty, price, priceAt, priceCurrent: Boolean(quoteCurrent), equity, positionValue,
    totalPnl, totalPct: totalPnl !== null ? totalPnl / initial * 100 : null,
    dayPnl, dayPct: dayPnl !== null ? dayPnl / dayStart * 100 : null,
    dayCurrent, dayStart, unrealized,
    allocation: equity > 0 && positionValue !== null ? positionValue / equity * 100 : null,
    drawdown: dayPnl !== null ? Math.max(0, -dayPnl / dayStart * 100) : null,
    stop: qty > 0 && finite(config?.stop_loss_pct) !== null ? state.entry_price * (1 - config.stop_loss_pct) : null,
  };
}

export function tradeMetrics(trades = [], feeRate) {
  const knownFee = finite(feeRate) !== null && feeRate >= 0 && feeRate < 1;
  const fee = knownFee ? feeRate : 0;
  const lots = [];
  let fees = 0, realized = 0, wins = 0, closed = 0;
  const enriched = [];
  for (const t of trades) {
    if (finite(t.qty) === null || finite(t.price) === null || t.qty <= 0 || t.price <= 0 || !['buy', 'sell'].includes(t.side)) continue;
    const gross = t.qty * t.price;
    const tradeFee = t.side === 'buy' ? gross / (1 - fee) - gross : gross * fee;
    fees += tradeFee;
    let pnl = null;
    if (t.side === 'buy') lots.push({ qty: t.qty, cost: gross + tradeFee });
    else {
      let remaining = t.qty, cost = 0;
      while (remaining > 1e-10 && lots.length) {
        const lot = lots[0], consumed = Math.min(remaining, lot.qty), sliceCost = lot.cost * consumed / lot.qty;
        cost += sliceCost;
        remaining -= consumed; lot.qty -= consumed; lot.cost -= sliceCost;
        if (lot.qty < 1e-10) lots.shift();
      }
      if (remaining < 1e-10 && knownFee) {
        pnl = gross - tradeFee - cost; realized += pnl; closed++; if (pnl > 0) wins++;
      }
    }
    enriched.push({ ...t, gross, fee: knownFee ? tradeFee : null, pnl });
  }
  return { trades: enriched, fees: knownFee ? fees : null, realized: knownFee ? realized : null, wins, closed, winRate: closed ? wins / closed * 100 : null };
}

export function runnerHealth(runs, now = Date.now(), available = true) {
  if (!available) return { kind: 'muted', label: 'Status unavailable', detail: 'Run history could not be reached. Portfolio data is independent.' };
  const last = runs?.[0];
  if (!last) return { kind: 'muted', label: 'Awaiting first check', detail: 'No trading runs have been recorded yet.' };
  const at = timestamp(last.run_started_at || last.created_at);
  if (last.status !== 'completed') return { kind: 'blue', label: 'Check in progress', detail: 'The runner is checking the market. The portfolio updates after it completes.' };
  if (last.conclusion !== 'success') return { kind: 'red', label: 'Check needs attention', detail: `The latest run ${last.conclusion === 'failure' ? 'failed' : 'did not finish successfully'}. Open its log in Activity.` };
  if (at === null || now - at > 2.5 * 3600000) return { kind: 'amber', label: 'Check overdue', detail: 'The last successful check is older than the hourly schedule. Market prices can still update.' };
  return { kind: 'green', label: 'Runner healthy', detail: 'The latest check completed successfully. The bot evaluates hourly candles.' };
}

export function equityHistory(state, snapshot, metrics) {
  const points = new Map();
  for (const row of state?.daily_history || []) {
    if (/^\d{4}-\d\d-\d\d$/.test(row.date) && finite(row.end_equity) !== null) {
      points.set(row.date + 'T23:59:59Z', { at: Date.parse(row.date + 'T23:59:59Z'), value: row.end_equity });
    }
  }
  for (const row of snapshot?.equity_history || []) {
    const at = timestamp(row.at);
    if (at !== null && finite(row.equity) !== null) points.set(new Date(at).toISOString(), { at, value: row.equity });
  }
  if (metrics?.equity !== null && metrics?.equity !== undefined && (snapshot?.updated_at || metrics?.priceAt)) {
    const at = metrics.priceAt || timestamp(snapshot.updated_at);
    if (at !== null) points.set(new Date(at).toISOString(), { at, value: metrics.equity });
  }
  return [...points.values()].sort((a, b) => a.at - b.at);
}

export function csvCell(value) {
  let s = String(value ?? '');
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
