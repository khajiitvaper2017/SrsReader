import { isOnlineDictionary, mergeOnline } from "@/dictionaries/online";
import { germanCompoundLemma } from "@/dictionaries/german-compounds";
import { lookupSpanishDict } from "@/dictionaries/spanishdict";
import { lookupGermanCompounds, lookupMany } from "@/dictionaries/lookup";
import type { LookupResult, LookupWord } from "@/dictionaries/model";
import {
  lookupNechybujte,
  nechybujteCacheKey,
  normalizeCzechReflexive,
} from "@/dictionaries/nechybujte";
import {
  folded,
  germanCapitals,
  hasGermanSuspensionHyphen,
  joinedGermanCompound,
  normalize,
} from "@/languages/text";
import { db } from "@/platform/database/db";
import type { Settings } from "@/settings/model";
import { getSettings } from "@/settings/store";
import { t } from "@/shared/i18n/i18n";
import { occurrenceAnalysis } from "@/languages/udpipe";
import type { Occurrence } from "@/languages/analysis";
import { numberSpellout } from "@/languages/number-spellout";
import { listDictionaries } from "@/dictionaries/storage";
import { dictionaryDisplay, displayedWords } from "@/dictionaries/display";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import {
  preferGermanSense,
  rankGermanWords,
} from "@/dictionaries/german-ranking";
import { wordId } from "@/vocabulary/model";
import { applyDefinitionOverrides } from "@/vocabulary/definitions";

