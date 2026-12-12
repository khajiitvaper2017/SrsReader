import type { Entry, LookupResult, LookupWord } from "@/dictionaries/model";
import { matchGermanCompounds } from "@/dictionaries/german-compounds";
import {
  clearPhraseCache,
  fetchTerms,
  type LookupEntry,
  type MiningLookupCache,
} from "@/dictionaries/lookup-rows";
import { lookupIpa } from "@/dictionaries/ipa";
import { nechybujteCacheKey } from "@/dictionaries/nechybujte";
import { isOnlineDictionary, mergeOnline } from "@/dictionaries/online";
import { spanishDictCacheKey } from "@/dictionaries/spanishdict";
import { analyzeWords } from "@/languages/morphology";
import {
  parsingCandidates,
  type ParsingCandidate,
} from "@/languages/parsing-rules";
import { folded, joinedGermanCompound, normalize } from "@/languages/text";
import { db } from "@/platform/database/db";
import { wordId, type Vocabulary } from "@/vocabulary/model";
import { germanArticleSpellings, germanNounField } from "@/cards/noun-article";
import { getSettings } from "@/settings/store";
import { listDictionaries } from "@/dictionaries/storage";
import { displayedMeanings } from "@/dictionaries/display";
import { applyDefinitionOverrides, meaningKey } from "@/vocabulary/definitions";

function hasDefinition(entry: LookupEntry, rows: LookupEntry[]) {
  return rows.some(
    (candidate) =>
      candidate.defined &&
      candidate.key === entry.key &&
      candidate.reading === entry.reading,
  );
}

function isLookupReference(
  entry: LookupEntry,
  definition: Entry["definitions"][number],
  rows: LookupEntry[],
): definition is [string, string[]] {
  if (!Array.isArray(definition) || !definition[0]) return false;
  // A defined single-word headword must not expand into unrelated phrase variants.
  return !(
    /\s/u.test(definition[0]) &&
    definition[1].includes("variant") &&
    !/\s/u.test(entry.key) &&
    rows.some(
      (candidate) =>
        candidate.defined &&
        candidate.revisionId === entry.revisionId &&
        candidate.key === entry.key &&
        candidate.reading === entry.reading,
    )
  );
}

let lookupCache = new Map<string, LookupResult>();
// Prefix probes should not evict ordinary word lookups.
let compoundCache = new Map<string, LookupResult>();

export function clearLookupCache() {
  lookupCache = new Map();
  compoundCache = new Map();
  clearPhraseCache();
}
export async function activeDictionaries(language: string) {
  return (await db.dictionaries.orderBy("order").toArray()).filter(
    (d) => d.enabled && d.language === language && d.count > 0,
  );
}

export type DictionaryLookupTiming = {
  entryQueryMs: number;
  entryQueries: number;
  savedWordQueryMs: number;
};

