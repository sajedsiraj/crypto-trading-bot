import unittest
import pandas as pd

from bot.ifvg_strategy import find_fvgs, generate_signal


def _df(rows):
    return pd.DataFrame(rows, columns=["timestamp", "open", "high", "low", "close", "volume"])


def _row(ts, o, h, l, c, v=1.0):
    return {"timestamp": ts, "open": o, "high": h, "low": l, "close": c, "volume": v}


# A bullish FVG (support) forms at idx 2, gets invalidated at idx 4 (close
# below the zone), and is retested-and-rejected at idx 6 (price rallies back
# into the zone but closes back out the bottom) -- a bearish IFVG -> sell.
SELL_ROWS = [
    _row(0, 100, 101, 99, 100),
    _row(1, 100, 102, 99, 101),
    _row(2, 106, 108, 105, 107),   # c2 vs row0 (high=101<low=105): bullish zone [101,105]
    _row(3, 107, 109, 106, 108),
    _row(4, 108, 108, 95, 97),     # invalidates (close 97 < 101)
    _row(5, 97, 99, 90, 92),
    _row(6, 95, 103, 94, 99),      # retest: high 103 >= 101, close 99 < 101 -> sell
    _row(7, 99, 100, 98, 99.5),    # still forming
]

# A bearish FVG (resistance) forms, gets invalidated upward, and is
# retested-and-rejected downward (bullish IFVG) -> buy.
BUY_ROWS = [
    _row(0, 110, 111, 109, 110),
    _row(1, 108, 109, 105, 106),
    _row(2, 104, 105, 101, 103),   # c2 vs row0 (low=109>high=105): bearish zone [105,109]
    _row(3, 103, 104, 100, 101),
    _row(4, 101, 112, 100, 111),   # invalidates (close 111 > 109)
    _row(5, 111, 113, 110, 112),
    _row(6, 112, 112, 108, 110),   # retest: low 108 <= 109, close 110 > 109 -> buy
    _row(7, 110, 111, 109, 110.5),  # still forming
]


class FindFvgsTests(unittest.TestCase):
    def test_detects_bullish_and_bearish_gaps(self):
        zones = find_fvgs(_df(SELL_ROWS[:7]))
        self.assertTrue(any(z["type"] == "bullish" and z["low"] == 101 and z["high"] == 105 for z in zones))

    def test_min_gap_pct_filters_tiny_gaps(self):
        rows = [_row(0, 100, 100.00, 99, 100.00), _row(1, 100, 100.5, 99.5, 100), _row(2, 100, 100.3, 100.01, 100.2)]
        df = _df(rows)
        self.assertTrue(find_fvgs(df, min_gap_pct=0.0))
        self.assertFalse(find_fvgs(df, min_gap_pct=0.01))


class GenerateSignalTests(unittest.TestCase):
    def test_invalidated_support_retested_from_below_sells(self):
        signal, zone = generate_signal(_df(SELL_ROWS))
        self.assertEqual(signal, "sell")
        self.assertEqual(zone["ifvg_type"], "bearish")

    def test_invalidated_resistance_retested_from_above_buys(self):
        signal, zone = generate_signal(_df(BUY_ROWS))
        self.assertEqual(signal, "buy")
        self.assertEqual(zone["ifvg_type"], "bullish")

    def test_a_zone_only_fires_once(self):
        extended = SELL_ROWS[:7] + [
            _row(7, 99, 104, 98, 99),       # structurally another retest of the same zones
            _row(8, 99, 100, 98, 99.5),     # still forming
        ]
        signal, _ = generate_signal(_df(extended))
        self.assertEqual(signal, "hold")

    def test_max_zone_age_excludes_old_zones(self):
        signal, _ = generate_signal(_df(SELL_ROWS), max_zone_age_candles=2)
        self.assertEqual(signal, "hold")

    def test_no_data_holds(self):
        signal, zone = generate_signal(_df(SELL_ROWS[:3]))
        self.assertEqual(signal, "hold")
        self.assertIsNone(zone)


if __name__ == "__main__":
    unittest.main()
