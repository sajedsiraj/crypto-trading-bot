import unittest
import pandas as pd

from bot.momentum_strategy import generate_signal


def _df(closes):
    rows = [{"timestamp": i, "open": c, "high": c, "low": c, "close": c, "volume": 1.0}
            for i, c in enumerate(closes)]
    return pd.DataFrame(rows, columns=["timestamp", "open", "high", "low", "close", "volume"])


class GenerateSignalTests(unittest.TestCase):
    def test_not_enough_history_holds(self):
        signal = generate_signal(_df([100, 101, 102]), lookback_candles=10)
        self.assertEqual(signal, "hold")

    def test_positive_trailing_return_buys(self):
        closes = [100] * 5 + [110, 111]   # idx -2 (closed) vs lookback start: up ~10%
        signal = generate_signal(_df(closes), lookback_candles=5, min_momentum_pct=0.0)
        self.assertEqual(signal, "buy")

    def test_negative_trailing_return_sells(self):
        closes = [100] * 5 + [90, 89]
        signal = generate_signal(_df(closes), lookback_candles=5, min_momentum_pct=0.0)
        self.assertEqual(signal, "sell")

    def test_deadband_holds_on_small_moves(self):
        closes = [100] * 5 + [100.2, 100.3]   # ~0.3% move
        signal = generate_signal(_df(closes), lookback_candles=5, min_momentum_pct=0.005)
        self.assertEqual(signal, "hold")

    def test_move_beyond_deadband_still_signals(self):
        closes = [100] * 5 + [110, 111]
        signal = generate_signal(_df(closes), lookback_candles=5, min_momentum_pct=0.005)
        self.assertEqual(signal, "buy")

    def test_uses_last_closed_candle_not_forming_one(self):
        # idx -1 (still forming) swings down hard, but the last *closed*
        # candle (idx -2) is what should be evaluated.
        closes = [100] * 5 + [110, 10]
        signal = generate_signal(_df(closes), lookback_candles=5, min_momentum_pct=0.0)
        self.assertEqual(signal, "buy")


if __name__ == "__main__":
    unittest.main()
