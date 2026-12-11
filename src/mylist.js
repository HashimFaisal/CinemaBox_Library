// "قائمتي" / My List (3.31.0): the watchlist of the website (public/mylist.html,
// kept in the browser) becomes a home row in Nuvio. The titles are carried in
// the addon URL (userconfig.js "my": "m123-s456") and in the catalog id, so
// the answer depends only on the id and one edge copy serves every user with
// the same list:
//
//   /catalog/movie/cbx-my-m123-s456.json   (+ /skip=N.json)

export const MY_PREFIX = "cbx-my-";
export const MY_MAX = 100;
export const MY_NAME = "قائمتي";
export const MY_NAME_EN = "My List";

// "m123-s456" | ["m123", "s456"] -> [{ type: "movie"|"series", id: 123 }]
export function normalizeMyList(raw) {
  const tokens = Array.isArray(raw) ? raw : String(raw || "").split(/[-.,\s]+/);
  const out = [];
  const seen = new Set();
  for (const tok of tokens) {
    const m = /^([ms])(\d{1,9})$/.exec(String(tok || "").trim());
    if (!m) continue;
    const id = Number(m[2]);
    const key = `${m[1]}${id}`;
    if (!id || seen.has(key)) continue;
    seen.add(key);
    out.push({ type: m[1] === "m" ? "movie" : "series", id });
    if (out.length >= MY_MAX) break;
  }
  return out;
}

export const myListToken = (list) => list.map((x) => `${x.type === "movie" ? "m" : "s"}${x.id}`).join("-");
export const myCatalogId = (list) => `${MY_PREFIX}${myListToken(list)}`;

export function parseMyCatalogId(id) {
  const s = String(id || "");
  if (!s.startsWith(MY_PREFIX)) return null;
  const list = normalizeMyList(s.slice(MY_PREFIX.length));
  return list.length ? list : null;
}
