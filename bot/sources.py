import time
from email.utils import parsedate_to_datetime
from xml.etree import ElementTree

import requests


def fetch_fear_greed() -> dict:
    """Crypto Fear & Greed Index — free, keyless public API."""
    r = requests.get("https://api.alternative.me/fng/?limit=1", timeout=10)
    r.raise_for_status()
    item = r.json()["data"][0]
    return {"value": int(item["value"]), "classification": item["value_classification"]}


def fetch_news_headlines(lookback_hours: int = 6) -> list[dict]:
    """Recent crypto news headlines — Cointelegraph's public RSS feed (no key needed)."""
    r = requests.get("https://cointelegraph.com/rss", timeout=10)
    r.raise_for_status()
    root = ElementTree.fromstring(r.content)

    cutoff = time.time() - lookback_hours * 3600
    headlines = []
    for item in root.findall("./channel/item"):
        title = item.findtext("title", "")
        pub_date = item.findtext("pubDate", "")
        try:
            published_on = parsedate_to_datetime(pub_date).timestamp()
        except (TypeError, ValueError):
            continue
        if published_on >= cutoff:
            headlines.append({"title": title, "published_on": published_on})
    return headlines
