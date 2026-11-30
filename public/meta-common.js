// Shared helpers of title.html / person.html (safe DOM building, no innerHTML with data).
window.CBX = (() => {
  const NA = "غير متاح";
  const el = (tag, attrs = {}, ...children) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else n.setAttribute(k, v);
    }
    // Arabic page with English (or mixed) data: each text takes its direction from
    // its own first strong letter, so English plots and titles are not laid out RTL.
    if ("text" in attrs && !("dir" in attrs)) n.setAttribute("dir", "auto");
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  };
  const nf = new Intl.NumberFormat("en-US");
  const money = (n) => (Number.isFinite(n) ? `$${nf.format(n)}` : null);
  const fact = (label, value, note) =>
    el("div", { class: "fact" }, el("b", { text: label }), value === null || value === undefined || value === "" ? el("span", { class: "na", text: NA }) : el("span", { text: String(value) }), note ? el("div", { class: "note", text: note }) : null);
  const img = (src, alt, cls) => {
    const ph = () => el("div", { class: `ph ${cls || ""}`.trim(), role: "img", "aria-label": alt || "" });
    if (!src) return ph();
    const n = el("img", { src, alt: alt || "", loading: "lazy", class: cls });
    n.addEventListener("error", () => n.replaceWith(ph()), { once: true });
    return n;
  };
  const params = new URLSearchParams(location.search);
  const state = (root, text) => root.replaceChildren(el("div", { class: "state", text }));
  async function load(url) {
    const res = await fetch(url);
    let body = null;
    try { body = await res.json(); } catch (_) {}
    return { status: res.status, body };
  }
  const attribution = () =>
    el("footer", {}, "البيانات الإضافية من TMDB (و IMDb عبر OMDb عند توفرها). يستخدم هذا المنتج واجهة TMDB البرمجية لكنه غير معتمد أو مصدّق من TMDB. CinemaBox Library إضافة بيانات فقط ولا تحتوي على روابط تشغيل.");
  const date = (iso) => (iso ? String(iso).slice(0, 10) : null);
  const JOBS = { Director: "مخرج", Screenplay: "سيناريو", Writer: "كاتب", Story: "قصة", Novel: "رواية", Creator: "صانع العمل", Producer: "منتج", "Executive Producer": "منتج منفذ", "Co-Producer": "منتج مشارك", Teleplay: "نص تلفزيوني", Characters: "شخصيات", Author: "مؤلف", "Original Story": "القصة الأصلية" };
  const job = (j) => JOBS[j] || j;
  return { job, NA, el, nf, money, fact, img, params, state, load, attribution, date };
})();
