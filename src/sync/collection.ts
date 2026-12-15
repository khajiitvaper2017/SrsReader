import { z } from "zod";
import { learningRowsSchema, validateLearningRows } from "@/backups/archive";
import { audioInfoSchema } from "@/audio/model";
import { assetId, cardAssetSchema } from "@/cards/model";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { defaults, settingsSchema } from "@/settings/model";
import { saveSettings } from "@/settings/store";
import { verbUpgradeId } from "@/srs/frequency-upgrade";
import { invalidateRwkv } from "@/srs/engines/rwkv/storage";
import { applyMediaList, prepareMedia } from "@/sync/media";
import { outgoingHashes, putSyncBatches } from "@/sync/metadata";
import { type CollectionBase, mediaKey } from "@/sync/model";
import { portableSettings, applyPortableSettings } from "@/sync/settings";
import {
  discardStagedAnkiMedia,
  localVersions,
  withoutSyncTracking,
} from "@/sync/tracking";
import { mediaHash } from "@/sync/transfer";
import Dexie, { type Table } from "dexie";

const mediaFields = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().nonnegative(),
  mime: z.string(),
});
// An older version asks the user before loading a newer name, because it drops
// the fields it does not know. Versions up to 0.4.3 refuse it. Rename it again
// when a later version adds fields an older one would lose.
const oldFormat = "srs-reader-collection";
export const collectionFormat = "srs-reader-collection-2";

/** Checks a downloaded format name; true when an older version wrote it. */
export function writtenByOlderVersion(
  value: unknown,
  older: string,
  current: string,
  allowNewer: boolean,
) {
  const format = (value as { format?: unknown } | null)?.format;
  if (format === current) return false;
  if (format === older) return true;
  if (typeof format !== "string" || !format.startsWith(`${older}-`))
    throw new Error("sync_invalid_snapshot");
  if (!allowNewer) throw new Error("sync_newer_version");
  return false;
}
export const collectionFromOlderVersion = (
  value: unknown,
  allowNewer: boolean,
) => writtenByOlderVersion(value, oldFormat, collectionFormat, allowNewer);

const schema = learningRowsSchema.extend({
  // Checked by writtenByOlderVersion.
  format: z.string(),
  version: z.literal(1),
  settings: z.record(z.string(), z.unknown()),
  media: z.array(
    z.discriminatedUnion("table", [
      mediaFields.extend({ table: z.literal("audio"), data: audioInfoSchema }),
      mediaFields.extend({
        table: z.literal("cardAssets"),
        data: cardAssetSchema
          .omit({ blob: true })
          .refine((row) => row.id === assetId(row.namespace, row.name)),
      }),
    ]),
  ),
});
const studyTables = [
  "vocabulary",
  "noteTypes",
  "notes",
  "cards",
  "decks",
  "sentences",
  "reviews",
  "ankiReviews",
] as const;
export const outgoingId = "collection-outgoing";
const studyStores = studyTables.map((name) => db[name]);
const readBatchSize = 500;

// Rows parsed from a download and rows written locally list keys in different orders.
function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([left], [right]) =>
            left < right ? -1 : 1,
          ),
        )
      : item,
  );
}

/** Matches a table to the downloaded rows, writing only rows that differ. */
async function applyRows<T extends { id: string }>(
  table: Table<T, string>,
  incoming: T[],
) {
  const ids = new Set(incoming.map((row) => row.id));
  const stale = (await table.toCollection().primaryKeys()).filter(
    (id) => !ids.has(id),
  );
  const changed: T[] = [];
  for (let offset = 0; offset < incoming.length; offset += readBatchSize) {
    const batch = incoming.slice(offset, offset + readBatchSize);
    const local = await table.bulkGet(batch.map((row) => row.id));
    batch.forEach((row, index) => {
      if (canonicalJson(local[index]) !== canonicalJson(row)) changed.push(row);
    });
  }
  // Removing changed rows first keeps unique indexes, such as the review
  // sequence, from colliding while rows are rewritten.
  const removed = [...stale, ...changed.map((row) => row.id)];
  // Inside the transaction, only await Dexie calls: an await that settles
  // without one (an empty batch helper) loses the transaction and commits it early.
  if (removed.length) await table.bulkDelete(removed);
  for (let offset = 0; offset < changed.length; offset += readBatchSize)
    await table.bulkPut(changed.slice(offset, offset + readBatchSize));
  return removed.length > 0;
}

export async function collectionIsEmpty() {
  for (const name of [...studyTables, "audio", "cardAssets"] as const)
    if (await db[name].count()) return false;
  return true;
}

export async function clearOutgoing() {
  await db.transaction("rw", db.syncMeta, async () => {
    await db.syncMeta.delete(outgoingId);
    await db.syncMeta.where("id").startsWith(outgoingHashes).delete();
  });
}

export async function readCollection(generation: number) {
  return srsWrite(async () => {
    await discardStagedAnkiMedia();
    await prepareMedia();
    return db.transaction(
      "r",
      [...studyStores, db.syncMedia, db.syncMeta, db.settings],
      async () => {
        if (generation !== (await localVersions()).generation)
          throw new Error("sync_collection_changed");
        const media = (await db.syncMedia.toArray()).map(({ item }) => {
          if (!item) throw new Error("sync_collection_changed");
          return item;
        });
        return {
          format: collectionFormat,
          version: 1 as const,
          settings: portableSettings(
            settingsSchema.parse(
              (await db.settings.get("main"))?.value ?? defaults,
            ),
          ),
          vocabulary: await db.vocabulary.toArray(),
          noteTypes: await db.noteTypes.toArray(),
          notes: await db.notes.toArray(),
          cards: await db.cards.toArray(),
          decks: await db.decks.toArray(),
          sentences: await db.sentences.toArray(),
          reviews: await db.reviews.toArray(),
          ankiReviews: await db.ankiReviews.toArray(),
          media,
        };
      },
    );
  });
}

