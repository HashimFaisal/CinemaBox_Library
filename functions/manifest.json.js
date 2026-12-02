import worker from "../src/worker.js";

// Explicit Pages route for the addon manifest. Keep this exact route ahead of
// the multipath fallback so /manifest.json can never fall through to index.html.
export function onRequest(context) {
  return worker.fetch(context.request, context.env, context);
}
