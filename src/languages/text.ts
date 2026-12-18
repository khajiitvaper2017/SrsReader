export const normalize = (text: string) =>
  text.replaceAll("\u00ad", "").normalize("NFC");

export const folded = (text: string, language: string) =>
  normalize(text).toLocaleLowerCase(language);

export const germanCapitals = /^\p{Lu}{2,}$/u;

// At the start of a reply, distinguish "Gut!" and "Gut gemacht!" from an estate.
export function germanInitialGut(next: string) {
  if (/^[,.!…]/u.test(next)) return "INTJ";
  if (/^(?:ge\p{Ll}+(?:t|en)|so|für|aufpassen)$/u.test(next)) return "ADJ";
}

export const swissGermanSpelling = (text: string) => text.replaceAll("ß", "ss");

export function germanReflexiveBase(language: string, lemma: string) {
  if (language === "de")
    return /^sich\s+(\p{L}[\p{L}\p{M}-]*n)$/iu.exec(lemma)?.[1]?.toLowerCase();
}

export const germanHyphenatedCompounds = (text: string) =>
  text.matchAll(
    /(?<![\p{L}\p{M}\p{N}])(?=\(?[\p{L}\p{M}]+(?:\[(?:s|es|n|en)\])?\)?[-‐‑])\(?\p{L}[\p{L}\p{M}]*(?:\[(?:s|es|n|en)\])?\)?(?:[-‐‑]\)?\(?\p{L}[\p{L}\p{M}]*(?:\[(?:s|es|n|en)\])?\)?)*[-‐‑]?\)?(?![\p{L}\p{M}\p{N}])/gu,
  );

export const hasGermanSuspensionHyphen = (term: string) =>
  /[-‐‑]\)?$/u.test(term);

export function joinedGermanCompound(term: string) {
  term = normalize(term);
  // Dictionaries hyphenate dotted initials too: K.O.-Tropfen -> K.-o.-Tropfen.
  const initials = /^((?:\p{L}\.){2,})[-‐‑](\p{L}[\p{L}\p{M}]*)$/u.exec(term);
  if (initials)
    return `${[...initials[1]!.matchAll(/\p{L}\./gu)].map(([initial]) => initial).join("-")}-${initials[2]}`;
  if (
    !/[-‐‑]/u.test(term) ||
    // Letters that are spelled out ("L-I") are not a word.
    /^\p{L}(?:[-‐‑]\p{L})+$/u.test(term) ||
    hasGermanSuspensionHyphen(term) ||
    germanHyphenatedCompounds(term).next().value?.[0] !== term
  )
    return;
  const joined = folded(term.replace(/[-‐‑[\]()]/gu, ""), "de");
  return joined[0]!.toLocaleUpperCase("de") + joined.slice(1);
}

export const germanSuspendedLists = (text: string) =>
  text.matchAll(
    /(?<![\p{L}\p{M}\p{N}])((?:\p{L}[\p{L}\p{M}]*[-‐‑],[^\S\u2029]*)*\p{L}[\p{L}\p{M}]*[-‐‑])[^\S\u2029]+(?:und|oder|sowie)[^\S\u2029]+(\p{Lu}[\p{L}\p{M}]+)(?![\p{L}\p{M}\p{N}-])/gu,
  );

// "Geldtheorie und -politik", "Geldtheorie, -politik und -geschichte": the
// hyphenated words share the start of the first compound.
export const germanSuspendedStarts = (text: string) =>
  text.matchAll(
    /(?<![\p{L}\p{M}\p{N}-])(\p{Lu}[\p{L}\p{M}]+)((?:,[^\S\u2029]*[-‐‑]\p{Ll}[\p{L}\p{M}]*)*[^\S\u2029]+(?:und|oder|sowie)[^\S\u2029]+[-‐‑]\p{Ll}[\p{L}\p{M}]*)(?![\p{L}\p{M}\p{N}-])/gu,
  );

export const germanInitialAbbreviations = (text: string) =>
  text.matchAll(
    /(?<![\p{L}\p{M}\p{N}.])(?:\p{L}\.[^\S\r\n\u2029]*)+\p{L}\.(?![\p{L}\p{M}\p{N}.])/gu,
  );

export const spacedGermanAbbreviation = (term: string) =>
  [...term.matchAll(/\p{L}\./gu)].map(([initial]) => initial).join(" ");

