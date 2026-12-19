"""Live loop for the funding-rate carry bot.

Unlike the project's other bots, this one trades two legs per position: a
real spot holding (long) plus a simulated short perpetual-futures position
that exists only in this bot's own bookkeeping (no perpetual-futures
account is ever opened or needed -- it's cash-settled funding + price P&L
computed from public Kraken Futures market data).

The spot leg is tracked with the project's ordinary `PaperPortfolio`
(bot/portfolio.py) -- same `buy`/`sell`/`equity` methods every other bot
uses, so this bot's state.json stays compatible with the dashboard's
generic account-metrics code. The short-perp leg's running P&L and the
funding collected so far are marked to market into `portfolio.cash`
*every* check (see `_mark_to_market` below), so `portfolio.equity()`
already reflects both legs without any change to PaperPortfolio itself --
only an extra `carry` dict, saved alongside the normal state fields, tracks
the perp leg's own entry price and running totals between checks.

One consequence of folding the perp P&L and funding into cash continuously
instead of into the trade's recorded price: the dashboard's generic
closed-trade win/loss reconstruction (which works purely from each trade's
buy/sell price) will under-count this bot's real edge, since the funding
collected along the way isn't visible in the spot leg's price alone. The
bot's `equity` and `total P&L` numbers are unaffected and are the ones to
trust for this bot -- they come from `cash`, which already includes
everything.
"""
import json
import time
from pathlib import Path

from .data import (
    get_exchange, fetch_ohlcv_df,
    fetch_kraken_futures_funding_history, fetch_kraken_futures_mark_price,
)
from .funding_carry_strategy import generate_signal
from .portfolio import PaperPortfolio
from .dashboard import write_snapshot
from .benchmark import ensure_benchmark


def _load(state_path: Path, cfg: dict, primary_symbol: str):
    r = cfg["risk"]
    kwargs = dict(
        position_size_pct=r["position_size_pct"],
        stop_loss_pct=r["stop_loss_pct"],
        taker_fee_pct=r["taker_fee_pct"],
        primary_symbol=primary_symbol,
    )
    carry = {}
    if state_path.exists():
        data = json.loads(state_path.read_text())
        carry = data.get("carry", {})
        portfolio = PaperPortfolio.from_dict(data, **kwargs)
    else:
        portfolio = PaperPortfolio(cash=r["initial_balance_usd"], **kwargs)
    return portfolio, carry


def _save(state_path: Path, portfolio: PaperPortfolio, carry: dict):
    data = portfolio.to_dict()
    data["carry"] = carry
    state_path.write_text(json.dumps(data, indent=2, default=str))


def _mark_to_market(carry: dict, portfolio: PaperPortfolio, symbol: str,
                     perp_price: float, funding_rate: float, now_ts):
    """Called every check while `symbol` has an open carry position: fold
    the short perp leg's price P&L and the funding accrued since the last
    check straight into `portfolio.cash`, so equity() stays correct without
    any change to PaperPortfolio itself."""
    qty, _ = portfolio.position_for(symbol)
    entry = carry.get(symbol)
    if qty <= 0 or entry is None:
        return

    new_perp_pnl = qty * (entry["perp_entry"] - perp_price)
    portfolio.cash += new_perp_pnl - entry.get("last_perp_pnl", 0.0)
    entry["last_perp_pnl"] = new_perp_pnl

    last_checked = entry.get("last_checked_at")
    hours = max(0.0, (now_ts - last_checked) / 3600) if last_checked is not None else 0.0
    funding_amount = funding_rate * qty * perp_price * hours
    # A fee-sized slice of the simulated perp notional, charged once on
    # open and once on close (mirrors the spot leg's taker fee), is not
    # modelled per-accrual here -- only the funding payments themselves.
    portfolio.cash += funding_amount
    entry["funding_collected"] = entry.get("funding_collected", 0.0) + funding_amount
    entry["last_checked_at"] = now_ts


