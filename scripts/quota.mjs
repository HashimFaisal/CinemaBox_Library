#!/usr/bin/env node
// Day's Worker requests of the Cloudflare account (3.11.0, src/quota.js).
//
// Reads the Cloudflare GraphQL Analytics API (Pages Functions + Workers, the
// two share the 100,000/day Free quota), then stores the reading in the addon
// (/_cbx/registry/quota.json?used=N, admin: one Worker request per run) so the
// Worker can switch to saver mode. Prints a summary for the job page and, with
// GITHUB_OUTPUT, the share for the warning step of quota.yml.
//
// Env: CLOUDFLARE_API_TOKEN (Account Analytics: Read), CLOUDFLARE_ACCOUNT_ID,
//      CBX_BASE, CBX_ADMIN_TOKEN, CBX_QUOTA_DAILY (default 100000).
import fs from "node:fs";

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const admin = process.env.CBX_ADMIN_TOKEN;
const daily = Number(process.env.CBX_QUOTA_DAILY) || 100000;

if (!token || !account) {
  console.log("CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set: nothing to read");
  process.exit(0);
}

const now = new Date();
const start = `${now.toISOString().slice(0, 10)}T00:00:00Z`;
const end = now.toISOString();

// One dataset per query: a token or plan without one of them still reads the other.
const DATASETS = {
  pages: "pagesFunctionsInvocationsAdaptiveGroups",
  workers: "workersInvocationsAdaptive",
};

async function readDataset(node) {
  const query = `query($a:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){rows:${node}(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests}dimensions{scriptName}}}}}`;
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { a: account, s: start, e: end } }),
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.errors?.length) {
    return { error: body?.errors?.[0]?.message || `HTTP ${res.status}` };
  }
  const rows = body?.data?.viewer?.accounts?.[0]?.rows || [];
  const scripts = {};
  let total = 0;
  for (const r of rows) {
    const n = Number(r?.sum?.requests) || 0;
    total += n;
    const name = r?.dimensions?.scriptName || "(unknown)";
    scripts[name] = (scripts[name] || 0) + n;
  }
  return { total, scripts };
}

const results = {};
for (const [k, node] of Object.entries(DATASETS)) {
  try {
    results[k] = await readDataset(node);
  } catch (err) {
    results[k] = { error: err.message };
  }
}
const read = Object.values(results).filter((r) => !r.error);
if (!read.length) {
  console.log(`analytics not readable: ${JSON.stringify(results)}`);
  console.log("Give the API token the permission \"Account Analytics: Read\".");
  process.exit(0);
}
const used = read.reduce((n, r) => n + r.total, 0);
const share = used / daily;
const pct = (share * 100).toFixed(1);

const lines = [
  `### Cloudflare requests today (UTC ${start.slice(0, 10)})`,
  "",
  `**${used.toLocaleString("en-US")} / ${daily.toLocaleString("en-US")}** (${pct}%)`,
  "",
  "| Source | Requests |",
  "|---|---|",
];
for (const [k, r] of Object.entries(results)) {
  if (r.error) lines.push(`| ${k} | not readable: ${r.error} |`);
  else for (const [name, n] of Object.entries(r.scripts).sort((a, b) => b[1] - a[1])) lines.push(`| ${k}: ${name} | ${n.toLocaleString("en-US")} |`);
}
const summary = lines.join("\n");
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `used=${used}\nshare=${share.toFixed(4)}\npct=${pct}\n`);

if (admin) {
  const url = `${base}/_cbx/registry/quota.json?used=${used}&limit=${daily}`;
  const res = await fetch(url, { headers: { "X-CBX-Admin": admin }, signal: AbortSignal.timeout(20000) }).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) : null;
  console.log(body ? `stored: saver=${body.saver}` : `not stored (HTTP ${res?.status ?? "error"})`);
} else {
  console.log("CBX_ADMIN_TOKEN not set: reading not stored in the addon");
}
