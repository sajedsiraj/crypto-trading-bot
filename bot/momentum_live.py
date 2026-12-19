"""Live loop for the daily time-series momentum bot (v2).

What changed from v1, and why (see docs in bot/momentum_strategy.py and the
"AI traders and risk reward evidence" research report):
- v1 re-evaluated a rolling 24h return on 15-minute candles every 15
  minutes, so it flipped in and out of positions many times a day (10 fills
  in 16 hours on its first day). The academic result is for *daily* signals
  traded rarely. v2 rebalances once per UTC day, on closed daily candles.
- v1 bought a fixed 23% of cash per signal and sat under the shared 3%
  stop, which ordinary daily crypto moves trigger. v2 sizes each coin by
  volatility toward a portfolio volatility target and exits when the trend
  turns off, keeping only a wide volatility-scaled protective stop.
- v1 passed every signal through the LLM council; the evidence is that LLM
  judgments add market exposure, not skill, and aren't reproducible, so v2
  is fully rule-based (and costs nothing to run).
- Trades only happen when a position is far enough from its target
  (rebalance buffer), to keep fees down.

The workflow still runs every 15 minutes: each run checks the protective
stops, and the first run after 00:00 UTC does the daily rebalance.
"""
import time
from datetime import datetime, timezone
from pathlib import Path

from .data import get_exchange, fetch_ohlcv_df
from .momentum_strategy import target_weights, trend_score, realized_vol, protective_stop_price
from .dashboard import write_snapshot
from .live import load_or_init_portfolio, save_state
from .benchmark import ensure_benchmark


def _rebalance(portfolio, closes_by_symbol, prices, s, now_ts):
    """Move every symbol toward its target weight. Returns per-symbol
    (action, reason, target_weight)."""
    weights = target_weights(
        closes_by_symbol, tuple(s["lookbacks_days"]), s["vol_window_days"],
        s["target_portfolio_vol"], s["max_weight_per_symbol"],
    )
    equity = portfolio.equity(prices)
    plan = {}
    orders = []
    for symbol, w in weights.items():
        price = prices[symbol]
        qty, _ = portfolio.position_for(symbol)
        current = qty * price
        target = w * equity
        diff = target - current
        score = trend_score(closes_by_symbol[symbol], tuple(s["lookbacks_days"]))
        trend_txt = f"Trend is up on {score:.0%} of the 20/50/100/200-day lookbacks"
        if w == 0 and qty > 0:
            orders.append(("sell", symbol, qty))
            plan[symbol] = ("sold", f"{trend_txt}, so the bot exits to cash.", w)
        elif w == 0:
            plan[symbol] = ("hold", f"{trend_txt}; staying in cash.", w)
        elif abs(diff) >= s["min_trade_usd"] and abs(diff) > s["rebalance_buffer"] * max(target, current):
            if diff > 0:
                orders.append(("buy", symbol, diff))
                plan[symbol] = ("bought" if qty == 0 else "added",
                                f"{trend_txt}; target weight {w:.1%} of equity.", w)
            else:
                orders.append(("sell", symbol, -diff / price))
                plan[symbol] = ("trimmed", f"{trend_txt}; target weight cut to {w:.1%} of equity.", w)
        else:
            plan[symbol] = ("hold", f"{trend_txt}; already near its {w:.1%} target weight.", w)

    # Sells first so their cash is available for buys.
    for side, symbol, amount in sorted(orders, key=lambda o: o[0] != "sell"):
        if side == "sell":
            portfolio.sell_qty(now_ts, prices[symbol], amount, reason="momentum_rebalance", symbol=symbol)
        else:
            portfolio.buy_value(now_ts, prices[symbol], amount, reason="momentum_rebalance", symbol=symbol)
    return plan