async function dictionaryLookup(
  terms: string[],
  language: string,
  localAnalysis: boolean,
  withDefinitions: boolean,
  timing: DictionaryLookupTiming | undefined,
  cache: Map<string, LookupResult>,
  headwordsOnly: boolean,
  miningCache?: MiningLookupCache,
): Promise<Map<string, LookupResult>> {
  const results = new Map<string, LookupResult>();
  const missing = headwordsOnly
    ? terms
    : terms.filter((term) => {
        const key = JSON.stringify([
          language,
          term,
          localAnalysis,
          withDefinitions,
        ]);
        const hit = cache.get(key);
        if (hit) {
          // Keep frequently repeated words resident across book batches.
          cache.delete(key);
          cache.set(key, hit);
          results.set(term, hit);
          return false;
        }
        return true;
      });
  if (!missing.length) return results;
  const dictionaries = await activeDictionaries(language);
  if (!dictionaries.length) return results;
  async function readEntries(terms: string[]) {
    const started = performance.now();
    const entries = await fetchTerms(
      terms,
      dictionaries,
      language,
      withDefinitions,
      miningCache,
    );
    if (timing) {
      timing.entryQueryMs += performance.now() - started;
      timing.entryQueries++;
    }
    return entries;
  }
  const graph = await readEntries(missing);
  const fallbacks = new Map<string, ParsingCandidate[]>();
  let frontier = missing;
  while (frontier.length) {
    const refs = new Set<string>();
    const analyses = localAnalysis
      ? await analyzeWords(
          frontier.filter((term) => !graph.get(term)?.length),
          language,
        )
      : new Map<string, string>();
    for (const term of frontier) {
      const rows = graph.get(term) || [];
      if (!rows.length) {
        const lemma = analyses.get(term);
        const candidates: ParsingCandidate[] = [
          ...(lemma ? [{ term: lemma, forms: [] }] : []),
          ...(localAnalysis ? parsingCandidates(term, language) : []),
        ];
        fallbacks.set(term, candidates);
        for (const candidate of candidates)
          if (!graph.has(candidate.term)) refs.add(candidate.term);
      }
      for (const entry of rows) {
        // Mining has already selected a headword. Only unresolved references
        // can contribute definitions to that same spelling and reading.
        if (headwordsOnly && hasDefinition(entry, rows)) continue;
        for (const definition of entry.definitions)
          if (isLookupReference(entry, definition, rows)) {
            const target = normalize(definition[0]);
            if (!graph.has(target)) refs.add(target);
          }
      }
    }
    frontier = [...refs];
    if (frontier.length)
      for (const [key, value] of await readEntries(frontier))
        graph.set(key, value);
    if (headwordsOnly) break;
  }
  const dictionaryByRevision = new Map(
    dictionaries.map((d) => [d.revisionId, d]),
  );
  const dictionaryPriority = new Map(dictionaries.map((d, i) => [d.id, i]));
  for (const term of missing) {
    const words = new Map<string, LookupWord>();
    const prefixWords = new Map<string, LookupWord>();
    const unresolved = new Set<string>();
    const visited = new Set<string>();
    const visitedEntries = new Set<string>();
    const todo = [
      { term, forms: [] as string[], verbOnly: false, perfectiveOnly: false },
    ];
    while (todo.length) {
      const current = todo.pop()!;
      const visitKey = JSON.stringify([
        current.term,
        current.verbOnly,
        current.perfectiveOnly,
      ]);
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      const rows = graph.get(current.term) || [];
      if (!rows.length) {
        const candidates = fallbacks.get(current.term) || [];
        if (!candidates.length) unresolved.add(current.term);
        for (const candidate of candidates)
          todo.push({
            term: candidate.term,
            forms: [...current.forms, ...candidate.forms],
            verbOnly: current.verbOnly || !!candidate.verbOnly,
            perfectiveOnly:
              current.perfectiveOnly || !!candidate.perfectiveOnly,
          });
        continue;
      }
      for (const entry of rows) {
        const entryKey = JSON.stringify([
          entry.id,
          current.verbOnly,
          current.perfectiveOnly,
        ]);
        if (visitedEntries.has(entryKey)) continue;
        visitedEntries.add(entryKey);
        const dictionary = dictionaryByRevision.get(entry.revisionId)!;
        const definitions = entry.definitions.flatMap((definition) =>
          !Array.isArray(definition)
            ? [definition]
            : isLookupReference(entry, definition, rows) &&
                !hasDefinition(entry, rows) &&
                !graph.get(normalize(definition[0]))?.length
              ? [
                  [definition[1].join(", "), definition[0]]
                    .filter(Boolean)
                    .join(": "),
                ]
              : [],
        );
        if (
          (entry.defined || definitions.length) &&
          (!current.verbOnly ||
            /(?:^|\s)(?:v|verb)(?:\s|$)/i.test(entry.tags)) &&
          (!current.perfectiveOnly || /(?:^|\s)pf(?:\s|$)/i.test(entry.tags))
        ) {
          const resolved = current.verbOnly ? prefixWords : words;
          const id = wordId(language, entry.key, entry.reading);
          const word = resolved.get(id) || {
            id,
            lemma: entry.key,
            reading: entry.reading,
            language,
            meanings: [],
            forms: current.forms,
          };
          word.meanings.push({
            dictionaryId: dictionary.id,
            title: dictionary.index.title,
            revision: dictionary.index.revision,
            attribution:
              dictionary.index.attribution || dictionary.index.author || "",
            sourceUrl: dictionary.index.url || "",
            tags: entry.tags,
            definitions,
          });
          resolved.set(id, word);
        }
        if (headwordsOnly) continue;
        for (const definition of entry.definitions)
          if (isLookupReference(entry, definition, rows)) {
            const target = normalize(definition[0]);
            todo.push({
              term: target,
              forms: [...current.forms, ...definition[1]],
              verbOnly: current.verbOnly,
              perfectiveOnly: current.perfectiveOnly,
            });
          }
      }
    }
    const resolved = words.size ? words : prefixWords;
    for (const word of resolved.values())
      word.meanings.sort(
        (a, b) =>
          dictionaryPriority.get(a.dictionaryId)! -
          dictionaryPriority.get(b.dictionaryId)!,
      );
    const value = {
      words: [...resolved.values()].sort((a, b) => {
        const exact = Number(b.lemma === term) - Number(a.lemma === term);
        if (language === "de") return exact;
        return (
          Number(a.lemma !== folded(a.lemma, language)) -
            Number(b.lemma !== folded(b.lemma, language)) ||
          Number(b.lemma === folded(term, language)) -
            Number(a.lemma === folded(term, language)) ||
          exact
        );
      }),
      unresolved: [...unresolved],
    };
    results.set(term, value);
    if (headwordsOnly) continue;
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
    cache.set(
      JSON.stringify([language, term, localAnalysis, withDefinitions]),
      value,
    );
  }
  return results;
}

