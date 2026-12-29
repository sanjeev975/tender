# sync_gem.py — Fetches recent IT tenders from GeM BidPlus & saves to tenders.json
# Designed to run automatically on GitHub Actions (100% free, zero servers)

import json
import re
from datetime import datetime, timedelta, timezone
import httpx

GEM_BIDPLUS_ENDPOINT = "https://bidplus.gem.gov.in/all-bids-data"
KEYWORDS = ["IT", "Software", "Cloud", "Cybersecurity", "AMC", "Networking"]
DAYS_BACK = 90
OUTPUT_FILE = "tenders.json"


def infer_category(title: str) -> str:
    t = title.lower()
    if any(k in t for k in ["cloud", "hosting", "gpu", "backup", "dr", "saas"]):
        return "Cloud & Hosting"
    if any(k in t for k in ["cyber", "security", "vapt", "soc", "siem", "firewall", "iam"]):
        return "Cybersecurity"
    if any(k in t for k in ["amc", "server", "hardware", "desktop", "wi-fi", "wifi", "switch", "ups", "manpower"]):
        return "Hardware/AMC"
    return "Software Dev"


def fetch_gem_tenders():
    cutoff = datetime.now(timezone.utc) - timedelta(days=DAYS_BACK)
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": "https://bidplus.gem.gov.in/all-bids",
        "Origin": "https://bidplus.gem.gov.in",
    }

    seen_ids = set()
    tenders = []

    with httpx.Client(timeout=25.0, follow_redirects=True, verify=False) as client:
        # Warm up session & extract CSRF token
        try:
            home_resp = client.get("https://bidplus.gem.gov.in/all-bids", headers=headers)
            csrf_match = re.search(
                r"csrf_bd_gem_nk['\"]?\s*[:=]\s*['\"]([a-f0-9]+)['\"]",
                home_resp.text,
            )
            csrf_token = csrf_match.group(1) if csrf_match else ""
        except Exception as exc:
            print(f"GeM warm-up failed: {exc}")
            return []

        for kw in KEYWORDS:
            try:
                payload = {
                    "page": 1,
                    "param": {"searchBid": kw, "searchType": "fullText"},
                    "filter": {
                        "bidStatusType": "ongoing_bids",
                        "byType": "all",
                        "highBidValue": "",
                        "byEndDate": {"from": "", "to": ""},
                        "sort": "Bid-End-Date-Oldest",
                    },
                }
                form_data = {"payload": json.dumps(payload)}
                if csrf_token:
                    form_data["csrf_bd_gem_nk"] = csrf_token

                resp = client.post(GEM_BIDPLUS_ENDPOINT, data=form_data, headers=headers)
                resp.raise_for_status()
                docs = resp.json().get("response", {}).get("response", {}).get("docs", [])

                for bid in docs:
                    bid_id = bid.get("b_bid_number", ["UNKNOWN"])[0]
                    if bid_id in seen_ids:
                        continue
                    start_list = bid.get("final_start_date_sort", [])
                    if not start_list:
                        continue
                    pub_dt = datetime.fromisoformat(start_list[0].replace("Z", "+00:00"))
                    if pub_dt < cutoff:
                        continue

                    end_list = bid.get("final_end_date_sort", [])
                    closing_str = (
                        end_list[0][:10]
                        if end_list
                        else (pub_dt + timedelta(days=15)).strftime("%Y-%m-%d")
                    )
                    title = bid.get("b_category_name", ["IT Tender"])[0]
                    dept = bid.get("ba_official_details_deptName", ["Government Department"])[0]

                    seen_ids.add(bid_id)
                    tenders.append(
                        {
                            "id": bid_id,
                            "title": title,
                            "dept": dept,
                            "category": infer_category(title),
                            "published": pub_dt.strftime("%Y-%m-%d"),
                            "closing": closing_str,
                            "value": 0,
                            "scope": f"Live bid fetched from GeM BidPlus ({bid_id}) for keyword '{kw}'. Verify full BOQ on portal.",
                            "requiredDocs": ["GST Registration", "PAN & 3 Years ITR"],
                        }
                    )
            except Exception as exc:
                print(f"Keyword '{kw}' failed: {exc}")

    return tenders


if __name__ == "__main__":
    results = fetch_gem_tenders()
    if results:
        with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "synced_at": datetime.now(timezone.utc).isoformat(),
                    "count": len(results),
                    "tenders": results,
                },
                f,
                indent=2,
            )
        print(f"Saved {len(results)} live tenders to {OUTPUT_FILE}")
    else:
        print("No tenders returned (likely GeM firewall blocked GitHub runner). Keeping existing file safe.")