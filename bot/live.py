import json
import time
from pathlib import Path

from .data import get_exchange, fetch_ohlcv_df
from .strategy import add_indicators, generate_signal
from .portfolio import PaperPortfolio
from .council import run_council, print_transcript
from .dashboard import write_snapshot
from .benchmark import ensure_benchmark


def load_or_init_portfolio(state_path: Path, cfg: dict, primary_symbol: str) -> PaperPortfolio:
    r = cfg["risk"]
    kwargs = dict(
        position_size_pct=r["position_size_pct"],
        stop_loss_pct=r["stop_loss_pct"],
        taker_fee_pct=r["taker_fee_pct"],
        primary_symbol=primary_symbol,
    )
    if state_path.exists():
        data = json.loads(state_path.read_text())
        return PaperPortfolio.from_dict(data, **kwargs)
    return PaperPortfolio(cash=r["initial_balance_usd"], **kwargs)


def save_state(state_path: Path, portfolio: PaperPortfolio):
    state_path.write_text(json.dumps(portfolio.to_dict(), indent=2, default=str))


def _decide_and_trade(symbol, df, portfolio, cfg, prices, last_seen_ts, council_enabled):
    """Evaluate one symbol's latest closed candle and act on it. Returns
    (decision dict, transcript, approved, latest_closed row) for the dashboard."""
    s = cfg["strategy"]
    r = cfg["risk"]

    latest_closed = df.iloc[-2]
    prev = df.iloc[-3]
    current_price = prices[symbol]

    before_trades = len(portfolio.trades)
    portfolio.check_stop_loss(df.iloc[-1]["timestamp"], current_price, symbol=symbol)
    stop_executed = len(portfolio.trades) > before_trades

    decision = {
        "signal": "hold", "action": "no_new_candle",
        "reason": "Waiting for the next candle to close.",
    }
    transcript = []
    approved = None

    if latest_closed["timestamp"] != last_seen_ts.get(symbol):
        signal = generate_signal(latest_closed, prev, s["rsi_buy_max"], s["rsi_sell_min"])
        decision = {
            "signal": signal, "action": "hold",
            "reason": "The last candle didn’t meet the SMA and RSI conditions.",
        }
        if signal in ("buy", "sell"):
            entry_price = latest_closed["close"]
            stop_price = entry_price * (1 - r["stop_loss_pct"])
            resistance = df["high"].iloc[:-1].tail(20).max()
            # The real nearby target: recent resistance. (It used to be floored at
            # entry + stop*min_risk_reward, which made the reward/risk check
            # impossible to fail.)
            target_price = resistance

            approved = True
            if council_enabled:
                print(f"\n[{latest_closed['timestamp']}] Trading Desk reviewing a {signal.upper()} signal on {symbol}:")
                approved, transcript = run_council(
                    signal, df.iloc[:-1], entry_price, stop_price, target_price, cfg,
                    portfolio.daily_drawdown_pct(portfolio.equity(prices)),
                    symbol=symbol,
                )
                print_transcript(transcript)

            if signal == "buy" and approved:
                was_in_position = portfolio.in_position(symbol)
                portfolio.buy(latest_closed["timestamp"], entry_price, symbol=symbol)
                decision.update(
                    action="already_positioned" if was_in_position else "bought",
                    reason="The bot buys only when there’s no open position." if was_in_position
                    else "The moving averages crossed up and RSI was below the buy threshold.",
                )
            elif signal == "sell":
                was_in_position = portfolio.in_position(symbol)
                portfolio.sell(latest_closed["timestamp"], entry_price, symbol=symbol)
                decision.update(
                    action="sold" if was_in_position else "no_position",
                    reason="The moving averages crossed down and RSI was above the sell threshold." if was_in_position
                    else "The bot received a sell signal with nothing to sell.",
                )
            else:
                decision.update(action="blocked", reason="The trade review blocked this buy. See Strategy for details.")
        last_seen_ts[symbol] = latest_closed["timestamp"]

    if stop_executed:
        decision["reason"] = "The price hit the stop loss. " + decision["reason"]
        if decision["action"] in ("hold", "no_new_candle", "no_position"):
            decision["action"] = "stop_loss"

    return decision, transcript, approved, latest_closed


def run_live_paper(cfg: dict, max_iterations: int | None = None):
    """Poll the exchange for new candles, across every configured symbol, and
    trade the SMA/RSI signal on paper for each.

    This never sends a real order. It only reads public market data and
    simulates fills locally (one shared cash pool across symbols),
    persisting state to disk between runs.
    """
    exchange = get_exchange(cfg["exchange"])
    symbols = cfg.get("symbols") or [cfg["symbol"]]
    primary_symbol = symbols[0]
    timeframe = cfg["timeframe"]
    s = cfg["strategy"]
    council_enabled = cfg["council"]["enabled"]
    state_path = Path(cfg["live"]["state_file"])
    poll_seconds = cfg["live"]["poll_seconds"]

    portfolio = load_or_init_portfolio(state_path, cfg, primary_symbol)
    ensure_benchmark(portfolio, exchange, state_path.with_name("dashboard_snapshot.json"))
    last_seen_ts: dict = {}

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        lookback = max(s["sma_long"], s["rsi_period"]) + 25
        dfs = {}
        prices = {}
        for symbol in symbols:
            df = fetch_ohlcv_df(exchange, symbol, timeframe, limit=lookback)
            dfs[symbol] = add_indicators(df, s["sma_short"], s["sma_long"], s["rsi_period"])
            prices[symbol] = dfs[symbol].iloc[-1]["close"]

        today = str(dfs[primary_symbol].iloc[-1]["timestamp"].date())
        portfolio.roll_day(today, portfolio.equity(prices))

        per_symbol = {}
        for symbol in symbols:
            decision, transcript, approved, latest_closed = _decide_and_trade(
                symbol, dfs[symbol], portfolio, cfg, prices, last_seen_ts, council_enabled,
            )
            per_symbol[symbol] = {
                "decision": decision, "transcript": transcript,
                "approved": approved, "candle": latest_closed,
                "current_price": prices[symbol],
            }

        save_state(state_path, portfolio)
        try:
            write_snapshot(
                state_path.with_name("dashboard_snapshot.json"),
                portfolio=portfolio, cfg=cfg, per_symbol=per_symbol,
                primary_symbol=primary_symbol, prices=prices,
            )
        except (OSError, TypeError, ValueError) as error:
            print(f"Dashboard snapshot unavailable: {error}")

        equity = portfolio.equity(prices)
        for symbol in symbols:
            qty, _ = portfolio.position_for(symbol)
            print(f"[{dfs[symbol].iloc[-1]['timestamp']}] {symbol} price={prices[symbol]:,.2f} position={qty:.6f}")
        print(f"  total equity=${equity:,.2f}  cash=${portfolio.cash:,.2f}")

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
