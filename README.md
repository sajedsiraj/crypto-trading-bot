# Crypto Paper-Trading Bot

A **paper-trading only** crypto bot. It reads real public market data (via
[ccxt](https://github.com/ccxt/ccxt), currently pointed at Kraken) and
simulates trades locally. **It never places a real order and never needs
API keys.**

Trades four pairs (BTC/USD, ETH/USD, NEAR/USD, TAO/USD) out of one shared
paper cash pool, so a signal on one coin doesn't block the others.

Strategy: SMA crossover (4-period fast SMA crosses the 10-period slow SMA)
filtered by RSI, so it won't buy into an already-overbought move or
panic-sell an already oversold dip. Includes a stop-loss and simple position
sizing. Tuned to trade fairly often (~2.5x more often than a slower 9/21
crossover in backtests) since this is paper money and more trades means more
to learn from.

## Running it continuously (GitHub Actions)

`.github/workflows/paper-trade.yml` runs the bot automatically on GitHub's
own servers, every hour, with nothing to keep open on your end:

1. Checks out this repo
2. Installs dependencies
3. Runs `python main.py paper --iterations 1` (one price check + trade
   decision, same logic as running it locally)
4. Commits the updated `state.json`/`llm_usage.json` back to the repo, so
   the next run picks up where this one left off

**To enable real LLM calls for News/Skeptic in these runs** (optional — they
fall back to rule-based logic automatically without it): add a repository
secret named `ANTHROPIC_API_KEY` in **Settings → Secrets and variables →
Actions → New repository secret**. This is separate from any environment
variable you set up elsewhere — GitHub Actions only reads its own secrets.

You can also trigger a run manually anytime from the repo's **Actions** tab
→ "Paper Trading Bot" → **Run workflow**, or watch each run's output there.

## Live dashboard (GitHub Pages)

`docs/index.html` is a self-contained static dashboard — no build step — that
fetches `state.json`, `config.json` and recent Actions runs straight from this
public repo in the visitor's own browser and re-fetches every 5 minutes.

**To publish it:** Settings → Pages → Source: **Deploy from a branch** →
Branch: `main`, folder `/docs` → Save. GitHub then serves it at
`https://<your-username>.github.io/crypto-trading-bot/` within a minute or two.

## The "trading desk" council (live paper mode)

Every time the strategy wants to act, the signal gets reviewed by a few
specialized checks before it can execute — each backed by real data, no
mock output:

- **Charts** — the SMA/RSI crossover signal itself
- **Scout** — flags unusual trading volume (vs. the recent rolling average)
- **Sentiment** — the real Crypto Fear & Greed Index (alternative.me, free/keyless)
- **News** — recent headlines from Cointelegraph's RSS feed, scanned for
  risk keywords (hack, exploit, ban, lawsuit, delist, ...)
- **Skeptic** — the risk gate: blocks the trade if risk:reward is below
  `risk.min_risk_reward`, today's drawdown exceeds `risk.max_daily_loss_pct`,
  or News flagged something in the last `council.news_lookback_hours`
- **Chief** — prints the verdict

Sell/exit signals are never blocked — only new buys can be vetoed. Turn it
off by setting `council.enabled: false` in `config.yaml`. The council only
runs in `paper` (live) mode, not in `backtest`, since there's no point-in-time
historical news/sentiment to replay accurately.

### News and Skeptic are real LLM calls

**News** and **Skeptic** call the Claude API (`claude-haiku-5-5`) to reason
about the actual headlines and trade context in natural language, instead of
just matching keywords:

- **News** reads the real headlines and judges whether any pose a material,
  immediate risk — not just "does a scary word appear."
- **Skeptic** first enforces hard, non-negotiable quant gates (risk:reward,
  daily loss limit) with no LLM involved — those can never be argued around.
  Only once the numbers check out does it ask Claude for a qualitative
  second opinion (e.g. "this looks like chasing a pump into extreme greed"),
  which can still veto the trade.

**Setup:** add an environment variable named `ANTHROPIC_API_KEY` in this
cloud environment's settings (environment menu in the session's title bar →
Edit → environment variables) with your Anthropic API key. A new session
picks it up.

**Fallback:** if the key is missing or the API call fails for any reason,
both bots fall back to their original rule-based logic automatically (tagged
`[rule-based]` in the transcript) — a flaky LLM call never crashes the bot or
blocks trading.

**Spending cap:** `llm.max_daily_cost_usd` in `config.yaml` (default $0.50/day)
is a hard local cap, tracked in `llm_usage.json` from each call's actual
token usage at Haiku 5.5 pricing. Once today's estimated spend hits the cap,
News/Skeptic stop calling the API for the rest of the day and fall back to
rule-based logic automatically — no crash, no blocked trading, just no more
LLM spend until the next day. This is a best-effort local estimate, not an
enforced billing limit — for a real hard backstop, also set a spending limit
on your Anthropic account itself (console.anthropic.com → Settings → Billing).

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Usage

Backtest over historical candles:

```bash
python main.py backtest --days 90
```

Run a live paper-trading loop (polls real-time prices, simulates fills,
persists portfolio state to `state.json` between runs — still no real
orders):

```bash
python main.py paper
```

All parameters (exchange, symbol, timeframe, SMA/RSI periods, position
sizing, stop-loss, fees) live in `config.yaml`.

## Notes / limitations

- This is a simple trend-following strategy for learning and experimentation,
  not a validated trading system. Past backtest performance does not predict
  future results.
- Backtests include a simulated taker fee but not slippage, which real
  execution would add.
- To go live on a real exchange you would need to add authenticated order
  placement via ccxt (API keys, position reconciliation, error handling for
  partial fills/rejections, etc.) — intentionally **not** included here.
