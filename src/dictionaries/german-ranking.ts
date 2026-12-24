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
  // Cards are the plural of Karte, though one dictionary also lists them alone.
  if (first.lemma === "Karten") {
    const word = words.find((word) => word.lemma === "Karte");
    if (word) return word;
  }
  // "rausgeben" is listed under both.
  if (first.lemma === "hinausgeben") {
    const word = words.find((word) => word.lemma === "herausgeben");
    if (word) return word;
  }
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
  // Some dictionaries give a finite verb or participle its own headword
  // (bleibt, festgestellt). Only follow a direct verb form or a single
  // spelling variant, and leave declined modifiers and adverbs alone.
  if (
    !first.forms.length &&
    first.lemma.endsWith("t") &&
    (!partsOfSpeech?.length ||
      partsOfSpeech.includes("VERB") ||
      partsOfSpeech.includes("AUX")) &&
    senses.some(
      (tags) =>
        tags.includes("ptcpl") ||
        tags.includes("sg") ||
        (tags.length === 1 && tags[0] === "V"),
    ) &&
    senses.every((tags) =>
      tags.every((tag) => /^(?:v|sg|ptcpl|adj)$/iu.test(tag)),
    )
  ) {
    const infinitive = words.find(
      (word) =>
        word !== first &&
        word.lemma.endsWith("n") &&
        word.forms.length <= 2 &&
        word.forms.filter((form) => form !== "variant").length === 1 &&
        word.forms.some((form) =>
          /(?:present active|Präsens|active infinitive .*extended|past participle|Partizip Perfekt)/iu.test(
            form,
          ),
        ) &&
        dictionaryTagValues(word.meanings, "UPOS").includes("VERB") &&
        !obsoleteOnly(word),
    );
    if (infinitive) return infinitive;
  }
  // "besten" can be indexed separately despite the direct superlative
  // link to "gut". Keep an explicitly tagged noun such as "die Besten".
  if (!first.forms.length && senses.every((tags) => tags.includes("adj")))
    return words.find(
      (word) =>
        word.forms.length === 1 &&
        /superlativ/iu.test(word.forms[0]!) &&
        dictionaryTagValues(word.meanings, "UPOS")[0] === "ADJ",
    );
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

export function onlyProperNames(words: LookupWord[]) {
  return (
    words.length > 0 &&
    words.every((word) =>
      word.meanings.every((m) => m.tags === "ipa" || isProperNameMeaning(m)),
    )
  );
}

