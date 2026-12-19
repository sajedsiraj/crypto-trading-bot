"""Daily time-series momentum (TSMOM) with volatility-targeted sizing.

Evidence base:
- Liu & Tsyvinski (NBER w24877): time-series momentum in crypto is
  significant at daily-to-weekly horizons -- not intraday.
- Moskowitz, Ooi & Pedersen (2012) and Hurst, Ooi & Pedersen: averaging the
  trend signal over several lookbacks is more robust than any single one.
- Harvey et al. (2018), Grobys et al. (2025): scaling each position by
  target volatility / realized volatility cuts drawdowns and momentum
  crashes, including in crypto.
- Kaminski & Lo (2014), Lo & Remorov (2017): tight fixed stops lose to
  trading costs; the trend exit (signal turning off) is the main exit, with
  only a wide, volatility-scaled protective stop.

All functions here are pure: they take a DataFrame of *closed* daily candles
(oldest first) and return numbers. Long-only, no leverage -- consistent with
the shared spot portfolio every bot in this project trades through.
"""
import math


def trend_score(closes, lookbacks=(20, 50, 100, 200)) -> float:
    """Fraction of lookbacks over which the trailing return is positive,
    using only lookbacks the history is long enough for. 0.0 = no uptrend
    on any horizon (hold cash), 1.0 = up on every horizon. Returns 0.0 when
    there isn't enough history for even the shortest lookback."""
    closes = list(closes)
    last = closes[-1] if closes else None
    votes = []
    for lb in lookbacks:
        if len(closes) > lb and closes[-1 - lb] > 0:
            votes.append(1.0 if last > closes[-1 - lb] else 0.0)
    return sum(votes) / len(votes) if votes else 0.0


def realized_vol(closes, window=30) -> float | None:
    """Annualized (365-day) volatility of daily log returns over the last
    `window` days. None if there isn't enough history."""
    closes = list(closes)
    if len(closes) < window + 1:
        return None
    rets = [math.log(closes[i] / closes[i - 1]) for i in range(len(closes) - window, len(closes))
            if closes[i - 1] > 0 and closes[i] > 0]
    if len(rets) < 2:
        return None
    mean = sum(rets) / len(rets)
    var = sum((r - mean) ** 2 for r in rets) / (len(rets) - 1)
    return math.sqrt(var) * math.sqrt(365)


def target_weights(closes_by_symbol: dict, lookbacks=(20, 50, 100, 200), vol_window=30,
                   target_vol=0.25, max_weight=0.5) -> dict:
    """Target portfolio weight per symbol.

    weight_i = trend_score_i * (target_vol / vol_i) / N

    Dividing by N means that if every coin were perfectly correlated (crypto
    is close to that in a selloff) and fully in trend, the whole portfolio
    would run at about `target_vol`. Calmer coins (BTC) get bigger weights
    than wilder ones (TAO, NEAR). Each weight is capped at `max_weight`, and
    the total is scaled down if it would exceed 100% (no leverage)."""
    n = len(closes_by_symbol) or 1
    weights = {}
    for symbol, closes in closes_by_symbol.items():
        score = trend_score(closes, lookbacks)
        vol = realized_vol(closes, vol_window)
        if score <= 0 or not vol:
            weights[symbol] = 0.0
            continue
        weights[symbol] = min(max_weight, score * (target_vol / vol) / n)
    total = sum(weights.values())
    if total > 1.0:
        weights = {s: w / total for s, w in weights.items()}
    return weights


def protective_stop_price(entry_price: float, closes, vol_window=30, multiple=3.0) -> float | None:
    """A wide stop `multiple` daily standard deviations below entry (for
    BTC at ~45% annual vol that's ~7%; for TAO at ~90% it's ~14%) -- far
    enough that ordinary daily noise doesn't trigger it."""
    vol = realized_vol(closes, vol_window)
    if not vol or entry_price <= 0:
        return None
    daily = vol / math.sqrt(365)
    return entry_price * max(0.0, 1 - multiple * daily)
