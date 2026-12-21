import {
  mergeSentence,
  sentenceFromContext,
  sentenceId,
  type CachedSentence,
} from "@/examples/sentence-model";
import { db } from "@/platform/database/db";
import type { ScanSpan } from "@/reader/scan";
import type { ReadingContext, Vocabulary } from "@/vocabulary/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import { wordExamples } from "@/examples/query";
import type { SentenceExample } from "@/examples/model";
import { exampleFormRank, isCompleteExample } from "@/examples/matching";
import { exampleWordLimit } from "@/examples/sentence-model";
import { analyzeWords } from "@/languages/morphology";
import { sentenceSegments } from "@/languages/sentences";
import { collapseWhitespace, folded } from "@/languages/text";
import { withoutSyncTracking } from "@/sync/tracking";

async function storeSentences(records: CachedSentence[], tracked = true) {
  if (!records.length) return;
  // Adjacent subtitle contexts can contain the same sentence. Merge every
  // occurrence in order, then read and write each distinct key only once.
  const unique = new Map<string, CachedSentence>();
  for (const record of records)
    unique.set(record.id, mergeSentence(unique.get(record.id), record));
  const rows = [...unique.values()];
  await db.transaction("rw", db.sentences, async () => {
    const previous = await db.sentences.bulkGet([...unique.keys()]);
    const changes: CachedSentence[] = [];
    for (const [index, before] of previous.entries()) {
      const next = mergeSentence(before, rows[index]!);
      if (!before || JSON.stringify(before) !== JSON.stringify(next))
        changes.push(next);
    }
    if (!changes.length) return;
    const write = () => db.sentences.bulkPut(changes);
    await (tracked ? write() : withoutSyncTracking(write));
  });
}

export async function cacheContext(
  word: Pick<Vocabulary, "id" | "language">,
  context?: ReadingContext,
) {
  if (context) await cacheContexts([{ word, context }]);
}

export function cacheContexts(
  entries: {
    word: Pick<Vocabulary, "id" | "language">;
    context: ReadingContext;
  }[],
) {
  return storeSentences(
    entries.map(({ word, context }) => ({
      ...sentenceFromContext(word.language, context, word.id),
      selectedWordIds: [word.id],
    })),
  );
}

export async function cacheScannedTexts(
  texts: string[],
  scans: ScanSpan[][],
  language: string,
) {
  const records: CachedSentence[] = [];
  const words = new Intl.Segmenter(language, { granularity: "word" });
  for (const [index, text] of texts.entries()) {
    const spans = scans[index] ?? [];
    let cursor = 0;
    for (const part of sentenceSegments(text, language)) {
      if (cursor >= spans.length) break;
      const offset = part.index;
      const end = offset + part.segment.length;
      if (spans[cursor]!.start >= end) continue;
      const first = cursor;
      while (cursor < spans.length && spans[cursor]!.start < end) cursor++;
      // Cached with collapsed whitespace, like mined sentences, so a line
      // break in a subtitle does not store the sentence twice.
      const { text: sentence, offset: collapsed } = collapseWhitespace(
        part.segment,
      );
      if (!isCompleteExample(sentence)) continue;
      const wordCount = [...words.segment(sentence)].filter(
        (word) => word.isWordLike,
      ).length;
      if (wordCount <= 4 || wordCount > exampleWordLimit) continue;
      // The word the reader showed for each token; the other candidates are
      // dictionary noise (a pronoun can match dozens of headwords).
      const tokens: CachedSentence["tokens"] = [];
      const ids = new Set<string>();
      for (let i = first; i < cursor; i++) {
        const span = spans[i]!;
        const id = span.ids[0];
        if (!id || span.end > end) continue;
        ids.add(id);
        tokens.push({
          start: collapsed(span.start - offset),
          end: collapsed(span.end - offset),
          ids: [id],
        });
      }
      const wordIds = [...ids];
      if (!wordIds.length) continue;
      records.push({
        id: sentenceId(language, sentence),
        language,
        sentence,
        url: "",
        title: "",
        mined: Date.now(),
        wordIds,
        tokens,
      });
    }
  }
  // Sentences seen while reading are a cache: they travel with the next
  // real change instead of starting a sync of the whole collection.
  await storeSentences(records, false);
}

/** Other sentences mined for this word from the same book or page. */
export async function sourceExamples(
  wordId: string,
  { sentence, title, url }: ReadingContext,
): Promise<SentenceExample[]> {
  const records = await db.sentences.where("wordIds").equals(wordId).toArray();
  return records
    .flatMap((record) => {
      if (
        record.sentence === sentence ||
        record.title !== title ||
        record.url !== url ||
        !record.selectedWordIds?.includes(wordId)
      )
        return [];
      const token = record.tokens.find(({ ids }) => ids.includes(wordId));
      if (!token) return [];
      const { start, end } = token;
      return [
        {
          sentence: record.sentence,
          surface: record.sentence.slice(start, end),
          start,
          end,
          url,
          title,
          mined: record.mined,
          translation: record.translation,
          customTranslations: record.customTranslations,
        },
      ];
    })
    .sort((a, b) => a.sentence.length - b.sentence.length)
    .slice(0, 9);
}

