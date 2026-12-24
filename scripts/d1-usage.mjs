#!/usr/bin/env node
// D1 usage report (read-only): rows read/written per query for a day, from the
// Cloudflare GraphQL analytics API. Usage: node scripts/d1-usage.mjs [YYYY-MM-DD]
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const DB = process.env.CBX_D1_ID || "f1dd449f-4573-439a-be68-e9cce24f3994";
const day = process.argv[2] || new Date().toISOString().slice(0, 10);
const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
async function gql(query, variables) {
  const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const b = await r.json();
  if (b.errors?.length) throw new Error(JSON.stringify(b.errors));
  return b.data.viewer.accounts[0];
}
const totals = await gql(`query($a:String!,$d:String!,$db:String!){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:10,filter:{date:$d,databaseId:$db}){sum{rowsRead rowsWritten readQueries writeQueries}}}}}`, { a: account, d: day, db: DB });
console.log("day", day, "totals", JSON.stringify(totals.d1AnalyticsAdaptiveGroups?.[0]?.sum));
const q = await gql(`query($a:String!,$s:Time!,$e:Time!,$db:String!){viewer{accounts(filter:{accountTag:$a}){d1QueriesAdaptiveGroups(limit:60,orderBy:[sum_rowsRead_DESC],filter:{datetime_geq:$s,datetime_lt:$e,databaseId:$db}){count sum{rowsRead rowsWritten} dimensions{query}}}}}`, { a: account, s: `${day}T00:00:00Z`, e: `${next}T00:00:00Z`, db: DB });
for (const g of q.d1QueriesAdaptiveGroups || []) console.log(String(g.sum.rowsRead).padStart(10), String(g.count).padStart(7), String(g.sum.rowsWritten).padStart(8), g.dimensions.query.replace(/\s+/g, " ").slice(0, 170));