export async function lookupMany(
  terms: string[],
  language: string,
  localAnalysis = true,
  withDefinitions = true,
  timing?: DictionaryLookupTiming,
  {
    cache = lookupCache,
    headwordsOnly = false,
    miningCache,
    vocabulary,
  }: {
    cache?: Map<string, LookupResult>;
    headwordsOnly?: boolean;
    miningCache?: MiningLookupCache;
    vocabulary?: Map<string, Vocabulary>;
  } = {},
): Promise<Map<string, LookupResult>> {
  // Different readings can share a spelling. Merge saved definitions once per key.
  terms = [...new Set(terms.map(normalize))];
  const joined = new Map<string, string>();
  if (language === "de")
    for (const term of terms) {
      const alternative = joinedGermanCompound(term);
      if (alternative) joined.set(term, alternative);
    }
  const requested = terms;
  if (joined.size) terms = [...new Set([...terms, ...joined.values()])];
  const settings = await getSettings();
  const [ordered, results] = await Promise.all([
    listDictionaries(settings),
    dictionaryLookup(
      terms,
      language,
      localAnalysis,
      withDefinitions,
      timing,
      cache,
      headwordsOnly,
      miningCache,
    ),
  ]);
  const lemmas = [
    ...new Set([
      ...terms.flatMap((term) => [term, folded(term, language)]),
      ...[...results.values()].flatMap((result) =>
        result.words.map((word) => word.lemma),
      ),
    ]),
  ];
  const savedQueryStarted = performance.now();
  const savedEntries = await db.vocabulary
    .where("lemma")
    .anyOf(
      language === "de"
        ? [...lemmas, ...lemmas.flatMap(germanArticleSpellings)]
        : lemmas,
    )
    .filter((word) => word.language === language)
    .toArray();
  const linkedWords = new Set(
    savedEntries.length
      ? await db.notes
          .where("wordId")
          .anyOf(savedEntries.map((word) => word.id))
          .uniqueKeys()
      : [],
  );
  if (timing) timing.savedWordQueryMs += performance.now() - savedQueryStarted;
  // The reader already needs all saved readings for these lemmas.
  // Reuse that result instead of fetching every candidate ID again.
  if (vocabulary)
    for (const word of savedEntries) vocabulary.set(word.id, word);
  const byId = new Map(savedEntries.map((word) => [word.id, word]));
  const byLemma = new Map<string, typeof savedEntries>();
  for (const word of savedEntries) {
    const remember = (lemma: string) => {
      const key = folded(lemma, language);
      const group = byLemma.get(key) || [];
      group.push(word);
      byLemma.set(key, group);
    };
    remember(word.lemma);
    if (language === "de" && linkedWords.has(word.id)) {
      const { lemma, gender } = germanNounField(word.lemma);
      if (gender) remember(lemma);
    }
  }
  for (const term of terms) {
    const result = results.get(term) || { words: [], unresolved: [] };
    if (!savedEntries.length) {
      results.set(term, { ...result });
      continue;
    }
    const words = result.words.map((word) => {
      const saved = byId.get(word.id);
      return saved
        ? {
            ...word,
            meanings: [
              ...saved.meanings.filter(
                (meaning) =>
                  meaning.dictionaryId === "personal" ||
                  isOnlineDictionary(meaning.dictionaryId),
              ),
              ...word.meanings,
            ],
          }
        : word;
    });
    const headwords = new Set(result.words.map((word) => word.lemma));
    const savedMatches = new Set(
      [term, ...headwords].flatMap(
        (lemma) => byLemma.get(folded(lemma, language)) ?? [],
      ),
    );
    for (const word of savedMatches) {
      if (words.some((candidate) => candidate.id === word.id)) continue;
      const imported =
        language === "de" ? germanNounField(word.lemma) : undefined;
      const alias =
        imported?.gender &&
        (folded(imported.lemma, language) === folded(term, language) ||
          headwords.has(imported.lemma));
      if (
        !alias &&
        folded(word.lemma, language) !== folded(term, language) &&
        !headwords.has(word.lemma)
      )
        continue;
      const meanings = word.meanings.filter(
        (meaning) =>
          meaning.dictionaryId === "personal" ||
          isOnlineDictionary(meaning.dictionaryId) ||
          !!word.definitionOverrides?.[meaningKey(meaning)],
      );
      if (alias && imported?.gender && linkedWords.has(word.id)) {
        const dictionary = words.find(
          (candidate) =>
            candidate.lemma === imported.lemma &&
            candidate.reading === word.reading,
        );
        words.unshift({
          ...word,
          lemma: imported.lemma,
          importedGenders: [imported.gender],
          meanings: [...meanings, ...(dictionary?.meanings ?? [])],
          forms: dictionary?.forms ?? [],
        });
      } else if (meanings.length || linkedWords.has(word.id))
        words.unshift({ ...word, meanings, forms: [] });
    }
    results.set(term, {
      words,
      unresolved: words.length ? [] : result.unresolved,
    });
  }
  if (language === "cs" || language === "es") {
    const keys = terms.map(
      language === "cs" ? nechybujteCacheKey : spanishDictCacheKey,
    );
    const stored = await (
      language === "cs" ? db.nechybujte : db.spanishdict
    ).bulkGet(keys);
    for (const [index, record] of stored.entries())
      if (record) {
        const term = terms[index]!;
        results.set(term, mergeOnline(results.get(term)!, record.result, term));
      }
  }
  const pronunciations = withDefinitions
    ? await lookupIpa(
        [...results.values()].flatMap((result) => result.words),
        ordered,
      )
    : undefined;
  for (const result of results.values())
    result.words = result.words.flatMap((word) => {
      const ipa = pronunciations?.get(word);
      const meanings = displayedMeanings(
        applyDefinitionOverrides(
          ipa ? [...word.meanings, ...ipa] : word.meanings,
          byId.get(word.id),
        ),
        settings,
        ordered,
      );
      return meanings.length || linkedWords.has(word.id)
        ? [{ ...word, meanings }]
        : [];
    });
  for (const [term, alternative] of joined) {
    if (results.get(term)!.words.length) continue;
    const words = results
      .get(alternative)!
      .words.filter(
        (word) =>
          word.meanings.length &&
          folded(word.lemma, language) === folded(alternative, language),
      );
    if (words.length) results.set(term, { words, unresolved: [] });
  }
  return joined.size
    ? new Map(requested.map((term) => [term, results.get(term)!]))
    : results;
}

export async function lookupGermanCompounds(
  terms: string[],
  timing?: DictionaryLookupTiming,
  automatic = false,
) {
  return matchGermanCompounds(
    terms,
    (parts) =>
      lookupMany(parts, "de", false, false, timing, { cache: compoundCache }),
    automatic,
  );
}

export async function lookupGermanCompoundParts(term: string) {
  term = normalize(term.trim());
  const splits = await lookupGermanCompounds([term]);
  return splits.get(term)?.map((part) => part.term) ?? [];
}
