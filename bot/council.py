from dataclasses import dataclass

from .sources import fetch_fear_greed, fetch_news_headlines
from .llm import call_claude_json

NEGATIVE_KEYWORDS = [
    "hack", "hacked", "exploit", "exploited", "ban", "banned", "lawsuit",
    "sued", "delist", "delisted", "seized", "charged", "fraud", "collapse",
    "insolvent", "bankruptcy", "halt", "halted", "rug pull",
]


@dataclass
class BotMessage:
    bot: str
    text: str


def scout_check(df, volume_spike_multiple: float) -> BotMessage:
    recent_volume = df.iloc[-1]["volume"]
    avg_volume = df["volume"].iloc[-21:-1].mean()
    ratio = recent_volume / avg_volume if avg_volume else 0
    if ratio >= volume_spike_multiple:
        return BotMessage("Scout", f"Volume {ratio:.1f}x average — flagged, watch for a real move.")
    return BotMessage("Scout", f"Volume {ratio:.1f}x average — nothing unusual.")


def _news_check_keywords(headlines: list[dict], lookback_hours: int) -> tuple[BotMessage, bool]:
    hits = [h["title"] for h in headlines if any(k in h["title"].lower() for k in NEGATIVE_KEYWORDS)]
    if hits:
        return BotMessage("News", f"[rule-based] Risk headline in last {lookback_hours}h: \"{hits[0]}\""), True
    return BotMessage("News", f"[rule-based] No risk headlines in the last {lookback_hours}h."), False


def news_check(lookback_hours: int, symbol: str, cfg: dict) -> tuple[BotMessage, bool]:
    try:
        headlines = fetch_news_headlines(lookback_hours)
    except Exception as e:
        return BotMessage("News", f"Couldn't reach news feed ({e}); treating as no news."), False

    if not headlines:
        return BotMessage("News", f"No headlines in the last {lookback_hours}h."), False

    try:
        result = call_claude_json(
            system=(
                "You are a crypto market risk analyst. You are given recent crypto news "
                "headlines and must judge whether any of them pose a material, immediate "
                "risk to trading right now — things like exchange hacks, regulatory bans, "
                "lawsuits, delistings, fraud, or a major negative macro shock. Routine or "
                "minor news is not a risk. Respond with ONLY a compact JSON object: "
                '{"risk": true or false, "reason": "<one short sentence>"}. No other text.'
            ),
            user=f"Asset: {symbol}\nRecent headlines (last {lookback_hours}h):\n"
            + "\n".join(f"- {h['title']}" for h in headlines),
            cfg=cfg,
        )
        return BotMessage("News", result["reason"]), bool(result["risk"])
    except Exception:
        return _news_check_keywords(headlines, lookback_hours)


def sentiment_check(extreme_low: int, extreme_high: int) -> BotMessage:
    try:
        fng = fetch_fear_greed()
    except Exception as e:
        return BotMessage("Sentiment", f"Couldn't reach Fear & Greed Index ({e}); treating as neutral.")

    value, label = fng["value"], fng["classification"]
    if value <= extreme_low:
        return BotMessage("Sentiment", f"Fear & Greed = {value} ({label}) — extreme fear, be cautious buying dips.")
    if value >= extreme_high:
        return BotMessage("Sentiment", f"Fear & Greed = {value} ({label}) — extreme greed, chasing is risky here.")
    return BotMessage("Sentiment", f"Fear & Greed = {value} ({label}) — unremarkable.")


