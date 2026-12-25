import type { SurfaceAnalysis } from "@/languages/analysis";
import { germanMiningPart } from "@/dictionaries/german-ranking";
import { miningLookupCache } from "@/dictionaries/lookup-rows";
import { wordFrequencyRanks } from "@/dictionaries/frequency";
import { dictionaryTagValues } from "@/dictionaries/grammar";
import { isProperNameMeaning, type LookupWord } from "@/dictionaries/model";
import { sentenceSegments } from "@/languages/sentences";
import { analyzeTexts, availableUdpipeModel } from "@/languages/udpipe";
import { miningTextLimit, type MiningSource } from "@/mining/source";
import {
  repeatedPart,
  sentencePicker,
  type MiningRecord,
  type ParsedSource,
} from "@/mining/parsed";
import { db } from "@/platform/database/db";
import { logScanWarning } from "@/platform/messaging/events";
import { dictionaryScanTiming, scanTexts } from "@/reader/scan";
import { uncertainAbbreviation } from "@/reader/dotted-terms";
import type { Settings } from "@/settings/model";
import { t } from "@/shared/i18n/i18n";
import { queueEntries } from "@/srs/queue-entries";
import { packCollection, unpackCollection } from "@/sync/collection";
import { miningText } from "@/mining/text";
import { headwordId } from "@/dictionaries/pronunciation";

export type MiningWord = ParsedSource["words"][number] & {
  /** Position in the parsed source's word list. */
  index: number;
  rank?: number;
};

const blockSize = 4_000;

function* textBlocks(text: string, language: string) {
  let block = "";
  for (const { segment } of sentenceSegments(text, language)) {
    if (block && block.length + segment.length > blockSize) {
      yield block;
      block = "";
    }
    let start = 0;
    while (segment.length - start > blockSize) {
      const space = segment.lastIndexOf(" ", start + blockSize);
      const end = space > start ? space + 1 : start + blockSize;
      yield segment.slice(start, end);
      start = end;
    }
    block += segment.slice(start);
  }
  if (block) yield block;
}

// Keep ambiguous expansions available in the reader. Initials, footnote
// numbers and name variants are poor evidence for teaching a new word.
function uncertainGermanMatch(
  word: LookupWord,
  text: string,
  start: number,
  end: number,
) {
  const surface = text.slice(start, end);
  // English titles often contain German homographs ("Bank of ...").
  // Only skip the adjacent title words, keeping the rest of the sentence.
  if (
    /^[A-Z][a-z]+$/u.test(surface) &&
    (/^[ \t]+(?:of|for|and|or|to)[ \t]+[A-Z][a-z]/u.test(text.slice(end)) ||
      /[A-Z][a-z]+[ \t]+(?:of|for|and|or|to)[ \t]+$/u.test(
        text.slice(Math.max(0, start - 48), start),
      ))
  )
    return true;
  if (/^(?:\d+|\p{Lu}\.|[IVXLCDM]+\.)$/u.test(surface)) return true;
  if (
    uncertainAbbreviation(text, start, end, word.forms.includes("abbreviation"))
  )
    return true;
  if (
    word.forms.includes("variant") &&
    word.meanings.every(isProperNameMeaning)
  )
    return true;
  return false;
}