def run_live_momentum(cfg: dict, max_iterations: int | None = None):
    exchange = get_exchange(cfg["exchange"])
    symbols = cfg.get("symbols") or [cfg["symbol"]]
    primary_symbol = symbols[0]
    s = cfg["momentum"]
    state_path = Path(s["state_file"])
    snapshot_path = Path(s["snapshot_file"])
    poll_seconds = cfg["live"]["poll_seconds"]
    history_days = max(s["lookbacks_days"]) + s["vol_window_days"] + 10

    portfolio = load_or_init_portfolio(state_path, cfg, primary_symbol)
    ensure_benchmark(portfolio, exchange, snapshot_path)

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        dfs, prices, closes = {}, {}, {}
        for symbol in symbols:
            df = fetch_ohlcv_df(exchange, symbol, s["timeframe"], limit=history_days)
            dfs[symbol] = df
            prices[symbol] = float(df.iloc[-1]["close"])          # forming candle = latest price
            closes[symbol] = [float(c) for c in df["close"].iloc[:-1]]  # closed daily candles only

        now = datetime.now(timezone.utc)
        now_ts = now.strftime("%Y-%m-%d %H:%M:%S")
        today = now.strftime("%Y-%m-%d")
        portfolio.roll_day(today, portfolio.equity(prices))

        # 1) Protective stops, every run.
        stopped = portfolio.meta.setdefault("stopped_today", {})
        per_symbol = {}
        for symbol in symbols:
            qty, entry = portfolio.position_for(symbol)
            stop = protective_stop_price(entry, closes[symbol], s["vol_window_days"], s["stop_vol_multiple"]) if qty > 0 else None
            if stop is not None and prices[symbol] <= stop:
                portfolio.sell_qty(now_ts, prices[symbol], qty, reason="protective_stop", symbol=symbol)
                stopped[symbol] = today
                per_symbol[symbol] = ("stop_loss", f"Price fell below the wide protective stop ({stop:,.4g}); "
                                      "no re-entry until the next daily rebalance.", None)

        # 2) Daily rebalance, first run of each UTC day.
        if portfolio.meta.get("last_rebalance_date") != today:
            plan = _rebalance(portfolio, closes, prices, s, now_ts)
            portfolio.meta["last_rebalance_date"] = today
            portfolio.meta["stopped_today"] = {}
            portfolio.meta["target_weights"] = {sym: p[2] for sym, p in plan.items()}
            for symbol, p in plan.items():
                per_symbol.setdefault(symbol, p)
        else:
            for symbol in symbols:
                w = portfolio.meta.get("target_weights", {}).get(symbol)
                per_symbol.setdefault(symbol, (
                    "hold", f"Waiting for the next daily rebalance after 00:00 UTC"
                    + (f" (target weight {w:.1%})." if isinstance(w, (int, float)) else "."), w))

        snapshot_rows = {}
        for symbol in symbols:
            action, reason, _w = per_symbol[symbol]
            signal = {"bought": "buy", "added": "buy", "sold": "sell", "trimmed": "sell",
                      "stop_loss": "sell"}.get(action, "hold")
            vol = realized_vol(closes[symbol], s["vol_window_days"])
            snapshot_rows[symbol] = {
                "decision": {"signal": signal, "action": action, "reason": reason},
                "transcript": [], "approved": None,
                "candle": dfs[symbol].iloc[-2],
                "current_price": prices[symbol],
            }
            qty, _ = portfolio.position_for(symbol)
            print(f"[{now_ts}] {symbol} price={prices[symbol]:,.4f} position={qty:.6f} "
                  f"vol={'n/a' if vol is None else f'{vol:.0%}'} -> {action}: {reason}")

        save_state(state_path, portfolio)
        try:
            write_snapshot(snapshot_path, portfolio=portfolio, cfg=cfg, per_symbol=snapshot_rows,
                           primary_symbol=primary_symbol, prices=prices)
        except (OSError, TypeError, ValueError) as error:
            print(f"Momentum dashboard snapshot unavailable: {error}")

        equity = portfolio.equity(prices)
        print(f"  Momentum total equity=${equity:,.2f}  cash=${portfolio.cash:,.2f}")

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
