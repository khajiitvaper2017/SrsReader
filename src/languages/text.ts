export const normalize = (text: string) =>
  text.replaceAll("\u00ad", "").normalize("NFC");

export const folded = (text: string, language: string) =>
  normalize(text).toLocaleLowerCase(language);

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

export const germanInitialAbbreviations = (text: string) =>
  text.matchAll(
    /(?<![\p{L}\p{M}\p{N}.])(?:\p{L}\.[^\S\r\n\u2029]*)+\p{L}\.(?![\p{L}\p{M}\p{N}.])/gu,
  );

export const spacedGermanAbbreviation = (term: string) =>
  [...term.matchAll(/\p{L}\./gu)].map(([initial]) => initial).join(" ");

// Leave dotted initials, decimals and address prefixes intact.
const germanGluedPeriod =
  /(?<![\p{L}\p{M}\p{N}_.@/-])(?![Ww]{3}\.)([\p{L}\p{M}]{2,})\.(?=\p{Lu}\p{M}*\p{Ll})/gu;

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
