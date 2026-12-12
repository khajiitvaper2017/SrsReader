import { exampleWordLimit } from "@/examples/sentence-model";
import { db } from "@/platform/database/db";
import { compactInBatches } from "@/platform/database/compact";

const doneId = "sentences-compacted";
const batchSize = 500;

/**
 * Older scans stored every dictionary candidate on every token (dozens for a
 * pronoun), empty tokens for unmatched words, and whole page chunks. Keeps the
 * shown word per token, mined words, and example-length sentences only.
 */
export async function compactSentences() {
  if (await db.syncMeta.get(doneId)) return;
  const segmenters = new Map<string, Intl.Segmenter>();
  await compactInBatches(db.sentences, batchSize, async (rows) => {
    const removed: string[] = [];
    const changed = [];
    for (const row of rows) {
      const selected = new Set(row.selectedWordIds ?? []);
      if (!selected.size) {
        let words = segmenters.get(row.language);
        if (!words) {
          words = new Intl.Segmenter(row.language, { granularity: "word" });
          segmenters.set(row.language, words);
        }
        let count = 0;
        for (const word of words.segment(row.sentence))
          if (word.isWordLike && ++count > exampleWordLimit) break;
        if (count > exampleWordLimit) {
          removed.push(row.id);
          continue;
        }
      }
      const tokens = row.tokens.flatMap((token) => {
        const ids = [
          ...new Set([
            ...token.ids.filter((id) => selected.has(id)),
            ...token.ids.slice(0, 1),
          ]),
        ];
        return ids.length ? [{ ...token, ids }] : [];
      });
      const wordIds = [
        ...new Set([...tokens.flatMap((token) => token.ids), ...selected]),
      ];
      if (!wordIds.length) {
        removed.push(row.id);
        continue;
      }
      if (
        tokens.length !== row.tokens.length ||
        wordIds.length !== row.wordIds.length ||
        tokens.some(
          (token, index) => token.ids.length !== row.tokens[index]!.ids.length,
        )
      )
        changed.push({ ...row, tokens, wordIds });
    }
    if (removed.length) await db.sentences.bulkDelete(removed);
    if (changed.length) await db.sentences.bulkPut(changed);
  });
  await db.syncMeta.put({ id: doneId });
}
