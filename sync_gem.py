# Fetches new GeM bids through an Apify actor and merges them into tenders.json
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

URL = ("https://api.apify.com/v2/actors/automatic~gem-tenders-scraper/"
       "run-sync-get-dataset-items?maxTotalChargeUsd=0.15")
OUTPUT_FILE = "tenders.json"
INPUT = {
    "keywords": ["software", "cloud", "cyber security", "networking", "server", "computer maintenance"],
    "maxResults": 100,
    "sort": "newest",
}

request = urllib.request.Request(
    URL,
    data=json.dumps(INPUT).encode(),
    headers={
        "Content-Type": "application/json",
        "Authorization": f"Bearer {os.environ['APIFY_TOKEN']}",
    },
)
try:
    with urllib.request.urlopen(request, timeout=320) as response:
        items = json.load(response)
except urllib.error.HTTPError as err:
    # Show Apify's own explanation, not just the status code
    raise SystemExit(f"Apify error {err.code}: {err.read().decode(errors='replace')}")

try:
    with open(OUTPUT_FILE, encoding="utf-8") as f:
        tenders = {t["id"]: t for t in json.load(f)["tenders"]}
except FileNotFoundError:
    tenders = {}

if items:
    print("Fields returned:", ", ".join(sorted(items[0])))

added = 0
for bid in items:
    bid_id = bid.get("bidNumber")
    if not bid_id:
        continue
    added += bid_id not in tenders
    tenders[bid_id] = {
        "id": bid_id,
        "title": bid.get("items") or "GeM bid",
        "dept": bid.get("department") or bid.get("ministry") or "",
        "published": (bid.get("startAt") or bid.get("startDate") or "")[:10],
        "closing": (bid.get("endAt") or "")[:10],
        "url": bid.get("url") or "https://bidplus.gem.gov.in/all-bids",
    }

# Keep bids that are still open (IST dates)
today = datetime.now(timezone(timedelta(hours=5, minutes=30))).date().isoformat()
open_bids = sorted(
    (t for t in tenders.values() if not t["closing"] or t["closing"] >= today),
    key=lambda t: t["published"],
    reverse=True,
)

if not open_bids:
    raise SystemExit(f"No open bids (Apify returned {len(items)} items). File not changed.")

with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
    json.dump(
        {"synced_at": datetime.now(timezone.utc).isoformat(), "count": len(open_bids), "tenders": open_bids},
        f, indent=2,
    )
print(f"Apify returned {len(items)}, added {added}, open bids saved: {len(open_bids)}")