def _decide_and_trade(symbol, perp_symbol, df, portfolio, carry, cfg, prices, now_ts):
    s = cfg["funding_carry"]
    current_price = prices[symbol]
    latest_closed = df.iloc[-2]

    rate_history = fetch_kraken_futures_funding_history(perp_symbol, s["funding_window"] + 1)
    perp_price = fetch_kraken_futures_mark_price(perp_symbol)

    in_position = portfolio.in_position(symbol)
    if in_position:
        _mark_to_market(carry, portfolio, symbol, perp_price, rate_history[-1], now_ts)

    action, zscore = generate_signal(
        rate_history, in_position, s["entry_zscore"], s["exit_zscore"], s["funding_window"],
    )
    decision = {
        "signal": action, "action": "hold",
        "reason": "Funding is within its normal range (no elevated z-score)." if zscore is not None
        else "Not enough funding-rate history yet.",
    }

    if action == "open" and not in_position:
        portfolio.buy(latest_closed["timestamp"], current_price, reason="funding_elevated", symbol=symbol)
        carry[symbol] = {
            "perp_entry": perp_price, "last_perp_pnl": 0.0,
            "funding_collected": 0.0, "last_checked_at": now_ts,
            "entry_zscore": zscore,
        }
        decision.update(action="opened", reason=f"Funding z-score {zscore:.2f} is unusually elevated -- "
                                                  "long spot, short perp to collect it.")
    elif action == "close" and in_position:
        portfolio.sell(latest_closed["timestamp"], current_price,
                        reason="funding_reverted" if rate_history[-1] >= 0 else "funding_flipped",
                        symbol=symbol)
        carry.pop(symbol, None)
        decision.update(action="closed", reason=f"Funding z-score {zscore:.2f} reverted (or flipped sign) -- "
                                                  "closing the carry position.")
    elif in_position:
        decision.update(action="holding", reason=f"Still collecting funding (z-score {zscore:.2f}).")

    return decision, latest_closed


def run_live_funding_carry(cfg: dict, max_iterations: int | None = None):
    """Two-symbol (BTC/ETH only -- see config.yaml's comment on why) paper
    loop for the funding-rate carry bot. No council review: the council's
    stop/target/risk-reward framing was built for directional spot trades,
    which this delta-neutral strategy isn't."""
    exchange = get_exchange(cfg["exchange"])
    s = cfg["funding_carry"]
    symbols = s["symbols"]
    primary_symbol = symbols[0]
    timeframe = cfg["timeframe"]
    state_path = Path(s["state_file"])
    poll_seconds = cfg["live"]["poll_seconds"]

    portfolio, carry = _load(state_path, cfg, primary_symbol)
    ensure_benchmark(portfolio, exchange, Path(s["snapshot_file"]))

    iterations = 0
    while max_iterations is None or iterations < max_iterations:
        now_ts = time.time()
        dfs = {}
        prices = {}
        for symbol in symbols:
            dfs[symbol] = fetch_ohlcv_df(exchange, symbol, timeframe, limit=5)
            prices[symbol] = dfs[symbol].iloc[-1]["close"]

        today = str(dfs[primary_symbol].iloc[-1]["timestamp"].date())
        portfolio.roll_day(today, portfolio.equity(prices))

        per_symbol = {}
        for symbol in symbols:
            perp_symbol = s["perp_symbols"][symbol]
            decision, latest_closed = _decide_and_trade(
                symbol, perp_symbol, dfs[symbol], portfolio, carry, cfg, prices, now_ts,
            )
            per_symbol[symbol] = {
                "decision": decision, "transcript": [], "approved": None,
                "candle": latest_closed, "current_price": prices[symbol],
            }

        _save(state_path, portfolio, carry)
        try:
            write_snapshot(
                Path(s["snapshot_file"]),
                portfolio=portfolio, cfg=cfg, per_symbol=per_symbol,
                primary_symbol=primary_symbol, prices=prices,
            )
        except (OSError, TypeError, ValueError) as error:
            print(f"Funding-carry dashboard snapshot unavailable: {error}")

        equity = portfolio.equity(prices)
        for symbol in symbols:
            qty, _ = portfolio.position_for(symbol)
            print(f"[{dfs[symbol].iloc[-1]['timestamp']}] {symbol} price={prices[symbol]:,.2f} position={qty:.6f}")
        print(f"  Funding-carry total equity=${equity:,.2f}  cash=${portfolio.cash:,.2f}")

        iterations += 1
        if max_iterations is None or iterations < max_iterations:
            time.sleep(poll_seconds)
