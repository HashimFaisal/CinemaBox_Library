import { createAddon } from "../src/addon.js";

// One warm instance can reuse the addon's in-memory auxiliary cache.
// Vercel's CDN caches complete GET responses according to the Cache-Control
// headers returned by the addon; no database or Cloudflare binding is needed.
const addon = createAddon();

export default async function handler(req, res) {
  try {
    const incoming = new URL(req.url || "/", `https://${req.headers.host || "localhost"}`);
    const pathname = incoming.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
    const target = new URL(pathname + incoming.search, incoming.origin);
    const headers = new Headers();

    for (const [key, value] of Object.entries(req.headers || {})) {
      if (Array.isArray(value)) {
        for (const item of value) headers.append(key, item);
      } else if (value != null) {
        headers.set(key, String(value));
      }
    }

    const request = new Request(target, {
      method: req.method || "GET",
      headers,
    });
    const response = await addon.handle(request, process.env, null);

    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));

    if ((req.method || "GET").toUpperCase() === "HEAD" || response.status === 204 || response.status === 304) {
      res.end();
      return;
    }

    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.statusCode = 502;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({ error: "gateway_error", message: String(error?.message || error) }));
  }
}
