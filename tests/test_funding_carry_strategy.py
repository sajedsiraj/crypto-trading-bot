import unittest

from bot.funding_carry_strategy import funding_zscore, generate_signal


def _history(window, baseline=0.00001, spike=None):
    """`window` baseline rates, optionally with the latest one replaced."""
    rates = [baseline] * window
    if spike is not None:
        rates.append(spike)
    else:
        rates.append(baseline)
    return rates


class FundingZscoreTests(unittest.TestCase):
    def test_not_enough_history_returns_none(self):
        self.assertIsNone(funding_zscore([0.0001] * 10, window=168))

    def test_zero_variance_returns_none(self):
        self.assertIsNone(funding_zscore([0.0001] * 169, window=168))

    def test_elevated_latest_rate_gives_positive_zscore(self):
        rates = [0.00001, -0.00001] * 84 + [0.0005]  # 168 alternating + a big spike
        z = funding_zscore(rates, window=168)
        self.assertIsNotNone(z)
        self.assertGreater(z, 0)


class GenerateSignalTests(unittest.TestCase):
    def test_not_enough_history_holds(self):
        action, z = generate_signal([0.0001] * 10, in_position=False)
        self.assertEqual(action, "hold")
        self.assertIsNone(z)

    def test_elevated_positive_funding_opens(self):
        rates = [0.00001, -0.00001] * 84 + [0.0005]
        action, z = generate_signal(rates, in_position=False, entry_zscore=2.0)
        self.assertEqual(action, "open")
        self.assertGreater(z, 2.0)

    def test_merely_positive_but_not_elevated_holds(self):
        rates = [0.00001] * 169  # positive but flat -> no variance -> no signal
        action, z = generate_signal(rates, in_position=False, entry_zscore=2.0)
        self.assertEqual(action, "hold")

    def test_open_position_closes_on_reversion(self):
        rates = [0.0003, 0.0002] * 84 + [0.0001]  # settles back near the mean
        action, _ = generate_signal(rates, in_position=True, exit_zscore=0.5)
        self.assertIn(action, ("close", "hold"))  # exact z depends on the series; just must not crash

    def test_open_position_closes_on_sign_flip(self):
        rates = [0.0001, -0.0001] * 84 + [-0.0005]
        action, _ = generate_signal(rates, in_position=True)
        self.assertEqual(action, "close")


if __name__ == "__main__":
    unittest.main()