export type CollectionData = Awaited<ReturnType<typeof readCollection>>;

export const packCollection = (data: unknown) =>
  new Response(
    new Blob([JSON.stringify(data)])
      .stream()
      .pipeThrough(new CompressionStream("gzip")),
  ).blob();

export async function unpackCollection(source: Blob) {
  const decoded = await new Response(
    source.stream().pipeThrough(new DecompressionStream("gzip")),
  ).text();
  return JSON.parse(decoded) as unknown;
}

const rowSeparator = "\u0000";

/** One entry per synced row: study rows, the media list and portable settings. */
export function collectionRows(data: CollectionData) {
  const rows = new Map<string, unknown>();
  for (const table of studyTables)
    for (const row of data[table] as { id: string }[])
      rows.set(table + rowSeparator + row.id, row);
  for (const item of data.media)
    rows.set("media" + rowSeparator + mediaKey(item.table, item.data.id), item);
  rows.set("settings" + rowSeparator + "main", data.settings);
  return rows;
}

export function rowsCollection(
  rows: Map<string, unknown>,
  olderVersion: boolean,
) {
  const data: Record<string, unknown> = {
    format: olderVersion ? oldFormat : collectionFormat,
    version: 1,
    settings: rows.get("settings" + rowSeparator + "main") ?? {},
    media: [],
  };
  for (const table of studyTables) data[table] = [];
  for (const [key, row] of rows) {
    const table = key.slice(0, key.indexOf(rowSeparator));
    if (table === "settings") continue;
    const list = data[table];
    if (!Array.isArray(list)) throw new Error("sync_invalid_snapshot");
    list.push(row);
  }
  return data;
}

/** A 53-bit hash of a row's canonical JSON, to find rows that changed. */
export function rowHash(row: unknown) {
  const text = canonicalJson(row);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export async function captureCollection(
  account: string,
  parents: string[],
  generation: number,
  mediaGeneration: number,
  includeMediaHashes: boolean,
) {
  const data = await readCollection(generation);
  const blob = await packCollection(data);
  const hash = await mediaHash(blob);
  await db.transaction("rw", db.syncMeta, async () => {
    await clearOutgoing();
    if (includeMediaHashes)
      await putSyncBatches(
        db.syncMeta,
        [...new Set(data.media.map(({ hash }) => hash))].map((hash) => ({
          id: outgoingHashes + hash,
        })),
      );
    await db.syncMeta.put({
      id: outgoingId,
      account,
      parents,
      generation,
      mediaGeneration,
      blob,
      hash,
      name: `collection.${crypto.randomUUID()}.json.gz`,
    });
  });
}

export async function applyCollection(
  source: Blob,
  hash: string,
  base: CollectionBase,
  allowNewer: boolean,
) {
  if ((await mediaHash(source)) !== hash)
    throw new Error("sync_invalid_snapshot");
  return applyCollectionData(await unpackCollection(source), base, allowNewer);
}

/** Replaces the local collection with `value`, writing only rows that differ. */
export async function applyCollectionData(
  value: unknown,
  base: CollectionBase | { generation: number },
  allowNewer: boolean,
  saveBase: () => Promise<unknown> = () => Promise.resolve(),
) {
  const olderVersion = collectionFromOlderVersion(value, allowNewer);
  const data = schema.parse(value);
  validateLearningRows(data);
  if (
    new Set(data.media.map((item) => mediaKey(item.table, item.data.id)))
      .size !== data.media.length
  )
    throw new Error("sync_invalid_media");
  await srsWrite(async () => {
    await discardStagedAnkiMedia();
    await prepareMedia();
    await db.transaction(
      "rw",
      [
        ...studyStores,
        db.syncMedia,
        db.audio,
        db.cardAssets,
        db.syncMeta,
        db.settings,
        db.dictionaries,
        db.srsMeta,
        db.rwkvMeta,
        db.rwkvCards,
        db.rwkvEntities,
      ],
      () =>
        withoutSyncTracking(async () => {
          if (base.generation !== (await localVersions()).generation)
            throw new Error("sync_collection_changed");
          const current = settingsSchema.parse(
            (await db.settings.get("main"))?.value ?? defaults,
          );
          const settings = await Dexie.waitFor(
            applyPortableSettings(current, data.settings),
          );
          let history = false;
          for (const table of studyTables) {
            // Dexie needs each concrete table's row type when writing a union of tables.
            const rows = db.table<(typeof data)[typeof table][number], string>(
              table,
            );
            const changed = await applyRows(rows, data[table]);
            if (changed && /^(cards|reviews|ankiReviews)$/.test(table))
              history = true;
          }
          await applyMediaList(data.media);
          await clearOutgoing();
          await saveSettings(settings);
          for (const [id, preference] of Object.entries(
            settings.dictionaryPreferences,
          ))
            await db.dictionaries.update(id, {
              enabled: preference.enabled,
              order: preference.order,
            });
          await db.srsMeta.put({
            id: "main",
            sequence: data.reviews.reduce(
              (max, row) => Math.max(max, row.sequence),
              0,
            ),
          });
          if (history) await invalidateRwkv();
          if ("id" in base) await db.syncMeta.put(base);
          // Its verbs may still share one card.
          if (olderVersion) await db.syncMeta.delete(verbUpgradeId);
          await saveBase();
        }),
    );
  });
}
