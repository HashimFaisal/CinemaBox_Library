import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStaticAddon } from "../scripts/build-static-addon.mjs";

const manifest = {
  id: "tv.hashimfaisal.cinemabox.library",
  version: "3.47.24",
  name: "CinemaBox Library",
  description: "CinemaBox Library",
  types: ["movie", "series"],
  resources: ["catalog", { name: "meta", types: ["movie", "series"] }],
  catalogs: [{ type: "movie", id: "films", name: "Films", pageSize: 2, extra: [{ name: "skip" }] }],
};

test("partial catalog prefixes continue at Nuvio's returned-item skip offset", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-prefix-"));
  const outDir = path.join(dir, "static-addon");
  const metas = [
    { id: "cbx_11", type: "movie", name: "Eleven" },
    { id: "cbx_12", type: "movie", name: "Twelve" },
    { id: "cbx_13", type: "movie", name: "Thirteen" },
  ];
  const requests = [];
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      requests.push(pathname);
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/films.json") {
        return Response.json({ metas: metas.slice(0, 1) }, { headers: { "Cache-Control": "public, s-maxage=120" } });
      }
      if (pathname === "/catalog/movie/films/skip=1.json") {
        return Response.json({ metas: metas.slice(1) }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      }
      if (pathname === "/catalog/movie/films/skip=3.json") {
        return Response.json({ metas: [] }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      }
      const match = /^\\/meta\\/movie\\/(cbx_\\d+)\\.json$/.exec(pathname);
      if (match) {
        const meta = metas.find((item) => item.id === match[1]);
        return meta ? Response.json({ meta }, { headers: { "Cache-Control": "public, s-maxage=3600" } }) : new Response("not found", { status: 404 });
      }
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const report = await buildStaticAddon({ addon, outDir, concurrency: 1, maxPages: 5 });
    assert.equal(report.titleCount, 3);
    assert.equal(report.catalogPages, 3);
    assert.ok(requests.includes("/catalog/movie/films/skip=1.json"));
    assert.ok(requests.includes("/catalog/movie/films/skip=3.json"));
    const firstPage = JSON.parse(fs.readFileSync(path.join(outDir, "catalog/movie/films.json"), "utf8"));
    assert.deepEqual(firstPage.metas.map((meta) => meta.id), ["cbx_11"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