export async function lookup(
  term: string,
  settings: Settings,
  {
    refreshOnline = false,
    occurrence,
    localOnly = false,
    reading,
  }: {
    refreshOnline?: boolean;
    occurrence?: Occurrence;
    localOnly?: boolean;
    reading?: string;
  } = {},
): Promise<LookupResult> {
  const lookupTerm =
    settings.studyLanguage === "cs" ? normalizeCzechReflexive(term) : term;
  const contextual = await occurrenceAnalysis(occurrence, term);
  const local = settings.studyLanguage === "de" ? occurrence?.local : undefined;
  const localTerms = local ? [local.form] : [];
  const separable = contextual?.separableVerb;
  const [matches, dictionaries] = await Promise.all([
    lookupMany(
      [
        ...new Set([
          ...(contextual?.terms || localTerms),
          ...(separable?.terms || []),
          lookupTerm,
        ]),
      ],
      settings.studyLanguage,
    ),
    listDictionaries(settings),
  ]);
  const unattested =
    !!separable && !matches.get(normalize(separable.lemma))?.words.length;
  const terms = [
    ...new Set([
      ...((unattested ? separable.terms : contextual?.terms) || localTerms),
      lookupTerm,
    ]),
  ];
  const grammar =
    contextual && unattested
      ? { ...contextual.grammar, group: undefined }
      : contextual?.grammar;
  const baseTokens =
    grammar && !grammar.splitAbbreviation
      ? grammar.sentence.tokens.filter((token) =>
          grammar.group
            ? grammar.group.tokenIds.includes(token.id) &&
              !grammar.group.tokenIds.includes(token.head)
            : grammar.tokenIds.includes(token.id),
        )
      : [];
  const bases = [
    ...new Set([
      ...(grammar?.group ? [grammar.group.lemma] : []),
      ...baseTokens
        .map((token) => token.lemma)
        .filter((lemma) => lemma !== "_"),
    ]),
  ];
  const online = dictionaries.find(
    (dictionary) =>
      isOnlineDictionary(dictionary.id) &&
      dictionary.language === settings.studyLanguage,
  );
  const onlineMode = online ? dictionaryDisplay(online.id, settings) : "hide";
  const higher = new Set(
    dictionaries
      .filter(
        (dictionary) =>
          dictionary.enabled && dictionary.order < (online?.order ?? Infinity),
      )
      .map((dictionary) => dictionary.id),
  );
  const higherMatch = [...matches.values()].some((match) =>
    match.words.some(
      (word) =>
        (!contextual ||
          folded(word.lemma, settings.studyLanguage) ===
            folded(terms[0]!, settings.studyLanguage)) &&
        word.meanings.some((meaning) => higher.has(meaning.dictionaryId)),
    ),
  );
  const preferred = matches.get(normalize(terms[0]!)) || {
    words: [],
    unresolved: [],
  };
  let warning: string | undefined;
  const needsOnline =
    !!online &&
    (onlineMode === "show" || (onlineMode === "fallback" && !higherMatch));
  if (!localOnly && needsOnline && online) {
    try {
      const first = terms[0]!;
      // Unknown lemmas can return unrelated fuzzy matches from Nechybujte.
      const onlineTerm =
        online.id === "nechybujte" &&
        contextual &&
        !contextual.grammar.group &&
        !preferred.words.some(
          (word) => folded(word.lemma, "cs") === folded(first, "cs"),
        )
          ? lookupTerm
          : first;
      if (onlineTerm !== first)
        matches.set(normalize(first), { words: [], unresolved: [] });
      const fetched = await (
        online.id === "nechybujte" ? lookupNechybujte : lookupSpanishDict
      )(onlineTerm, refreshOnline);
      if (onlineTerm !== first)
        await db.nechybujte.put({
          term: nechybujteCacheKey(first),
          result: fetched,
        });
      matches.set(
        normalize(first),
        mergeOnline(
          onlineTerm === first ? preferred : { words: [], unresolved: [] },
          fetched,
          first,
        ),
      );
    } catch (error) {
      warning = t(`${online.id}_unavailable`, {
        message: (error as Error).message,
      });
    }
  }
  const result: LookupResult = {
    words: [],
    unresolved: [],
    warning,
    onlinePending: localOnly && needsOnline,
    grammar,
    numeral: await numberSpellout(
      term,
      settings.studyLanguage,
      contextual?.grammar,
    ),
  };
  for (const candidate of terms) {
    const match = matches.get(normalize(candidate));
    result.words.push(...(match?.words || []));
    result.unresolved.push(...(match?.unresolved || []));
  }
  if (reading !== undefined)
    result.words = result.words.filter(
      (word) => !word.reading || normalize(word.reading) === normalize(reading),
    );
  const saved = new Map(
    (await db.vocabulary.bulkGet(result.words.map((word) => word.id))).flatMap(
      (word) => (word ? [[word.id, word] as const] : []),
    ),
  );
  result.words = displayedWords(
    result.words,
    settings,
    dictionaries,
    bases.length ? bases : local ? terms : [lookupTerm],
    saved,
  );
  if (settings.studyLanguage === "de")
    result.words = rankGermanWords(
      result.words,
      lookupTerm,
      matches.get(normalize(lookupTerm))?.words ?? [],
      {
        parserLemma: contextual?.parserLemma,
        partsOfSpeech: baseTokens.map((token) => token.upos),
        local,
      },
    );
  result.words = result.words.map((word) => ({
    ...word,
    meanings: applyDefinitionOverrides(word.meanings, saved.get(word.id)),
  }));
  if (local?.senseGender) {
    for (const word of result.words)
      if (word.lemma === local.lemma)
        word.meanings = preferGermanSense(word.meanings, local.senseGender);
  }
  let germanNoun =
    settings.studyLanguage === "de" &&
    baseTokens.some((token) => token.upos === "NOUN" || token.upos === "PROPN");
  const capitals = germanNoun && germanCapitals.test(lookupTerm);
  const hasNoun = result.words.some(
    (word) =>
      // A plural-only headword such as "Perseiden" is the noun itself.
      ((normalize(word.lemma) === normalize(lookupTerm) ||
        (capitals &&
          matches
            .get(normalize(lookupTerm))
            ?.words.some((entry) => entry.id === word.id)) ||
        // The dictionary's spelling of a hyphenated compound (K.-o.-Tropfen).
        folded(word.lemma, word.language) ===
          folded(joinedGermanCompound(lookupTerm) ?? "", word.language)) &&
        dictionaryTagValues(word.meanings, "UPOS").includes("NOUN")) ||
      bases.some(
        (base) =>
          normalize(word.lemma) === normalize(base) ||
          // A nominalized infinitive such as "das Einsteigen" is the verb's entry.
          (folded(word.lemma, word.language) === folded(base, word.language) &&
            dictionaryTagValues(word.meanings, "UPOS").includes("VERB")),
      ),
  );
  let nounLemma = normalize(lookupTerm).replace(/^\p{Ll}/u, (letter) =>
    letter.toLocaleUpperCase("de"),
  );
  // With automatic splitting off, keep the compound as one lookup.
  // Require a supported decomposition before inferring an offline lemma.
  const unknownNoun =
    settings.studyLanguage === "de" &&
    !contextual &&
    !result.words.length &&
    /^\p{Lu}\p{Ll}{8,}$/u.test(lookupTerm);
  if (
    (unknownNoun ||
      (germanNoun &&
        !capitals &&
        !hasNoun &&
        !baseTokens.some((token) => token.upos === "PROPN"))) &&
    !hasGermanSuspensionHyphen(nounLemma)
  ) {
    const parts = (
      await lookupGermanCompounds([nounLemma], undefined, unknownNoun)
    ).get(nounLemma);
    if (parts?.length) {
      nounLemma = germanCompoundLemma(nounLemma, parts);
      result.compound = {
        lemma: nounLemma,
        parts: parts.map((part) => part.term),
      };
      if (unknownNoun) {
        bases.push(nounLemma);
        germanNoun = true;
      }
    }
  }
  for (const lemma of result.numeral ? [] : bases) {
    if (germanNoun && hasNoun) continue;
    const headword = germanNoun ? nounLemma : lemma;
    if (
      result.words.some((word) =>
        germanNoun
          ? normalize(word.lemma) === normalize(headword)
          : folded(word.lemma, word.language) ===
            folded(headword, word.language),
      )
    )
      continue;
    const fallback = {
      id: wordId(settings.studyLanguage, headword, ""),
      lemma: headword,
      language: settings.studyLanguage,
      reading: "",
      forms: [],
      meanings: [],
    };
    if (germanNoun) result.words.unshift(fallback);
    else result.words.push(fallback);
  }
  // A scanned word keeps the reader's ranking, so its color and its popup
  // name the same word. Words the reader did not have (online) follow.
  const ranked = occurrence?.ranked;
  if (ranked?.length) {
    const order = new Map(ranked.map((id, index) => [id, index]));
    result.words.sort(
      (a, b) =>
        (order.get(a.id) ?? ranked.length) - (order.get(b.id) ?? ranked.length),
    );
  }
  if (result.words.length) result.unresolved = [];
  return result;
}

export async function resolved(
  term: string,
  id: string,
  occurrence?: Occurrence,
): Promise<LookupWord> {
  const settings = await getSettings();
  const saved = await db.vocabulary.get(id);
  const match = (
    await lookup(
      term,
      {
        ...settings,
        studyLanguage: saved?.language || JSON.parse(id)[0],
      },
      { occurrence },
    )
  ).words.find((w) => w.id === id);
  if (match) return match;
  if (saved)
    return {
      id: saved.id,
      lemma: saved.lemma,
      reading: saved.reading,
      language: saved.language,
      meanings: saved.meanings,
      forms: [],
    };
  throw new Error(t("this_word_has_no_dictionary_definition"));
}
