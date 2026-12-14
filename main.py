import argparse

from bot.config import load_config
from bot.backtest import run_backtest, print_report
from bot.live import run_live_paper


def main():
    parser = argparse.ArgumentParser(description="Paper-trading crypto bot (SMA crossover + RSI filter)")
    parser.add_argument("--config", default="config.yaml")
    sub = parser.add_subparsers(dest="command", required=True)

    bt = sub.add_parser("backtest", help="Backtest the strategy over historical data")
    bt.add_argument("--days", type=int, default=None, help="Override config.backtest.days")

    live = sub.add_parser("paper", help="Run live paper trading (simulated, no real orders)")
    live.add_argument("--iterations", type=int, default=None, help="Stop after N polls (default: run forever)")

    args = parser.parse_args()
    cfg = load_config(args.config)

    if args.command == "backtest":
        if args.days:
            cfg["backtest"]["days"] = args.days
        result = run_backtest(cfg)
        print_report(result)
    elif args.command == "paper":
        run_live_paper(cfg, max_iterations=args.iterations)


if __name__ == "__main__":
    main()
