// Deploy trigger: keep the Pages advanced-mode worker in sync with src/worker.js.
import worker from "../src/worker.js";
import { enableBreakers } from "../src/breaker.js";

// Circuit breakers for TMDB, OMDb and the CinemaBox API (src/breaker.js).
enableBreakers();

// Cloudflare Pages Advanced mode: this is the sole production request entry point.
// _routes.json is also deployed: it filters which paths reach this worker.
// Pages Functions are not deployed by the current public-directory workflow.
// This entry point owns routing, avoiding SPA fallback
// for addon endpoints such as /manifest.json. Static site files are delegated
// to the Pages ASSETS binding; all addon/API paths go to the addon worker.
const STATIC_PATHS = new Set([
  "/calendar",
  "/calendar.html",
  "/mylist",
  "/mylist.html",
  "/sw.js",
  "/app.webmanifest",
  "/icon-192.png",
  "/browse",
  "/browse.html",
  "/install",
  "/install.html",
  "/help",
  "/help.html",
  "/site.css",
  "/site.js",
  "/home.css",
  "/detail.css",
  "/title.css",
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
  "/tonight",
  "/tonight.html",
  "/qrcode.js",
  "/meta.css",
  "/meta-common.js",
  "/setup",
  "/setup.html",
  "/status",
  "/status.html",
  "/nuvio-collections.json",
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
