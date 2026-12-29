const GEM_BIDPLUS_ENDPOINT = "https://bidplus.gem.gov.in/all-bids-data";
const KEYWORDS = ["IT", "Software", "Cloud", "Cybersecurity", "AMC", "Networking"];
const DAYS_BACK = 90;

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");

  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    Accept: "application/json, text/javascript, */*; q=0.01",
    "X-Requested-With": "XMLHttpRequest",
    Referer: "https://bidplus.gem.gov.in/all-bids",
    Origin: "https://bidplus.gem.gov.in",
  };

  let cookieHeader = "";
  let csrfToken = "";
  let homeStatus = 0;
  let htmlLength = 0;
  let csrfSnippet = "not found";

  try {
    const homeResp = await fetch("https://bidplus.gem.gov.in/all-bids", {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(20000),
    });
    homeStatus = homeResp.status;

    const rawCookies =
      typeof homeResp.headers.getSetCookie === "function"
        ? homeResp.headers.getSetCookie()
        : (homeResp.headers.get("set-cookie") || "").split(/,(?=[^;]+=[^;]+)/);

    cookieHeader = rawCookies
      .map((c) => c.split(";")[0].trim())
      .filter(Boolean)
      .join("; ");

    const html = await homeResp.text();
    htmlLength = html.length;
    const csrfMatch = html.match(/csrf_bd_gem_nk['"]?\s*[:=]\s*['"]([a-f0-9]+)['"]/i);
    csrfToken = csrfMatch ? csrfMatch[1] : "";

    const csrfSnippetIdx = html.toLowerCase().indexOf("csrf");
    if (csrfSnippetIdx !== -1) {
      csrfSnippet = html.slice(Math.max(0, csrfSnippetIdx - 30), csrfSnippetIdx + 120);
    }
  } catch (err) {
    return res.status(502).json({
      error: "GeM warm-up failed",
      message: err.cause?.code || err.message,
      region: process.env.VERCEL_REGION,
    });
  }

  const cutoff = new Date(Date.now() - DAYS_BACK * 24 * 60 * 60 * 1000);
  const debug = {
    region: process.env.VERCEL_REGION,
    homeStatus,
    htmlLength,
    hasCsrf: Boolean(csrfToken),
    csrfSnippet,
    cookieCount: cookieHeader ? cookieHeader.split(";").length : 0,
    keywords: {},
  };

  const seenIds = new Set();
  const tenders = [];

  for (const kw of KEYWORDS) {
    try {
      const payload = {
        page: 1,
        param: { searchBid: kw, searchType: "fullText" },
        filter: {
          bidStatusType: "ongoing_bids",
          byType: "all",
          highBidValue: "",
          byEndDate: { from: "", to: "" },
          sort: "Bid-End-Date-Oldest",
        },
      };

      const formData = new URLSearchParams();
      formData.append("payload", JSON.stringify(payload));
      if (csrfToken) formData.append("csrf_bd_gem_nk", csrfToken);

      const resp = await fetch(GEM_BIDPLUS_ENDPOINT, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
        body: formData.toString(),
        signal: AbortSignal.timeout(20000),
      });

      const text = await resp.text();
      if (!resp.ok) {
        debug.keywords[kw] = { status: resp.status, preview: text.slice(0, 150) };
        continue;
      }

      const data = JSON.parse(text);
      const docs = data?.response?.response?.docs || [];
      debug.keywords[kw] = { status: resp.status, docsCount: docs.length };

      for (const bid of docs) {
        const bidId = bid?.b_bid_number?.[0] || "UNKNOWN";
        if (seenIds.has(bidId)) continue;
        const startList = bid?.final_start_date_sort || [];
        if (!startList.length) continue;
        const pubDt = new Date(startList[0]);
        if (Number.isNaN(pubDt.getTime()) || pubDt < cutoff) continue;

        seenIds.add(bidId);
        tenders.push({ id: bidId, title: bid?.b_category_name?.[0] || "IT Tender" });
      }
    } catch (err) {
      debug.keywords[kw] = {
        error: err.message,
        cause: err.cause?.code || err.cause?.message || String(err.cause || ""),
      };
    }
  }

  return res.status(200).json({
    synced_at: new Date().toISOString(),
    count: tenders.length,
    debug,
    tenders,
  });
}
