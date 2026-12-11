// CinemaBox Library website (3.30.0): header, menu, footer, language
// (Arabic / English) and the addon link shared by every page.
//   CBXSite.t(key, ...args)    text in the current language (page texts: CBXSite.add)
//   CBXSite.onLang(fn)         called now and on every language change
//   CBXSite.config()           saved settings segment ("cfg_..." or "")
//   CBXSite.manifestUrl(seg)   https://.../cfg_.../manifest.json
//   CBXSite.deep(scheme, seg)  nuvio:// or stremio:// install link
window.CBXSite = (() => {
  const ORIGIN = location.origin;
  const TEXT = {
    ar: {
      navHome: "الرئيسية", navBrowse: "تصفّح", navTonight: "ماذا أشاهد الليلة؟", navSetup: "الإعدادات", navHelp: "المساعدة", navInstall: "ثبّت الآن",
      footAbout: "مكتبة أفلام ومسلسلات CinemaBox لتطبيق Nuvio.", footData: "البيانات من TMDB وIMDb.", menu: "القائمة",
      copied: "تم نسخ الرابط.", opening: "جاري فتح Nuvio...",
      movie: "فيلم", series: "مسلسل",
      openNuvio: "افتح في Nuvio", details: "التفاصيل الكاملة", imdb: "IMDb", close: "إغلاق",
    },
    en: {
      navHome: "Home", navBrowse: "Browse", navTonight: "What to Watch Tonight?", navSetup: "Settings", navHelp: "Help", navInstall: "Install now",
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
    const links = () => PAGES.map((p) => el("a", { href: p.href, class: [p.match.test(here) ? "on" : "", p.cta ? "cta-nav" : ""].join(" ").trim() || null, "data-k": p.key }));
    const nav = el("nav", { class: "nav" }, links());
    const drawer = el("div", { class: "drawer" }, links());
    const menu = el("button", { class: "menu-btn", type: "button", "aria-label": "Menu", html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 7h16M4 12h16M4 17h16"/></svg>' });
    menu.onclick = () => drawer.classList.toggle("on");
    const sw = el("div", { class: "lang", role: "group", "aria-label": "Language" },
      el("button", { type: "button", "data-lang": "ar", text: "عربي" }), el("button", { type: "button", "data-lang": "en", text: "English" }));
    for (const b of sw.querySelectorAll("button")) b.onclick = () => setLang(b.dataset.lang);
    const ver = el("small", { id: "site-ver" });
    const top = el("header", { class: "top" },
      el("div", { class: "wrap" }, el("a", { class: "brand", href: "/" }, el("img", { src: "/logo.png", alt: "" }), el("span", { text: "CinemaBox" }), ver), nav, sw, menu),
      drawer);
    document.body.prepend(top);
    navLinks = [...top.querySelectorAll("a[data-k]")];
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
    const res = await fetch(`${ORIGIN}/catalog/${type}/${id}${extra ? `/${extra}` : ""}.json`);
    if (!res.ok) throw new Error(String(res.status));
    const body = await res.json();
    return Array.isArray(body?.metas) ? body.metas : [];
  }

  header();
  footer();
  // Pages register texts and listeners in their own scripts (after this
  // one): apply once every script of the page has run.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
  else setTimeout(apply, 0);

  return { t, add, el, onLang, get lang() { return lang; }, setLang, toast, config, saveConfig, manifestUrl, deep, copyText, install, poster, details, catalog, origin: ORIGIN, params };
})();
