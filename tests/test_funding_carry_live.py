import unittest

from bot.portfolio import PaperPortfolio
from bot.funding_carry_live import _mark_to_market


class MarkToMarketTests(unittest.TestCase):
    def _portfolio_with_position(self, qty=1.0, entry=100.0):
        p = PaperPortfolio(cash=1000.0, primary_symbol="BTC/USD")
        p.position_qty = qty
        p.entry_price = entry
        return p

    def test_no_position_is_a_noop(self):
        p = self._portfolio_with_position(qty=0.0)
        carry = {}
        _mark_to_market(carry, p, "BTC/USD", perp_price=100.0, funding_rate=0.0001, now_ts=1000)
        self.assertEqual(p.cash, 1000.0)
        self.assertEqual(carry, {})

    def test_missing_carry_entry_is_a_noop(self):
        p = self._portfolio_with_position()
        carry = {}  # position exists in the portfolio but no matching carry entry
        _mark_to_market(carry, p, "BTC/USD", perp_price=100.0, funding_rate=0.0001, now_ts=1000)
        self.assertEqual(p.cash, 1000.0)

    def test_funding_accrues_proportional_to_elapsed_hours(self):
        p = self._portfolio_with_position(qty=2.0)
        carry = {"BTC/USD": {"perp_entry": 100.0, "last_perp_pnl": 0.0,
                              "funding_collected": 0.0, "last_checked_at": 0}}
        # 2 hours elapsed, funding rate 0.0001/hr, perp price flat at 100 ->
        # pure funding, no perp price P&L.
        _mark_to_market(carry, p, "BTC/USD", perp_price=100.0, funding_rate=0.0001, now_ts=7200)
        expected_funding = 0.0001 * 2.0 * 100.0 * 2  # rate * qty * price * hours
        self.assertAlmostEqual(p.cash, 1000.0 + expected_funding)
        self.assertAlmostEqual(carry["BTC/USD"]["funding_collected"], expected_funding)

    def test_perp_price_move_is_marked_to_market_as_a_delta(self):
        p = self._portfolio_with_position(qty=1.0)
        carry = {"BTC/USD": {"perp_entry": 100.0, "last_perp_pnl": 0.0,
                              "funding_collected": 0.0, "last_checked_at": 0}}
        # Perp price rises to 105 -- a loss for the short leg (qty*(entry-price) = -5).
        _mark_to_market(carry, p, "BTC/USD", perp_price=105.0, funding_rate=0.0, now_ts=0)
        self.assertAlmostEqual(p.cash, 1000.0 - 5.0)
        self.assertAlmostEqual(carry["BTC/USD"]["last_perp_pnl"], -5.0)

        # A second check at the same price shouldn't double-count the loss.
        _mark_to_market(carry, p, "BTC/USD", perp_price=105.0, funding_rate=0.0, now_ts=0)
        self.assertAlmostEqual(p.cash, 1000.0 - 5.0)


if __name__ == "__main__":
    unittest.main()
