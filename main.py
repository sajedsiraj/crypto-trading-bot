import argparse

from bot.config import load_config
from bot.backtest import run_backtest, print_report
from bot.live import run_live_paper
from bot.ifvg_live import run_live_ifvg
from bot.crt_live import run_live_crt
from bot.momentum_live import run_live_momentum
from bot.funding_carry_live import run_live_funding_carry


def main():
    parser = argparse.ArgumentParser(description="Paper-trading crypto bots (SMA/RSI, Momentum, and Funding Carry, compared side by side; IFVG and CRT are retired but kept runnable)")
    parser.add_argument("--config", default="config.yaml")
    sub = parser.add_subparsers(dest="command", required=True)

    bt = sub.add_parser("backtest", help="Backtest the SMA/RSI strategy over historical data")
    bt.add_argument("--days", type=int, default=None, help="Override config.backtest.days")

    live = sub.add_parser("paper", help="Run the SMA/RSI bot live on paper (simulated, no real orders)")
    live.add_argument("--iterations", type=int, default=None, help="Stop after N polls (default: run forever)")

    ifvg = sub.add_parser("ifvg", help="Run the (retired) Inverse Fair Value Gap bot live on paper (simulated, no real orders)")
    ifvg.add_argument("--iterations", type=int, default=None, help="Stop after N polls (default: run forever)")

    crt = sub.add_parser("crt", help="Run the (retired) Candle Range Theory bot live on paper (simulated, no real orders)")
    crt.add_argument("--iterations", type=int, default=None, help="Stop after N polls (default: run forever)")

    momentum = sub.add_parser("momentum", help="Run the time-series momentum bot live on paper (simulated, no real orders)")
    momentum.add_argument("--iterations", type=int, default=None, help="Stop after N polls (default: run forever)")

    funding_carry = sub.add_parser("funding-carry", help="Run the perpetual-futures funding-rate carry bot live on paper (simulated, no real orders)")
    funding_carry.add_argument("--iterations", type=int, default=None, help="Stop after N polls (default: run forever)")

    args = parser.parse_args()
    cfg = load_config(args.config)

    if args.command == "backtest":
        if args.days:
            cfg["backtest"]["days"] = args.days
        result = run_backtest(cfg)
        print_report(result)
    elif args.command == "paper":
        run_live_paper(cfg, max_iterations=args.iterations)
    elif args.command == "ifvg":
        run_live_ifvg(cfg, max_iterations=args.iterations)
    elif args.command == "crt":
        run_live_crt(cfg, max_iterations=args.iterations)
    elif args.command == "momentum":
        run_live_momentum(cfg, max_iterations=args.iterations)
    elif args.command == "funding-carry":
        run_live_funding_carry(cfg, max_iterations=args.iterations)


if __name__ == "__main__":
    main()
