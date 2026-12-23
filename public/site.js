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
  // An image that no longer loads (a CinemaBox image server down, 3.47.4):
  // the logo instead of a broken image; a title logo is hidden. Images with
  // their own handler keep it.
  document.addEventListener("error", (ev) => {
    const n = ev.target;
    if (!(n instanceof HTMLImageElement) || n.onerror || n.dataset.cbxFb) return;
    n.dataset.cbxFb = "1";
    if (n.classList.contains("d-logo")) n.remove();
    else { n.src = "/logo.png"; n.classList.add("noimg"); }
  }, true);
  const TEXT = {
    ar: {
      navHome: "الرئيسية", navBrowse: "تصفّح", navTonight: "الليلة", navCalendar: "التقويم", navMy: "قائمتي", surprise: "فاجئني", surpriseWait: "جاري اختيار عمل لك...", myAdd: "أضف إلى قائمتي", myRemove: "أزل من قائمتي", myIn: "في قائمتي", myAdded: "أُضيف إلى قائمتي.", myRemoved: "أُزيل من قائمتي.", navSetup: "الإعدادات", navHelp: "المساعدة", navInstall: "التثبيت", navSearch: "بحث", navStatus: "حالة الخدمة", getApp: "ثبّت", langSwitch: "English", navMore: "المزيد", back: "رجوع", navLibrary: "المكتبة", navProfile: "حسابي", navDiscover: "استكشف",
      footAbout: "مكتبة أفلام ومسلسلات CinemaBox لتطبيق Nuvio.", footData: "البيانات من TMDB وIMDb.", menu: "القائمة", scrollPrev: "السابق", scrollNext: "التالي",
      copied: "تم نسخ الرابط.", opening: "جاري فتح Nuvio...",
      movie: "فيلم", series: "مسلسل",
      openNuvio: "افتح في Nuvio", details: "التفاصيل الكاملة", imdb: "IMDb", close: "إغلاق",
    },
    en: {
      navHome: "Home", navBrowse: "Browse", navTonight: "Tonight", navCalendar: "Calendar", navMy: "My List", surprise: "Surprise me", surpriseWait: "Picking a title for you...", myAdd: "Add to My List", myRemove: "Remove from My List", myIn: "In My List", myAdded: "Added to My List.", myRemoved: "Removed from My List.", navSetup: "Settings", navHelp: "Help", navInstall: "Install", navSearch: "Search", navStatus: "Status", getApp: "Install", langSwitch: "عربي", navMore: "More", back: "Back", navLibrary: "Library", navProfile: "Profile", navDiscover: "Discover",
      footAbout: "CinemaBox movies and series library for Nuvio.", footData: "Data from TMDB and IMDb.", menu: "Menu", scrollPrev: "Previous", scrollNext: "Next",
      copied: "Link copied.", opening: "Opening Nuvio...",
      movie: "Movie", series: "Series",
      openNuvio: "Open in Nuvio", details: "Full details", imdb: "IMDb", close: "Close",
    },
  };
  // Main navigation (3.33.0): four places, like Apple TV and Netflix. The
  // other pages are reached from the home page, My List button and footer.
  const ICON = {
    home: '<path d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/>',
    browse: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
    my: '<path d="M6 3h12a1 1 0 011 1v17l-7-4-7 4V4a1 1 0 011-1z"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    back: '<path d="m15 5-7 7 7 7"/>',
    // Nuvio (3.49.0): filled home, library box and discover compass.
    nhome: '<path fill="currentColor" stroke="none" d="M12 2.6 2.4 10.3c-.5.4-.2 1.2.4 1.2H4.5V20c0 .8.7 1.5 1.5 1.5h3.8v-6.2h4.4v6.2H18c.8 0 1.5-.7 1.5-1.5v-8.5h1.7c.6 0 .9-.8.4-1.2z"/>',
    library: '<path fill="currentColor" stroke="none" d="M6.5 2.5h11a1 1 0 0 1 0 2h-11a1 1 0 0 1 0-2zM4.5 6h15A2.5 2.5 0 0 1 22 8.5v1.7H2V8.5A2.5 2.5 0 0 1 4.5 6zM2 11.8h20V19a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3zm7 2.7a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2z"/>',
    compass: '<circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none"/><path fill="#0d0d0d" stroke="none" d="m15.9 8.1-2.2 5.6-5.6 2.2 2.2-5.6z"/>',
  };
  const svg = (k, w = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
  const PAGES = [
    { href: "/", key: "navHome", icon: "home", match: /^\/(index(\.html)?)?$/ },
    { href: "/browse", key: "navBrowse", icon: "browse", match: /^\/(browse|title|person)/ },
    { href: "/search", key: "navSearch", icon: "search", match: /^\/search/ },
    { href: "/setup", key: "navSetup", icon: "settings", match: /^\/(setup|configure|install)/ },
  ];
  // App tab bar (3.49.0, the Nuvio app): Home, Search, Library and Profile
  // in a floating glass bar on phones; a side rail with Discover on wide
  // screens. Profile holds the settings and every other page (more.html).
  const SUB = /^\/(more|setup|configure|install|help|status|sync|calendar|tonight|check)/;
  const TABS = [
    { href: "/", key: "navHome", icon: "nhome", match: PAGES[0].match },
    { href: "/browse", key: "navDiscover", icon: "compass", match: /^\/(browse|title|person)/, rail: true },
    { href: "/search", key: "navSearch", icon: "search", match: /^\/search/, alt: /^\/(browse|title|person)/ },
    { href: "/mylist", key: "navLibrary", icon: "library", match: /^\/mylist/ },
    { href: "/more", key: "navProfile", icon: "profile", match: SUB },
  ];
  // Tab roots show the brand on phones; any other page gets a back button
  // and its name in the top bar.
  const ROOT = /^\/(index(\.html)?|browse(\.html)?|search(\.html)?|mylist(\.html)?|more(\.html)?)?$/;
  // Footer: every other page.
  const MORE = [
    { href: "/tonight", key: "navTonight" }, { href: "/calendar", key: "navCalendar" }, { href: "/mylist", key: "navMy" },
    { href: "/install", key: "navInstall" }, { href: "/help", key: "navHelp" }, { href: "/status", key: "navStatus" },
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

  function header() {
    const here = location.pathname;
    const link = (p, cls) => el("a", { href: p.href, class: [cls, p.match.test(here) ? "on" : "", p.alt && p.alt.test(here) ? "alt-on" : "", p.rail ? "rail-only" : ""].join(" ").trim(), "aria-current": p.match.test(here) ? "page" : null },
      el("span", { class: "ico", html: p.icon === "profile" ? '<i class="avatar" aria-hidden="true"></i>' : svg(p.icon, p.icon === "search" ? 2.6 : 2) }), el("span", { class: "lbl", "data-k": p.key }),
      cls === "tab" && (p.icon === "my" || p.icon === "library") ? el("i", { class: "nav-count", hidden: true }) : null);
    const nav = el("nav", { class: "nav", "aria-label": "Main" }, [...PAGES, { href: "/more", key: "navMore", icon: "more", match: /^\/more/ }].map((p) => link(p, "")));
    const lang = el("button", { class: "icon-btn lang-btn", type: "button", "data-k": "langSwitch", onclick: () => setLang(currentLang() === "ar" ? "en" : "ar") });
    const myLink = el("a", { class: "icon-btn my-link", href: "/mylist", "data-title": "navMy", html: svg("my") }, el("i", { class: "nav-count", hidden: true }));
    const get = el("a", { class: "btn white sm get-btn", href: "/install", "data-k": "getApp" });
    const sub = !ROOT.test(here);
    document.body.classList.toggle("sub", sub);
    const back = el("button", { class: "icon-btn back-btn", type: "button", "data-title": "back", html: svg("back", 2.4), onclick: goBack });
    const title = el("div", { class: "top-title", "aria-hidden": "true" });
    const top = el("header", { class: "top" },
      el("div", { class: "wrap" },
        back,
        el("a", { class: "brand", href: "/", "aria-label": "CinemaBox" }, el("img", { src: "/logo.png", alt: "" }), el("span", { text: "CinemaBox" })),
        title,
        nav, el("div", { class: "top-end" }, myLink, lang, get)));
    document.body.prepend(top);
    // Page name in the top bar (phones): it fades in once the page's own
    // big title scrolls away, like iOS.
    const setTitle = () => {
      const h1 = document.querySelector("main h1, h1");
      const name = (h1 && h1.textContent.trim()) || String(document.title).split("•").pop().trim();
      title.textContent = name;
    };
    onLang(() => setTimeout(setTitle, 0));
    setTimeout(setTitle, 800);
    // Glass header once the page scrolls.
    const solid = () => {
      top.classList.toggle("solid", window.scrollY > 24);
      const titled = window.scrollY > 110;
      if (titled && !top.classList.contains("titled")) setTitle();
      top.classList.toggle("titled", titled);
    };
    window.addEventListener("scroll", solid, { passive: true });
    solid();
    // Phones: a tab bar at the bottom, like the Apple TV and Netflix apps.
    const tabs = el("nav", { class: "tabbar", "aria-label": "Main" }, TABS.map((p) => link(p, "tab")));
    document.body.append(tabs);
    myChanged(countBadge);
  }
  const currentLang = () => lang;
  // Back: the previous page of this site, or the page's natural parent.
  function goBack() {
    let same = false;
    try { same = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch {}
    if (same && history.length > 1) { history.back(); return; }
    const here = location.pathname;
    location.href = /^\/(title|person)/.test(here) ? "/browse" : /^\/more/.test(here) ? "/" : "/more";
  }
  function footer() {
    const foot = el("footer", { class: "site-foot" },
      el("div", { class: "wrap" },
        el("div", { class: "foot-brand" }, el("img", { src: "/logo.png", alt: "" }), el("div", {}, el("b", { text: "CinemaBox Library" }), el("span", { "data-k": "footAbout" }))),
        el("nav", {}, [...PAGES, ...MORE, { href: "/more", key: "navMore" }].map((p) => el("a", { href: p.href, "data-k": p.key }))),
        el("small", { "data-k": "footData" })));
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
    const art = el("div", { class: "art" }, el("div", { class: "ph", text: m.name || "" }));
    if (m.poster) {
      const img = el("img", { src: m.poster, alt: m.name || "", class: "fade", loading: "lazy", decoding: "async" });
      if (img.complete) img.classList.add("in");
      img.onload = () => img.classList.add("in");
      img.onerror = () => img.remove();
      art.append(img);
    }
    if (id) art.append(myButton({ type, id, name: m.name || "", poster: m.poster || null, year: m.releaseInfo || null, rating: m.imdbRating || null, genres: Array.isArray(m.genres) ? m.genres.slice(0, 3) : [] }));
    a.append(art, el("div", { class: "cap", dir: "auto" }, el("b", { text: m.name || "" }),
      el("span", { text: [extra.typeLabel ? t(type) : null, m.releaseInfo ? String(m.releaseInfo).slice(0, 4) : null].filter(Boolean).join(" • ") })));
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

  // Row scroll buttons (3.46.0) on the sides of a row (mouse users; touch swipes).
  function arrows(sec, labels = {}) {
    const strip = sec.querySelector(".strip, [data-strip]");
    if (!strip || sec.querySelector(".s-arrow")) return;
    const wrap = strip.parentElement.classList.contains("strip-wrap") ? strip.parentElement : null;
    if (!wrap) return;
    const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
    const go = (dir) => strip.scrollBy({ left: dir * strip.clientWidth * 0.85, behavior: "smooth" });
    const l = el("button", { type: "button", class: "s-arrow s-left", "aria-label": labels.left || t("scrollPrev"), html: icon("m15 6-6 6 6 6"), onclick: () => go(-1) });
    const r = el("button", { type: "button", class: "s-arrow s-right", "aria-label": labels.right || t("scrollNext"), html: icon("m9 6 6 6-6 6"), onclick: () => go(1) });
    const paint = () => {
      const max = strip.scrollWidth - strip.clientWidth;
      const x = Math.abs(strip.scrollLeft);
      // RTL rows scroll to negative offsets: "start" is the right side.
      const rtl = getComputedStyle(strip).direction === "rtl";
      const atStart = x < 4;
      const atEnd = x > max - 4;
      l.hidden = rtl ? atEnd : atStart;
      r.hidden = rtl ? atStart : atEnd;
    };
    strip.addEventListener("scroll", paint, { passive: true });
    addEventListener("resize", paint);
    wrap.append(l, r);
    requestAnimationFrame(paint);
    setTimeout(paint, 600);
  }

  // "فاجئني": a random well rated title of the library.
  const SURPRISE_ROWS = [["movie", "cbx-top-imdb-movies"], ["movie", "cbx-top-imdb-series"], ["movie", "trending-movies"], ["movie", "cbx-new-movies"]];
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
    if (!document.querySelector("meta[name=theme-color]")) document.head.append(el("meta", { name: "theme-color", content: "#050506" }));
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  header();
  footer();
  webApp();
  // Pages register texts and listeners in their own scripts (after this
  // one): apply once every script of the page has run.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
  else setTimeout(apply, 0);

  return { t, add, el, onLang, get lang() { return lang; }, setLang, toast, config, saveConfig, settings, hidden, prefix, manifestUrl, deep, copyText, install, poster, details, catalog, arrows, origin: ORIGIN, params, my, myButton, surprise, store };
})();
