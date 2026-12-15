"""EUR/USD forward simulation. Reads public candles only, never submits orders."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import json
import math
import time
from pathlib import Path
from urllib.request import urlopen

LONDON = ZoneInfo("Europe/London")
PERTH = ZoneInfo("Australia/Perth")
STATE = Path("eurusd_paper.json")
BAR = 300
MAX_ENTRIES = 30
FEE = 0.00004  # model charge per side, not a broker quotation


def prices(pair):
    with urlopen("https://api.kraken.com/0/public/OHLC?pair=" + pair + "&interval=5", timeout=20) as response:
        doc = json.load(response)
    if doc["error"]:
        raise ValueError(doc["error"])
    rows = doc["result"][{"EURUSD": "ZEURZUSD", "AUDUSD": "AUDUSD"}[pair]]
    result = {}
    for row in rows[:-1]:  # Kraken includes the unfinished bar last
        ts = int(row[0])
        o, h, l, c = map(float, row[1:5])
        if ts % BAR or not (0 < l <= min(o,c) <= max(o,c) <= h < 20):
            raise ValueError("Invalid OHLC")
        result[ts] = o, h, l, c
    return result


def stamp(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat()


def initial(now):
    return dict(start=now, balance=1000.0, trades=[], position=None, last=None, pending=None,
                day="", entries=0, status="Waiting for a complete candle")


def exit_price(p, o, h, l, c, cutoff):
    # Resolve ambiguous bars conservatively. A gap through a stop fills at the open.
    up = p["side"] == 1
    if (o >= p["target"] if up else o <= p["target"]):
        return p["target"], "Target"
    if (l <= p["stop"] if up else h >= p["stop"]):
        return (min(o, p["stop"]) if up else max(o, p["stop"])), "Stop"
    if (h >= p["target"] if up else l <= p["target"]):
        return p["target"], "Target"
    if cutoff:
        return c, "Session close"
    return None, None


def step(s, ts, candle, aud):
    o,h,l,c = candle
    at = datetime.fromtimestamp(ts, LONDON)
    day = at.date().isoformat()
    minute = at.hour*60 + at.minute
    end = ts+BAR
    if day != s["day"]:
        s.update(day=day, entries=0, breakouts=0, failed=0, expired=0, pending=None, high=None, low=None, count=0)
    prev = s.get("price")
    s.update(price=c, last=ts, audusd=aud)
    if minute < 480:
        s["high"] = max(s["high"] or h, h)
        s["low"] = min(s["low"] or l, l)
        s["count"] += 1
    p = s["position"]
    if p:
        price,reason = exit_price(p,o,h,l,c,minute>=955 or day!=p["day"])
        if price is None:
            s["status"]="Managing simulated position"
            return
        gross = (price-p["entry"])*p["side"]*p["units"]/aud
        fee = p["fee"]+price*p["units"]*FEE/aud
        s["trades"].append(dict(id="eur"+str(p["time"]), date=datetime.fromtimestamp(end,PERTH).date().isoformat(),
            market="EUR/USD", direction="Long" if p["side"]==1 else "Short", tags=["London retest"],
            setup="London retest", rules="Yes", planned=p["risk"], gross=round(gross,6), fees=round(fee,6),
            opened=p["time"], closed=end, entry=p["entry"], exit=price, reason=reason,
            notes=f'{reason} · {p["units"]} EUR · {stamp(p["time"])} to {stamp(end)} · Entry {p["entry"]:.5f} · Stop {p["stop"]:.5f} · Target {p["target"]:.5f} · Exit {price:.5f}'))
        s["balance"]=round(s["balance"]+round(gross-fee,2),2)
        s.update(position=None,status=reason+" · position closed")
        return
    if at.weekday()>=5 or minute<480 or minute>=660 or s["entries"]>=MAX_ENTRIES:
        s["pending"]=None
        s["status"]=("Weekend" if at.weekday()>=5 else "Building range" if minute<480 else
                     "Entry window closed" if minute>=660 else "Daily entry limit reached")
        return
    top,low = s["high"],s["low"]
    if s["count"]!=96 or top<=low or prev is None:
        s["status"]="Incomplete range · skipping entries"
        return
    if end <= s["start"]:
        s["status"]="Waiting for a new breakout"
        return
    pending=s["pending"]
    if not pending:
        side=1 if prev<=top<c else -1 if prev>=low>c else 0
        if side:
            s["breakouts"]=s.get("breakouts",0)+1
            s["pending"]=dict(side=side,at=ts)
        s["status"]="Waiting for high retest" if side==1 else "Waiting for low retest" if side==-1 else "Watching range"
        return
    side=pending["side"]
    up=side==1
    if (c<=top if up else c>=low):
        s["failed"]=s.get("failed",0)+1
        s.update(pending=None,status="Breakout failed")
        return
    if not (l<=top and c>o if up else h>=low and c<o):
        if ts-pending["at"]>=6*BAR:
            s["expired"]=s.get("expired",0)+1
            s.update(pending=None,status="Retest expired")
        return
    s["pending"]=None
    stop=round(l-0.0001 if up else h+0.0001,5)
    dist=abs(c-stop)
    units=math.floor(min(s["balance"]*0.005*aud/dist,s["balance"]*0.98*aud/c))
    if units<1:
        s["status"]="Insufficient paper balance"
        return
    s["position"]=dict(side=side,time=end,day=day,entry=c,units=units,stop=stop,
                       target=round(c+side*2*dist,5),risk=round(units*dist/aud,6),fee=units*c*FEE/aud)
    s["entries"]+=1
    s["status"]="Simulated long open" if up else "Simulated short open"


def advance(s, eur, aud, now):
    last=min(max(eur),max(aud))
    if not 0<=now-last-BAR<900:
        raise ValueError("Stale market data")
    if s["last"] is None:
        first=datetime.fromtimestamp(s["start"], LONDON).replace(hour=0,minute=0,second=0,microsecond=0)
        begin=int(first.timestamp())
    else:
        begin=s["last"]+BAR
    if begin<max(min(eur),min(aud)):
        if s["position"]:
            raise ValueError("Missing history for open position")
        # No known exposure. Skip unobserved days, restart from midnight.
        first=datetime.fromtimestamp(last,LONDON).replace(hour=0,minute=0,second=0,microsecond=0)
        begin=int(first.timestamp())
        s.update(day="",pending=None,skipped_until=begin)
    for ts in range(begin,last+1,BAR):
        if ts not in eur or ts not in aud:
            raise ValueError("Missing candle at "+stamp(ts))
        step(s,ts,eur[ts],aud[ts][3])
    s["limit"]=MAX_ENTRIES
    s["checked"]=now
    return s


def main():
    now=int(time.time())
    s=json.loads(STATE.read_text()) if STATE.exists() else initial(now)
    advance(s,prices("EURUSD"),prices("AUDUSD"),now)
    print(stamp(now),s["status"],"closed",len(s["trades"]))
    tmp=STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s,indent=2)+"\n")
    tmp.replace(STATE)


if __name__=="__main__":
    main()

