const BASE = "https://bidplus.gem.gov.in";
const KEYWORDS = ["IT", "Software", "Cloud", "Cybersecurity", "AMC", "Networking"];
const DAYS_BACK = 90;

const first = (v) => (Array.isArray(v) ? v[0] : v);

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const region = process.env.VERCEL_REGION;
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    Accept: "application/json, text/javascript, */*; q=0.01",
  };

  // 1. Open the public listing page to get session cookies and the CSRF token
  let cookie = "";
  let token = "";
  let cookieNames = [];
  try {
    const home = await fetch(`${BASE}/all-bids`, { headers, signal: AbortSignal.timeout(20000) });
    const pairs = home.headers.getSetCookie().map((c) => c.split(";")[0].trim());
    cookie = pairs.join("; ");
    cookieNames = pairs.map((p) => p.split("=")[0]);
    const html = await home.text();
    token =
      pairs.find((p) => p.startsWith("csrf_gem_cookie="))?.split("=")[1] ||
      html.match(/csrf_bd_gem_nk['"]?\s*[:=,]\s*['"]([a-f0-9]+)['"]/i)?.[1] ||
      "";
  } catch (err) {
    return res.status(502).json({ error: "GeM page failed", cause: err.cause?.code || err.message, region });
  }

  const debug = { region, hasCsrf: Boolean(token), cookieNames, keywords: {} };
  const cutoff = Date.now() - DAYS_BACK * 86400000;
  const seen = new Set();
  const tenders = [];

  // 2. Search each keyword, one at a time
  for (const kw of KEYWORDS) {
    try {
      const body = new URLSearchParams({
        payload: JSON.stringify({
          page: 1,
          param: { searchBid: kw, searchType: "fullText" },
          filter: {
            bidStatusType: "ongoing_bids",
            byType: "all",
            highBidValue: "",
            byEndDate: { from: "", to: "" },
            sort: "Bid-Start-Date-Latest",
          },
        }),
        csrf_bd_gem_nk: token,
      });

      const resp = await fetch(`${BASE}/all-bids-data`, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          Referer: `${BASE}/all-bids`,
          Origin: BASE,
          Cookie: cookie,
        },
        body: body.toString(),
        signal: AbortSignal.timeout(20000),
      });

      const text = await resp.text();
      if (!resp.ok) {
        debug.keywords[kw] = { status: resp.status, preview: text.slice(0, 150) };
        continue;
      }

      const docs = JSON.parse(text)?.response?.response?.docs || [];
      debug.keywords[kw] = { status: resp.status, docsCount: docs.length };

      for (const bid of docs) {
        const id = first(bid.b_bid_number);
        const published = first(bid.final_start_date_sort);
        if (!id || !published || seen.has(id) || !(Date.parse(published) >= cutoff)) continue;
        seen.add(id);
        const docId = first(bid.b_id) || first(bid.id);
        tenders.push({
          id,
          title: first(bid.b_category_name) || "IT Tender",
          dept: first(bid.ba_official_details_deptName) || "Government Department",
          published: String(published).slice(0, 10),
          closing: String(first(bid.final_end_date_sort) || "").slice(0, 10),
          url: docId ? `${BASE}/showbidDocument/${docId}` : `${BASE}/all-bids`,
          keyword: kw,
        });
      }
    } catch (err) {
      debug.keywords[kw] = { error: err.message, cause: err.cause?.code || err.cause?.message || "" };
    }
  }

  // Cache only successful results (6 hours)
  if (tenders.length) res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=86400");

  return res.status(200).json({ synced_at: new Date().toISOString(), count: tenders.length, debug, tenders });
}
