import type { CardEncounter } from "@/cards/model";
import { wordFrequencyRanks } from "@/dictionaries/frequency";
import { dictionaryTagValues } from "@/dictionaries/grammar";
import { isProperNameMeaning, type LookupWord } from "@/dictionaries/model";
import { udpipeModel } from "@/languages/codes";
import { sentenceSegments } from "@/languages/sentences";
import { analyzeTexts } from "@/languages/udpipe";
import { udpipePermission } from "@/languages/udpipe-permission";
import { miningTextLimit, type MiningSource } from "@/mining/source";
import { db } from "@/platform/database/db";
import { logScanWarning } from "@/platform/messaging/events";
import { dictionaryScanTiming, scanTexts } from "@/reader/scan";
import type { Settings } from "@/settings/model";
import { t } from "@/shared/i18n/i18n";
import { wordId } from "@/vocabulary/model";

export type MiningWord = {
  word: LookupWord;
  encounter: CardEncounter;
  part: string;
  properName: boolean;
  count: number;
  rank?: number;
};

const blockSize = 8_000;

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

export async function analyzeMiningSource(
  source: MiningSource,
  language: string,
  settings: Settings,
  onProgress: (processed: number, total: number) => void,
) {
  if (!source.text.trim()) throw new Error(t("mining_empty_text"));
  if (source.text.length > miningTextLimit)
    throw new Error(t("mining_text_too_large"));
  const text = source.text
    .replace(/\r\n?/gu, "\n")
    .replace(/\n[^\S\n]*\n+/gu, "\u2029");
  const contextual =
    settings.udpipe && !!udpipeModel(language) && (await udpipePermission());
  const blocks = [...textBlocks(text, language)];
  const words = new Map<string, MiningWord>();
  const mined = Date.now();
  let usedLocalFallback = false;
  for (let offset = 0; offset < blocks.length; offset += 4) {
    const batch = blocks.slice(offset, offset + 4);
    const analyses = contextual
      ? await analyzeTexts(
          batch,
          language,
          settings.udpipeModels[language],
        ).catch((error) => {
          usedLocalFallback = true;
          logScanWarning("Contextual analysis unavailable", {
            error: String(error),
          });
          return [];
        })
      : [];
    if (analyses.some((analysis) => analysis.retryAt)) usedLocalFallback = true;
    const sentences = batch.map((block) => sentenceSegments(block, language));
    const counted = batch.map(() => new Set<string>());
    await scanTexts(
      batch,
      language,
      settings,
      analyses.map((analysis) => analysis.surfaces),
      logScanWarning,
      dictionaryScanTiming(),
      {
        onMatch(index, span, match, analysis) {
          if (!match) {
            const lemma = analysis?.terms[0];
            if (!lemma || !/\p{L}/u.test(lemma)) return;
            match = {
              id: wordId(language, lemma, ""),
              lemma,
              language,
              reading: "",
              forms: [],
              meanings: [],
            };
          }
          if (!/\p{L}/u.test(match.lemma)) return;

          // Separable verb components can refer to the same occurrence.
          const position = Math.min(
            span.start,
            ...(span.related ?? []).map((range) => range.start),
          );
          const key = JSON.stringify([match.id, position]);
          if (counted[index]!.has(key)) return;
          counted[index]!.add(key);

          const previous = words.get(match.id);
          if (previous) {
            previous.count++;
            return;
          }
          const block = batch[index]!;
          const segments = sentences[index]!;
          const first = segments.containing(span.start);
          const last = segments.containing(span.end - 1);
          const from = first?.index ?? span.start;
          const to = last ? last.index + last.segment.length : span.end;
          const raw = block.slice(from, to);
          const sentence = raw.trim();
          const start =
            span.start - from - (raw.length - raw.trimStart().length);
          const end = start + span.end - span.start;
          const surface = sentence.slice(start, end);
          const [, pos, features] = JSON.parse(span.encounterKey) as [
            string,
            string,
            [string, string][],
          ];
          const dictionaryParts = dictionaryTagValues(match.meanings, "UPOS");
          const properName =
            span.properName ??
            (dictionaryParts[0] === "PROPN" ||
              (match.meanings
                .filter((meaning) => meaning.tags !== "ipa")
                .every(isProperNameMeaning) &&
                match.meanings.some(isProperNameMeaning)));
          words.set(match.id, {
            word: match,
            encounter: {
              context: {
                language,
                sentence,
                surface,
                start,
                end,
                title: source.title,
                url: source.url,
                mined,
              },
              pos,
              feats: Object.fromEntries(features),
            },
            part:
              analysis?.partsOfSpeech[0] ||
              dictionaryParts[0] ||
              (/\s/u.test(match.lemma) ? "PHRASE" : ""),
            properName,
            count: 1,
          });
        },
      },
    );
    onProgress(Math.min(offset + batch.length, blocks.length), blocks.length);
  }
  const candidates = [...words.values()];
  const saved = await db.vocabulary.bulkGet(
    candidates.map(({ word }) => word.id),
  );
  const fresh = candidates.filter((_, index) => !saved[index]);
  const ranks = new Map<string, number>();
  for (let offset = 0; offset < fresh.length; offset += 1000) {
    const batch = fresh.slice(offset, offset + 1000);
    for (const [id, rank] of await wordFrequencyRanks(
      batch.map(({ word }) => word),
      settings,
    ))
      if (Number.isFinite(rank)) ranks.set(id, rank);
  }
  return {
    usedLocalFallback,
    hasRanks: ranks.size > 0,
    words: fresh.map((entry) => ({ ...entry, rank: ranks.get(entry.word.id) })),
  };
}
