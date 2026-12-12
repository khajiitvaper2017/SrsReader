import type { Dictionary, Entry, EntryMatch } from "@/dictionaries/model";
import { indexPhrases, type PhraseIndex } from "@/dictionaries/phrase-index";
import { folded, normalize } from "@/languages/text";
import { db } from "@/platform/database/db";

export type LookupEntry = Omit<Entry, "sequence"> & { defined: boolean };

// Count misses too. A long book can have thousands of unique spellings
// and a single common word can introduce thousands of phrases.
function rowCache<T>(limit: number, weight: (value: T) => number) {
  const rows = new Map<string, T>();
  let size = 0;
  return {
    get(key: string) {
      const hit = rows.get(key);
      if (hit !== undefined) {
        rows.delete(key);
        rows.set(key, hit);
      }
      return hit;
    },
    set(key: string, value: T) {
      const cost = weight(value) + 1;
      if (cost > limit || rows.has(key)) return;
      while (size + cost > limit) {
        const [oldest, evicted] = rows.entries().next().value!;
        rows.delete(oldest);
        size -= weight(evicted) + 1;
      }
      rows.set(key, value);
      size += cost;
    },
  };
}

const phraseRowsCache = (limit: number) =>
  rowCache<PhraseIndex>(limit, (index) => index.count);
let phraseCache = phraseRowsCache(50_000);

// Only immutable rows keyed by dictionary revision live across book
// batches. Saved vocabulary and contextual rankings are always read afresh.
export function miningLookupCache() {
  return {
    phrases: phraseRowsCache(100_000),
    entries: rowCache<EntryMatch[]>(40_000, (rows) => rows.length),
  };
}
export type MiningLookupCache = ReturnType<typeof miningLookupCache>;

export function clearPhraseCache() {
  phraseCache = phraseRowsCache(50_000);
}

// Keep result order identical on a mix of cache hits and misses.
async function readRows<T>(
  keys: string[][],
  cache: ReturnType<typeof rowCache<T>> | undefined,
  load: (keys: string[][]) => Promise<T[]>,
) {
  if (!cache) return load(keys);
  const rows: T[] = [];
  const misses = keys.flatMap((key, index) => {
    const id = JSON.stringify(key);
    const hit = cache.get(id);
    if (hit === undefined) return [{ id, key, index }];
    rows[index] = hit;
    return [];
  });
  if (misses.length) {
    const loaded = await load(misses.map((miss) => miss.key));
    for (const [i, { id, index }] of misses.entries()) {
      rows[index] = loaded[i]!;
      cache.set(id, loaded[i]!);
    }
  }
  return rows;
}

// Both index components are strings. IndexedDB orders them by UTF-16
// code units, so sort each dimension once before taking the product.
function revisionKeys(revisions: string[], words: string[]) {
  const sorted = [...words].sort();
  return [...revisions]
    .sort()
    .flatMap((revision) => sorted.map((word) => [revision, word]));
}

export async function lookupPhrases(
  revisions: string[],
  firstWords: string[],
  current = phraseCache,
) {
  const keys = revisionKeys(revisions, firstWords);
  let databaseRows = 0;
  const rows = await readRows(keys, current, async (missing) => {
    // The importer keys each phrase by revision + ":" + folded text.
    // Reading only these keys avoids fetching the same text again in the
    // full row, particularly for frequent first words.
    const loaded = await db.transaction("r", db.phrases, () =>
      Promise.all(
        missing.map((key) =>
          db.phrases.where("[revisionId+first]").equals(key).primaryKeys(),
        ),
      ),
    );
    const indexes: PhraseIndex[] = [];
    for (const [i, ids] of loaded.entries()) {
      databaseRows += ids.length;
      const prefix = missing[i]![0]! + ":";
      // Older backups can supply opaque primary keys.
      const texts = ids.every((id) => id.startsWith(prefix))
        ? ids.map((id) => id.slice(prefix.length))
        : (await db.phrases.bulkGet(ids)).flatMap((row) =>
            row ? [row.text] : [],
          );
      indexes.push(indexPhrases(texts));
    }
    return indexes;
  });
  const byFirst = new Map<string, PhraseIndex[]>();
  let phraseRows = 0;
  for (const [i, index] of rows.entries()) {
    if (!index.prefixes.size) continue;
    const first = keys[i]![1]!;
    const indexes = byFirst.get(first) ?? [];
    indexes.push(index);
    byFirst.set(first, indexes);
    phraseRows += index.count;
  }
  return { byFirst, phraseRows, databaseRows };
}

export async function fetchTerms(
  terms: string[],
  dictionaries: Dictionary[],
  language: string,
  withDefinitions: boolean,
  cache?: MiningLookupCache,
) {
  const keys = [...new Set(terms.map((t) => folded(t, language)))];
  const indexKeys = revisionKeys(
    dictionaries.map((d) => d.revisionId),
    keys,
  );
  const rows = withDefinitions
    ? await db.transaction("r", db.entries, () =>
        Promise.all(
          indexKeys.map((key) =>
            db.entries.where("[revisionId+folded]").equals(key).toArray(),
          ),
        ),
      )
    : await readRows(indexKeys, cache?.entries, (missing) =>
        db.transaction("r", db.entryMatches, () =>
          Promise.all(
            missing.map((key) =>
              db.entryMatches
                .where("[revisionId+folded]")
                .equals(key)
                .toArray(),
            ),
          ),
        ),
      );
  const entries: LookupEntry[] = rows.flat().map((entry) =>
    "defined" in entry
      ? entry
      : {
          ...entry,
          defined: entry.definitions.some(
            (definition) => !Array.isArray(definition),
          ),
        },
  );
  const groups = new Map<string, LookupEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.folded) || [];
    group.push(entry);
    groups.set(entry.folded, group);
  }
  return new Map(
    terms.map((term) => {
      const key = normalize(term);
      const rows = groups.get(folded(key, language)) || [];
      if (language === "de") {
        const exact = rows.filter((entry) => entry.key === key);
        if (exact.length) return [key, exact];
      }
      return [key, rows];
    }),
  );
}
