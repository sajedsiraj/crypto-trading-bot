import time
from pathlib import Path

from .data import get_exchange, fetch_ohlcv_df
from .ifvg_strategy import generate_signal
from .council import run_council, print_transcript
from .dashboard import write_snapshot
from .live import load_or_init_portfolio, save_state


def _decide_and_trade(symbol, df, portfolio, cfg, prices, council_enabled):
    """Evaluate one symbol's latest closed candle for an IFVG signal and act
    on it. Mirrors live.py's _decide_and_trade, but the signal itself comes
    from rescanning candle history for an invalidated-FVG retest rather than
    an SMA/RSI crossover -- see ifvg_strategy.generate_signal."""
    s = cfg["ifvg"]
    r = cfg["risk"]
    current_price = prices[symbol]
    latest_closed = df.iloc[-2]

    before_trades = len(portfolio.trades)
    portfolio.check_stop_loss(df.iloc[-1]["timestamp"], current_price, symbol=symbol)
    stop_executed = len(portfolio.trades) > before_trades

    signal, zone = generate_signal(df, s["min_gap_pct"], s["max_zone_age_candles"])
    decision = {
        "signal": signal, "action": "hold",
        "reason": "No invalidated FVG retest on the last closed candle.",
    }
    transcript = []
    approved = None

    if signal in ("buy", "sell"):
        entry_price = latest_closed["close"]
        stop_price = entry_price * (1 - r["stop_loss_pct"])
        resistance = df["high"].iloc[:-1].tail(20).max()
        target_price = max(resistance, entry_price * (1 + r["stop_loss_pct"] * r["min_risk_reward"]))
        zone_desc = f"${zone['low']:,.2f}-${zone['high']:,.2f}" if zone else "an invalidated zone"

        approved = True
        if council_enabled:
            print(f"\n[{latest_closed['timestamp']}] IFVG bot reviewing a {signal.upper()} signal on {symbol}:")
            approved, transcript = run_council(
                signal, df.iloc[:-1], entry_price, stop_price, target_price, cfg,
                portfolio.daily_drawdown_pct(portfolio.equity(prices)),
                symbol=symbol,
            )
            print_transcript(transcript)

        if signal == "buy" and approved:
            was_in_position = portfolio.in_position(symbol)
            portfolio.buy(latest_closed["timestamp"], entry_price, reason="ifvg_retest", symbol=symbol)
            decision.update(
                action="already_positioned" if was_in_position else "bought",
                reason="The bot buys only when there’s no open position." if was_in_position
                else f"A bullish IFVG retest held at {zone_desc}.",
            )
        elif signal == "sell":
            was_in_position = portfolio.in_position(symbol)
            portfolio.sell(latest_closed["timestamp"], entry_price, reason="ifvg_retest", symbol=symbol)
            decision.update(
                action="sold" if was_in_position else "no_position",
                reason=f"A bearish IFVG retest held at {zone_desc}." if was_in_position
                else "The bot received a sell signal with nothing to sell.",
            )
        else:
            decision.update(action="blocked", reason="The trade review blocked this buy. See Strategy for details.")

    if stop_executed:
        decision["reason"] = "The price hit the stop loss. " + decision["reason"]
        if decision["action"] in ("hold", "no_position"):
            decision["action"] = "stop_loss"

    return decision, transcript, approved, latest_closed


def run_live_ifvg(cfg: dict, max_iterations: int | None = None):
    """Same shared-cash-pool, multi-symbol paper-trading loop as
    live.run_live_paper, but entries/exits come from the IFVG strategy
    instead of SMA/RSI, and state is kept in its own file so the two bots
    can be compared side by side."""
    exchange = get_exchange(cfg["exchange"])
    symbols = cfg.get("symbols") or [cfg["symbol"]]
    primary_symbol = symbols[0]
    timeframe = cfg["timeframe"]
    s = cfg["ifvg"]
    council_enabled = cfg["council"]["enabled"]
    state_path = Path(s["state_file"])
    poll_seconds = cfg["live"]["poll_seconds"]

    portfolio = load_or_init_portfolio(state_path, cfg, primary_symbol)

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        dfs = {}
        prices = {}
        for symbol in symbols:
            dfs[symbol] = fetch_ohlcv_df(exchange, symbol, timeframe, limit=s["lookback_candles"])
            prices[symbol] = dfs[symbol].iloc[-1]["close"]

        today = str(dfs[primary_symbol].iloc[-1]["timestamp"].date())
        portfolio.roll_day(today, portfolio.equity(prices))

        per_symbol = {}
        for symbol in symbols:
            decision, transcript, approved, latest_closed = _decide_and_trade(
                symbol, dfs[symbol], portfolio, cfg, prices, council_enabled,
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
            print(f"IFVG dashboard snapshot unavailable: {error}")

        equity = portfolio.equity(prices)
        for symbol in symbols:
            qty, _ = portfolio.position_for(symbol)
            print(f"[{dfs[symbol].iloc[-1]['timestamp']}] {symbol} price={prices[symbol]:,.2f} position={qty:.6f}")
        print(f"  IFVG total equity=${equity:,.2f}  cash=${portfolio.cash:,.2f}")

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
