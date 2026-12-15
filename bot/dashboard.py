"""Public, read-only telemetry for the trading dashboard.

This module observes a completed iteration. It does not create signals, place
orders, or alter portfolio state. Only public market and paper-account data
are written; credentials and configuration secrets are never serialized.

Supports two call shapes: the original single-symbol one (kept so existing
callers/tests and the single-symbol fields in the output -- `market`,
`indicators`, `decision`, `council` -- keep working), and a newer
per_symbol/prices shape for multiple symbols sharing one portfolio. The
output's `market`/`indicators`/`decision`/`council` always describe the
*primary* symbol; `markets`/`decisions` cover every symbol.
"""
import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path


def _candle_seconds(timeframe: str) -> int:
    """Parse a ccxt-style timeframe ('15m', '1h', '4h', '1d', ...) into seconds."""
    m = re.match(r"^(\d+)([mhd])$", timeframe or "1h")
    if not m:
        return 3600
    n, unit = int(m.group(1)), m.group(2)
    return n * (60 if unit == "m" else 3600 if unit == "h" else 86400)


def _bucket(at_iso: str, candle_seconds: int) -> int:
    epoch = int(datetime.fromisoformat(at_iso.replace("Z", "+00:00")).timestamp())
    return epoch - (epoch % candle_seconds)


def _number(value):
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def write_snapshot(path, *, portfolio, cfg, now=None,
                    # legacy single-symbol call shape
                    candle=None, current_price=None, decision=None, transcript=None, approved=None,
                    # multi-symbol call shape
                    per_symbol=None, primary_symbol=None, prices=None):
    path = Path(path)
    now = now or datetime.now(timezone.utc)
    at = now.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    previous = {}
    try:
        previous = json.loads(path.read_text())
    except (OSError, ValueError):
        pass

    if per_symbol is None:
        primary_symbol = cfg.get("symbol")
        per_symbol = {primary_symbol: {
            "decision": decision, "transcript": transcript or [],
            "approved": approved,
            "candle": candle if candle is not None else {},
            "current_price": current_price,
        }}
        equity = portfolio.equity(float(current_price))
    else:
        equity = portfolio.equity(prices or {})

    history = previous.get("equity_history", []) if isinstance(previous, dict) else []
    # Keep one observed value per candle period, at its actual observation
    # time. Rechecking the same candle does not inflate the chart with
    # duplicate points, but the bucket size tracks the configured timeframe
    # instead of being hardcoded to an hour, so faster-than-hourly checks
    # (e.g. 15m candles) still get proportionally finer history.
    candle_seconds = _candle_seconds(cfg.get("timeframe"))
    current_bucket = _bucket(at, candle_seconds)
    history = [row for row in history if isinstance(row, dict)
               and isinstance(row.get("at"), str)
               and _bucket(row["at"], candle_seconds) != current_bucket
               and _number(row.get("equity")) is not None]
    history.append({"at": at, "equity": equity})
    # Keep ~30 days of buckets regardless of bucket size.
    max_points = max(720, int(30 * 86400 / candle_seconds))
    history = sorted(history, key=lambda row: row["at"])[-max_points:]

    markets = {}
    decisions = {}
    for symbol, info in per_symbol.items():
        c = info.get("candle")
        if c is None:
            c = {}
        markets[symbol] = {
            "exchange": cfg["exchange"], "symbol": symbol, "timeframe": cfg["timeframe"],
            "price": _number(info.get("current_price")),
            "closed_candle_at": str(c.get("timestamp", "")),
            "indicators": {
                "sma_short": _number(c.get("sma_short")),
                "sma_long": _number(c.get("sma_long")),
                "rsi": _number(c.get("rsi")),
            },
        }
        t = info.get("transcript") or []
        decisions[symbol] = {
            "decision": info.get("decision"),
            "council": {
                "evaluated": bool(t),
                "approved": info.get("approved") if t else None,
                "transcript": [{"bot": msg.bot, "text": msg.text} for msg in t],
            },
        }

    positions_out = {}
    for symbol, pos in portfolio.positions.items():
        qty = pos.get("qty", 0.0)
        if qty:
            price = (prices or {}).get(symbol, pos.get("entry_price", 0.0))
            positions_out[symbol] = {
                "qty": qty, "entry_price": pos.get("entry_price", 0.0),
                "value": qty * price,
            }

    primary = primary_symbol or next(iter(per_symbol), None)
    primary_info = per_symbol.get(primary, {})
    primary_market = markets.get(primary, {})
    primary_council = decisions.get(primary, {}).get("council", {"evaluated": False, "approved": None, "transcript": []})

    snapshot = {
        "schema_version": 1,
        "updated_at": at,
        # --- single-symbol fields, kept for older dashboards: describe the primary symbol ---
        "market": primary_market,
        "portfolio": {
            "cash": portfolio.cash,
            "position_qty": portfolio.position_qty,
            "equity": equity,
            "positions": positions_out,
        },
        "indicators": primary_market.get("indicators", {}),
        "decision": primary_info.get("decision"),
        "council": primary_council,
        # --- multi-symbol fields ---
        "markets": markets,
        "decisions": decisions,
        "equity_history": history,
    }
    # Replace atomically so a local dashboard never reads a half-written file.
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(snapshot, indent=2, allow_nan=False) + "\n")
    temporary.replace(path)
