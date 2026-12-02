import worker from "../../src/worker.js";

// Directory-index route maps exactly to /manifest.json in Pages Functions.
export function onRequest(context) {
  return worker.fetch(context.request, context.env, context);
}
