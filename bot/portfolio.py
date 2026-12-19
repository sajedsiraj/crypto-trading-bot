from dataclasses import dataclass, field


@dataclass
class Trade:
    timestamp: str
    side: str
    price: float
    qty: float
    reason: str
    symbol: str = ""


@dataclass
class PaperPortfolio:
    """A simulated spot portfolio. No real orders are ever placed.

    Supports one "primary" symbol (its position lives directly in
    position_qty/entry_price, for backward compatibility with older state
    files and tools) plus any number of additional symbols, tracked in
    `positions`, all sharing one cash pool.
    """

    cash: float
    position_qty: float = 0.0
    entry_price: float = 0.0
    position_size_pct: float = 0.95
    stop_loss_pct: float = 0.03
    taker_fee_pct: float = 0.001
    trades: list = field(default_factory=list)
    day_date: str = ""
    day_start_equity: float = 0.0
    daily_history: list = field(default_factory=list)
    positions: dict = field(default_factory=dict)
    primary_symbol: str = "BTC/USD"
    # Free-form per-bot bookkeeping that must survive between runs (e.g. the
    # BTC buy-and-hold benchmark start, or the momentum bot's last daily
    # rebalance date). Persisted as-is.
    meta: dict = field(default_factory=dict)

    def _get_qty_entry(self, symbol: str):
        if symbol == self.primary_symbol:
            return self.position_qty, self.entry_price
        pos = self.positions.get(symbol, {})
        return pos.get("qty", 0.0), pos.get("entry_price", 0.0)

    def _set_qty_entry(self, symbol: str, qty: float, entry_price: float):
        if symbol == self.primary_symbol:
            self.position_qty = qty
            self.entry_price = entry_price
        else:
            self.positions[symbol] = {"qty": qty, "entry_price": entry_price}

    def position_for(self, symbol: str = None):
        """Returns (qty, entry_price) for the given symbol (or the primary one)."""
        return self._get_qty_entry(symbol or self.primary_symbol)

    def in_position(self, symbol: str = None) -> bool:
        qty, _ = self._get_qty_entry(symbol or self.primary_symbol)
        return qty > 0

    def roll_day(self, date_str: str, current_equity: float):
        """Reset the daily-drawdown baseline when the UTC date changes,
        recording the day that just ended so a P&L calendar can be built."""
        if date_str != self.day_date:
            if self.day_date and self.day_start_equity:
                pnl = current_equity - self.day_start_equity
                self.daily_history.append({
                    "date": self.day_date,
                    "start_equity": self.day_start_equity,
                    "end_equity": current_equity,
                    "pnl": pnl,
                    "pnl_pct": pnl / self.day_start_equity * 100,
                })
            self.day_date = date_str
            self.day_start_equity = current_equity

    def daily_drawdown_pct(self, current_equity: float) -> float:
        if not self.day_start_equity:
            return 0.0
        return max(0.0, 1 - current_equity / self.day_start_equity)

    def buy(self, timestamp, price: float, reason: str = "signal", symbol: str = None):
        symbol = symbol or self.primary_symbol
        if self.in_position(symbol):
            return
        spend = self.cash * self.position_size_pct
        fee = spend * self.taker_fee_pct
        qty = (spend - fee) / price
        self.cash -= spend
        self._set_qty_entry(symbol, qty, price)
        self.trades.append(Trade(str(timestamp), "buy", price, qty, reason, symbol))

    def sell(self, timestamp, price: float, reason: str = "signal", symbol: str = None):
        symbol = symbol or self.primary_symbol
        if not self.in_position(symbol):
            return
        qty, _ = self._get_qty_entry(symbol)
        proceeds = qty * price
        fee = proceeds * self.taker_fee_pct
        self.cash += proceeds - fee
        self.trades.append(Trade(str(timestamp), "sell", price, qty, reason, symbol))
        self._set_qty_entry(symbol, 0.0, 0.0)

    def buy_value(self, timestamp, price: float, spend: float, reason: str = "rebalance", symbol: str = None):
        """Spend `spend` USD (fee included) on `symbol`, adding to any open
        position at a quantity-weighted average entry price. Used by bots
        that size positions to a target weight instead of a fixed % of cash."""
        symbol = symbol or self.primary_symbol
        spend = min(spend, self.cash)
        if spend <= 0 or price <= 0:
            return
        fee = spend * self.taker_fee_pct
        new_qty = (spend - fee) / price
        qty, entry = self._get_qty_entry(symbol)
        total_qty = qty + new_qty
        avg_entry = (qty * entry + new_qty * price) / total_qty
        self.cash -= spend
        self._set_qty_entry(symbol, total_qty, avg_entry)
        self.trades.append(Trade(str(timestamp), "buy", price, new_qty, reason, symbol))

    def sell_qty(self, timestamp, price: float, qty_to_sell: float, reason: str = "rebalance", symbol: str = None):
        """Sell part (or all) of an open position; the entry price of what
        remains is unchanged."""
        symbol = symbol or self.primary_symbol
        qty, entry = self._get_qty_entry(symbol)
        qty_to_sell = min(qty_to_sell, qty)
        if qty_to_sell <= 0:
            return
        if qty - qty_to_sell < qty * 1e-9:
            qty_to_sell = qty
        proceeds = qty_to_sell * price
        self.cash += proceeds - proceeds * self.taker_fee_pct
        self.trades.append(Trade(str(timestamp), "sell", price, qty_to_sell, reason, symbol))
        remaining = qty - qty_to_sell
        self._set_qty_entry(symbol, remaining, entry if remaining > 0 else 0.0)

    def check_stop_loss(self, timestamp, price: float, symbol: str = None):
        symbol = symbol or self.primary_symbol
        qty, entry_price = self._get_qty_entry(symbol)
        if qty > 0 and price <= entry_price * (1 - self.stop_loss_pct):
            self.sell(timestamp, price, reason="stop_loss", symbol=symbol)

    def equity(self, prices) -> float:
        """`prices` is either a single float (the primary symbol's current
        price -- the original, single-asset call shape) or a dict of
        {symbol: price} covering some or all open positions."""
        if isinstance(prices, dict):
            primary_price = prices.get(self.primary_symbol, self.entry_price)
        else:
            primary_price = prices
        total = self.cash + self.position_qty * primary_price
        for symbol, pos in self.positions.items():
            qty = pos.get("qty", 0.0)
            if qty > 0:
                price = prices.get(symbol, pos.get("entry_price", 0.0)) if isinstance(prices, dict) else pos.get("entry_price", 0.0)
                total += qty * price
        return total

    def to_dict(self) -> dict:
        return {
            "cash": self.cash,
            "position_qty": self.position_qty,
            "entry_price": self.entry_price,
            "positions": self.positions,
            "trades": [t.__dict__ for t in self.trades],
            "day_date": self.day_date,
            "day_start_equity": self.day_start_equity,
            "daily_history": self.daily_history,
            "meta": self.meta,
        }

    @classmethod
    def from_dict(cls, data: dict, **kwargs) -> "PaperPortfolio":
        p = cls(cash=data["cash"], **kwargs)
        p.position_qty = data.get("position_qty", 0.0)
        p.entry_price = data.get("entry_price", 0.0)
        p.positions = data.get("positions", {})
        p.trades = [Trade(**t) for t in data.get("trades", [])]
        p.day_date = data.get("day_date", "")
        p.day_start_equity = data.get("day_start_equity", 0.0)
        p.daily_history = data.get("daily_history", [])
        p.meta = data.get("meta", {}) or {}
        return p
