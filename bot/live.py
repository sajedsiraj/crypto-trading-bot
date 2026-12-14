import json
import time
from pathlib import Path

from .data import get_exchange, fetch_ohlcv_df
from .strategy import add_indicators, generate_signal
from .portfolio import PaperPortfolio
from .council import run_council, print_transcript


def load_or_init_portfolio(state_path: Path, cfg: dict) -> PaperPortfolio:
    r = cfg["risk"]
    kwargs = dict(
        position_size_pct=r["position_size_pct"],
        stop_loss_pct=r["stop_loss_pct"],
        taker_fee_pct=r["taker_fee_pct"],
    )
    if state_path.exists():
        data = json.loads(state_path.read_text())
        return PaperPortfolio.from_dict(data, **kwargs)
    return PaperPortfolio(cash=r["initial_balance_usd"], **kwargs)


def save_state(state_path: Path, portfolio: PaperPortfolio):
    state_path.write_text(json.dumps(portfolio.to_dict(), indent=2, default=str))


def run_live_paper(cfg: dict, max_iterations: int | None = None):
    """Poll the exchange for new candles and trade the SMA/RSI signal on paper.

    This never sends a real order. It only reads public market data and
    simulates fills locally, persisting state to disk between runs.
    """
    exchange = get_exchange(cfg["exchange"])
    symbol = cfg["symbol"]
    timeframe = cfg["timeframe"]
    s = cfg["strategy"]
    r = cfg["risk"]
    council_enabled = cfg["council"]["enabled"]
    state_path = Path(cfg["live"]["state_file"])
    poll_seconds = cfg["live"]["poll_seconds"]

    portfolio = load_or_init_portfolio(state_path, cfg)
    last_seen_ts = None

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        lookback = max(s["sma_long"], s["rsi_period"]) + 25
        df = fetch_ohlcv_df(exchange, symbol, timeframe, limit=lookback)
        df = add_indicators(df, s["sma_short"], s["sma_long"], s["rsi_period"])

        latest_closed = df.iloc[-2]
        prev = df.iloc[-3]
        current_price = df.iloc[-1]["close"]
        today = str(df.iloc[-1]["timestamp"].date())

        portfolio.roll_day(today, portfolio.equity(current_price))
        portfolio.check_stop_loss(df.iloc[-1]["timestamp"], current_price)

        if latest_closed["timestamp"] != last_seen_ts:
            signal = generate_signal(latest_closed, prev, s["rsi_buy_max"], s["rsi_sell_min"])
            if signal in ("buy", "sell"):
                entry_price = latest_closed["close"]
                stop_price = entry_price * (1 - r["stop_loss_pct"])
                resistance = df["high"].iloc[:-1].tail(20).max()
                target_price = max(resistance, entry_price * (1 + r["stop_loss_pct"] * r["min_risk_reward"]))

                approved = True
                if council_enabled:
                    print(f"\n[{latest_closed['timestamp']}] Trading Desk reviewing a {signal.upper()} signal on {symbol}:")
                    approved, transcript = run_council(
                        signal, df.iloc[:-1], entry_price, stop_price, target_price, cfg,
                        portfolio.daily_drawdown_pct(portfolio.equity(current_price)),
                    )
                    print_transcript(transcript)

                if signal == "buy" and approved:
                    portfolio.buy(latest_closed["timestamp"], entry_price)
                elif signal == "sell":
                    portfolio.sell(latest_closed["timestamp"], entry_price)
            last_seen_ts = latest_closed["timestamp"]

        save_state(state_path, portfolio)
        equity = portfolio.equity(current_price)
        print(
            f"[{df.iloc[-1]['timestamp']}] {symbol} price={current_price:,.2f} "
            f"equity=${equity:,.2f} cash=${portfolio.cash:,.2f} "
            f"position={portfolio.position_qty:.6f}"
        )

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
