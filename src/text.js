// Direction of English text inside an Arabic app.
//
// Nuvio lays its text out right-to-left when the app language is Arabic,
// whatever the language of the text. An English overview then shows its
// period, brackets and quotes on the wrong side, so the sentence looks
// reversed. Wrapping each line of a text without Arabic letters in a
// left-to-right embedding (U+202A ... U+202C, invisible) makes it display
// left-to-right in that layout and changes nothing in a left-to-right one.
// Text with Arabic letters is left as is.

const LRE = "\u202A";
const PDF = "\u202C";
const RTL_LETTER = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/;

export const isLtrText = (text) => typeof text === "string" && LATIN_LETTER.test(text) && !RTL_LETTER.test(text);

export function ltr(text) {
  if (!isLtrText(text)) return text;
  return text
    .split("\n")
    .map((line) => (line.trim() && !line.startsWith(LRE) ? `${LRE}${line}${PDF}` : line))
    .join("\n");
}

// Title shown in Nuvio. CinemaBox sometimes appends the release year to the
// name ("Fight for My Way 2026"); the year is shown on its own already, so it
// is removed when it is the title's own year (within one year) and a name
// remains. Titles whose number is part of the name ("Blade Runner 2049",
// "1917") keep it: their release year is a different one, or nothing would
// remain.
export function displayTitle(title, year = null) {
  const t = typeof title === "string" ? title.trim() : "";
  const y = Number(year);
  if (!t || !(y > 1900)) return t;
  const m = /^(.*\S)\s*[(\[]?\s*((?:19|20)\d{2})\s*[)\]]?$/u.exec(t);
  if (!m || Math.abs(Number(m[2]) - y) > 1) return t;
  const rest = m[1].replace(/[\s\-–—|:,([]+$/u, "").trim();
  return /[\p{L}]/u.test(rest) && rest.length >= 2 ? rest : t;
}

// Scripts most Nuvio users of this library read (Arabic, Latin). A name in
// another script (Chinese, Korean, Thai, Cyrillic...) is shown only when no
// readable one exists.
const READABLE = /[\p{Script=Arabic}\p{Script=Latin}]/u;
const OTHER_LETTER = /[^\P{L}\p{Script=Arabic}\p{Script=Latin}]/u;
export const isReadableName = (name) => typeof name === "string" && READABLE.test(name) && !OTHER_LETTER.test(name);

// Years a series ran, as shown under its name (card and details page):
//   ended 2020..2026 -> "2020 - 2026"; still running -> "2020 - مستمر";
//   one year (or unknown end) -> "2020". null without a first year.
export const ONGOING_LABEL = "مستمر";
export function seriesYears(first, last = null, ongoing = false) {
  const a = Number(first);
  if (!Number.isInteger(a) || a < 1900) return null;
  if (ongoing) return `${a} - ${ONGOING_LABEL}`;
  const b = Number(last);
  return Number.isInteger(b) && b > a ? `${a} - ${b}` : String(a);
}
// TMDB statuses of a series still running.
export const ONGOING_STATUS = new Set(["Returning Series", "In Production", "Planned", "Pilot"]);
