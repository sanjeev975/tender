# main.py — rsoni GeM IT Tender Sync & Eligibility Engine (FastAPI)
# Deployed for frontend: https://rsonitender.vercel.app/

from datetime import datetime, timedelta, timezone
from typing import List, Optional
import json
import re
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import httpx

app = FastAPI(title="rsoni GeM Tender Intelligence API", version="2.4.0")

# Allow requests from your live Vercel frontend and local testing
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://rsonitender.vercel.app",
        "http://localhost:3000",
        "http://localhost:5500",
        "http://127.0.0.1:5500",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

GEM_BIDPLUS_ENDPOINT = "https://bidplus.gem.gov.in/all-bids-data"


class MatchRequest(BaseModel):
    user_certificates: List[str]
    keywords: Optional[str] = "IT Software Cloud"
    days_back: int = 90  # Default: Last 3 months


def calculate_eligibility(required_docs: List[str], user_docs: List[str]) -> dict:
    """Compare required tender certificates against the user's selected profile."""
    user_norm = {d.strip().lower() for d in user_docs}
    matched = [d for d in required_docs if d.strip().lower() in user_norm]
    missing = [d for d in required_docs if d.strip().lower() not in user_norm]
    pct = round((len(matched) / len(required_docs)) * 100) if required_docs else 100
    return {
        "match_pct": pct,
        "matched_docs": matched,
        "missing_docs": missing,
    }


@app.get("/")
def health_check():
    """Simple health check endpoint for Render."""
    return {
        "status": "online",
        "service": "rsoni GeM Tender Intelligence API",
        "allowed_frontend": "https://rsonitender.vercel.app",
    }


@app.post("/api/v1/gem/sync-and-match")
async def sync_and_match(payload: MatchRequest):
    """Fetch recent IT bids from GeM BidPlus with CSRF token extraction & graceful fallback."""
    cutoff_date = datetime.now(timezone.utc) - timedelta(days=payload.days_back)
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": "https://bidplus.gem.gov.in/all-bids",
        "Origin": "https://bidplus.gem.gov.in",
    }

    raw_bids = []
    try:
        # verify=False handles .gov.in SSL chain quirks on Linux cloud containers
        async with httpx.AsyncClient(
            timeout=20.0,
            follow_redirects=True,
            verify=False,
        ) as client:
            # Step 1: Warm up session cookie & grab CSRF token from GeM HTML
            home_resp = await client.get("https://bidplus.gem.gov.in/all-bids", headers=headers)
            csrf_match = re.search(
                r"csrf_bd_gem_nk['\"]?\s*[:=]\s*['\"]([a-f0-9]+)['\"]",
                home_resp.text,
            )
            csrf_token = csrf_match.group(1) if csrf_match else ""

            # Step 2: Send the exact form payload format GeM BidPlus expects
            gem_payload = {
                "page": 1,
                "param": {
                    "searchBid": payload.keywords or "IT",
                    "searchType": "fullText",
                },
                "filter": {
                    "bidStatusType": "ongoing_bids",
                    "byType": "all",
                    "highBidValue": "",
                    "byEndDate": {"from": "", "to": ""},
                    "sort": "Bid-End-Date-Oldest",
                },
            }
            form_data = {"payload": json.dumps(gem_payload)}
            if csrf_token:
                form_data["csrf_bd_gem_nk"] = csrf_token

            resp = await client.post(
                GEM_BIDPLUS_ENDPOINT,
                data=form_data,
                headers=headers,
            )
            resp.raise_for_status()
            data = resp.json()
            raw_bids = data.get("response", {}).get("response", {}).get("docs", [])
    except Exception as exc:
        # Free & safe fallback: don't crash the frontend with a 502 error
        return {
            "synced_at": datetime.now(timezone.utc).isoformat(),
            "count": 0,
            "tenders": [],
            "live_blocked": True,
            "notice": (
                "GeM BidPlus blocked or timed out on Render's Singapore IP "
                f"({type(exc).__name__}). Keeping your existing tenders safe."
            ),
        }

    results = []
    for bid in raw_bids:
        try:
            start_list = bid.get("final_start_date_sort", [])
            if not start_list:
                continue
            pub_dt = datetime.fromisoformat(start_list[0].replace("Z", "+00:00"))
            if pub_dt < cutoff_date:
                continue

            req_docs = bid.get(
                "extracted_eligibility_certs",
                ["GST Registration", "PAN & 3 Years ITR"],
            )
            score = calculate_eligibility(req_docs, payload.user_certificates)

            end_list = bid.get("final_end_date_sort", [])
            closing_str = (
                end_list[0][:10] if end_list else (pub_dt + timedelta(days=15)).strftime("%Y-%m-%d")
            )

            results.append(
                {
                    "id": bid.get("b_bid_number", ["UNKNOWN"])[0],
                    "title": bid.get("b_category_name", ["IT Tender"])[0],
                    "dept": bid.get("ba_official_details_deptName", ["Government Department"])[0],
                    "published": pub_dt.strftime("%Y-%m-%d"),
                    "closing": closing_str,
                    **score,
                }
            )
        except Exception:
            continue

    return {
        "synced_at": datetime.now(timezone.utc).isoformat(),
        "count": len(results),
        "tenders": results,
    }