// Leave dotted initials, decimals and address prefixes intact.
// A period glued to the next sentence ("Mia.Der") or to a footnote number
// ("etabliert.1").
const germanGluedPeriod =
  /(?<![\p{L}\p{M}\p{N}_.@/-])(?![Ww]{3}\.)([\p{L}\p{M}]{2,})\.(?=\p{Lu}\p{M}*\p{Ll}|\d{1,3}(?![\d.,:]))/gu;

/**
 * A German verb form without the subject pronouns some dictionaries list
 * with it, so "er/sie/es erhält" and "erhält" are one form.
 */
export const withoutGermanSubject = (form: string) =>
  form.replace(
    /^(?:ich|du|er|sie|es|wir|ihr)(?:\s*[/,]\s*(?:er|sie|es|wir|ihr))*\s+(?=\S)/u,
    "",
  );

export function separateGermanPeriods(
  text: string,
  replacement: string,
  onBoundary?: (offset: number) => void,
) {
  return text.replace(
    germanGluedPeriod,
    (_match, word: string, index: number) => {
      onBoundary?.(index + word.length + 1);
      return word + replacement;
    },
  );
}

/**
 * A sentence with each whitespace run as one space and no outer spaces, so a
 * subtitle line break and a space name the same sentence. `offset` maps an
 * index in the original text to the collapsed one.
 */
export function collapseWhitespace(text: string) {
  const offsets: number[] = [];
  let collapsed = "";
  let space = false;
  for (let index = 0; index < text.length; index++) {
    offsets.push(collapsed.length + Number(space && !!collapsed));
    if (/\s/u.test(text[index]!)) space = true;
    else {
      if (space && collapsed) collapsed += " ";
      collapsed += text[index];
      space = false;
    }
  }
  offsets.push(collapsed.length);
  return {
    text: collapsed,
    offset: (index: number) => Math.min(offsets[index] ?? 0, collapsed.length),
  };
}

/** A reading context whose sentence has collapsed whitespace. */
export function collapseContextWhitespace<
  T extends { sentence: string; surface: string; start: number; end: number },
>(context: T): T {
  const { text, offset } = collapseWhitespace(context.sentence);
  if (text === context.sentence) return context;
  const start = offset(context.start);
  const end = Math.max(start, offset(context.end));
  return {
    ...context,
    sentence: text,
    start,
    end,
    surface: text.slice(start, end),
  };
}

const wordSegmenters = new Map<string, Intl.Segmenter>();

export function wordSegments(text: string, language: string) {
  let segmenter = wordSegmenters.get(language);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(language, { granularity: "word" });
    wordSegmenters.set(language, segmenter);
  }
  return segmenter.segment(
    language === "de" ? separateGermanPeriods(text, " ") : text,
  );
}

const germanDeclensions: [RegExp, string][] = [
  [/^(?:die|das|de[nms]|denen|dessen|deren)$/u, "der"],
  [/^(?:mich|mir)$/u, "ich"],
  [/^(?:dich|dir)$/u, "du"],
  [/^['’]s$/u, "es"],
  [/^ih[nm]$/u, "er"],
  [/^ihnen$/u, "sie"],
  [/^uns$/u, "wir"],
  [/^euch$/u, "ihr"],
  [/^((?:irgend)?ein|kein|mein|dein|sein|ihr)e[nmrs]?$/u, "$1"],
  [/^uns(?:e?re[nmrs]?|er[nms])$/u, "unser"],
  [/^eu(?:e?re[nmrs]?|er[nms])$/u, "euer"],
  [/^(dies|jen|jed|welch)e[nms]?$/u, "$1er"],
  [/^dies$/u, "dieser"],
  [/^ander(?:e[nms]?|[nms])$/u, "anderer"],
  [/^(all|manch|solch)e[nmr]?$/u, "$1"],
  [/^(manch|solch)es$/u, "$1"],
  [/^beide[nmrs]$/u, "beide"],
  [/^einige[nmrs]$/u, "einige"],
  [/^(jemand|niemand)(?:e[nms]|s)$/u, "$1"],
];

/**
 * The base of a declined German article, pronoun or determiner (einem -> ein).
 * Dictionaries list these forms as headwords of their own. "Alles" keeps its
 * own meaning, and "meine(n)" is also a verb unless `nominal` context rules it out.
 */
export function germanDeclensionBase(form: string, nominal: boolean) {
  if (/^meinen?$/u.test(form) && !nominal) return;
  for (const [pattern, base] of germanDeclensions)
    if (pattern.test(form)) return form.replace(pattern, base);
}
