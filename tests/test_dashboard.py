import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from bot.dashboard import write_snapshot
from bot.portfolio import PaperPortfolio


class SnapshotTests(unittest.TestCase):
    def test_snapshot_is_observational_and_handles_missing_indicators(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'dashboard_snapshot.json'
            portfolio = PaperPortfolio(cash=500, position_qty=.1, entry_price=90000)
            original = portfolio.to_dict()
            args = dict(
                portfolio=portfolio,
                cfg={'exchange': 'kraken', 'symbol': 'BTC/USD', 'timeframe': '1h', 'secret': 'must-never-be-exported'},
                candle={'timestamp': '2026-12-14 10:00:00', 'sma_short': float('nan'), 'sma_long': 100000, 'rsi': 50},
                current_price=100000,
                decision={'signal': 'hold', 'action': 'hold'}, transcript=[], approved=None,
                now=datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc),
            )
            write_snapshot(path, **args)
            snapshot = json.loads(path.read_text())
            self.assertEqual(snapshot['portfolio']['equity'], 10500)
            self.assertIsNone(snapshot['indicators']['sma_short'])
            self.assertEqual(portfolio.to_dict(), original)
            self.assertNotIn('must-never-be-exported', path.read_text())
            self.assertFalse(snapshot['council']['evaluated'])
            args['now'] = datetime(2026, 12, 14, 12, 20, tzinfo=timezone.utc)
            args['current_price'] = 101000
            write_snapshot(path, **args)
            self.assertEqual(len(json.loads(path.read_text())['equity_history']), 1)
            args['now'] = datetime(2026, 12, 14, 13, 0, tzinfo=timezone.utc)
            write_snapshot(path, **args)
            self.assertEqual(len(json.loads(path.read_text())['equity_history']), 2)
            path.write_text('broken JSON')
            write_snapshot(path, **args)
            self.assertEqual(len(json.loads(path.read_text())['equity_history']), 1)


if __name__ == '__main__':
    unittest.main()
