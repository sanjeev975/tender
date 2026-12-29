// Temporary test: can a Vercel function in Mumbai reach GeM?
export default async function handler(req, res) {
  const region = process.env.VERCEL_REGION;
  try {
    const r = await fetch('https://bidplus.gem.gov.in/all-bids', {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(20000),
    });
    res.status(200).json({ region, status: r.status });
  } catch (e) {
    res.status(200).json({ region, error: e.cause?.code || e.name, detail: e.cause?.message || e.message });
  }
}
