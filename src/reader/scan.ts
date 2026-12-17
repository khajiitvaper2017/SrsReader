import {
  lookupPhrases,
  type MiningLookupCache,
} from "@/dictionaries/lookup-rows";
import type { ScanWarning } from "@/platform/messaging/events";
import {
  lookupGermanCompounds,
  type DictionaryLookupTiming,
} from "@/dictionaries/lookup";
import { lookup } from "@/dictionaries/resolve";
import { isOnlineDictionary } from "@/dictionaries/online";
import { listDictionaries } from "@/dictionaries/storage";
import { dictionaryTagValues, obsoleteOnly } from "@/dictionaries/grammar-tags";
import { followsGermanTitle } from "@/dictionaries/german-compounds";
import { rankGermanWords } from "@/dictionaries/german-ranking";
import {
  germanContext,
  germanFalsePhrase,
  germanNominalContinuation,
  germanLiteralNounPhrase,
  type ScanToken,
} from "@/reader/german-context";
import { phraseMatcher } from "@/dictionaries/phrase-index";
import { phraseMatchesPartOfSpeech } from "@/reader/phrase-matching";
import { displayedWords } from "@/dictionaries/display";
import type { Settings } from "@/settings/model";
import {
  isInflectionReference,
  meaningTags,
  type LookupWord,
} from "@/dictionaries/model";
import {
  folded,
  germanHyphenatedCompounds,
  germanInitialAbbreviations,
  spacedGermanAbbreviation,
  germanSuspendedLists,
  germanSuspendedStarts,
  hasGermanSuspensionHyphen,
  joinedGermanCompound,
  normalize,
  wordSegments,
  swissGermanSpelling,
} from "@/languages/text";
import type { Occurrence, SurfaceAnalysis } from "@/languages/analysis";
import { db } from "@/platform/database/db";
import {
  lookupScanTerms,
  type Candidate,
  type CompoundPart,
} from "@/reader/scan-terms";
import { isAbbreviationOnly, periodEndsSentence } from "@/reader/dotted-terms";
import { getWords } from "@/vocabulary/storage";
import { readingWordState, type ReadingWordState } from "@/vocabulary/state";
import { getSettings } from "@/settings/store";
import type { WordState } from "@/vocabulary/state";
import { cardEncounterKey, cardsForEncounter } from "@/cards/encounter-key";

const agedAdjective = /^\d+-jährig(?:e[nmrs]?)?$/u;

export type ScanSpan = {
  start: number;
  end: number;
  term: string;
  ids: string[];
  candidates: ({ id: string; tags: string[] } & ReadingWordState)[];
  state: WordState | "ignored" | "unparsed";
  occurrence?: Occurrence;
  encounterKey?: string;
  related?: SurfaceAnalysis["related"];
  properName?: boolean;
  compoundPart?: CompoundPart;
};
export type DictionaryScanTiming = DictionaryLookupTiming & {
  dictionaryListMs: number;
  segmentMs: number;
  phraseQueryMs: number;
  phraseRows: number;
  phraseDatabaseRows: number;
  phraseMatchMs: number;
  termLookupMs: number;
  wordStateMs: number;
  buildSpansMs: number;
};

export function dictionaryScanTiming(): DictionaryScanTiming {
  return {
    dictionaryListMs: 0,
    segmentMs: 0,
    phraseQueryMs: 0,
    phraseRows: 0,
    phraseDatabaseRows: 0,
    phraseMatchMs: 0,
    termLookupMs: 0,
    entryQueryMs: 0,
    entryQueries: 0,
    savedWordQueryMs: 0,
    wordStateMs: 0,
    buildSpansMs: 0,
  };
}

type ScanMatch = Pick<ScanSpan, "start" | "end" | "properName" | "related"> & {
  encounterKey: string;
};

