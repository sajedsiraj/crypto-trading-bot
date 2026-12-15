import unittest
import pandas as pd

from bot.crt_strategy import generate_signal

T0 = pd.Timestamp("2026-01-01T00:00:00")


def _range_df(low, high, close, ts=T0):
    return pd.DataFrame([{"timestamp": ts, "open": close, "high": high, "low": low, "close": close, "volume": 1.0}])


def _entry_df(rows):
    return pd.DataFrame(rows, columns=["timestamp", "open", "high", "low", "close", "volume"])


def _row(minutes_after_t0, o, h, l, c, v=1.0):
    return {"timestamp": T0 + pd.Timedelta(minutes=minutes_after_t0), "open": o, "high": h, "low": l, "close": c, "volume": v}


class GenerateSignalTests(unittest.TestCase):
    def test_sweep_low_then_reclaim_buys(self):
        df_range = _range_df(low=100, high=110, close=105)
        df_entry = _entry_df([
            _row(15, 97, 99, 95, 98),     # sweeps the low (95 < 100), stays below -- no reclaim yet
            _row(20, 98, 103, 97, 102),   # reclaims (close 102 > range low 100) -> buy
            _row(25, 102, 104, 101, 103),  # still forming
        ])
        signal, zone = generate_signal(df_range, df_entry)
        self.assertEqual(signal, "buy")
        self.assertEqual(zone["crt_type"], "bullish")

    def test_sweep_high_then_reclaim_sells(self):
        df_range = _range_df(low=100, high=110, close=105)
        df_entry = _entry_df([
            _row(15, 109, 113, 108, 111),  # sweeps the high (113 > 110), closes above -- no reclaim yet
            _row(20, 111, 112, 107, 108),  # reclaims (close 108 < range high 110) -> sell
            _row(25, 108, 109, 106, 107),  # still forming
        ])
        signal, zone = generate_signal(df_range, df_entry)
        self.assertEqual(signal, "sell")
        self.assertEqual(zone["crt_type"], "bearish")

    def test_same_candle_sweep_and_reclaim_fires(self):
        df_range = _range_df(low=100, high=110, close=105)
        df_entry = _entry_df([
            _row(15, 100, 101, 97, 101),   # dips below 100 and closes back above it, same candle
            _row(20, 101, 102, 100, 101),  # still forming
        ])
        signal, zone = generate_signal(df_range, df_entry)
        self.assertEqual(signal, "buy")

    def test_sweep_without_reclaim_holds(self):
        df_range = _range_df(low=100, high=110, close=105)
        df_entry = _entry_df([
            _row(15, 97, 99, 95, 98),
            _row(20, 98, 99, 94, 96),  # stays below range low -- no reclaim
            _row(25, 96, 97, 95, 96),  # still forming
        ])
        signal, _ = generate_signal(df_range, df_entry)
        self.assertEqual(signal, "hold")

    def test_already_reclaimed_zone_does_not_refire(self):
        df_range = _range_df(low=100, high=110, close=105)
        df_entry = _entry_df([
            _row(15, 97, 99, 95, 98),
            _row(20, 98, 103, 97, 102),    # reclaims -> would buy if evaluated here
            _row(25, 101, 104, 96, 103),   # dips below 100 again within the same bucket...
            _row(30, 103, 105, 102, 104),  # still forming (new bucket)
        ])
        signal, _ = generate_signal(df_range, df_entry)
        self.assertEqual(signal, "hold")

    def test_no_matching_range_candle_holds(self):
        df_range = _range_df(low=100, high=110, close=105, ts=T0 - pd.Timedelta(hours=5))
        df_entry = _entry_df([
            _row(15, 97, 99, 95, 98),
            _row(20, 98, 103, 97, 102),
            _row(25, 102, 104, 101, 103),
        ])
        signal, zone = generate_signal(df_range, df_entry)
        self.assertEqual(signal, "hold")
        self.assertIsNone(zone)

    def test_min_sweep_pct_filters_tiny_sweeps(self):
        df_range = _range_df(low=100, high=110, close=105)
        df_entry = _entry_df([
            _row(15, 99.99, 100.5, 99.99, 100.2),  # barely dips below 100 -- negligible sweep
            _row(20, 100.2, 101, 100, 100.5),
            _row(25, 100.5, 101, 100, 100.5),  # still forming
        ])
        signal, _ = generate_signal(df_range, df_entry, min_sweep_pct=0.01)
        self.assertEqual(signal, "hold")


if __name__ == "__main__":
    unittest.main()