def skeptic_review(
    side: str,
    entry_price: float,
    stop_price: float,
    target_price: float,
    min_risk_reward: float,
    news_msg: BotMessage,
    news_flagged: bool,
    sentiment_msg: BotMessage,
    scout_msg: BotMessage,
    daily_drawdown_pct: float,
    max_daily_loss_pct: float,
    cfg: dict,
) -> tuple[BotMessage, bool]:
    if side != "buy":
        return BotMessage("Skeptic", "Sell/exit signal — no veto needed."), True

    # Hard, non-negotiable quant gates. These never depend on an LLM call.
    if daily_drawdown_pct >= max_daily_loss_pct:
        return (
            BotMessage("Skeptic", f"Against. Today's drawdown is {daily_drawdown_pct:.1%}, over the {max_daily_loss_pct:.0%} limit. Blocked."),
            False,
        )

    if news_flagged:
        return BotMessage("Skeptic", f"Against. News bot flagged a risk headline ({news_msg.text}). Blocked."), False

    risk = entry_price - stop_price
    reward = target_price - entry_price
    rr = reward / risk if risk > 0 else 0
    if min_risk_reward and rr < min_risk_reward:
        return (
            BotMessage("Skeptic", f"Against. Risk:reward is {rr:.2f}:1, below the {min_risk_reward:.1f}:1 minimum. Blocked."),
            False,
        )

    # Quant gates passed. Now get a qualitative second opinion from an LLM
    # acting as a genuinely skeptical risk manager — it can still veto for
    # softer reasons even though the numbers check out.
    try:
        result = call_claude_json(
            system=(
                "You are Skeptic, a deliberately skeptical crypto trading risk manager. "
                "Quantitative risk checks already passed (risk:reward and daily drawdown "
                "are both fine). Your job is to look for qualitative reasons this specific "
                "trade might still be a bad idea right now — e.g. chasing a move after an "
                "unusual volume spike during extreme greed, buying right into a known risk "
                "headline, or other red flags from the context given. Lean toward blocking "
                "when something looks off; approve when nothing does. Respond with ONLY a "
                'compact JSON object: {"approved": true or false, "reason": "<one short '
                'sentence>"}. No other text.'
            ),
            user=(
                f"Side: {side}\nEntry: {entry_price:.2f}\nStop: {stop_price:.2f}\n"
                f"Target: {target_price:.2f}\nRisk:reward: {rr:.2f}:1\n"
                f"Scout says: {scout_msg.text}\nSentiment says: {sentiment_msg.text}\n"
                f"News says: {news_msg.text}"
            ),
            cfg=cfg,
        )
        prefix = "Approved." if result["approved"] else "Against."
        return BotMessage("Skeptic", f"{prefix} {result['reason']}"), bool(result["approved"])
    except Exception:
        return BotMessage("Skeptic", f"[rule-based] Approved. Risk:reward {rr:.2f}:1, no blockers."), True


def run_council(
    side: str,
    df,
    entry_price: float,
    stop_price: float,
    target_price: float,
    cfg: dict,
    daily_drawdown_pct: float,
    symbol: str = None,
) -> tuple[bool, list[BotMessage]]:
    """Run every bot's check for a candidate trade, return (approved, transcript)."""
    c = cfg["council"]
    r = cfg["risk"]
    transcript: list[BotMessage] = []
    symbol = symbol or cfg["symbol"]

    scout_msg = scout_check(df, c["volume_spike_multiple"])
    transcript.append(scout_msg)

    news_msg, news_flagged = news_check(c["news_lookback_hours"], symbol, cfg)
    transcript.append(news_msg)

    sentiment_msg = sentiment_check(c["fear_greed_extreme_low"], c["fear_greed_extreme_high"])
    transcript.append(sentiment_msg)

    skeptic_msg, approved = skeptic_review(
        side, entry_price, stop_price, target_price, r["min_risk_reward"],
        news_msg, news_flagged, sentiment_msg, scout_msg,
        daily_drawdown_pct, r["max_daily_loss_pct"], cfg,
    )
    transcript.append(skeptic_msg)

    chief_verdict = "Order approved." if approved else "Order blocked."
    transcript.append(BotMessage("Chief", chief_verdict))

    return approved, transcript


def print_transcript(transcript: list[BotMessage]):
    for msg in transcript:
        print(f"  [{msg.bot}] {msg.text}")
