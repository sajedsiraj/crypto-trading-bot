import pandas as pd

from .data import get_exchange, fetch_history_days
from .strategy import add_indicators, generate_signal
from .portfolio import PaperPortfolio


def run_backtest(cfg: dict) -> dict:
    exchange = get_exchange(cfg["exchange"])
    symbol = cfg["symbol"]
    timeframe = cfg["timeframe"]
    s = cfg["strategy"]
    r = cfg["risk"]

    df = fetch_history_days(exchange, symbol, timeframe, cfg["backtest"]["days"])
    df = add_indicators(df, s["sma_short"], s["sma_long"], s["rsi_period"])

    portfolio = PaperPortfolio(
        cash=r["initial_balance_usd"],
        position_size_pct=r["position_size_pct"],
        stop_loss_pct=r["stop_loss_pct"],
        taker_fee_pct=r["taker_fee_pct"],
    )

    equity_curve = []
    for i in range(1, len(df)):
        row, prev_row = df.iloc[i], df.iloc[i - 1]
        price = row["close"]

        portfolio.check_stop_loss(row["timestamp"], price)

        signal = generate_signal(row, prev_row, s["rsi_buy_max"], s["rsi_sell_min"])
        if signal == "buy":
            portfolio.buy(row["timestamp"], price)
        elif signal == "sell":
            portfolio.sell(row["timestamp"], price)

        equity_curve.append(portfolio.equity(price))

    final_price = df.iloc[-1]["close"]
    if portfolio.in_position():
        portfolio.sell(df.iloc[-1]["timestamp"], final_price, reason="end_of_backtest")

    initial_balance = r["initial_balance_usd"]
    final_equity = portfolio.cash
    buy_hold_qty = initial_balance / df.iloc[0]["close"]
    buy_hold_final = buy_hold_qty * final_price

    equity_series = pd.Series(equity_curve)
    running_max = equity_series.cummax()
    drawdown = (equity_series - running_max) / running_max
    max_drawdown_pct = drawdown.min() * 100 if len(drawdown) else 0.0

    sells = [t for t in portfolio.trades if t.side == "sell"]
    buys = [t for t in portfolio.trades if t.side == "buy"]
    wins = sum(
        1 for b, s_ in zip(buys, sells) if s_.price > b.price
    )

    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "days": cfg["backtest"]["days"],
        "candles": len(df),
        "initial_balance": initial_balance,
        "final_equity": final_equity,
        "return_pct": (final_equity / initial_balance - 1) * 100,
        "buy_hold_final": buy_hold_final,
        "buy_hold_return_pct": (buy_hold_final / initial_balance - 1) * 100,
        "num_trades": len(sells),
        "win_rate_pct": (wins / len(sells) * 100) if sells else 0.0,
        "max_drawdown_pct": max_drawdown_pct,
        "trades": portfolio.trades,
    }


def print_report(result: dict):
    print(f"\n=== Backtest: {result['symbol']} ({result['timeframe']}, {result['days']}d, {result['candles']} candles) ===")
    print(f"Initial balance:   ${result['initial_balance']:,.2f}")
    print(f"Final equity:      ${result['final_equity']:,.2f}  ({result['return_pct']:+.2f}%)")
    print(f"Buy & hold would be: ${result['buy_hold_final']:,.2f}  ({result['buy_hold_return_pct']:+.2f}%)")
    print(f"Trades:            {result['num_trades']}  (win rate: {result['win_rate_pct']:.1f}%)")
    print(f"Max drawdown:      {result['max_drawdown_pct']:.2f}%")
    print("\nTrade log (last 10):")
    for t in result["trades"][-10:]:
        print(f"  {t.timestamp}  {t.side:5s}  price={t.price:,.2f}  qty={t.qty:.6f}  ({t.reason})")
