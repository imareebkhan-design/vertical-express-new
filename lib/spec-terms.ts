/**
 * One spelling for sizes and ratings, so "16A", "16 A" and "16 amp" are the
 * same thing in a search and in a title. The query and the product text both go
 * through `specTokens`; nothing here is stored.
 */
const UNITS: [RegExp, string][] = [
  [/(\d)\s*-?\s*(?:sq\.?\s*mm|mm²|mm2)(?![a-z0-9])/g, "$1sqmm"],
  [/(\d)\s*-?\s*(?:inches|inch|in|"|″|”)(?![a-z0-9])/g, "$1in"],
  [/(\d)\s*-?\s*(?:amperes|ampere|amps|amp|a)(?![a-z0-9])/g, "$1a"],
  [/(\d)\s*-?\s*(?:litres|litre|liters|liter|ltrs|ltr|lt|l)(?![a-z0-9])/g, "$1l"],
  [/(\d)\s*-?\s*(?:millilitres|millilitre|ml)(?![a-z0-9])/g, "$1ml"],
  [/(\d)\s*-?\s*(?:kilograms|kilogram|kgs|kg)(?![a-z0-9])/g, "$1kg"],
  [/(\d)\s*-?\s*(?:millimetres|millimetre|mm)(?![a-z0-9])/g, "$1mm"],
  [/(\d)\s*-?\s*(?:metres|metre|meters|meter|mtrs|mtr|m)(?![a-z0-9])/g, "$1m"],
  [/(\d)\s*-?\s*(?:watts|watt|w)(?![a-z0-9])/g, "$1w"],
  [/(\d)\s*-?\s*(?:volts|volt|v)(?![a-z0-9])/g, "$1v"],
  [/(\d)\s*-?\s*(?:feet|foot|ft)(?![a-z0-9])/g, "$1ft"],
];
const FRACTIONS: [RegExp, string][] = [
  [/½/g, "1/2"],
  [/¼/g, "1/4"],
  [/¾/g, "3/4"],
  [/\bhalf[\s-]+(?=inch|in\b)/g, "1/2 "],
  [/\bthree[\s-]+quarters?[\s-]+(?=inch|in\b)/g, "3/4 "],
  [/\bquarter[\s-]+(?=inch|in\b)/g, "1/4 "],
];
const FILLER = new Set(["a", "an", "and", "for", "of", "the", "with"]);

export function specTokens(text: string): string[] {
  let s = text.toLowerCase();
  for (const [from, to] of FRACTIONS) s = s.replace(from, to);
  s = s.replace(/(\d)\s*\/\s*(\d)/g, "$1/$2");
  for (const [from, to] of UNITS) s = s.replace(from, to);
  return s
    .split(/[^a-z0-9./]+/)
    .map((t) => t.replace(/^[./]+|[./]+$/g, ""))
    .filter((t) => t && !FILLER.has(t));
}

/**
 * Whether every part of the query is in the product text. A size must match as
 * a size (a "6A" search does not find 16A); a bare number matches it with any
 * unit; a word of four letters or more may be part of a longer one.
 */
export function matchesSpec(query: string, text: string): boolean {
  const wanted = specTokens(query);
  if (wanted.length === 0) return false;
  const have = specTokens(text);
  return wanted.every((w) => {
    if (/^[\d./]+$/.test(w)) return have.some((h) => h.startsWith(w) && /^[a-z]*$/.test(h.slice(w.length)));
    if (/\d/.test(w) || w.length <= 3) return have.includes(w);
    const stem = w.length > 4 ? w.replace(/(ch|sh|x|ss)es$/, "$1").replace(/([^s])s$/, "$1") : w;
    return have.some((h) => h.includes(stem));
  });
}
