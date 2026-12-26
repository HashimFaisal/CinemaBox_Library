// Portable Node HTTP adapter for running the direct-API addon locally.
// It has no Cloudflare bindings, remote storage, or shared hosted service.
import { createServer } from "node:http";
import { createAddon } from "./addon.js";

export function createLocalServer({ host = "127.0.0.1", port = 7000, fetchImpl, env = {} } = {}) {
  let addon;
  const selfFetch = (request) => addon.handle(request, env);
  addon = createAddon({ ...(fetchImpl ? { fetchImpl } : {}), selfFetch });

  const server = createServer(async (incoming, outgoing) => {
    try {
      const origin = `http://${incoming.headers.host || `${host}:${port}`}`;
      const request = new Request(new URL(incoming.url || "/", origin), {
        method: incoming.method || "GET",
        headers: incoming.headers,
      });
      const response = await addon.handle(request, env);
      outgoing.statusCode = response.status;
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      if (request.method === "HEAD" || response.status === 204 || response.body === null) {
        outgoing.end();
        return;
      }
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!outgoing.headersSent) {
        outgoing.statusCode = 500;
        outgoing.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      outgoing.end(JSON.stringify({ error: "local_runtime_error" }));
    }
  });

  const listen = () => new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(server.address());
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  const close = () => new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close((error) => error ? reject(error) : resolve());
  });

  return { addon, server, listen, close };
}
