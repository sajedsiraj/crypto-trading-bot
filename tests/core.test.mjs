import test from 'node:test';
import assert from 'node:assert/strict';
import { accountMetrics, tradeMetrics, runnerHealth, equityHistory, csvCell, timestamp } from '../docs/core.mjs';
const now = Date.parse('2026-12-14T12:00:00Z');
const cfg = { initial_balance_usd: 10000, taker_fee_pct: .001, stop_loss_pct: .03 };
const state = { cash: 500, position_qty: .1, entry_price: 90000, day_date: '2026-12-14', day_start_equity: 10000 };
test('open equity uses current market price, never entry price', () => {
  const m = accountMetrics(state, cfg, { price: 100000, at: now }, null, now);
  assert.equal(m.equity, 10500); assert.equal(m.dayPnl, 500); assert.equal(m.totalPct, 5);
});
test('missing quote leaves open equity unknown, cash-only account is still valued', () => {
  assert.equal(accountMetrics(state, cfg, null, null, now).equity, null);
  assert.equal(accountMetrics({ ...state, position_qty: 0 }, cfg, null, null, now).equity, 500);
});
test('an old or mismatched snapshot cannot price the wrong account', () => {
  const snapshot = { updated_at: '2026-12-14T08:00:00Z', portfolio: { cash: 500, position_qty: .2 }, market: { price: 95000 } };
  assert.equal(accountMetrics(state, cfg, { price: 100000, at: now - 700000 }, snapshot, now).equity, null);
  snapshot.portfolio.position_qty = .1;
  const result = accountMetrics(state, cfg, null, snapshot, now);
  assert.equal(result.equity, 10000); assert.equal(result.priceCurrent, false);
});
test('previous-day baseline does not show a fabricated daily return', () => {
  const m = accountMetrics({ ...state, day_date: '2026-12-13' }, cfg, { price: 100000, at: now }, null, now);
  assert.equal(m.dayPnl, null); assert.equal(m.drawdown, null);
});
test('fill reconciliation matches simulator fees on both sides', () => {
  const fee = .001, spend = 9500, qty = spend * (1 - fee) / 100;
  const result = tradeMetrics([{ side: 'buy', price: 100, qty }, { side: 'sell', price: 110, qty }], fee);
  const proceeds = qty * 110 * (1 - fee);
  assert.ok(Math.abs(result.realized - (proceeds - spend)) < 1e-8);
  assert.ok(Math.abs(result.fees - (spend * fee + qty * 110 * fee)) < 1e-8);
  assert.equal(result.closed, 1); assert.equal(result.winRate, 100);
});
test('unmatched sells and open buys do not invent a win rate', () => {
  assert.equal(tradeMetrics([{ side: 'sell', price: 100, qty: 1 }], .001).winRate, null);
  assert.equal(tradeMetrics([{ side: 'buy', price: 100, qty: 1 }], .001).winRate, null);
});
test('stale success is overdue; failures and in-progress runs are distinct', () => {
  const last = { status: 'completed', conclusion: 'success', created_at: '2026-12-14T08:00:00Z' };
  assert.equal(runnerHealth([last], now).label, 'Check overdue');
  assert.equal(runnerHealth([{ ...last, conclusion: 'failure' }], now).kind, 'red');
  assert.equal(runnerHealth([{ ...last, status: 'in_progress' }], now).kind, 'blue');
  assert.equal(runnerHealth([], now, false).label, 'Status unavailable');
});
test('history does not create fabricated flat data before the first observation', () => {
  assert.deepEqual(equityHistory({ daily_history: [] }, null, { equity: 10000, priceAt: null }), []);
});
test('CSV escapes formulas, quotes, and newlines', () => {
  assert.equal(csvCell('=HYPERLINK("bad")'), '"\'=HYPERLINK(""bad"")"');
  assert.equal(csvCell('a,b\nc'), '"a,b\nc"');
  assert.equal(csvCell(-25.5), '"-25.5"');
});
test('naive bot timestamps are treated as UTC, invalid ones stay unknown', () => {
  assert.equal(timestamp('2026-12-14 12:00:00'), now);
  assert.equal(timestamp('not a time'), null);
});
