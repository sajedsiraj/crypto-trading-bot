"""BTC buy-and-hold benchmark for every paper-trading bot.

A trading bot is only worth running if it beats simply buying BTC on the
day it started and holding it (or at least matches that return with smaller
drawdowns). Each bot records, once, the time it started and the BTC price at
that moment in `portfolio.meta["benchmark"]`; the dashboard then compares
each bot's return with BTC's return over the same period.
"""
import json
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd


def _start_time(portfolio, snapshot_path):
    """Best estimate of when this bot started: the earlier of its first
    recorded equity point and its first trade, else now."""
    candidates = []
    try:
        snap = json.loads(Path(snapshot_path).read_text())
        first = (snap.get("equity_history") or [{}])[0].get("at")
        if first:
            candidates.append(pd.Timestamp(first).tz_localize(None) if pd.Timestamp(first).tzinfo is None
                              else pd.Timestamp(first).tz_convert("UTC").tz_localize(None))
    except (OSError, ValueError, TypeError, AttributeError, IndexError):
        pass
    if portfolio.trades:
        try:
            candidates.append(pd.Timestamp(portfolio.trades[0].timestamp))
        except (ValueError, TypeError):
            pass
    if candidates:
        return min(candidates)
    return pd.Timestamp(datetime.now(timezone.utc)).tz_localize(None)


def ensure_benchmark(portfolio, exchange, snapshot_path, symbol="BTC/USD"):
    """Record the benchmark start once; afterwards a no-op. Never raises --
    a missing benchmark must not stop a bot from trading."""
    if portfolio.meta.get("benchmark"):
        return
    try:
        start = _start_time(portfolio, snapshot_path)
        since_ms = int(start.tz_localize("UTC").timestamp() * 1000)
        candles = exchange.fetch_ohlcv(symbol, timeframe="1h", since=since_ms, limit=2)
        if not candles:
            return
        portfolio.meta["benchmark"] = {
            "symbol": symbol,
            "start": start.isoformat(),
            "start_price": float(candles[0][1]),  # open of the hour the bot started
        }
    except Exception as error:  # network/exchange errors: try again next run
        print(f"Benchmark unavailable this run: {error}")
