import math
import unittest

from bot.momentum_strategy import trend_score, realized_vol, target_weights, protective_stop_price
from bot.portfolio import PaperPortfolio


def _trend(n, start=100.0, daily=0.01, wiggle=0.02):
    """Geometric trend with alternating noise so volatility is non-zero."""
    out, p = [], start
    for i in range(n):
        p *= (1 + daily) * (1 + (wiggle if i % 2 else -wiggle))
        out.append(p)
    return out


class TrendScoreTests(unittest.TestCase):
    def test_not_enough_history_is_zero(self):
        self.assertEqual(trend_score([100, 101, 102], (20, 50)), 0.0)

    def test_uptrend_on_all_lookbacks(self):
        self.assertEqual(trend_score(_trend(250), (20, 50, 100, 200)), 1.0)

    def test_downtrend_is_zero(self):
        self.assertEqual(trend_score(_trend(250, daily=-0.01), (20, 50, 100, 200)), 0.0)

    def test_uses_only_available_lookbacks(self):
        # 60 days of uptrend: only 20 and 50 qualify, both up.
        self.assertEqual(trend_score(_trend(60), (20, 50, 100, 200)), 1.0)

    def test_mixed_horizons(self):
        closes = _trend(150, daily=0.01) + _trend(60, start=_trend(150)[-1], daily=-0.004)
        score = trend_score(closes, (20, 50, 100, 200))
        self.assertTrue(0.0 < score < 1.0)


class VolAndWeightTests(unittest.TestCase):
    def test_realized_vol_needs_history(self):
        self.assertIsNone(realized_vol([100] * 10, 30))

    def test_realized_vol_annualized(self):
        vol = realized_vol(_trend(60, daily=0.0, wiggle=0.01), 30)
        # alternating +/-1% daily moves => daily log-return std ~0.01
        self.assertAlmostEqual(vol, 0.01 * math.sqrt(365), delta=0.02)

    def test_calmer_coin_gets_bigger_weight(self):
        w = target_weights({"CALM": _trend(250, wiggle=0.01), "WILD": _trend(250, wiggle=0.04)},
                           target_vol=0.25, max_weight=1.0)
        self.assertGreater(w["CALM"], w["WILD"])
        self.assertGreater(w["WILD"], 0)

    def test_downtrend_gets_zero_and_no_leverage(self):
        w = target_weights({"UP": _trend(250, wiggle=0.001), "DOWN": _trend(250, daily=-0.01)},
                           target_vol=5.0, max_weight=0.9)
        self.assertEqual(w["DOWN"], 0.0)
        self.assertLessEqual(sum(w.values()), 1.0 + 1e-9)
        self.assertLessEqual(w["UP"], 0.9)

    def test_protective_stop_is_wide(self):
        closes = _trend(60, daily=0.0, wiggle=0.02)
        stop = protective_stop_price(100.0, closes, 30, 3.0)
        self.assertLess(stop, 97.0)   # wider than the old fixed 3% stop
        self.assertGreater(stop, 80.0)


class PortfolioPartialTests(unittest.TestCase):
    def test_buy_value_averages_and_sell_qty_partial(self):
        p = PaperPortfolio(cash=1000, taker_fee_pct=0.0)
        p.buy_value("t1", 10.0, 100, symbol="ETH/USD")
        p.buy_value("t2", 20.0, 100, symbol="ETH/USD")
        qty, entry = p.position_for("ETH/USD")
        self.assertAlmostEqual(qty, 15.0)
        self.assertAlmostEqual(entry, 200 / 15)
        p.sell_qty("t3", 20.0, 5.0, symbol="ETH/USD")
        qty2, entry2 = p.position_for("ETH/USD")
        self.assertAlmostEqual(qty2, 10.0)
        self.assertAlmostEqual(entry2, entry)
        self.assertAlmostEqual(p.cash, 900)
        p.sell_qty("t4", 20.0, 99, symbol="ETH/USD")
        self.assertFalse(p.in_position("ETH/USD"))

    def test_meta_roundtrip(self):
        p = PaperPortfolio(cash=1)
        p.meta["benchmark"] = {"start_price": 1.0}
        q = PaperPortfolio.from_dict(p.to_dict())
        self.assertEqual(q.meta, p.meta)


if __name__ == "__main__":
    unittest.main()
