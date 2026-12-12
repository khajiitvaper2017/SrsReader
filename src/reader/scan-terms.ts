import type { MiningLookupCache } from "@/dictionaries/lookup-rows";
import { lookupMany, type DictionaryLookupTiming } from "@/dictionaries/lookup";
import type { Vocabulary } from "@/vocabulary/model";
import type { Occurrence, SurfaceAnalysis } from "@/languages/analysis";
import { folded, normalize } from "@/languages/text";
import type { germanContext, ScanToken } from "@/reader/german-context";

export type CompoundPart = {
  before: number;
  after: number;
  occurrence?: Occurrence;
  headword?: string;
};

export type Candidate = ScanToken & {
  analysis?: SurfaceAnalysis;
  phrasePartsOfSpeech?: string[];
  nominalAttachment?: boolean;
  literalNoun?: boolean;
  sentenceFinal?: boolean;
  compoundPart?: CompoundPart;
  joined?: string;
};

export async function lookupScanTerms(
  blocks: Candidate[][],
  language: string,
  dottedTerms: Map<Candidate, string>,
  local: ReturnType<typeof germanContext>[],
  timing: DictionaryLookupTiming,
  miningCache?: MiningLookupCache,
) {
  // German lookup includes all dictionary headwords and saved aliases.
  // Other languages can add online entries after that query.
  const savedReadings =
    language === "de" ? new Map<string, Vocabulary>() : undefined;
  const lookupOptions = { vocabulary: savedReadings, miningCache };
  const matches = await lookupMany(
    [
      ...new Set([
        ...dottedTerms.values(),
        ...local.flatMap((context) => context.forms),
        ...blocks.flatMap((candidates) =>
          candidates.flatMap(
            (candidate) => candidate.analysis?.terms || [candidate.term],
          ),
        ),
      ]),
    ],
    language,
    blocks.some((candidates) =>
      candidates.some((candidate) => !candidate.analysis),
    ),
    false,
    timing,
    lookupOptions,
  );
  async function lookupAdditional(terms: string[]) {
    for (const [term, result] of await lookupMany(
      terms,
      language,
      false,
      false,
      timing,
      lookupOptions,
    ))
      matches.set(term, result);
  }

  // Check local particle verbs in the same batch as the UDPipe fallbacks.
  const joins = local.flatMap((context) => context.resolve(matches));
  const extra = new Set(joins.map((join) => join.lemma));
  for (const candidates of blocks) {
    for (const { analysis } of candidates) {
      const fallback = analysis?.separableVerb;
      if (
        !analysis ||
        !fallback ||
        matches.get(normalize(fallback.lemma))?.words.length
      )
        continue;
      analysis.terms = fallback.terms;
      analysis.partsOfSpeech = fallback.partsOfSpeech;
      analysis.related = undefined;
      for (const term of fallback.terms) extra.add(term);
    }
  }
  const missing = [...extra].filter((term) => !matches.has(normalize(term)));
  if (missing.length) await lookupAdditional(missing);
  for (const join of joins) join.apply();
  for (const [candidate, dotted] of dottedTerms) {
    if (candidate.hint) continue;
    // Prefer an ordinary attested word over an incidental abbreviation
    // at a sentence boundary ("zu tun." is not short for "tunesisch").
    if (
      candidate.sentenceFinal &&
      matches
        .get(normalize(candidate.term))
        ?.words.some(
          (w) =>
            w.lemma === candidate.term ||
            w.forms.some((f) => /plural|singular|participle/u.test(f)),
        )
    )
      continue;
    if (
      !matches
        .get(normalize(dotted))
        ?.words.some(
          (word) =>
            word.meanings.length &&
            (folded(word.lemma, language) === folded(dotted, language) ||
              word.forms.some((form) =>
                /^(?:abbreviation|abkürzung)$/iu.test(form),
              )),
        )
    )
      continue;
    candidate.term = dotted;
    candidate.end++;
    if (candidate.analysis) candidate.analysis.terms = [dotted];
  }
  if (language === "de")
    for (const [index, candidates] of blocks.entries()) {
      const joined = candidates.filter((candidate) => {
        const term = candidate.joined;
        if (
          !term ||
          !matches
            .get(normalize(candidate.term))
            ?.words.some(
              (word) =>
                word.meanings.length &&
                folded(word.lemma, "de") === folded(term, "de"),
            )
        )
          return false;
        // Parser fragments cannot outrank the attested whole word.
        candidate.analysis = undefined;
        return true;
      });
      if (joined.length)
        blocks[index] = candidates.filter(
          (candidate) =>
            !joined.some(
              (whole) =>
                candidate !== whole &&
                candidate.start >= whole.start &&
                candidate.end <= whole.end,
            ),
        );
    }
  return { matches, savedReadings, lookupAdditional };
}
