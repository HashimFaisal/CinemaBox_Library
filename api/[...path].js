import { waitUntil } from "@vercel/functions";
import { createAddon } from "../src/addon.js";

// The addon's per-instance memory is only a short-lived auxiliary cache.
// Vercel's CDN is the shared response cache; it is keyed by the full URL.
const addon = createAddon();

function applyCdnCache(response, pathname) {
  const control = response.headers.get("Cache-Control") || "";
  if (response.status !== 200 || /\bno-store\b/i.test(control) || !/\bpublic\b/i.test(control)) return;

  const ttlMatch = /\bs-maxage=(\d+)/i.exec(control) || /\bmax-age=(\d+)/i.exec(control);
  if (!ttlMatch) return;
  const ttl = Number(ttlMatch[1]);
  if (!Number.isSafeInteger(ttl) || ttl < 1) return;

  // Serve a recent good page immediately while Vercel revalidates it.
  // Keep the browser policy from the addon unchanged; this header targets
  // Vercel's CDN only.
  const stale = Math.min(Math.max(ttl, 300), 86400);
  response.headers.set(
    "Vercel-CDN-Cache-Control",
    `public, s-maxage=${ttl}, stale-while-revalidate=${stale}, stale-if-error=${stale}`,
  );
}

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
    const ctx = { waitUntil };
    const response = await addon.handle(request, process.env, ctx);
    applyCdnCache(response, pathname);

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
