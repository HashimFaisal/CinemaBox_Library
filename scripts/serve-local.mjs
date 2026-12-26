import { createLocalServer } from "../src/local-server.js";

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 7000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("PORT must be an integer between 0 and 65535");
}

const app = createLocalServer({ host, port });
const address = await app.listen();
const actualPort = typeof address === "object" && address ? address.port : port;
process.stdout.write(`CinemaBox Library local runtime: http://${host}:${actualPort}/manifest.json\n`);
process.stdout.write("Direct CinemaBox API mode; no Cloudflare or remote library storage.\n");

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
