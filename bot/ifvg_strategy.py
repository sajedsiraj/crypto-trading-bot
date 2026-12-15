"""Inverse Fair Value Gap (IFVG) strategy.

A Fair Value Gap (FVG) is a 3-candle imbalance: a fast move leaves a gap
between candle[i-2]'s wick and candle[i]'s wick that price tends to revisit.
A *bullish* FVG (formed on an up move) is treated as a support zone; a
*bearish* FVG (formed on a down move) is treated as a resistance zone.

An Inverse FVG (IFVG) is what happens when that zone fails: a later candle
*closes* straight through it instead of respecting it. The zone then flips
polarity -- a failed support zone starts acting as resistance, and vice
versa -- and this strategy's entry signal is the first retest-and-reject of
that flipped zone.

Both functions here are pure over OHLCV history and are recomputed fresh on
every call: a zone's whole lifecycle (formed -> invalidated -> retested) is
inferred from history each time, so a signal fires only once per zone, on
the first qualifying candle, with no persisted zone state required between
runs.
"""


def find_fvgs(df, min_gap_pct: float = 0.0) -> list[dict]:
    """Scan every 3-candle window in `df` for a Fair Value Gap.

    Returns zones in formation order, each as:
    {"type": "bullish"|"bearish", "low": float, "high": float,
     "formed_idx": int, "formed_at": the candle[i]'s timestamp}
    """
    zones = []
    for i in range(2, len(df)):
        c0, c2 = df.iloc[i - 2], df.iloc[i]
        if c0["high"] < c2["low"]:
            gap = c2["low"] - c0["high"]
            if c2["close"] > 0 and gap / c2["close"] >= min_gap_pct:
                zones.append({
                    "type": "bullish", "low": c0["high"], "high": c2["low"],
                    "formed_idx": i, "formed_at": c2["timestamp"],
                })
        elif c0["low"] > c2["high"]:
            gap = c0["low"] - c2["high"]
            if c2["close"] > 0 and gap / c2["close"] >= min_gap_pct:
                zones.append({
                    "type": "bearish", "low": c2["high"], "high": c0["low"],
                    "formed_idx": i, "formed_at": c2["timestamp"],
                })
    return zones


def _invalidation_idx(df, zone: dict, end_idx: int):
    """First candle (strictly after the zone formed, up to end_idx inclusive)
    whose close breaks all the way through the zone, invalidating it."""
    for j in range(zone["formed_idx"] + 1, end_idx + 1):
        close = df.iloc[j]["close"]
        if zone["type"] == "bullish" and close < zone["low"]:
            return j
        if zone["type"] == "bearish" and close > zone["high"]:
            return j
    return None


def _retests(df, zone: dict, ifvg_type: str, start_idx: int, end_idx: int):
    """Indices in [start_idx, end_idx] where price re-entered the flipped
    zone and closed back out on its new (post-flip) side -- a reject."""
    hits = []
    for j in range(start_idx, end_idx + 1):
        row = df.iloc[j]
        if ifvg_type == "bullish" and row["low"] <= zone["high"] and row["close"] > zone["high"]:
            hits.append(j)
        elif ifvg_type == "bearish" and row["high"] >= zone["low"] and row["close"] < zone["low"]:
            hits.append(j)
    return hits


def generate_signal(df, min_gap_pct: float = 0.0, max_zone_age_candles: int = 96) -> tuple[str, dict | None]:
    """Evaluate the latest *closed* candle (df.iloc[-2], matching live.py's
    convention that df.iloc[-1] is still forming) for an IFVG entry.

    Returns (signal, zone) where signal is "buy", "sell", or "hold", and
    zone describes the triggering zone (or None on hold).
    """
    idx = len(df) - 2
    if idx < 4:
        return "hold", None

    zones = [z for z in find_fvgs(df.iloc[: idx + 1], min_gap_pct)
             if idx - z["formed_idx"] <= max_zone_age_candles]

    buy_zone, sell_zone = None, None
    for zone in reversed(zones):  # most recently formed zone wins on conflict
        invalidated_idx = _invalidation_idx(df, zone, idx - 1)
        if invalidated_idx is None:
            continue
        ifvg_type = "bearish" if zone["type"] == "bullish" else "bullish"
        already_used = _retests(df, zone, ifvg_type, invalidated_idx + 1, idx - 1)
        if already_used:
            continue
        if _retests(df, zone, ifvg_type, idx, idx):
            info = {**zone, "ifvg_type": ifvg_type, "invalidated_idx": invalidated_idx}
            if ifvg_type == "bullish" and buy_zone is None:
                buy_zone = info
            elif ifvg_type == "bearish" and sell_zone is None:
                sell_zone = info

    if sell_zone is not None:
        return "sell", sell_zone
    if buy_zone is not None:
        return "buy", buy_zone
    return "hold", None
