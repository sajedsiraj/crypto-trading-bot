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
        result[ts] = (o,h,l,c,float(row[6])) if pair=="EURUSD" else (o,h,l,c)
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


NAMES = {"london": "London retest", "sr": "S/R", "vwap": "VWAP", "zones": "Order zones",
         # Short EUR/USD during European-only hours, long during US hours (incl. the
         # London/NY overlap). Backed by Breedon & Ranaldo, "Intraday Patterns in FX
         # Returns and Order Flow" (J. Money, Credit & Banking, 2013), independently
         # replicated across G10 pairs by Krohn, Mueller & Whelan, "FX Premia Around
         # the Clock" -- unlike the other three strategies here, this one has a
         # published, peer-reviewed study behind it rather than retail chart-pattern
         # folklore. Exact session clock boundaries below are a reasonable
         # implementation choice (BIS/Bank-of-Canada documented session hours), not a
         # re-verified replica of the paper's own boundary times.
         "session": "Session effect"}


def observe(s, key, candle, prev):
    """Update context even while holding a position. Signals expire on this bar."""
    o,h,l,c = candle[:4]
    ctx = s.setdefault("context", {})
    if key == "vwap":
        volume = candle[4] if len(candle)>4 else 0
        before = ctx.get("vwap")
        if not math.isfinite(volume) or volume <= 0:
            ctx["missing"] = True
            return 0
        ctx["pv"] = ctx.get("pv",0) + (h+l+c)/3 * volume
        ctx["vol"] = ctx.get("vol",0) + volume
        v = ctx["vwap"] = ctx["pv"]/ctx["vol"]
        if not before or ctx.get("missing") or prev is None:
            return 0
        if prev>before and v>before and l<=v<c and c>o:
            return 1
        if prev<before and v<before and h>=v>c and c<o:
            return -1
        return 0

    hist = ctx.setdefault("bars", [])
    signal = 0
    if key=="sr":
        # The most recent strict pivot on each side is known only after two later bars.
        support, resistance = ctx.get("support"), ctx.get("resistance")
        if support is not None and l<=support:
            if prev>support and c>support and c>o:
                signal=1
            ctx.pop("support")
        if resistance is not None and h>=resistance:
            if prev<resistance and c<resistance and c<o:
                signal=-1
            ctx.pop("resistance")
        if len(hist)>=4:
            pivot = hist[-2]
            neighbours = hist[-4:-2]+[hist[-1],candle]
            if pivot[2] < min(b[2] for b in neighbours):
                ctx["support"]=pivot[2]
            if pivot[1] > max(b[1] for b in neighbours):
                ctx["resistance"]=pivot[1]
    elif key=="zones":
        # First return to the latest zone. Never trade on its creation candle.
        zone=ctx.get("zone")
        if zone:
            side,base,ceiling = zone
            if (l<=ceiling if side==1 else h>=base):
                if side==1 and prev>ceiling and l<=ceiling<c and c>o:
                    signal=1
                elif side==-1 and prev<base and h>=base>c and c<o:
                    signal=-1
                ctx.pop("zone")
        if len(hist)==12:
            side=1 if c>max(b[1] for b in hist) else -1 if c<min(b[2] for b in hist) else 0
            if side:
                for bo,bh,bl,bc in reversed(hist):
                    if (bc-bo)*side < 0:
                        ctx["zone"]=[side,bl,bh]
                        break
    hist.append(list(candle[:4]))
    del hist[:-12]
    return signal


def simulate(root, eur, aud, now):
    # Keep the original London record at its old path for existing readers.
    peers=root.setdefault("peers",{})
    for key,label in NAMES.items():
        s=root if key=="london" else peers.setdefault(key,initial(now))
        s.update(key=key, strategy=label)
        advance(s,eur,aud,now)
        print(label,s["status"],"closed",len(s["trades"]))
    return root