type ScanOptions =
  | {
      online: {
        explicitLookup: boolean;
        onProgress: (index: number, spans: ScanSpan[]) => Promise<void>;
        onComplete: (spans: ScanSpan[][]) => void;
      };
      onMatch?: never;
    }
  | {
      online?: never;
      miningCache?: MiningLookupCache;
      onMatch: (
        index: number,
        span: ScanMatch,
        word: LookupWord,
        analysis: SurfaceAnalysis | undefined,
      ) => void;
    };

export async function scanTexts(
  texts: string[],
  language: string,
  settings: Settings,
  analyses: SurfaceAnalysis[][],
  warn: ScanWarning,
  timing: DictionaryScanTiming,
  options: ScanOptions,
) {
  const { online, onMatch } = options;
  const miningCache = onMatch ? options.miningCache : undefined;
  const started = performance.now();
  const ordered = await listDictionaries(settings);
  const segmentStarted = performance.now();
  timing.dictionaryListMs = segmentStarted - started;
  const dictionaries = ordered.filter(
    (dictionary) =>
      dictionary.enabled &&
      dictionary.language === language &&
      dictionary.count > 0,
  );
  const splitGerman =
    language === "de" &&
    settings.splitGermanCompounds &&
    dictionaries.length > 0;
  const suspendedLists = texts.map((text) =>
    splitGerman && /[-‐‑]/u.test(text) ? [...germanSuspendedLists(text)] : [],
  );
  const suspendedStarts = texts.map((text) =>
    splitGerman && /[-‐‑]/u.test(text) ? [...germanSuspendedStarts(text)] : [],
  );
  const graphemes = new Intl.Segmenter(language, { granularity: "grapheme" });
  const firsts = new Set<string>();
  const segments = texts.map((text) => {
    const words = [];
    for (const { segment, index, isWordLike } of wordSegments(text, language)) {
      if (!isWordLike) continue;
      const first = folded(segment, language);
      firsts.add(first);
      words.push({ segment, index, first });
    }
    return words;
  });
  const phrasesStarted = performance.now();
  timing.segmentMs = phrasesStarted - segmentStarted;
  const { byFirst, phraseRows, databaseRows } = await lookupPhrases(
    dictionaries.map((dictionary) => dictionary.revisionId),
    [...firsts],
    miningCache?.phrases,
  );
  const matchStarted = performance.now();
  timing.phraseQueryMs = matchStarted - phrasesStarted;
  timing.phraseRows = phraseRows;
  timing.phraseDatabaseRows = databaseRows;
  const local = new Map<number, ReturnType<typeof germanContext>>();
  const dottedTerms = new Map<Candidate, string>();
  const blocks = texts.map((text, index) => {
    // Slash-separated words use word segments and indexed dictionary phrases.
    const analysis = (analyses[index] || []).filter(
      (surface) =>
        !/[\p{L}\p{M}\p{N}].*\/.*[\p{L}\p{M}\p{N}]/su.test(
          text.slice(surface.start, surface.end),
        ) &&
        !(
          language === "de" &&
          /\d.*[-‐‑]|[-‐‑].*\d/u.test(text.slice(surface.start, surface.end)) &&
          !agedAdjective.test(text.slice(surface.start, surface.end))
        ),
    );
    const candidates: Candidate[] = analysis.map((surface) => ({
      start: surface.start,
      end: surface.end,
      term: text.slice(surface.start, surface.end),
      analysis: {
        ...surface,
        // Dictionaries list 25-jährig, but not every number.
        terms: agedAdjective.test(text.slice(surface.start, surface.end))
          ? [...surface.terms, "jährig"]
          : [...surface.terms],
        occurrence: { ...surface.occurrence },
      },
    }));
    const matchPhrases = byFirst.size
      ? phraseMatcher(text, language, graphemes)
      : undefined;
    const localWords =
      language === "de" && dictionaries.length && !analysis.length
        ? ([] as ScanToken[])
        : undefined;
    let contextual = 0;
    for (const segment of segments[index]!) {
      while (analysis[contextual] && analysis[contextual]!.end <= segment.index)
        contextual++;
      const analyzed =
        analysis[contextual] &&
        analysis[contextual]!.start < segment.index + segment.segment.length
          ? candidates[contextual]!.analysis
          : undefined;
      if (analyzed && analyzed.start !== segment.index) continue;
      if (!analyzed) {
        const word = {
          start: segment.index,
          end: segment.index + segment.segment.length,
          term: segment.segment,
        };
        candidates.push(word);
        localWords?.push(word);
      }
      const indexes = byFirst.get(segment.first);
      if (!indexes || !matchPhrases) continue;
      for (const [phrase, end] of matchPhrases(segment.index, indexes)) {
        // A noun spelled like it must not hide the parsed adjective.
        if (analyzed && agedAdjective.test(text.slice(segment.index, end)))
          continue;
        if (
          language === "de" &&
          germanFalsePhrase(
            text.slice(segment.index, end),
            text.slice(end),
            text.slice(Math.max(0, segment.index - 12), segment.index),
          )
        )
          continue;
        const phraseSurfaces: SurfaceAnalysis[] | undefined = analyzed
          ? []
          : undefined;
        if (phraseSurfaces) {
          for (let i = contextual; i < analysis.length; i++) {
            const surface = analysis[i]!;
            if (surface.start >= end) break;
            if (surface.end <= end) phraseSurfaces.push(surface);
          }
        }
        const last = phraseSurfaces?.at(-1);
        // In "sehen blass aus" the particle belongs to sehen, not to blass.
        if (
          last?.separableVerb &&
          last.related?.some((range) => range.end <= segment.index)
        )
          continue;
        const nominalAttachment =
          language === "de" &&
          ((last?.end === end && last.nominalAttachment) ||
            (!analyzed && germanNominalContinuation(phrase, text.slice(end))));
        if (
          analyzed &&
          (end <= analyzed.end ||
            (!nominalAttachment &&
              analyzed.related?.some((range) => range.end === end)))
        ) {
          analyzed.terms.push(phrase);
          (analyzed.occurrence.phrases ??= []).push(phrase);
        } else
          candidates.push({
            start: segment.index,
            end,
            term: phrase,
            phrasePartsOfSpeech: phraseSurfaces?.flatMap(
              (surface) => surface.partsOfSpeech,
            ),
            nominalAttachment,
            literalNoun:
              !!localWords && germanLiteralNounPhrase(phrase, text.slice(end)),
          });
      }
    }
    if (language === "de") {
      if (localWords) local.set(index, germanContext(text, localWords));
      for (const { 0: written, index: start } of germanInitialAbbreviations(
        text,
      )) {
        const end = start + written.length;
        const spaced = spacedGermanAbbreviation(written);
        for (const term of new Set([
          written,
          spaced,
          spaced.replaceAll(" ", ""),
        ]))
          candidates.push({ start, end, term });
      }
      if (dictionaries.length)
        for (const { 0: term, index: start } of germanHyphenatedCompounds(
          text,
        )) {
          if (!splitGerman && hasGermanSuspensionHyphen(term)) continue;
          const end = start + term.length;
          const exact = candidates.find(
            (candidate) => candidate.start === start && candidate.end === end,
          );
          const joined = joinedGermanCompound(term);
          if (exact) exact.joined = joined;
          else candidates.push({ start, end, term, joined });
        }
      for (const candidate of candidates)
        if (
          text[candidate.end] === "." &&
          /^[\p{L}\p{M}]+$/u.test(candidate.term)
        ) {
          // Parsed and unparsed text alike: UDPipe can keep the period
          // with an abbreviation, so its analysis does not settle this.
          if (
            candidate.term.length > 1 &&
            periodEndsSentence(text, candidate.end)
          )
            candidate.sentenceFinal = true;
          dottedTerms.set(candidate, candidate.term + ".");
        }
    }
    return candidates;
  });
  const lookupStarted = performance.now();
  timing.phraseMatchMs = lookupStarted - matchStarted;
  const { matches, savedReadings, lookupAdditional } = await lookupScanTerms(
    blocks,
    language,
    dottedTerms,
    [...local.values()],
    timing,
    miningCache,
  );
  if (splitGerman) {
    const splitTerms = new Map<Candidate, string>();
    for (const [index, candidates] of blocks.entries()) {
      for (const candidate of candidates) {
        if (candidate.hint) continue;
        const suspended = hasGermanSuspensionHyphen(candidate.term);
        if (
          !suspended &&
          !candidate.joined &&
          (candidate.analysis?.properName ||
            (/^\p{Lu}/u.test(candidate.term) &&
              followsGermanTitle(
                texts[index]!.slice(
                  Math.max(0, candidate.start - 48),
                  candidate.start,
                ),
              )))
        )
          continue;
        const term = normalize(
          suspended
            ? candidate.term
            : candidate.analysis?.terms[0] || candidate.term,
        );
        if (
          [candidate.term, ...(candidate.analysis?.terms ?? [])].some((word) =>
            matches
              .get(normalize(word))
              ?.words.some((entry) => entry.meanings.length),
          )
        )
          continue;
        splitTerms.set(candidate, term);
      }
    }
    const splits = await lookupGermanCompounds(
      [
        ...new Set([
          ...splitTerms.values(),
          ...[...splitTerms.keys()].map((candidate) =>
            normalize(candidate.term),
          ),
          ...suspendedLists.flatMap((lists) => lists.map((list) => list[2]!)),
          ...suspendedStarts.flatMap((lists) => lists.map((list) => list[1]!)),
        ]),
      ],
      timing,
      true,
    );
    const partTerms = new Set<string>();
    const foldGerman = (text: string) =>
      swissGermanSpelling(folded(text, language));
    for (const [index, candidates] of blocks.entries()) {
      const sharedEnds = new Map<number, string>();
      for (const list of suspendedLists[index]!) {
        const tail = splits.get(list[2]!)?.at(-1);
        if (!tail) continue;
        for (const stem of germanHyphenatedCompounds(list[1]!))
          sharedEnds.set(list.index + stem.index, tail.term);
      }
      // "-politik" after "Geldtheorie und" starts with Geld.
      const sharedStarts = new Map<number, string>();
      for (const list of suspendedStarts[index]!) {
        const parts = splits.get(list[1]!);
        if (!parts || parts.length < 2) continue;
        const head = list[1]!.slice(0, parts.at(-1)!.start);
        for (const tail of list[2]!.matchAll(/[-‐‑]\p{Ll}/gu))
          sharedStarts.set(list.index + list[1]!.length + tail.index, head);
      }
      const markedSplits: Candidate[] = [];
      const replacements = new Map<Candidate, Candidate[]>();
      for (const candidate of candidates) {
        const head = sharedStarts.get(candidate.start);
        if (head && /^[-‐‑]\p{Ll}/u.test(candidate.term)) {
          const tail = candidate.term.slice(1);
          const term = tail[0]!.toLocaleUpperCase("de") + tail.slice(1);
          partTerms.add(term);
          markedSplits.push(candidate);
          replacements.set(candidate, [
            {
              term,
              start: candidate.start + 1,
              end: candidate.end,
              compoundPart: {
                before: 1,
                after: 0,
                occurrence: candidate.analysis?.occurrence,
                headword: head + tail,
              },
            },
          ]);
          continue;
        }
        // The same spelling can also occur as a protected name in this batch.
        if (!splitTerms.has(candidate)) continue;
        const written = normalize(candidate.term);
        const term = splits.has(written) ? written : splitTerms.get(candidate);
        const parts = term && splits.get(term);
        if (!parts) continue;
        const last = parts.at(-1)!;
        const surface = candidate.term;
        let ranges = parts.map(({ start, end }) => ({ start, end }));
        if (term !== surface) {
          // Match both spellings before translating lemma offsets to the page.
          const prefix = foldGerman(term.slice(0, last.start));
          const written = foldGerman(surface);
          const surfaceTail = written.slice(prefix.length);
          if (!written.startsWith(prefix) || !surfaceTail) continue;
          const offsets = new Map([[0, 0]]);
          let offset = 0;
          for (const { segment, index } of graphemes.segment(surface)) {
            offset += foldGerman(segment).length;
            offsets.set(offset, index + segment.length);
            if (offset >= prefix.length) break;
          }
          const mapOffset = (offset: number) =>
            offsets.get(foldGerman(term.slice(0, offset)).length) ?? -1;
          ranges = ranges.map(({ start, end }, index) => ({
            start: mapOffset(start),
            end: index === ranges.length - 1 ? surface.length : mapOffset(end),
          }));
          if (ranges.some(({ start, end }) => start < 0 || end < 0)) continue;
        }
        let headword: string | undefined;
        if (germanHyphenatedCompounds(surface).next().value?.[0] === surface) {
          markedSplits.push(candidate);
          const sharedEnd = hasGermanSuspensionHyphen(surface)
            ? sharedEnds.get(candidate.start)
            : undefined;
          const joined = (
            sharedEnd ? term + sharedEnd : term.slice(0, last.start) + last.term
          )
            .replace(/[-‐‑[\]()]/gu, "")
            .toLocaleLowerCase("de");
          headword = /^\p{Ll}/u.test(last.term)
            ? surface.replace(/[-‐‑]/gu, " ")
            : joined[0]!.toLocaleUpperCase("de") + joined.slice(1);
        }
        let sourceOccurrence = candidate.analysis?.occurrence;
        if (!sourceOccurrence) {
          const sourceToken = analyses[index]?.find(
            (token) =>
              token.start >= candidate.start && token.end <= candidate.end,
          );
          if (sourceToken) {
            const offset = sourceToken.start - sourceToken.occurrence.start;
            if (candidate.start >= offset)
              sourceOccurrence = {
                key: sourceToken.occurrence.key,
                start: candidate.start - offset,
                end: candidate.end - offset,
              };
          }
        }
        replacements.set(
          candidate,
          parts.map((part, index) => {
            partTerms.add(part.term);
            const start = candidate.start + ranges[index]!.start;
            const end = candidate.start + ranges[index]!.end;
            return {
              term: part.term,
              start,
              end,
              compoundPart: {
                before: start - candidate.start,
                after: candidate.end - end,
                occurrence: sourceOccurrence,
                headword,
              },
            };
          }),
        );
      }
      blocks[index] = candidates.flatMap((candidate) =>
        markedSplits.some(
          (whole) =>
            candidate !== whole &&
            candidate.start >= whole.start &&
            candidate.end <= whole.end,
        )
          ? []
          : (replacements.get(candidate) ?? [candidate]),
      );
    }
    if (partTerms.size) await lookupAdditional([...partTerms]);
  }
  const wordStateStarted = performance.now();
  timing.termLookupMs = wordStateStarted - lookupStarted;
  const ids = new Set<string>();
  if (!savedReadings || (!onMatch && savedReadings.size)) {
    for (const result of matches.values())
      for (const word of result.words)
        if (!savedReadings || savedReadings.has(word.id)) ids.add(word.id);
  }
  const vocabulary = new Map(
    onMatch
      ? []
      : (await getWords([...ids], savedReadings)).flatMap((word) =>
          word ? [[word.id, word] as const] : [],
        ),
  );
  const saved = onMatch
    ? (savedReadings ??
      new Set(
        await db.vocabulary
          .where("id")
          .anyOf([...ids])
          .primaryKeys(),
      ))
    : vocabulary;
  // Only the dictionary display is shared. Grammar, gender and card state
  // still depend on the individual occurrence.
  const displayedMatches = new Map<string, LookupWord[]>();
  const phraseKeys = blocks.map(() => crypto.randomUUID());
  const tags = new WeakMap<LookupWord, string[]>();
  function wordTags(word: LookupWord) {
    let values = tags.get(word);
    if (!values) {
      values = word.meanings.flatMap(meaningTags);
      tags.set(word, values);
    }
    return values;
  }
  const buildStarted = performance.now();
  timing.wordStateMs = buildStarted - wordStateStarted;
  function present(index: number) {
    const candidates = blocks[index]!;
    const text = texts[index]!;
    const spans: ScanSpan[] = [];
    const particles = local.get(index)?.particles;
    const separatedVerbs = new Set(particles?.values());
    let end = -1;
    for (const candidate of candidates.sort(
      (a, b) => a.start - b.start || b.end - a.end,
    )) {
      if (candidate.start < end) continue;
      // A shorter reflexive phrase must not hide an attested particle
      // verb, e.g. "weitet sich aus" belongs to ausweiten.
      if (
        separatedVerbs.has(candidate.start) &&
        !candidate.hint &&
        /\s(?:sich|mich|dich|uns|euch)$/u.test(candidate.term)
      )
        continue;
      if (
        particles?.size &&
        !candidate.hint &&
        (particles.get(candidate.end) ?? Infinity) < candidate.start
      )
        continue;
      const terms = candidate.analysis?.terms ??
        candidate.hint?.terms ?? [candidate.term];
      // "Zw…" and "ber…" are cut off, "Chateau de" is French and "Go, go!" is
      // English. They are not codes for Simbabwe, Berber or Deutsch.
      const digits = /^\d+$/u.test(candidate.term);
      const fragment =
        language === "de" &&
        !candidate.analysis?.partsOfSpeech.includes("INTJ") &&
        /^\p{L}{1,3}$/u.test(candidate.term) &&
        (/^(?:de|go)$/u.test(candidate.term) ||
          /^Go[,!]\s+go\b/u.test(text.slice(candidate.start)) ||
          /^(?:…|\.{2})/u.test(text.slice(candidate.end)) ||
          /(?:…|\.{2})\s*$/u.test(text.slice(0, candidate.start)));
      const matchKey =
        !digits &&
        !fragment &&
        !candidate.phrasePartsOfSpeech &&
        !candidate.nominalAttachment &&
        !candidate.literalNoun
          ? JSON.stringify(terms)
          : undefined;
      let words =
        matchKey === undefined ? undefined : displayedMatches.get(matchKey);
      if (!words) {
        const found: LookupWord[] = [];
        for (const term of terms) {
          for (const word of matches.get(normalize(term))?.words || []) {
            if (
              candidate.literalNoun &&
              dictionaryTagValues(word.meanings, "UPOS").includes("ADV")
            )
              continue;
            // Inflected phrase forms must agree with the sentence.
            if (
              (candidate.phrasePartsOfSpeech || candidate.nominalAttachment) &&
              !phraseMatchesPartOfSpeech(
                candidate.phrasePartsOfSpeech,
                dictionaryTagValues(word.meanings, "UPOS"),
                isInflectionReference([word.lemma, word.forms]),
                candidate.nominalAttachment,
              )
            )
              continue;
            // "40" is a number, not the noun Vierzig.
            if (
              digits &&
              !dictionaryTagValues(word.meanings, "UPOS").includes("NUM")
            )
              continue;
            if (
              fragment &&
              (candidate.term.length === 1 ||
                /^(?:fa|go)$/iu.test(candidate.term) ||
                isAbbreviationOnly(word, candidate.term))
            )
              continue;
            if (!found.includes(word)) found.push(word);
          }
        }
        words = displayedWords(found, settings, ordered, terms, saved);
        if (matchKey !== undefined) displayedMatches.set(matchKey, words);
      }
      if (!words.length && !candidate.analysis) continue;
      const encounterKey =
        candidate.analysis?.encounterKey ??
        cardEncounterKey({
          context: {
            surface: text.slice(candidate.start, candidate.end),
            language,
          },
          pos: "",
          feats: {},
        });
      words = words.filter(
        (word) =>
          !word.importedGenders ||
          cardsForEncounter([word], encounterKey).length,
      );
      const partsOfSpeech = candidate.analysis?.partsOfSpeech;
      // X and PUNCT fit no entry, so an entry without a class would win.
      if (partsOfSpeech?.some((pos) => pos !== "X" && pos !== "PUNCT")) {
        // Parsers also guess rare readings ("Nein," as the imperative of
        // "neinen"), so an obsolete word does not win on the tag alone.
        const preferred = words.findIndex((word) => {
          const tags = dictionaryTagValues(word.meanings, "UPOS");
          return (
            !tags.length ||
            (tags.some((tag) => partsOfSpeech.includes(tag)) &&
              !obsoleteOnly(word))
          );
        });
        if (preferred > 0) words.unshift(...words.splice(preferred, 1));
      }
      const surface = text.slice(candidate.start, candidate.end);
      if (language === "de")
        words = rankGermanWords(
          words,
          surface,
          matches.get(normalize(surface))?.words ?? [],
          {
            parserLemma: candidate.analysis?.parserLemma,
            partsOfSpeech,
            local: candidate.hint?.occurrence.local,
          },
        );
      end = candidate.end;
      const match = {
        start: candidate.start,
        end: candidate.end,
        encounterKey,
        related: candidate.analysis?.related ?? candidate.hint?.related,
        properName: candidate.analysis?.properName,
      };
      if (onMatch) {
        if (words[0]) onMatch(index, match, words[0], candidate.analysis);
        continue;
      }
      const wordCandidates = words.map((word) => ({
        id: word.id,
        tags: wordTags(word),
        ...readingWordState(
          vocabulary.get(word.id),
          settings.matureIntervalDays,
          encounterKey,
          settings.rolloverHour,
        ),
      }));
      const occurrence =
        candidate.analysis?.occurrence ??
        candidate.hint?.occurrence ??
        // The popup cannot repeat a choice based on the phrase's sentence.
        (language === "de" && matchKey === undefined && words[0]
          ? {
              key: phraseKeys[index]!,
              start: candidate.start,
              end: candidate.end,
              local: { lemma: words[0].lemma, form: candidate.term },
            }
          : undefined);
      spans.push({
        ...match,
        term: candidate.term,
        occurrence: occurrence && {
          ...occurrence,
          ranked: words.slice(0, 200).map((w) => w.id),
        },
        compoundPart: candidate.compoundPart,
        ids: words.map((w) => w.id),
        candidates: wordCandidates,
        state: wordCandidates[0]?.state ?? "unparsed",
      });
    }
    return spans;
  }
  const results = blocks.map((_, index) => present(index));
  timing.buildSpansMs = performance.now() - buildStarted;
  if (
    online &&
    (online.explicitLookup || settings.wordLoading[language] !== "onLookup") &&
    ordered.some(
      (dictionary) =>
        dictionary.language === language &&
        dictionary.enabled &&
        isOnlineDictionary(dictionary.id),
    )
  ) {
    const emitted = results.map((spans) => JSON.stringify(spans));
    const terms = new Map<string, Set<number>>();
    for (const [index, candidates] of blocks.entries())
      for (const candidate of candidates) {
        const term = candidate.analysis?.terms[0] || candidate.term;
        const indices = terms.get(term) || new Set<number>();
        indices.add(index);
        terms.set(term, indices);
      }
    void (async () => {
      for (const [term, indices] of terms) {
        const current = await getSettings();
        if (
          (!online.explicitLookup &&
            current.wordLoading[language] === "onLookup") ||
          !current.studyLanguages.includes(language)
        )
          break;
        const result = await lookup(term, {
          ...current,
          studyLanguage: language,
        });
        matches.set(normalize(term), result);
        for (const word of await getWords(result.words.map((word) => word.id)))
          if (word) vocabulary.set(word.id, word);
        displayedMatches.clear();
        for (const index of indices) {
          const spans = present(index);
          const value = JSON.stringify(spans);
          if (emitted[index] === value) continue;
          emitted[index] = value;
          results[index] = spans;
          await online.onProgress(index, spans);
        }
      }
      online.onComplete(results);
    })().catch((error) =>
      warn("Online word loading failed", { error: String(error) }),
    );
  } else online?.onComplete(results);
  return results;
}
