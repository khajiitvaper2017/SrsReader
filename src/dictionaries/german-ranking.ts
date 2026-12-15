import {
  isProperNameMeaning,
  meaningTags,
  type Meaning,
  type LookupWord,
} from "@/dictionaries/model";
import { dictionaryTagValues, obsoleteOnly } from "@/dictionaries/grammar-tags";
import type { Occurrence } from "@/languages/analysis";
import {
  folded,
  germanCapitals,
  germanDeclensionBase,
  normalize,
} from "@/languages/text";

// A plural-only headword such as "Leute" ranks above its parsed singular.
function preferPluralHeadword(words: LookupWord[], surface: string) {
  const index = words.findIndex(
    (word) =>
      word.language === "de" &&
      normalize(word.lemma) === normalize(surface) &&
      dictionaryTagValues(word.meanings, "Number").includes("Plur") &&
      dictionaryTagValues(word.meanings, "UPOS").includes("NOUN"),
  );
  if (index > 0) words.unshift(...words.splice(index, 1));
  return words;
}

/**
 * Ranks the dictionary's own lemmas for a surface form first when the
 * parser's lemma is not among them: UDPipe guesses lemmas for forms it does
 * not know ("reingekommen" -> "reinnehmen"), while a dictionary that lists
 * the form names its real lemma ("reinkommen").
 */
function preferAttestedLemmas(
  words: LookupWord[],
  parserLemma: string | undefined,
  surfaceWords: LookupWord[],
) {
  if (!parserLemma || !surfaceWords.length || !words.length) return words;
  const language = words[0]!.language;
  const lemma = folded(parserLemma, language);
  if (surfaceWords.some((word) => folded(word.lemma, language) === lemma))
    return words;
  const attested = new Set(surfaceWords.map((word) => word.id));
  return [
    ...words.filter((word) => attested.has(word.id)),
    ...words.filter((word) => !attested.has(word.id)),
  ];
}

// Rare words and bare entries spelled like the past tense of a common verb
// ("suchten" is slang for gaming). Everyday verbs such as "gelangen" and
// "führen" share a spelling with gelingen and fahren, so they are not listed.
const pastLookalike =
  /^(?:suchten|riefen|(?:ver|durch)?schliefen|(?:be)?schienen|staken|begaben|brach|kniffen|gebaren|schoren|loschen|(?:be|ver)maßen|ent(?:flohen|wichen|zogen)|vergossen)$/u;
const irregularPast = new Map([
  ["war", "sein"],
  ["waren", "sein"],
  ["gewesen", "sein"],
  ["ward", "werden"],
  ["möchten", "mögen"],
]);

/**
 * Finds the base word when a dictionary also lists its inflected form as a
 * headword, so that every form of a word shares one card.
 */
function baseHeadword(
  words: LookupWord[],
  { parserLemma, partsOfSpeech }: RankingContext,
) {
  const first = words[0]!;
  if (!partsOfSpeech?.includes("VERB")) {
    const form = /^\p{Ll}/u.test(parserLemma ?? "")
      ? folded(first.lemma, "de")
      : first.lemma;
    const base = germanDeclensionBase(
      form,
      !!partsOfSpeech?.some((pos) => pos === "DET" || pos === "PRON"),
    );
    const word = base && words.find((word) => word.lemma === base);
    if (word) return word;
  }
  if (
    !partsOfSpeech?.length ||
    partsOfSpeech.some((pos) => pos === "VERB" || pos === "AUX")
  ) {
    const irregular = irregularPast.get(first.lemma);
    const word = irregular
      ? words.find((word) => word.lemma === irregular)
      : (pastLookalike.test(first.lemma) || obsoleteOnly(first)) &&
        words.find(
          (word) =>
            word !== first &&
            word.forms.some((form) =>
              /^past$|\b(?:past active|preterite)\b|Präteritum/iu.test(form),
            ) &&
            dictionaryTagValues(word.meanings, "UPOS").includes("VERB"),
        );
    if (word) return word;
  }
  const senses = first.meanings
    .filter((meaning) => meaning.tags !== "ipa")
    .map(meaningTags);
  if (!senses.length) return;
  // Old spellings only refer to the current one ("mußte" -> "müssen").
  if (senses.every((tags) => tags.includes("non-lemma")))
    return words.find((word) => word.forms.includes("alt-of"));
  // A bare plural entry ("Hüte") or an informal plural-only sense ("Tage"
  // for a period) ranks below the noun. "Leute" and "Eltern" stay.
  if (
    senses.every(
      (tags) =>
        tags.includes("n") &&
        (tags.every((tag) => tag === "n" || tag === "pl") ||
          (tags.includes("pl-only") &&
            tags.some((tag) => /^(?:inf|col|sl)$/u.test(tag)))),
    )
  )
    return words.find(
      (word) =>
        word !== first &&
        word.forms.some((form) => /\bplural\b/iu.test(form)) &&
        !word.meanings.every(isProperNameMeaning) &&
        dictionaryTagValues(word.meanings, "Gender").length > 0 &&
        dictionaryTagValues(word.meanings, "UPOS").includes("NOUN"),
    );
}

type RankingContext = {
  parserLemma?: string;
  partsOfSpeech?: string[];
  local?: Occurrence["local"];
};

