"""Time-series momentum (TSMOM) strategy.

Liu & Tsyvinski ("Risks and Returns of Cryptocurrency", NBER w24877 /
SSRN 3226806) find time-series momentum significant at daily and weekly
frequencies in major cryptocurrencies (strongest for Bitcoin, less so for
Ethereum) -- the sign of a recent trailing return predicts the sign of the
next period's return. The proposed economic rationale: crypto trades 24/7
across many fragmented, retail-heavy venues, so new information diffuses
slowly, and leveraged perpetual-futures positioning creates liquidation
cascades that mechanically extend a move once it starts. Our research pass
also found this to be the *least* crowded of the strategy families with
real backing, unlike the funding-rate carry trade (see
funding_carry_strategy.py), whose edge has compressed significantly as the
market matured.

This is a pure function over OHLCV history: it looks at the trailing return
over `lookback_candles` closed candles (default 96 = 24h of 15m candles, a
daily-scale window matching the academic daily-frequency result -- not a
15-minute lookback, which no study supports) and signals "buy" when that
trailing return is positive beyond `min_momentum_pct` (a deadband so noise
doesn't whipsaw the signal), "sell" when it turns negative beyond the
deadband, and "hold" otherwise.

No shorting: like the project's other bots, "momentum" here means "stay
long while the trend is up, go to cash when it turns down," not "go short
on a downtrend" -- consistent with the shared long-only spot portfolio
(bot/portfolio.py) every bot in this project trades through.
"""


def generate_signal(df, lookback_candles: int = 96, min_momentum_pct: float = 0.0) -> str:
    """Evaluate the latest *closed* candle (df.iloc[-2], matching the other
    bots' convention that df.iloc[-1] is still forming) for a TSMOM signal.

    Returns "buy", "sell", or "hold".
    """
    idx = len(df) - 2
    if idx - lookback_candles + 1 < 0:
        return "hold"

    start_price = df.iloc[idx - lookback_candles + 1]["close"]
    end_price = df.iloc[idx]["close"]
    if start_price <= 0:
        return "hold"

    trailing_return = (end_price - start_price) / start_price
    if trailing_return > min_momentum_pct:
        return "buy"
    if trailing_return < -min_momentum_pct:
        return "sell"
    return "hold"