def step(s, ts, candle, aud):
    o,h,l,c = candle[:4]
    key = s.get("key","london")
    label = NAMES[key]
    at = datetime.fromtimestamp(ts, LONDON)
    day = at.date().isoformat()
    minute = at.hour*60 + at.minute
    end = ts+BAR
    if day != s["day"]:
        s.update(day=day, context={}, entries=0, breakouts=0, failed=0, expired=0, pending=None, high=None, low=None, count=0)
    prev = s.get("price")
    signal = observe(s,key,candle,prev) if key!="london" else 0
    s.update(price=c, last=ts, audusd=aud)
    if minute < 480:
        s["high"] = max(s["high"] or h, h)
        s["low"] = min(s["low"] or l, l)
        s["count"] += 1
    p = s["position"]
    if p:
        cutoff = end>=p["exit_by"] if key=="session" else (minute>=955 or day!=p["day"])
        price,reason = exit_price(p,o,h,l,c,cutoff)
        if price is None:
            s["status"]="Managing simulated position"
            return
        gross = (price-p["entry"])*p["side"]*p["units"]/aud
        fee = p["fee"]+price*p["units"]*FEE/aud
        s["trades"].append(dict(id=key+str(p["time"]), date=datetime.fromtimestamp(end,PERTH).date().isoformat(),
            market="EUR/USD", direction="Long" if p["side"]==1 else "Short", tags=[label],
            setup=label, rules="Yes", planned=p["risk"], gross=round(gross,6), fees=round(fee,6),
            opened=p["time"], closed=end, entry=p["entry"], exit=price, reason=reason,
            notes=f'{label} · {reason} · {p["units"]} EUR · {stamp(p["time"])} to {stamp(end)} · Entry {p["entry"]:.5f} · Stop {p["stop"]:.5f} · Target {p["target"]:.5f} · Exit {price:.5f}'))
        s["balance"]=round(s["balance"]+round(gross-fee,2),2)
        s.update(position=None,status=reason+" · position closed")
        return
    if at.weekday()>=5 or s["entries"]>=MAX_ENTRIES:
        s["pending"]=None
        s["status"]="Weekend" if at.weekday()>=5 else "Daily entry limit reached"
        return
    if key=="session":
        # Session boundaries in UTC seconds-of-day. 07:00-13:00 = European-only
        # hours (short bias); 13:00-21:00 = US hours incl. the London/NY overlap
        # (long bias). One position per session window -- if stopped out mid-window
        # it stays flat rather than re-entering, matching the paper's ~1-2
        # trades/day design rather than turning it into a scalping rule.
        day0 = ts - (ts % 86400)
        sec = ts - day0
        EU0, US0, US1 = 7*3600, 13*3600, 21*3600
        if EU0 <= sec < US0:
            side, exit_by, window = -1, day0+US0, day0+EU0
        elif US0 <= sec < US1:
            side, exit_by, window = 1, day0+US1, day0+US0
        else:
            s["status"] = "Outside EU/US session window"
            return
        if s.get("last_window") == window:
            s["status"] = "Already traded this session"
            return
        stop = round(c - side*c*0.004, 5)  # ~40 pip backstop, not the primary exit
        dist = abs(c-stop)
        units = math.floor(min(s["balance"]*0.005*aud/dist, s["balance"]*0.98*aud/c))
        if units < 1:
            s["status"] = "Insufficient paper balance"
            return
        s["position"] = dict(side=side, time=end, day=day, entry=c, units=units, stop=stop,
                              # Target set far away (50x stop distance) so it practically
                              # never fires -- the real exit is the session boundary above.
                              target=round(c+side*50*dist, 5), risk=round(units*dist/aud, 6),
                              fee=units*c*FEE/aud, exit_by=exit_by)
        s["last_window"] = window
        s["entries"] += 1
        s["status"] = "Simulated long open (US session)" if side==1 else "Simulated short open (EU session)"
        return
    if minute<480 or minute>=660:
        s["pending"]=None
        s["status"]="Building range" if minute<480 else "Entry window closed"
        return
    top,low = s["high"],s["low"]
    if s["count"]!=96 or (key=="london" and top<=low) or prev is None:
        s["status"]="Incomplete range · skipping entries"
        return
    if end <= s["start"]:
        s["status"]="Waiting for a new breakout"
        return
    if key=="london":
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
    else:
        if not signal:
            s["status"]={"sr":"Watching confirmed pivots","vwap":"Watching VWAP pullback",
                         "zones":"Waiting for first zone return" if s["context"].get("zone") else "Watching 12-bar range"}[key]
            if key=="vwap" and s["context"].get("missing"):
                s["status"]="Missing volume · no VWAP entries"
            return
        side=signal
        up=side==1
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
    simulate(s,prices("EURUSD"),prices("AUDUSD"),now)

    tmp=STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s,indent=2)+"\n")
    tmp.replace(STATE)


if __name__=="__main__":
    main()

