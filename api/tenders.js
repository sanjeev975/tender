const GEM_BIDPLUS_ENDPOINT = "https://bidplus.gem.gov.in/all-bids-data";
const KEYWORDS = ["IT", "Software", "Cloud", "Cybersecurity", "AMC", "Networking"];
const DAYS_BACK = 90;

function inferCategory(title) {
  const t = (title || "").toLowerCase();
  if (["cloud", "hosting", "gpu", "backup", "dr", "saas"].some((k) => t.includes(k))) {
    return "Cloud & Hosting";
  }
  if (["cyber", "security", "vapt", "soc", "siem", "firewall", "iam"].some((k) => t.includes(k))) {
    return "Cybersecurity";
  }
  if (
    ["amc", "server", "hardware", "desktop", "wi-fi", "wifi", "switch", "ups", "manpower"].some(
      (k) => t.includes(k)
    )
  ) {
    return "Hardware/AMC";
  }
  return "Software Dev";
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // 6-hour Vercel Edge Cache + 1-hour stale-while-revalidate
  res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=3600");

  const cutoff = new Date(Date.now() - DAYS_BACK * 24 * 60 * 60 * 1000);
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

  // Step 1: Warm up session & extract CSRF token
  try {
    const homeResp = await fetch("https://bidplus.gem.gov.in/all-bids", {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(20000),
    });

    const rawCookies =
      typeof homeResp.headers.getSetCookie === "function"
        ? homeResp.headers.getSetCookie()
        : (homeResp.headers.get("set-cookie") || "").split(/,(?=[^;]+=[^;]+)/);

    cookieHeader = rawCookies
      .map((c) => c.split(";")[0].trim())
      .filter(Boolean)
      .join("; ");

    const html = await homeResp.text();
    const csrfMatch = html.match(/csrf_bd_gem_nk['"]?\s*[:=]\s*['"]([a-f0-9]+)['"]/i);
    csrfToken = csrfMatch ? csrfMatch[1] : "";
  } catch (err) {
    return res.status(502).json({
      error: "GeM warm-up failed",
      message: err.cause?.code || err.message,
      region: process.env.VERCEL_REGION,
    });
  }

  // Step 2: Fetch each keyword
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
      if (csrfToken) {
        formData.append("csrf_bd_gem_nk", csrfToken);
      }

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

      if (!resp.ok) continue;

      const data = await resp.json();
      const docs = data?.response?.response?.docs || [];

      for (const bid of docs) {
        const bidId = bid?.b_bid_number?.[0] || "UNKNOWN";
        if (seenIds.has(bidId)) continue;

        const startList = bid?.final_start_date_sort || [];
        if (!startList.length) continue;

        const pubDt = new Date(startList[0]);
        if (Number.isNaN(pubDt.getTime()) || pubDt < cutoff) continue;

        const endList = bid?.final_end_date_sort || [];
        const fallbackEnd = new Date(pubDt.getTime() + 15 * 24 * 60 * 60 * 1000);
        const closingStr = endList.length
          ? endList[0].slice(0, 10)
          : fallbackEnd.toISOString().slice(0, 10);

        const title = bid?.b_category_name?.[0] || "IT Tender";
        const dept = bid?.ba_official_details_deptName?.[0] || "Government Department";

        seenIds.add(bidId);
        tenders.push({
          id: bidId,
          title,
          dept,
          category: inferCategory(title),
          published: pubDt.toISOString().slice(0, 10),
          closing: closingStr,
          value: 0,
          scope: `Live bid fetched from GeM BidPlus (${bidId}) for keyword '${kw}'. Verify full BOQ on portal.`,
          requiredDocs: ["GST Registration", "PAN & 3 Years ITR"],
        });
      }
    } catch {
      // Skip failing keyword and continue with the rest
    }
  }

  return res.status(200).json({
    synced_at: new Date().toISOString(),
    count: tenders.length,
    tenders,
  });
}
