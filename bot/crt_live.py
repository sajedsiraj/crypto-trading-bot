import time
from pathlib import Path

from .data import get_exchange, fetch_ohlcv_df
from .crt_strategy import generate_signal
from .council import run_council, print_transcript
from .dashboard import write_snapshot
from .live import load_or_init_portfolio, save_state


def _range_minutes(timeframe: str) -> int:
    if timeframe.endswith("m"):
        return int(timeframe[:-1])
    if timeframe.endswith("h"):
        return int(timeframe[:-1]) * 60
    raise ValueError(f"Unsupported CRT range timeframe: {timeframe!r}")


def _decide_and_trade(symbol, df_range, df_entry, portfolio, cfg, prices, council_enabled, range_minutes):
    """Evaluate one symbol's latest closed entry candle for a CRT sweep-and-
    reclaim signal and act on it. Mirrors live.py's _decide_and_trade, but
    the signal comes from crt_strategy.generate_signal, which checks the
    finer entry candles against the previous closed range candle."""
    s = cfg["crt"]
    r = cfg["risk"]
    current_price = prices[symbol]
    latest_closed = df_entry.iloc[-2]

    before_trades = len(portfolio.trades)
    portfolio.check_stop_loss(df_entry.iloc[-1]["timestamp"], current_price, symbol=symbol)
    stop_executed = len(portfolio.trades) > before_trades

    signal, zone = generate_signal(df_range, df_entry, range_minutes, s["min_sweep_pct"])
    decision = {
        "signal": signal, "action": "hold",
        "reason": "No swept-and-reclaimed range on the last closed candle.",
    }
    transcript = []
    approved = None

    if signal in ("buy", "sell"):
        entry_price = latest_closed["close"]
        stop_price = entry_price * (1 - r["stop_loss_pct"])
        resistance = df_entry["high"].iloc[:-1].tail(20).max()
        target_price = max(resistance, entry_price * (1 + r["stop_loss_pct"] * r["min_risk_reward"]))
        zone_desc = f"${zone['range_low']:,.2f}-${zone['range_high']:,.2f}" if zone else "the prior range"

        approved = True
        if council_enabled:
            print(f"\n[{latest_closed['timestamp']}] CRT bot reviewing a {signal.upper()} signal on {symbol}:")
            approved, transcript = run_council(
                signal, df_entry.iloc[:-1], entry_price, stop_price, target_price, cfg,
                portfolio.daily_drawdown_pct(portfolio.equity(prices)),
                symbol=symbol,
            )
            print_transcript(transcript)

        if signal == "buy" and approved:
            was_in_position = portfolio.in_position(symbol)
            portfolio.buy(latest_closed["timestamp"], entry_price, reason="crt_reclaim", symbol=symbol)
            decision.update(
                action="already_positioned" if was_in_position else "bought",
                reason="The bot buys only when there’s no open position." if was_in_position
                else f"Price swept below and reclaimed the range at {zone_desc}.",
            )
        elif signal == "sell":
            was_in_position = portfolio.in_position(symbol)
            portfolio.sell(latest_closed["timestamp"], entry_price, reason="crt_reclaim", symbol=symbol)
            decision.update(
                action="sold" if was_in_position else "no_position",
                reason=f"Price swept above and was rejected back into the range at {zone_desc}." if was_in_position
                else "The bot received a sell signal with nothing to sell.",
            )
        else:
            decision.update(action="blocked", reason="The trade review blocked this buy. See Strategy for details.")

    if stop_executed:
        decision["reason"] = "The price hit the stop loss. " + decision["reason"]
        if decision["action"] in ("hold", "no_position"):
            decision["action"] = "stop_loss"

    return decision, transcript, approved, latest_closed


def run_live_crt(cfg: dict, max_iterations: int | None = None):
    """Same shared-cash-pool, multi-symbol paper-trading loop as
    live.run_live_paper, but trades Candle Range Theory sweeps (the previous
    closed range candle vs. finer entry candles) instead of SMA/RSI, kept in
    its own state file so all three bots can be compared side by side."""
    exchange = get_exchange(cfg["exchange"])
    symbols = cfg.get("symbols") or [cfg["symbol"]]
    primary_symbol = symbols[0]
    range_timeframe = cfg["timeframe"]
    range_minutes = _range_minutes(range_timeframe)
    s = cfg["crt"]
    entry_timeframe = s["entry_timeframe"]
    council_enabled = cfg["council"]["enabled"]
    state_path = Path(s["state_file"])
    poll_seconds = cfg["live"]["poll_seconds"]

    portfolio = load_or_init_portfolio(state_path, cfg, primary_symbol)

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        range_dfs, entry_dfs, prices = {}, {}, {}
        for symbol in symbols:
            range_full = fetch_ohlcv_df(exchange, symbol, range_timeframe, limit=s["lookback_candles"])
            range_dfs[symbol] = range_full.iloc[:-1]  # drop the still-forming range candle
            entry_dfs[symbol] = fetch_ohlcv_df(exchange, symbol, entry_timeframe, limit=s["lookback_candles"])
            prices[symbol] = entry_dfs[symbol].iloc[-1]["close"]

        today = str(entry_dfs[primary_symbol].iloc[-1]["timestamp"].date())
        portfolio.roll_day(today, portfolio.equity(prices))

        per_symbol = {}
        for symbol in symbols:
            decision, transcript, approved, latest_closed = _decide_and_trade(
                symbol, range_dfs[symbol], entry_dfs[symbol], portfolio, cfg, prices,
                council_enabled, range_minutes,
            )
            per_symbol[symbol] = {
                "decision": decision, "transcript": transcript,
                "approved": approved, "candle": latest_closed,
                "current_price": prices[symbol],
            }

        save_state(state_path, portfolio)
        try:
            write_snapshot(
                Path(s["snapshot_file"]),
                portfolio=portfolio, cfg=cfg, per_symbol=per_symbol,
                primary_symbol=primary_symbol, prices=prices,
            )
        except (OSError, TypeError, ValueError) as error:
            print(f"CRT dashboard snapshot unavailable: {error}")

        equity = portfolio.equity(prices)
        for symbol in symbols:
            qty, _ = portfolio.position_for(symbol)
            print(f"[{entry_dfs[symbol].iloc[-1]['timestamp']}] {symbol} price={prices[symbol]:,.2f} position={qty:.6f}")
        print(f"  CRT total equity=${equity:,.2f}  cash=${portfolio.cash:,.2f}")

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
