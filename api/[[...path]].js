import worker from "../src/worker.js";

// Vercel Node entrypoint. The same original addon handler is used; only the
// hosting adapter changes. Upstash credentials are read from process.env.
export default async function handler(req, res) {
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers || {})) {
      if (Array.isArray(value)) headers.set(name, value.join(", "));
      else if (value != null) headers.set(name, String(value));
    }
    const host = req.headers?.host || "localhost";
    const url = new URL(req.url || "/", `https://${host}`);
    // Vercel rewrites public addon paths through /api; restore the original
    // path before handing the request to the shared addon router.
    url.pathname = url.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
    const request = new Request(url, { method: req.method || "GET", headers });
    const response = await worker.fetch(request, process.env, {
      waitUntil(promise) { Promise.resolve(promise).catch(() => {}); },
    });
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    if (req.method === "HEAD" || response.body == null) return res.end();
    const body = Buffer.from(await response.arrayBuffer());
    return res.end(body);
  } catch (error) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: "internal_error", message: String(error?.message || error) }));
  }
}
