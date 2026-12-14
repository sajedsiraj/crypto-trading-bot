import pandas as pd


def add_indicators(df: pd.DataFrame, sma_short: int, sma_long: int, rsi_period: int) -> pd.DataFrame:
    df = df.copy()
    df["sma_short"] = df["close"].rolling(sma_short).mean()
    df["sma_long"] = df["close"].rolling(sma_long).mean()

    delta = df["close"].diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.rolling(rsi_period).mean()
    avg_loss = loss.rolling(rsi_period).mean()
    rs = avg_gain / avg_loss.replace(0, 1e-9)
    df["rsi"] = 100 - (100 / (1 + rs))

    return df


def generate_signal(row, prev_row, rsi_buy_max: float, rsi_sell_min: float) -> str:
    """SMA crossover with an RSI filter.

    Buy:  short SMA crosses above long SMA, and we're not already overbought.
    Sell: short SMA crosses below long SMA, and we're not already oversold.
    """
    if pd.isna(row["sma_long"]) or pd.isna(prev_row["sma_long"]) or pd.isna(row["rsi"]):
        return "hold"

    crossed_up = prev_row["sma_short"] <= prev_row["sma_long"] and row["sma_short"] > row["sma_long"]
    crossed_down = prev_row["sma_short"] >= prev_row["sma_long"] and row["sma_short"] < row["sma_long"]

    if crossed_up and row["rsi"] < rsi_buy_max:
        return "buy"
    if crossed_down and row["rsi"] > rsi_sell_min:
        return "sell"
    return "hold"