// Keep the scanner and the popup in agreement.
export function rankGermanWords(
  words: LookupWord[],
  surface: string,
  surfaceWords: LookupWord[],
  context: RankingContext,
) {
  if (words.length < 2) return words;
  const ranked = rankByContext(words, surface, surfaceWords, context);
  const base = baseHeadword(ranked, context);
  return base ? [base, ...ranked.filter((word) => word !== base)] : ranked;
}

// German dictionaries can index "Spiele" only as a noun even in
// "Spiele ich morgen gegen dich?".
function rankByContext(
  words: LookupWord[],
  surface: string,
  surfaceWords: LookupWord[],
  { parserLemma, partsOfSpeech, local }: RankingContext,
) {
  const localLemma = local?.senseGender ? undefined : local?.lemma;
  // Exact-case dictionary hits can be unrelated nouns or abbreviations
  // ("Die", "In"). Keep a verified parser lemma when only it fits the POS.
  let preferred = localLemma;
  if (!preferred && germanCapitals.test(surface) && partsOfSpeech?.length) {
    const noun = partsOfSpeech.some((pos) => pos === "NOUN" || pos === "PROPN");
    const fits = words.filter((word) =>
      dictionaryTagValues(word.meanings, "UPOS").some(
        (pos) => partsOfSpeech.includes(pos) || (noun && pos === "NOUN"),
      ),
    );
    const direct = fits.find(
      (word) => folded(word.lemma, "de") === folded(surface, "de"),
    );
    const singular =
      noun &&
      direct?.meanings.some(
        (m) =>
          meaningTags(m).includes("pl") && !meaningTags(m).includes("pl-only"),
      ) &&
      fits.find((word) => word.forms.some((form) => /\bplural\b/iu.test(form)));
    preferred = (singular || direct || fits[0])?.lemma;
  }
  if (!preferred && parserLemma && partsOfSpeech && /^\p{Lu}/u.test(surface)) {
    const pos = partsOfSpeech.find((tag) =>
      ["VERB", "ADP", "DET", "PRON", "CCONJ", "SCONJ"].includes(tag),
    );
    if (pos) {
      const fits = (word: LookupWord) =>
        dictionaryTagValues(word.meanings, "UPOS").includes(pos);
      if (
        !surfaceWords.some(
          (word) => word.lemma !== parserLemma && fits(word),
        ) &&
        words.some(
          (word) =>
            word.lemma === parserLemma && fits(word) && !obsoleteOnly(word),
        )
      )
        preferred = parserLemma;
    }
    // "Jahre" links to Jahr as a plural, but "Leute" is plural-only.
    if (
      partsOfSpeech.includes("NOUN") &&
      parserLemma !== surface &&
      surfaceWords.some(
        (word) =>
          word.lemma === parserLemma &&
          word.forms.some((form) => /\bplural\b/iu.test(form)) &&
          dictionaryTagValues(word.meanings, "UPOS").includes("NOUN"),
      ) &&
      !surfaceWords.some(
        (word) =>
          word.lemma === surface &&
          word.meanings.some((meaning) =>
            meaningTags(meaning).includes("pl-only"),
          ),
      )
    )
      preferred = parserLemma;
  }
  // Parsers keep a present participle as its own lemma ("reichend"); when
  // no dictionary lists it, it is a form of its verb (reichen).
  if (
    !preferred &&
    parserLemma?.endsWith("end") &&
    !words.some((word) => word.lemma === parserLemma) &&
    words.some(
      (word) =>
        word.lemma === parserLemma.slice(0, -1) &&
        dictionaryTagValues(word.meanings, "UPOS").includes("VERB"),
    )
  )
    preferred = parserLemma.slice(0, -1);
  if (preferred) {
    const index = words.findIndex((word) => word.lemma === preferred);
    if (index > 0) words.unshift(...words.splice(index, 1));
    if (index >= 0) return words;
  }
  return preferPluralHeadword(
    preferAttestedLemmas(words, parserLemma, surfaceWords),
    surface,
  );
}

export function nounSenseGenders(meaning: Meaning) {
  if (
    isProperNameMeaning(meaning) ||
    !dictionaryTagValues([meaning], "UPOS").includes("NOUN")
  )
    return [];
  return dictionaryTagValues([meaning], "Gender");
}

// Reorder only noun senses within each source. Dictionary priorities,
// custom definitions, pronunciation entries and all alternatives survive.
export function preferGermanSense(meanings: Meaning[], gender: string) {
  const result = [...meanings];
  const groups = new Map<string, number[]>();
  const preferred = new Set<number>();
  for (const [i, meaning] of meanings.entries()) {
    if (
      meaning.dictionaryId === "personal" ||
      meaning.customDefinitions !== undefined
    )
      continue;
    const genders = nounSenseGenders(meaning);
    if (!genders.length) continue;
    const indices = groups.get(meaning.dictionaryId) ?? [];
    indices.push(i);
    groups.set(meaning.dictionaryId, indices);
    if (genders.includes(gender)) preferred.add(i);
  }
  for (const indices of groups.values()) {
    const ordered = [...indices].sort(
      (a, b) => Number(preferred.has(b)) - Number(preferred.has(a)),
    );
    indices.forEach((index, i) => {
      result[index] = meanings[ordered[i]!]!;
    });
  }
  return result;
}