/** Analyzes a source and keeps the result, replacing an older one of it. */
export async function analyzeMiningSource(
  source: MiningSource,
  language: string,
  settings: Settings,
  onProgress: (processed: number, total: number) => void,
): Promise<MiningRecord> {
  if (!source.text.trim()) throw new Error(t("mining_empty_text"));
  if (source.text.length > miningTextLimit)
    throw new Error(t("mining_text_too_large"));
  const text = miningText(source.text, language);
  const model = await availableUdpipeModel(settings, language);
  const blocks = [...textBlocks(text, language)];
  const batchSize = model ? 3 : 8;
  const miningCache = miningLookupCache();
  const batches = Array.from(
    { length: Math.ceil(blocks.length / batchSize) },
    (_, index) => blocks.slice(index * batchSize, (index + 1) * batchSize),
  );
  const parsed: ParsedSource = { words: [], grammar: [], sentences: [] };
  const wordIndexes = new Map<string, number>();
  const grammarIndexes = new Map<string, number>();
  let contextualCharacters = 0;
  function parseBatch(batch: string[] | undefined) {
    if (model && batch)
      return analyzeTexts(batch, language, model, { mode: "bulk" }).catch(
        (error) => {
          logScanWarning("Contextual analysis unavailable", {
            error: String(error),
          });
          return [];
        },
      );
  }
  // Keep one request ahead while matching the previous batch locally.
  let current = parseBatch(batches[0]);
  let next = parseBatch(batches[1]);
  for (const [index, batch] of batches.entries()) {
    const analyses = (await current) ?? [];
    current = next;
    next = parseBatch(batches[index + 2]);
    for (const [index, analysis] of analyses.entries())
      if (analysis.analyzed) contextualCharacters += batch[index]!.length;
    await collectMatches(
      batch,
      analyses.map((analysis) => analysis.surfaces),
    );
    onProgress(index * batchSize + batch.length, blocks.length);
  }
  async function collectMatches(
    batch: string[],
    analyses: SurfaceAnalysis[][],
  ) {
    const sentences = batch.map((block) => sentenceSegments(block, language));
    const counted = batch.map(() => new Set<string>());
    const parsedSentences = new Map<
      string,
      ParsedSource["sentences"][number]
    >();
    await scanTexts(
      batch,
      language,
      settings,
      analyses,
      logScanWarning,
      dictionaryScanTiming(),
      {
        miningCache,
        onMatch(index, span, match, analysis) {
          if (
            !match.meanings.some((meaning) => meaning.tags !== "ipa") ||
            !/\p{L}/u.test(match.lemma) ||
            /^[-‐‑]|[-‐‑]$/u.test(match.lemma)
          )
            return;

          if (
            language === "de" &&
            uncertainGermanMatch(match, batch[index]!, span.start, span.end)
          )
            return;
          // Separable verb components can refer to the same occurrence.
          const position = Math.min(
            span.start,
            ...(span.related ?? []).map((range) => range.start),
          );
          const key = JSON.stringify([match.id, position]);
          const repeated = counted[index]!.has(key);
          counted[index]!.add(key);

          const block = batch[index]!;
          const segments = sentences[index]!;
          const first = segments.containing(span.start);
          const last = segments.containing(span.end - 1);
          const from = first?.index ?? span.start;
          const to = last ? last.index + last.segment.length : span.end;
          const raw = block.slice(from, to);
          const sentenceKey = `${index}:${from}:${to}`;
          let sentence = parsedSentences.get(sentenceKey);
          if (!sentence) {
            sentence = { text: raw.trim(), tokens: [] };
            parsedSentences.set(sentenceKey, sentence);
            parsed.sentences.push(sentence);
          }
          const start =
            span.start - from - (raw.length - raw.trimStart().length);
          let wordIndex = wordIndexes.get(match.id);
          if (wordIndex === undefined) {
            const dictionaryParts = dictionaryTagValues(match.meanings, "UPOS");
            wordIndex =
              parsed.words.push({
                id: match.id,
                lemma: match.lemma,
                reading: match.reading,
                part:
                  analysis?.partsOfSpeech[0] ||
                  (language === "de"
                    ? germanMiningPart(match, dictionaryParts)
                    : dictionaryParts[0]) ||
                  (/\s/u.test(match.lemma) ? "PHRASE" : ""),
                properName:
                  span.properName ??
                  (dictionaryParts[0] === "PROPN" ||
                    (match.meanings
                      .filter((meaning) => meaning.tags !== "ipa")
                      .every(isProperNameMeaning) &&
                      match.meanings.some(isProperNameMeaning))),
                count: 0,
              }) - 1;
            wordIndexes.set(match.id, wordIndex);
          }
          let grammar = repeatedPart;
          if (!repeated) {
            parsed.words[wordIndex]!.count++;
            const [, pos, features] = JSON.parse(span.encounterKey) as [
              string,
              ...ParsedSource["grammar"][number],
            ];
            const grammarKey = JSON.stringify([pos, features]);
            grammar =
              grammarIndexes.get(grammarKey) ??
              parsed.grammar.push([pos, features]) - 1;
            grammarIndexes.set(grammarKey, grammar);
          }
          sentence.tokens.push([
            wordIndex,
            start,
            start + span.end - span.start,
            grammar,
          ]);
        },
      },
    );
  }
  const record: MiningRecord = {
    id: JSON.stringify([language, source.title, source.url]),
    language,
    title: source.title,
    url: source.url,
    created: Date.now(),
    coverage:
      model && text.length
        ? Math.floor((contextualCharacters * 100) / text.length)
        : undefined,
    data: await packCollection(parsed),
  };
  await db.miningSources.put(record);
  return record;
}

/** Splits an analyzed source's words into new and saved ones. */
export async function loadMiningSource(
  source: MiningRecord,
  settings: Settings,
) {
  const { language } = source;
  const parsed = (await unpackCollection(source.data)) as ParsedSource;
  const words = parsed.words.map((word, index) => ({ ...word, index }));
  const [rows, entries] = await Promise.all([
    db.vocabulary.where("language").equals(language).primaryKeys(),
    queueEntries(language),
  ]);
  // The saved word can have IPA that the analyzed one lacks.
  const savedIds = new Map(rows.map((id) => [headwordId(id), id]));
  const fresh = words.filter((word) => !savedIds.has(headwordId(word.id)));
  const ranks = new Map<string, number>();
  for (let offset = 0; offset < fresh.length; offset += 1000) {
    const batch = fresh.slice(offset, offset + 1000);
    for (const [id, rank] of await wordFrequencyRanks(
      batch.map((word) => ({ ...word, language })),
      settings,
    ))
      if (Number.isFinite(rank)) ranks.set(id, rank);
  }
  const known = new Set(
    entries.flatMap((entry) =>
      entry.wordId && (entry.known || entry.card?.state) ? [entry.wordId] : [],
    ),
  );
  return {
    source,
    hasRanks: ranks.size > 0,
    words: fresh.map((word): MiningWord => ({
      ...word,
      rank: ranks.get(word.id),
    })),
    saved: words.flatMap((word): MiningWord[] => {
      const id = savedIds.get(headwordId(word.id));
      return id ? [{ ...word, id }] : [];
    }),
    examples: sentencePicker(parsed, source, known),
  };
}
export type MiningPreview = Awaited<ReturnType<typeof loadMiningSource>>;
