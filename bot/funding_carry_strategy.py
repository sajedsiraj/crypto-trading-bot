"""Perpetual-futures funding-rate carry (cash-and-carry basis trade).

The dominant, best-documented real edge found in the crypto strategy
research: He, Manela, Ross & von Wachter, "Fundamentals of Perpetual
Futures" (arXiv:2212.06888), report a BTC perpetual-vs-spot basis-arbitrage
Sharpe ratio around 1.9 at retail costs. Unlike momentum or mean-reversion,
the rationale here is a designed-in market mechanism, not a discovered
statistical pattern: a perpetual future pays a periodic funding payment to
keep its price tied to spot, and retail traders structurally over-demand
leveraged long exposure, so funding is positive (longs pay shorts) far more
often than not. Being long spot and short the perpetual in equal size
collects that funding with ~zero net price exposure -- the two legs' price
moves offset each other.

This edge has compressed significantly as the market matured (industry
sources put recent BTC/ETH average annualized funding well below its
historical double-digit levels), so this strategy only enters when funding
is unusually elevated *relative to its own recent history* (a z-score),
not just whenever it happens to be positive, which is most of the time.
Research also flagged thinner-open-interest altcoins as unsuitable for this
strategy regardless of signal quality -- that's a deployment/config
decision (BTC/ETH only), not something this module enforces itself.

Only the long-spot/short-perp (positive funding) side is implemented: it's
the dominant, structurally-explained direction. A symmetric negative-
funding trade exists in theory but isn't built here.
"""

from statistics import mean, pstdev


def funding_zscore(rate_history: list[float], window: int = 168) -> float | None:
    """Z-score of the most recent funding rate against its trailing
    `window` settlement periods (168 hourly periods = 1 week on Kraken
    Futures, which settles hourly). Returns None if there isn't enough
    history yet, or if the trailing window has zero variance.
    """
    if len(rate_history) < window + 1:
        return None
    recent = rate_history[-(window + 1):-1]
    latest = rate_history[-1]
    sigma = pstdev(recent)
    if sigma == 0:
        return None
    return (latest - mean(recent)) / sigma


def generate_signal(rate_history: list[float], in_position: bool,
                     entry_zscore: float = 2.0, exit_zscore: float = 0.5,
                     window: int = 168) -> tuple[str, float | None]:
    """Decide whether to open or close the carry position.

    Returns (action, zscore) where action is "open", "close", or "hold".
    Entry requires funding to be currently positive *and* its z-score above
    `entry_zscore` -- funding is positive most of the time, so the edge is
    in catching it when it's unusually high, not just positive. Exit fires
    on reversion (z-score drops below `exit_zscore`) or on a sign flip
    (funding turns negative, which would mean paying funding on the short
    leg instead of collecting it).
    """
    z = funding_zscore(rate_history, window)
    if z is None:
        return "hold", z

    latest = rate_history[-1]
    if not in_position:
        if latest > 0 and z > entry_zscore:
            return "open", z
        return "hold", z

    if latest < 0 or z < exit_zscore:
        return "close", z
    return "hold", z
