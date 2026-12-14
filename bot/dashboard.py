"""Public, read-only telemetry for the trading dashboard.

This module observes a completed iteration. It does not create signals, place
orders, or alter portfolio state. Only public market and paper-account data
are written; credentials and configuration secrets are never serialized.
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path


def _number(value):
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def write_snapshot(path, *, portfolio, cfg, candle, current_price,
                   decision, transcript, approved, now=None):
    path = Path(path)
    now = now or datetime.now(timezone.utc)
    at = now.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    previous = {}
    try:
        previous = json.loads(path.read_text())
    except (OSError, ValueError):
        pass

    equity = portfolio.equity(float(current_price))
    history = previous.get("equity_history", []) if isinstance(previous, dict) else []
    # Keep one observed value per UTC hour, at its actual observation time.
    # Rechecking a candle does not inflate the chart with duplicate points.
    history = [row for row in history if isinstance(row, dict)
               and isinstance(row.get("at"), str)
               and row["at"][:13] != at[:13]
               and _number(row.get("equity")) is not None]
    history.append({"at": at, "equity": equity})
    history = sorted(history, key=lambda row: row["at"])[-720:]
    snapshot = {
        "schema_version": 1,
        "updated_at": at,
        "market": {
            "exchange": cfg["exchange"], "symbol": cfg["symbol"],
            "timeframe": cfg["timeframe"], "price": float(current_price),
            "closed_candle_at": str(candle["timestamp"]),
        },
        "portfolio": {
            "cash": portfolio.cash, "position_qty": portfolio.position_qty,
            "equity": equity,
        },
        "indicators": {
            "sma_short": _number(candle["sma_short"]),
            "sma_long": _number(candle["sma_long"]),
            "rsi": _number(candle["rsi"]),
        },
        "decision": decision,
        "council": {
            "evaluated": bool(transcript),
            "approved": approved if transcript else None,
            "transcript": [{"bot": msg.bot, "text": msg.text} for msg in transcript],
        },
        "equity_history": history,
    }
    # Replace atomically so a local dashboard never reads a half-written file.
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(snapshot, indent=2, allow_nan=False) + "\n")
    temporary.replace(path)
