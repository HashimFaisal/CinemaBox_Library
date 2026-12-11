// CinemaBox Library website (3.30.0; My List, calendar, TV remote and app 3.31.0): header, menu, footer, language
// (Arabic / English) and the addon link shared by every page.
//   CBXSite.t(key, ...args)    text in the current language (page texts: CBXSite.add)
//   CBXSite.onLang(fn)         called now and on every language change
//   CBXSite.config()           saved settings segment ("cfg_..." or "")
//   CBXSite.hidden()           rows turned off in the settings (short ids)
//   CBXSite.prefix(lang)       "/cfg_..." of the site's own calls (hidden sections)
//   CBXSite.manifestUrl(seg)   https://.../cfg_.../manifest.json
//   CBXSite.deep(scheme, seg)  nuvio:// or stremio:// install link
window.CBXSite = (() => {
  const ORIGIN = location.origin;
  const TEXT = {
    ar: {
      navHome: "الرئيسية", navBrowse: "تصفّح", navTonight: "الليلة", navCalendar: "التقويم", navMy: "قائمتي", surprise: "فاجئني", surpriseWait: "جاري اختيار عمل لك...", myAdd: "أضف إلى قائمتي", myRemove: "أزل من قائمتي", myIn: "في قائمتي", myAdded: "أُضيف إلى قائمتي.", myRemoved: "أُزيل من قائمتي.", navSetup: "الإعدادات", navHelp: "المساعدة", navInstall: "ثبّت الآن",
      footAbout: "مكتبة أفلام ومسلسلات CinemaBox لتطبيق Nuvio.", footData: "البيانات من TMDB وIMDb.", menu: "القائمة",
      copied: "تم نسخ الرابط.", opening: "جاري فتح Nuvio...",
      movie: "فيلم", series: "مسلسل",
      openNuvio: "افتح في Nuvio", details: "التفاصيل الكاملة", imdb: "IMDb", close: "إغلاق",
    },
    en: {
      navHome: "Home", navBrowse: "Browse", navTonight: "Tonight", navCalendar: "Calendar", navMy: "My List", surprise: "Surprise me", surpriseWait: "Picking a title for you...", myAdd: "Add to My List", myRemove: "Remove from My List", myIn: "In My List", myAdded: "Added to My List.", myRemoved: "Removed from My List.", navSetup: "Settings", navHelp: "Help", navInstall: "Install now",
      footAbout: "CinemaBox movies and series library for Nuvio.", footData: "Data from TMDB and IMDb.", menu: "Menu",
      copied: "Link copied.", opening: "Opening Nuvio...",
      movie: "Movie", series: "Series",
      openNuvio: "Open in Nuvio", details: "Full details", imdb: "IMDb", close: "Close",
    },
  };
  const PAGES = [
    { href: "/", key: "navHome", match: /^\/(index(\.html)?)?$/ },
    { href: "/browse", key: "navBrowse", match: /^\/(browse|title|person)/ },
    { href: "/tonight", key: "navTonight", match: /^\/tonight/ },
    { href: "/calendar", key: "navCalendar", match: /^\/calendar/ },
    { href: "/mylist", key: "navMy", match: /^\/mylist/, count: true },
    { href: "/setup", key: "navSetup", match: /^\/(setup|configure)/ },
    { href: "/help", key: "navHelp", match: /^\/help/ },
    { href: "/install", key: "navInstall", match: /^\/install/, cta: true },
  ];
  const params = new URLSearchParams(location.search);
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
  };
  const fromUrl = params.get("lang");
  let lang = fromUrl === "en" || fromUrl === "ar" ? fromUrl : store.get("cbx.lang") || ((navigator.language || "ar").toLowerCase().startsWith("ar") ? "ar" : "en");
  if (fromUrl === "en" || fromUrl === "ar") store.set("cbx.lang", fromUrl);
  const listeners = [];

  const t = (k, ...a) => { const v = TEXT[lang][k] ?? TEXT.ar[k]; return typeof v === "function" ? v(...a) : v ?? k; };
  const add = (texts) => { for (const l of ["ar", "en"]) Object.assign(TEXT[l], texts[l] || {}); };

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k === "html") n.innerHTML = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c);
    return n;
  }

  let navLinks = [];
  function header() {
    const here = location.pathname;
    const links = () => PAGES.map((p) => el("a", { href: p.href, class: [p.match.test(here) ? "on" : "", p.cta ? "cta-nav" : ""].join(" ").trim() || null }, el("span", { "data-k": p.key }), p.count ? el("i", { class: "nav-count" }) : null));
    const nav = el("nav", { class: "nav" }, links());
    const drawer = el("div", { class: "drawer" }, links());
    const menu = el("button", { class: "menu-btn", type: "button", "aria-label": "Menu", html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 7h16M4 12h16M4 17h16"/></svg>' });
    menu.onclick = () => drawer.classList.toggle("on");
    const sw = el("div", { class: "lang", role: "group", "aria-label": "Language" },
      el("button", { type: "button", "data-lang": "ar", text: "عربي" }), el("button", { type: "button", "data-lang": "en", text: "English" }));
    for (const b of sw.querySelectorAll("button")) b.onclick = () => setLang(b.dataset.lang);
    const dice = el("button", { class: "dice", type: "button", "data-title": "surprise", onclick: () => surprise(), html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8" cy="8" r="1.4" fill="currentColor"/><circle cx="16" cy="16" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="16" cy="8" r="1.4" fill="currentColor"/><circle cx="8" cy="16" r="1.4" fill="currentColor"/></svg>' });
    const ver = el("small", { id: "site-ver" });
    const top = el("header", { class: "top" },
      el("div", { class: "wrap" }, el("a", { class: "brand", href: "/" }, el("img", { src: "/logo.png", alt: "" }), el("span", { text: "CinemaBox" }), ver), nav, dice, sw, menu),
      drawer);
    document.body.prepend(top);
    navLinks = [...top.querySelectorAll("a[data-k]")];
    myChanged(countBadge);
    fetch(`${ORIGIN}/_cbx/homerows.json`).then((r) => r.json()).then((b) => { if (b?.version) ver.textContent = `v${b.version}`; }).catch(() => {});
  }
  function footer() {
    const foot = el("footer", { class: "site-foot" },
      el("div", { class: "wrap" },
        el("div", {}, el("b", { text: "CinemaBox Library" }), " · ", el("span", { "data-k": "footAbout" }), " ", el("span", { "data-k": "footData" })),
        el("nav", {}, PAGES.map((p) => el("a", { href: p.href, "data-k": p.key })), el("a", { href: "/manifest.json", text: "manifest.json" }), el("a", { href: "/status", text: "status" }))));
    document.body.append(foot);
    document.body.append(el("div", { class: "toast", id: "site-toast", role: "status", "aria-live": "polite" }));
  }

  function setLang(l) {
    lang = l === "en" ? "en" : "ar";
    store.set("cbx.lang", lang);
    apply();
  }
  function apply() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.body.classList.toggle("en", lang === "en");
    for (const b of document.querySelectorAll(".lang button")) b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
    for (const n of document.querySelectorAll("[data-k]")) n.textContent = t(n.dataset.k);
    for (const n of document.querySelectorAll("[data-t]")) n.textContent = t(n.dataset.t);
    for (const n of document.querySelectorAll("[data-ph]")) n.placeholder = t(n.dataset.ph);
    for (const n of document.querySelectorAll("[data-title]")) { n.title = t(n.dataset.title); n.setAttribute("aria-label", t(n.dataset.title)); }
    for (const fn of listeners) fn(lang);
  }
  const onLang = (fn) => { listeners.push(fn); };

  function toast(msg) {
    const n = document.getElementById("site-toast");
    if (!n) return;
    n.textContent = msg;
    n.classList.add("on");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => n.classList.remove("on"), 2200);
  }

  // Settings carried in the addon URL (src/userconfig.js), kept between pages.
  const validSeg = (s) => (typeof s === "string" && /^cfg_[A-Za-z0-9_-]{1,4000}$/.test(s) ? s : "");
  const config = () => validSeg(params.get("c")) || validSeg(store.get("cbx.cfg"));
  const saveConfig = (seg) => store.set("cbx.cfg", validSeg(seg) || null);
  const manifestUrl = (seg = config()) => `${ORIGIN}${seg ? `/${seg}` : ""}/manifest.json`;
  // Saved settings read back ({ h: hidden rows, ... }), {} without any.
  const b64d = (b) => { const bin = atob(b.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b.length + 3) % 4)); return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))); };
  const b64e = (text) => { let bin = ""; for (const x of new TextEncoder().encode(text)) bin += String.fromCharCode(x); return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  function settings() {
    const seg = config();
    if (!seg) return {};
    try { const raw = JSON.parse(b64d(seg.slice(4))); return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}; } catch { return {}; }
  }
  // Rows turned off in the settings (3.32.0): hidden on every page of the site too.
  const hidden = () => (Array.isArray(settings().h) ? settings().h.map((id) => String(id).replace(/^cbx-/, "")) : []);
  // Path prefix of the site's own calls: the saved settings (hidden sections)
  // in the page's language. "" = the plain library.
  function prefix(forLang = lang) {
    const raw = { ...settings() };
    delete raw.my;
    if (forLang === "en") raw.ln = "en"; else delete raw.ln;
    return Object.keys(raw).length ? `/cfg_${b64e(JSON.stringify(raw))}` : "";
  }
  const deep = (scheme, seg = config()) => manifestUrl(seg).replace(/^https?:\/\//, `${scheme}://`);
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = document.createElement("textarea"); ta.value = text; document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove();
    }
    toast(t("copied"));
  }
  function install(seg = config()) {
    toast(t("opening"));
    location.href = deep("nuvio", seg);
  }

  // Poster card of a catalog item (/catalog/... metas); opens the detail window.
  const cbxOf = (m) => [m.cinemaboxId, m.id].map(String).find((v) => /^cbx_\d+$/.test(v)) || null;
  const imdbOf = (m) => [m.imdb_id, m.id].map(String).find((v) => /^tt\d+$/.test(v)) || null;
  function poster(m, extra = {}) {
    const type = m.type === "series" ? "series" : "movie";
    const id = cbxOf(m) || imdbOf(m);
    const a = el("a", { class: "poster", href: id ? `/title.html?type=${type}&id=${id}` : "#", title: m.name || "" });
    if (!id) a.addEventListener("click", (e) => { e.preventDefault(); details(m); });
    a.append(el("div", { class: "ph", text: m.name || "" }));
    if (m.poster) {
      const img = el("img", { src: m.poster, alt: m.name || "", loading: "lazy", decoding: "async" });
      img.onerror = () => img.remove();
      a.append(img);
    }
    if (m.imdbRating && Number(m.imdbRating) > 0) a.append(el("span", { class: "badge", text: `★ ${m.imdbRating}` }));
    if (id) a.append(myButton({ type, id, name: m.name || "", poster: m.poster || null, year: m.releaseInfo || null, rating: m.imdbRating || null, genres: Array.isArray(m.genres) ? m.genres.slice(0, 3) : [] }));
    a.append(el("div", { class: "cap" }, el("b", { text: m.name || "", dir: "auto" }), el("span", { text: [extra.typeLabel ? t(type) : null, m.releaseInfo].filter(Boolean).join(" · ") })));
    return a;
  }
  let modal = null;
  function details(m) {
    if (!modal) {
      modal = el("div", { class: "modal", role: "dialog", "aria-modal": "true" });
      modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("on"); });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") modal.classList.remove("on"); });
      document.body.append(modal);
    }
    const type = m.type === "series" ? "series" : "movie";
    const id = imdbOf(m) || cbxOf(m) || String(m.id || "");
    const cbx = cbxOf(m);
    const imdb = imdbOf(m);
    const genres = Array.isArray(m.genres) ? m.genres.slice(0, 4).join(" · ") : "";
    const bd = el("div", { class: "bd" });
    if (m.background) bd.style.backgroundImage = `url("${String(m.background).replace(/"/g, "%22")}")`;
    const x = el("button", { class: "x", type: "button", "aria-label": t("close"), text: "×", onclick: () => modal.classList.remove("on") });
    modal.replaceChildren(el("div", { class: "box" },
      el("div", { style: "position:relative" }, x, bd),
      el("div", { class: "in" },
        el("img", { src: m.poster || "/logo.png", alt: "" }),
        el("div", {},
          el("h3", { text: m.name || "", dir: "auto" }),
          el("div", { class: "meta", text: [t(type), m.releaseInfo, m.imdbRating && Number(m.imdbRating) > 0 ? `IMDb ${m.imdbRating}` : null, genres].filter(Boolean).join(" · ") }),
          extra_why(m),
          el("p", { class: "desc", dir: "auto", text: String(m.description || "").slice(0, 600) }),
          el("div", { class: "cta" },
            el("a", { class: "btn primary", href: `nuvio://detail/${type}/${encodeURIComponent(id)}`, text: t("openNuvio") }),
            cbx ? el("a", { class: "btn", href: `/title.html?type=${type}&id=${cbx}`, text: t("details") }) : null,
            imdb ? el("a", { class: "btn ghost", href: `https://www.imdb.com/title/${imdb}/`, target: "_blank", rel: "noopener", text: t("imdb") }) : null)))));
    modal.classList.add("on");
  }
  const extra_why = (m) => (m.reason ? el("div", { class: "why", dir: "auto", text: m.reason }) : null);
  async function catalog(type, id, extra = "") {
    const res = await fetch(`${ORIGIN}${prefix("ar")}/catalog/${type}/${id}${extra ? `/${extra}` : ""}.json`);
    if (!res.ok) throw new Error(String(res.status));
    const body = await res.json();
    return Array.isArray(body?.metas) ? body.metas : [];
  }


  // "قائمتي" (My List) and "شاهدته" (Watched), kept in this browser. The list
  // becomes a home row in Nuvio through the settings link (src/mylist.js).
  const MY_KEYS = { watch: "cbx.my", seen: "cbx.seen" };
  const myWatchers = [];
  const myRead = (kind = "watch") => { try { const v = JSON.parse(store.get(MY_KEYS[kind]) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
  const myWrite = (kind, list) => { store.set(MY_KEYS[kind], JSON.stringify(list.slice(0, 500))); for (const fn of myWatchers) fn(kind); };
  const myKey = (x) => `${x.type}:${x.id}`;
  const my = {
    list: myRead,
    has: (kind, type, id) => myRead(kind).some((x) => x.type === type && x.id === id),
    add(kind, item) {
      const list = myRead(kind).filter((x) => myKey(x) !== myKey(item));
      list.unshift({ ...item, at: Date.now() });
      myWrite(kind, list);
      if (kind === "seen") my.remove("watch", item.type, item.id);
    },
    remove(kind, type, id) { myWrite(kind, myRead(kind).filter((x) => !(x.type === type && x.id === id))); },
    toggle(kind, item) { if (my.has(kind, item.type, item.id)) { my.remove(kind, item.type, item.id); return false; } my.add(kind, item); return true; },
    set: myWrite,
    onChange: (fn) => myWatchers.push(fn),
  };
  function myChanged(fn) { my.onChange(fn); fn("watch"); }
  function countBadge() {
    const n = myRead("watch").length;
    for (const b of document.querySelectorAll(".nav-count")) { b.textContent = n ? String(n) : ""; b.hidden = !n; }
  }
  const PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M12 5v14M5 12h14"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
  function myButton(item, { big = false } = {}) {
    const b = el("button", { type: "button", class: big ? "btn my-big" : "my-btn" });
    const paint = () => {
      const on = my.has("watch", item.type, item.id);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
      b.title = t(on ? "myRemove" : "myAdd");
      b.setAttribute("aria-label", b.title);
      b.innerHTML = (on ? CHECK : PLUS) + (big ? `<span>${t(on ? "myIn" : "myAdd")}</span>` : "");
    };
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toast(t(my.toggle("watch", item) ? "myAdded" : "myRemoved"));
    });
    my.onChange(paint);
    onLang(paint);
    paint();
    return b;
  }

  // "فاجئني": a random well rated title of the library.
  const SURPRISE_ROWS = [["movie", "cbx-top-imdb-movies"], ["series", "cbx-top-imdb-series"], ["movie", "cbx-trending"], ["movie", "cbx-latest-movies"]];
  async function surprise() {
    toast(t("surpriseWait"));
    for (let tries = 0; tries < 3; tries++) {
      const [type, id] = SURPRISE_ROWS[Math.floor(Math.random() * SURPRISE_ROWS.length)];
      const skip = Math.floor(Math.random() * 4) * 50;
      const metas = await catalog(type, id, skip ? `skip=${skip}` : "").catch(() => []);
      const pool = metas.filter((m) => m && m.id && (cbxOf(m) || imdbOf(m)));
      if (!pool.length) continue;
      const m = pool[Math.floor(Math.random() * pool.length)];
      location.href = `/title.html?type=${m.type === "series" ? "series" : "movie"}&id=${cbxOf(m) || imdbOf(m)}`;
      return;
    }
  }

  // TV remotes and keyboards: arrow keys move between cards and buttons
  // (spatial navigation), Enter opens, Back/Escape closes a window.
  const FOCUSABLE = "a[href], button:not([disabled]), input, select, textarea, [tabindex='0']";
  function spatial(e) {
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = dirs[e.key];
    if (!d || e.altKey || e.ctrlKey || e.metaKey) return;
    const cur = document.activeElement;
    if (cur && /^(INPUT|TEXTAREA|SELECT)$/.test(cur.tagName) && (d[0] !== 0 || cur.tagName !== "INPUT")) return;
    if (!cur || cur === document.body) {
      const first = document.querySelector(".poster, .btn.primary, main a, main button");
      if (first) { e.preventDefault(); first.focus(); }
      return;
    }
    const r0 = cur.getBoundingClientRect();
    const c0 = [r0.left + r0.width / 2, r0.top + r0.height / 2];
    let best = null;
    let bestScore = Infinity;
    for (const n of document.querySelectorAll(FOCUSABLE)) {
      if (n === cur || n.closest("[hidden]") || n.offsetParent === null) continue;
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const c = [r.left + r.width / 2, r.top + r.height / 2];
      const dx = c[0] - c0[0];
      const dy = c[1] - c0[1];
      const along = d[0] ? dx * d[0] : dy * d[1];
      if (along <= 4) continue;
      const across = d[0] ? Math.abs(dy) : Math.abs(dx);
      const score = along + across * 2.5;
      if (score < bestScore) { bestScore = score; best = n; }
    }
    if (best) {
      e.preventDefault();
      best.focus({ preventScroll: true });
      best.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    }
  }
  document.addEventListener("keydown", spatial);

  // Installable web app (manifest + service worker, sw.js).
  function webApp() {
    if (!document.querySelector("link[rel=manifest]")) document.head.append(el("link", { rel: "manifest", href: "/app.webmanifest" }));
    if (!document.querySelector("meta[name=theme-color]")) document.head.append(el("meta", { name: "theme-color", content: "#0b0d10" }));
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  header();
  footer();
  webApp();
  // Pages register texts and listeners in their own scripts (after this
  // one): apply once every script of the page has run.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
  else setTimeout(apply, 0);

  return { t, add, el, onLang, get lang() { return lang; }, setLang, toast, config, saveConfig, settings, hidden, prefix, manifestUrl, deep, copyText, install, poster, details, catalog, origin: ORIGIN, params, my, myButton, surprise, store };
})();
