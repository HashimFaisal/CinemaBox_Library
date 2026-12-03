import worker from "../src/worker.js";

// Cloudflare Pages Advanced mode: this is the sole request entry point. Pages
// Functions and _routes.json are intentionally not used with this worker.
// This entry point owns routing, avoiding SPA fallback
// for addon endpoints such as /manifest.json. Static site files are delegated
// to the Pages ASSETS binding; all addon/API paths go to the addon worker.
const STATIC_PATHS = new Set([
  "/",
  "/index.html",
  "/logo.png",
  "/sync",
  "/sync.html",
  "/check",
  "/check.html",
  "/title",
  "/title.html",
  "/person",
  "/person.html",
  "/meta.css",
  "/meta-common.js",
  "/setup",
  "/setup.html",
  "/status",
  "/status.html",
]);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (STATIC_PATHS.has(pathname)) {
      return env.ASSETS.fetch(request);
    }
    return worker.fetch(request, env, ctx);
  },
};
