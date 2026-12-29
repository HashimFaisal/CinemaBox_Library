import worker from "../src/worker.js";

// Single Vercel Node entrypoint for all addon routes. vercel.json rewrites
// dynamic public paths here and carries the original pathname in
// __cbx_path; static website assets continue to be served by Vercel directly.
export default async function handler(req, res) {
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers || {})) {
      if (Array.isArray(value)) headers.set(name, value.join(", "));
      else if (value != null) headers.set(name, String(value));
    }

    const host = req.headers?.host || "localhost";
    const url = new URL(req.url || "/", `https://${host}`);
    const originalPath = url.searchParams.get("__cbx_path");
    if (originalPath) {
      url.pathname = originalPath.startsWith("/") ? originalPath : `/${originalPath}`;
      url.searchParams.delete("__cbx_path");
    }

    const request = new Request(url, { method: req.method || "GET", headers });
    const response = await worker.fetch(request, process.env, {
      waitUntil(promise) { Promise.resolve(promise).catch(() => {}); },
    });

    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    if (req.method === "HEAD" || response.body == null) return res.end();
    return res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: "internal_error", message: String(error?.message || error) }));
  }
}
