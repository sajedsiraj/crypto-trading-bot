import json
import os
from datetime import date
from pathlib import Path

import requests

ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
MODEL = "claude-haiku-5-5"
PRICE_PER_TOKEN = {"input": 0.10 / 1_000_000, "output": 0.50 / 1_000_000}


class LLMUnavailable(RuntimeError):
    pass


def _today() -> str:
    return date.today().isoformat()


def _load_usage(path: Path) -> dict:
    if path.exists():
        return json.loads(path.read_text())
    return {"date": _today(), "spent_usd": 0.0}


def _save_usage(path: Path, state: dict):
    path.write_text(json.dumps(state, indent=2))


def _reserve_budget(usage_file: str, max_daily_cost_usd: float) -> tuple[Path, dict]:
    """Raise if today's spend already hit the cap; otherwise return state to update."""
    path = Path(usage_file)
    state = _load_usage(path)
    if state.get("date") != _today():
        state = {"date": _today(), "spent_usd": 0.0}
    if state["spent_usd"] >= max_daily_cost_usd:
        raise LLMUnavailable(
            f"Daily LLM budget (${max_daily_cost_usd:.2f}) reached "
            f"(${state['spent_usd']:.4f} spent today)"
        )
    return path, state


def _record_spend(path: Path, state: dict, usage: dict):
    cost = (
        usage.get("input_tokens", 0) * PRICE_PER_TOKEN["input"]
        + usage.get("output_tokens", 0) * PRICE_PER_TOKEN["output"]
    )
    state["spent_usd"] = state["spent_usd"] + cost
    _save_usage(path, state)


def call_claude(system: str, user: str, cfg: dict, max_tokens: int = 300) -> str:
    llm_cfg = cfg["llm"]
    usage_path, usage_state = _reserve_budget(llm_cfg["usage_file"], llm_cfg["max_daily_cost_usd"])

    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        raise LLMUnavailable("ANTHROPIC_API_KEY is not set in this environment")

    resp = requests.post(
        ANTHROPIC_URL,
        headers={
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        },
        json={
            "model": MODEL,
            "max_tokens": max_tokens,
            "system": system,
            "messages": [{"role": "user", "content": user}],
        },
        timeout=30,
    )
    resp.raise_for_status()
    data = resp.json()
    _record_spend(usage_path, usage_state, data.get("usage", {}))
    return "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text")


def call_claude_json(system: str, user: str, cfg: dict, max_tokens: int = 300) -> dict:
    text = call_claude(system, user, cfg, max_tokens)
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise LLMUnavailable(f"Claude didn't return JSON: {text!r}")
    return json.loads(text[start : end + 1])
