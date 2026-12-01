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
