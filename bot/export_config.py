"""Flattens config.yaml into config.json so the static dashboard (docs/index.html)
can fetch it without a YAML parser in the browser. Regenerated on every bot run."""
import json
from pathlib import Path

from .config import load_config


def flatten(cfg: dict) -> dict:
    return {
        "exchange": cfg["exchange"],
        "symbol": cfg["symbol"],
        "symbols": cfg.get("symbols") or [cfg["symbol"]],
        "timeframe": cfg["timeframe"],
        "sma_short": cfg["strategy"]["sma_short"],
        "sma_long": cfg["strategy"]["sma_long"],
        "rsi_period": cfg["strategy"]["rsi_period"],
        "rsi_buy_max": cfg["strategy"]["rsi_buy_max"],
        "rsi_sell_min": cfg["strategy"]["rsi_sell_min"],
        "initial_balance_usd": cfg["risk"]["initial_balance_usd"],
        "position_size_pct": cfg["risk"]["position_size_pct"],
        "stop_loss_pct": cfg["risk"]["stop_loss_pct"],
        "taker_fee_pct": cfg["risk"]["taker_fee_pct"],
        "min_risk_reward": cfg["risk"]["min_risk_reward"],
        "max_daily_loss_pct": cfg["risk"]["max_daily_loss_pct"],
        "council_enabled": cfg["council"]["enabled"],
        "news_lookback_hours": cfg["council"]["news_lookback_hours"],
        "fear_greed_extreme_low": cfg["council"]["fear_greed_extreme_low"],
        "fear_greed_extreme_high": cfg["council"]["fear_greed_extreme_high"],
        "volume_spike_multiple": cfg["council"]["volume_spike_multiple"],
        "max_daily_cost_usd": cfg["llm"]["max_daily_cost_usd"],
    }


def main():
    cfg = load_config()
    Path("config.json").write_text(json.dumps(flatten(cfg), indent=2) + "\n")


if __name__ == "__main__":
    main()
