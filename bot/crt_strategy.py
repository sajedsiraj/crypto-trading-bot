"""Candle Range Theory (CRT) strategy, traded across two timeframes.

The previous *closed* range candle (15m, matching the rest of this repo's
timeframe) defines a high/low range. Within the following 15m bucket, the
strategy watches the finer *entry* candles (5m) for a sweep -- price
trading beyond the range -- followed by a close back inside it (a reclaim).
That reclaim is the entry signal: a swept-and-reclaimed low is read as a
bullish reversal (buy); a swept-and-reclaimed high as a bearish one (sell).

Like ifvg_strategy, this is pure and recomputed fresh on every call: one
entry signal per range candle per direction, inferred by rescanning the
5m candles already placed inside that range's bucket (no persisted state).
"""
import pandas as pd


def generate_signal(df_range, df_entry, range_minutes: int = 15, min_sweep_pct: float = 0.0) -> tuple[str, dict | None]:
    """df_range: range-timeframe candles, *closed only* (caller drops any
    still-forming last row). df_entry: entry-timeframe candles, where
    df_entry.iloc[-1] is still forming -- the latest closed one, at
    df_entry.iloc[-2], is what gets evaluated for a signal this check."""
    idx = len(df_entry) - 2
    if idx < 0 or df_range.empty:
        return "hold", None

    current = df_entry.iloc[idx]
    bucket_size = pd.Timedelta(minutes=range_minutes)
    current_bucket = current["timestamp"].floor(f"{range_minutes}min")
    prev_bucket = current_bucket - bucket_size

    range_matches = df_range[df_range["timestamp"] == prev_bucket]
    if range_matches.empty:
        return "hold", None
    r = range_matches.iloc[0]
    range_low, range_high, ref_price = r["low"], r["high"], r["close"]
    if ref_price <= 0:
        return "hold", None

    bucket_idx = [j for j in range(idx + 1)
                  if current_bucket <= df_entry.iloc[j]["timestamp"] <= current["timestamp"]]

    swept_low_at = swept_high_at = None
    reclaimed_low_before_current = reclaimed_high_before_current = False
    for j in bucket_idx:
        row = df_entry.iloc[j]
        if swept_low_at is None and row["low"] < range_low and (range_low - row["low"]) / ref_price >= min_sweep_pct:
            swept_low_at = j
        if swept_high_at is None and row["high"] > range_high and (row["high"] - range_high) / ref_price >= min_sweep_pct:
            swept_high_at = j
        if j != idx:
            if swept_low_at is not None and row["close"] > range_low:
                reclaimed_low_before_current = True
            if swept_high_at is not None and row["close"] < range_high:
                reclaimed_high_before_current = True

    zone = {"range_low": range_low, "range_high": range_high, "range_bucket": str(prev_bucket)}
    if swept_high_at is not None and not reclaimed_high_before_current and current["close"] < range_high:
        return "sell", {**zone, "swept_idx": swept_high_at, "crt_type": "bearish"}
    if swept_low_at is not None and not reclaimed_low_before_current and current["close"] > range_low:
        return "buy", {**zone, "swept_idx": swept_low_at, "crt_type": "bullish"}
    return "hold", None
