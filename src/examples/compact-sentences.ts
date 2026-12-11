import { exampleWordLimit } from "@/examples/sentence-model";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";

const doneId = "sentences-compacted";
const batchSize = 500;

/**
 * Older scans stored every dictionary candidate on every token (dozens for a
 * pronoun), empty tokens for unmatched words, and whole page chunks. Keeps the
 * shown word per token, mined words, and example-length sentences only.
 */
export async function compactSentences() {
  if (await db.syncMeta.get(doneId)) return;
  const keys = await db.sentences.toCollection().primaryKeys();
  for (let start = 0; start < keys.length; start += batchSize)
    await srsWrite(() =>
      db.transaction("rw", db.sentences, async () => {
        const rows = (
          await db.sentences.bulkGet(keys.slice(start, start + batchSize))
        ).filter((row) => !!row);
        const removed: string[] = [];
        const changed = [];
        for (const row of rows) {
          const selected = new Set(row.selectedWordIds ?? []);
          const words = new Intl.Segmenter(row.language, {
            granularity: "word",
          });
          const wordCount = [...words.segment(row.sentence)].filter(
            (word) => word.isWordLike,
          ).length;
          if (!selected.size && wordCount > exampleWordLimit) {
            removed.push(row.id);
            continue;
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
              (token, index) =>
                token.ids.length !== row.tokens[index]!.ids.length,
            )
          )
            changed.push({ ...row, tokens, wordIds });
        }
        if (removed.length) await db.sentences.bulkDelete(removed);
        if (changed.length) await db.sentences.bulkPut(changed);
      }),
    );
  await db.syncMeta.put({ id: doneId });
}
