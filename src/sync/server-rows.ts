import { db } from "@/platform/database/db";
import {
  applyCollectionData,
  collectionFromOlderVersion,
  collectionRows,
  packCollection,
  readCollection,
  rowHash,
  rowsCollection,
  unpackCollection,
  writtenByOlderVersion,
  type CollectionData,
} from "@/sync/collection";
import type { CollectionBase } from "@/sync/model";

/**
 * Row-level changes for the SrsReader sync server. The server stores a
 * snapshot plus deltas; each device keeps the hash of every row as it last
 * synced it, so only rows that changed travel.
 */

export const serverOutgoingId = "server-outgoing";
export const serverHashesId = "server-base-hashes";

const oldDeltaFormat = "srs-reader-delta";
const deltaFormat = "srs-reader-delta-2";

type Delta = {
  format: typeof oldDeltaFormat | typeof deltaFormat;
  version: 1;
  put: [string, unknown][];
  delete: string[];
};
export type ServerOutgoing = {
  id: typeof serverOutgoingId;
  account?: string;
  generation: number;
  snapshot: boolean;
  empty: boolean;
  blob: Blob;
  hashes: Blob;
  object?: { id: string; size: number };
  base?: number;
};

const packHashes = (hashes: Map<string, string>) => packCollection([...hashes]);

async function rowHashes(rows: Map<string, unknown>) {
  const hashes = new Map<string, string>();
  for (const [key, row] of rows) hashes.set(key, rowHash(row));
  return hashes;
}

async function readServerHashes(account: string) {
  const stored = await db.syncMeta.get(serverHashesId);
  if (stored?.account !== account || !(stored.blob instanceof Blob))
    return new Map<string, string>();
  return new Map((await unpackCollection(stored.blob)) as [string, string][]);
}

/** Writes the delta (or snapshot) that brings the server to this device's state. */
export async function prepareServerChanges(
  generation: number,
  snapshot: boolean,
) {
  const data = await readCollection(generation);
  const rows = collectionRows(data);
  const hashes = await rowHashes(rows);
  const base = await db.syncMeta.get("collection-base");
  const previous =
    typeof base?.account === "string"
      ? await readServerHashes(base.account)
      : new Map<string, string>();
  let blob: Blob;
  let empty = false;
  if (snapshot) blob = await packCollection(data);
  else {
    const delta: Delta = {
      format: deltaFormat,
      version: 1,
      put: [...rows].filter(([key]) => previous.get(key) !== hashes.get(key)),
      delete: [...previous.keys()].filter((key) => !rows.has(key)),
    };
    empty = !delta.put.length && !delta.delete.length;
    blob = await packCollection(delta);
  }
  await db.syncMeta.put({
    id: serverOutgoingId,
    generation,
    snapshot,
    empty,
    blob,
    hashes: await packHashes(hashes),
  } satisfies ServerOutgoing);
}

/** Applies downloaded server objects, in order, over a snapshot or this device's rows. */
export async function applyServerCollection(
  sources: string[],
  fromSnapshot: boolean,
  base: CollectionBase,
  allowNewer: boolean,
) {
  const blobs: Blob[] = [];
  for (const id of sources) {
    const blob = (await db.syncMeta.get(id))?.blob;
    if (!(blob instanceof Blob)) throw new Error("sync_invalid_snapshot");
    blobs.push(blob);
  }
  let rows: Map<string, unknown>;
  let olderVersion = false;
  if (fromSnapshot) {
    const first = await unpackCollection(blobs.shift()!);
    olderVersion = collectionFromOlderVersion(first, allowNewer);
    rows = collectionRows(first as CollectionData);
  } else rows = collectionRows(await readCollection(base.generation));
  for (const blob of blobs) {
    const delta = (await unpackCollection(blob)) as Delta;
    if (writtenByOlderVersion(delta, oldDeltaFormat, deltaFormat, allowNewer))
      olderVersion = true;
    if (!Array.isArray(delta.put) || !Array.isArray(delta.delete))
      throw new Error("sync_invalid_snapshot");
    for (const key of delta.delete) rows.delete(key);
    for (const [key, row] of delta.put) rows.set(key, row);
  }
  const hashes = await packHashes(await rowHashes(rows));
  await applyCollectionData(
    rowsCollection(rows, olderVersion),
    base,
    allowNewer,
    () =>
      db.syncMeta.put({
        id: serverHashesId,
        account: base.account,
        blob: hashes,
      }),
  );
}
