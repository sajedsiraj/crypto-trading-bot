import time
from pathlib import Path

from .data import get_exchange, fetch_ohlcv_df
from .momentum_strategy import generate_signal
from .council import run_council, print_transcript
from .dashboard import write_snapshot
from .live import load_or_init_portfolio, save_state


def _decide_and_trade(symbol, df, portfolio, cfg, prices, council_enabled):
    """Evaluate one symbol's latest closed candle for a TSMOM signal and act
    on it. Mirrors ifvg_live.py's _decide_and_trade -- the signal comes from
    the trailing-return sign (momentum_strategy.generate_signal) instead of
    an invalidated-FVG retest."""
    s = cfg["momentum"]
    r = cfg["risk"]
    current_price = prices[symbol]
    latest_closed = df.iloc[-2]

    before_trades = len(portfolio.trades)
    portfolio.check_stop_loss(df.iloc[-1]["timestamp"], current_price, symbol=symbol)
    stop_executed = len(portfolio.trades) > before_trades

    signal = generate_signal(df, s["lookback_candles"], s["min_momentum_pct"])
    decision = {
        "signal": signal, "action": "hold",
        "reason": "The trailing return is inside the no-trade deadband.",
    }
    transcript = []
    approved = None

    if signal in ("buy", "sell"):
        entry_price = latest_closed["close"]
        stop_price = entry_price * (1 - r["stop_loss_pct"])
        resistance = df["high"].iloc[:-1].tail(20).max()
        target_price = max(resistance, entry_price * (1 + r["stop_loss_pct"] * r["min_risk_reward"]))

        approved = True
        if council_enabled:
            print(f"\n[{latest_closed['timestamp']}] Momentum bot reviewing a {signal.upper()} signal on {symbol}:")
            approved, transcript = run_council(
                signal, df.iloc[:-1], entry_price, stop_price, target_price, cfg,
                portfolio.daily_drawdown_pct(portfolio.equity(prices)),
                symbol=symbol,
            )
            print_transcript(transcript)

        if signal == "buy" and approved:
            was_in_position = portfolio.in_position(symbol)
            portfolio.buy(latest_closed["timestamp"], entry_price, reason="momentum", symbol=symbol)
            decision.update(
                action="already_positioned" if was_in_position else "bought",
                reason="The bot buys only when there’s no open position." if was_in_position
                else "The trailing return turned positive beyond the deadband.",
            )
        elif signal == "sell":
            was_in_position = portfolio.in_position(symbol)
            portfolio.sell(latest_closed["timestamp"], entry_price, reason="momentum", symbol=symbol)
            decision.update(
                action="sold" if was_in_position else "no_position",
                reason="The trailing return turned negative beyond the deadband." if was_in_position
                else "The bot received a sell signal with nothing to sell.",
            )
        else:
            decision.update(action="blocked", reason="The trade review blocked this buy. See Strategy for details.")

    if stop_executed:
        decision["reason"] = "The price hit the stop loss. " + decision["reason"]
        if decision["action"] in ("hold", "no_position"):
            decision["action"] = "stop_loss"

    return decision, transcript, approved, latest_closed


def run_live_momentum(cfg: dict, max_iterations: int | None = None):
    """Same shared-cash-pool, multi-symbol paper-trading loop as
    live.run_live_paper, but entries/exits come from time-series momentum
    instead of SMA/RSI, and state is kept in its own file so it can be
    compared side by side with the other bots."""
    exchange = get_exchange(cfg["exchange"])
    symbols = cfg.get("symbols") or [cfg["symbol"]]
    primary_symbol = symbols[0]
    timeframe = cfg["timeframe"]
    s = cfg["momentum"]
    council_enabled = cfg["council"]["enabled"]
    state_path = Path(s["state_file"])
    poll_seconds = cfg["live"]["poll_seconds"]

    portfolio = load_or_init_portfolio(state_path, cfg, primary_symbol)

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        lookback = s["lookback_candles"] + 5
        dfs = {}
        prices = {}
        for symbol in symbols:
            dfs[symbol] = fetch_ohlcv_df(exchange, symbol, timeframe, limit=lookback)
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
            print(f"Momentum dashboard snapshot unavailable: {error}")

        equity = portfolio.equity(prices)
        for symbol in symbols:
            qty, _ = portfolio.position_for(symbol)
            print(f"[{dfs[symbol].iloc[-1]['timestamp']}] {symbol} price={prices[symbol]:,.2f} position={qty:.6f}")
        print(f"  Momentum total equity=${equity:,.2f}  cash=${portfolio.cash:,.2f}")

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