// Both parsers need a lowercase dictionary reading and a matching context.
export function germanOpeningClass(tags: string[], next: string[]) {
  const interjection = tags.includes("INTJ");
  if (interjection && next.includes("PUNCT")) return "INTJ";
  if (
    next.includes("Part") ||
    (interjection && next.some((pos) => /^(?:Inf|VERB|ADV|ADP)$/u.test(pos)))
  )
    return tags.includes("ADJ") ? "ADJ" : tags.find((pos) => pos === "ADV");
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
    const guess =
      !noun && words.find((word) => word.lemma === parserLemma)?.lemma;
    preferred = guess || (singular || direct || fits[0])?.lemma;
  }
  if (!preferred && partsOfSpeech?.length && /^\p{Lu}/u.test(surface)) {
    const lower = folded(surface, "de");
    if (!partsOfSpeech.some((tag) => /^(?:NOUN|PROPN|X|PUNCT)$/u.test(tag))) {
      const tags = (word: LookupWord) =>
        dictionaryTagValues(word.meanings, "UPOS");
      const fits = (word: LookupWord) =>
        tags(word).some(
          (tag) =>
            partsOfSpeech.includes(tag) ||
            (tag === "VERB" && partsOfSpeech.includes("AUX")),
        );
      const tagged = words.filter((word) => fits(word) && !obsoleteOnly(word));
      const parsed = tagged.find((word) => word.lemma === parserLemma);
      const direct = tagged.find((word) => word.lemma === lower);
      // A standalone pronoun can also be indexed as a declined determiner.
      if (
        direct &&
        tags(direct).includes("PRON") &&
        onlyProperNames(surfaceWords) &&
        partsOfSpeech.some((pos) => pos === "PRON" || pos === "DET")
      )
        preferred = lower;
      else if (
        !surfaceWords.some((word) => word.lemma !== parserLemma && fits(word))
      )
        preferred = (parserLemma ? parsed : tagged[0])?.lemma;
      // Adjectives can be used as nouns ("der Erste").
      if (!preferred && parserLemma && !partsOfSpeech.includes("ADJ")) {
        const verb = partsOfSpeech.some(
          (pos) => pos === "VERB" || pos === "AUX",
        );
        preferred = (
          parsed ??
          direct ??
          (verb ? tagged[0] : undefined) ??
          words.find((word) => word.lemma === lower && !obsoleteOnly(word)) ??
          words.find(
            (word) => word.lemma === parserLemma && !obsoleteOnly(word),
          ) ??
          words.find((word) =>
            tags(word).some((tag) => !/^(?:NOUN|PROPN)$/u.test(tag)),
          )
        )?.lemma;
      }
    }
    if (parserLemma && partsOfSpeech.includes("NOUN")) {
      const guess = words.find((word) => word.lemma === parserLemma);
      const exact = words.find(
        (word) =>
          word.lemma === surface &&
          dictionaryTagValues(word.meanings, "UPOS").includes("NOUN"),
      );
      // "die Reifen" is not Reife, which has no plural, and "Marke" is Mark
      // only as a variant spelling. "Namen" and "Deutsche" are forms.
      if (
        exact &&
        guess &&
        guess !== exact &&
        (surface.endsWith("n")
          ? guess.meanings.some((m) => meaningTags(m).includes("no-pl")) &&
            !exact.meanings.every((m) => meaningTags(m).includes("no-pl"))
          : guess.forms.length > 0 &&
            guess.forms.every((form) =>
              /^(?:variant|alternative)$/u.test(form),
            ))
      )
        preferred = surface;
      // "Täuschen." is the verb, unless a dictionary has it as a noun.
      const infinitive = folded(surface, "de");
      if (
        !exact &&
        parserLemma === surface &&
        surface.endsWith("n") &&
        !words.some((word) => word.lemma === surface) &&
        !words.some((word) =>
          word.forms.some((form) => /nominative.*plural/u.test(form)),
        ) &&
        words.some(
          (word) =>
            word.lemma === infinitive &&
            dictionaryTagValues(word.meanings, "UPOS").includes("VERB"),
        )
      )
        preferred = infinitive;
    }
    // "Jahre" links to Jahr as a plural, but "Leute" is plural-only.
    if (
      !preferred &&
      parserLemma &&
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
  // "der 25-jährige Mörder" is the adjective, not the noun 25-Jähriger.
  if (!preferred && /^\d+-jährig/u.test(surface))
    preferred = words.find((word) => /.jährig$/u.test(word.lemma))?.lemma;
  // "sein Leben lang" is lang, not short for entlang, and "seine geliebte
  // Tochter" is geliebt, not lieb.
  if (!preferred && /^\p{Ll}/u.test(surface)) {
    const first = words[0]!;
    const base =
      parserLemma === surface &&
      first.forms.length > 0 &&
      first.forms.every((form) => form.startsWith("alternative"))
        ? surface
        : partsOfSpeech?.includes("ADJ") &&
            first.lemma !== parserLemma &&
            !surface.startsWith(first.lemma)
          ? surface.replace(/e[nmrs]?$/u, "")
          : undefined;
    preferred = words.find(
      (word) => word.lemma === base && !obsoleteOnly(word),
    )?.lemma;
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

/** A mined word has one label even when its dictionary senses share a spelling. */
export function germanMiningPart(word: LookupWord, parts: string[]) {
  // The adjective meaning "woollen" can precede the verb in wollen.
  if (
    parts[0] === "ADJ" &&
    parts.includes("VERB") &&
    word.lemma.endsWith("en") &&
    (!word.forms.length ||
      word.forms.some((form) => /person|infinitive|imperativ/iu.test(form)))
  )
    return "VERB";
  return parts[0];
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
