import json
import time
from urllib.request import urlopen

import pandas as pd
import ccxt


def get_exchange(exchange_id: str):
    exchange_class = getattr(ccxt, exchange_id)
    exchange = exchange_class({"enableRateLimit": True})
    # ccxt disables trust_env by default, so its requests Session ignores
    # HTTPS_PROXY; turn it back on so requests goes through this sandbox's
    # egress proxy.
    exchange.session.trust_env = True
    return exchange


def fetch_ohlcv_df(exchange, symbol: str, timeframe: str, limit: int = 500) -> pd.DataFrame:
    raw = exchange.fetch_ohlcv(symbol, timeframe=timeframe, limit=limit)
    df = pd.DataFrame(raw, columns=["timestamp", "open", "high", "low", "close", "volume"])
    df["timestamp"] = pd.to_datetime(df["timestamp"], unit="ms")
    return df


def fetch_history_days(exchange, symbol: str, timeframe: str, days: int) -> pd.DataFrame:
    """Page backwards through fetch_ohlcv to build `days` worth of history."""
    ms_per_candle = exchange.parse_timeframe(timeframe) * 1000
    total_candles_needed = int((days * 24 * 60 * 60 * 1000) / ms_per_candle) + 1
    since = exchange.milliseconds() - total_candles_needed * ms_per_candle

    all_rows = []
    while True:
        batch = exchange.fetch_ohlcv(symbol, timeframe=timeframe, since=since, limit=1000)
        if not batch:
            break
        all_rows.extend(batch)
        since = batch[-1][0] + ms_per_candle
        if since >= exchange.milliseconds():
            break
        time.sleep(exchange.rateLimit / 1000)

    df = pd.DataFrame(all_rows, columns=["timestamp", "open", "high", "low", "close", "volume"])
    df = df.drop_duplicates(subset="timestamp").reset_index(drop=True)
    df["timestamp"] = pd.to_datetime(df["timestamp"], unit="ms")
    return df


def fetch_kraken_futures_funding_history(perp_symbol: str, limit: int = 168) -> list[float]:
    """Hourly `relativeFundingRate` history for a Kraken Futures perpetual
    (e.g. 'PF_XBTUSD'), oldest first, the most recent `limit` settlements.
    Public endpoint, no API key needed. Used by the funding-carry bot's
    entry/exit z-score, not for order execution -- this project never
    submits real orders anywhere."""
    url = f"https://futures.kraken.com/derivatives/api/v4/historicalfundingrates?symbol={perp_symbol}"
    with urlopen(url, timeout=20) as response:
        doc = json.load(response)
    if doc.get("result") != "success":
        raise ValueError(f"Kraken Futures funding history error for {perp_symbol}: {doc}")
    rates = [r["relativeFundingRate"] for r in doc["rates"]]
    return rates[-limit:]


def fetch_kraken_futures_mark_price(perp_symbol: str) -> float:
    """Current mark price for a Kraken Futures perpetual, used to value and
    mark-to-market the short leg of the funding-carry bot's simulated
    position. Public endpoint, no API key needed."""
    url = "https://futures.kraken.com/derivatives/api/v3/tickers"
    with urlopen(url, timeout=20) as response:
        doc = json.load(response)
    for ticker in doc.get("tickers", []):
        if ticker.get("symbol") == perp_symbol:
            return float(ticker["markPrice"])
    raise ValueError(f"{perp_symbol} not found in Kraken Futures tickers")