export async function sentenceExamples(
  word: Vocabulary,
  parts: string[] = [],
): Promise<SentenceExample[]> {
  const [cached, corpus] = await Promise.all([
    db.sentences.where("wordIds").equals(word.id).toArray(),
    wordExamples(
      word.lemma,
      word.language,
      word.lemma,
      parts.length ? parts : dictionaryTagValues(word.meanings, "UPOS"),
      5,
    ),
  ]);
  const records = cached.filter(({ sentence }) => isCompleteExample(sentence));
  const tatoeba = corpus.examples
    .filter(({ context }) => isCompleteExample(context.sentence))
    .map(({ context }) => sentenceFromContext(word.language, context, word.id));
  const forms = new Set<string>();
  const otherIds = new Set<string>();
  for (const record of records)
    for (const { start, end, ids } of record.tokens)
      if (ids.includes(word.id)) forms.add(record.sentence.slice(start, end));
      else for (const id of ids) otherIds.add(id);
  const lemma = folded(word.lemma, word.language);
  const [analyses, vocabulary] = await Promise.all([
    analyzeWords(
      [...forms].filter((form) => folded(form, word.language) !== lemma),
      word.language,
    ),
    db.vocabulary.bulkGet([...otherIds]),
  ]);
  const known = new Set(
    vocabulary.flatMap((entry) =>
      entry?.known && entry.language === word.language ? [entry.id] : [],
    ),
  );
  const segmenter = new Intl.Segmenter(word.language, { granularity: "word" });
  const pools = [records, tatoeba].map((records, source) =>
    records
      .flatMap((record) => {
        const parts = [...segmenter.segment(record.sentence)].filter(
          (part) => part.isWordLike,
        );
        const length = parts.length;
        if (!length) return [];
        const target = record.tokens
          .flatMap(({ ids, start, end }) => {
            if (!ids.includes(word.id)) return [];
            const analyzed = analyses.get(record.sentence.slice(start, end));
            const rank = exampleFormRank(
              record.sentence,
              start,
              end,
              word.lemma,
              word.language,
              source === 1 ||
                (!!analyzed && folded(analyzed, word.language) === lemma),
            );
            return rank === undefined ? [] : [{ start, end, rank }];
          })
          .sort((a, b) => a.rank - b.rank || a.start - b.start)[0];
        if (!target) return [];
        const understood = record.tokens.filter(
          (token) =>
            token.ids.includes(word.id) ||
            token.ids.some((id) => known.has(id)),
        );
        const unknown = parts.filter(
          (part) =>
            !understood.some(
              (token) =>
                token.start < part.index + part.segment.length &&
                token.end > part.index,
            ),
        ).length;
        return [{ record, target, unknown, length }];
      })
      .sort(
        (a, b) =>
          Math.max(0, a.length - 12) - Math.max(0, b.length - 12) ||
          a.unknown - b.unknown ||
          a.length - b.length ||
          b.record.mined - a.record.mined,
      ),
  );
  // One entry per sentence: whitespace variants count as the same sentence,
  // and a mined one (it has its page, and the audio key) wins over a scan.
  const key = (sentence: string) => collapseWhitespace(sentence).text;
  const keys = new Set(pools.flat().map(({ record }) => key(record.sentence)));
  // A notice such as asbplayer's "Copied: <line>" repeats a listed line.
  const labelled = /^[\p{L}\p{M}]{1,20}:\s+(.+)$/u;
  const seen = new Set<string>();
  return pools
    .flat()
    .sort(
      (a, b) =>
        a.target.rank - b.target.rank ||
        Math.max(0, a.length - 12) - Math.max(0, b.length - 12) ||
        Number(!a.record.url) - Number(!b.record.url),
    )
    .filter(({ record }) => {
      const sentence = key(record.sentence);
      const inner = labelled.exec(sentence)?.[1];
      if (seen.has(sentence) || (inner && keys.has(inner))) return false;
      seen.add(sentence);
      return true;
    })
    .slice(0, 20)
    .map(({ record, target }) => {
      return {
        sentence: record.sentence,
        surface: record.sentence.slice(target.start, target.end),
        start: target.start,
        end: target.end,
        url: record.url,
        title: record.title,
        mined: record.mined,
        translation: record.translation,
        customTranslations: record.customTranslations,
      };
    });
}
