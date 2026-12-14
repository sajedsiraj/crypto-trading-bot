from dataclasses import dataclass, field


@dataclass
class Trade:
    timestamp: str
    side: str
    price: float
    qty: float
    reason: str


@dataclass
class PaperPortfolio:
    """A simulated spot portfolio. No real orders are ever placed."""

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

    @property
    def in_position(self) -> bool:
        return self.position_qty > 0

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

    def buy(self, timestamp, price: float, reason: str = "signal"):
        if self.in_position:
            return
        spend = self.cash * self.position_size_pct
        fee = spend * self.taker_fee_pct
        qty = (spend - fee) / price
        self.cash -= spend
        self.position_qty = qty
        self.entry_price = price
        self.trades.append(Trade(str(timestamp), "buy", price, qty, reason))

    def sell(self, timestamp, price: float, reason: str = "signal"):
        if not self.in_position:
            return
        proceeds = self.position_qty * price
        fee = proceeds * self.taker_fee_pct
        self.cash += proceeds - fee
        self.trades.append(Trade(str(timestamp), "sell", price, self.position_qty, reason))
        self.position_qty = 0.0
        self.entry_price = 0.0

    def check_stop_loss(self, timestamp, price: float):
        if self.in_position and price <= self.entry_price * (1 - self.stop_loss_pct):
            self.sell(timestamp, price, reason="stop_loss")

    def equity(self, price: float) -> float:
        return self.cash + self.position_qty * price

    def to_dict(self) -> dict:
        return {
            "cash": self.cash,
            "position_qty": self.position_qty,
            "entry_price": self.entry_price,
            "trades": [t.__dict__ for t in self.trades],
            "day_date": self.day_date,
            "day_start_equity": self.day_start_equity,
            "daily_history": self.daily_history,
        }

    @classmethod
    def from_dict(cls, data: dict, **kwargs) -> "PaperPortfolio":
        p = cls(cash=data["cash"], **kwargs)
        p.position_qty = data.get("position_qty", 0.0)
        p.entry_price = data.get("entry_price", 0.0)
        p.trades = [Trade(**t) for t in data.get("trades", [])]
        p.day_date = data.get("day_date", "")
        p.day_start_equity = data.get("day_start_equity", 0.0)
        p.daily_history = data.get("daily_history", [])
        return p
