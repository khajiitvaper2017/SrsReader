import { notify } from "@/background/events";
import { db } from "@/platform/database/db";
import {
  deleteFile,
  discardDriveUpload,
  downloadFile,
  driveTransferSignal,
  uploadFile,
  type DriveFile,
} from "@/sync/drive";
import { readDriveFiles, saveDriveFiles } from "@/sync/drive-index";
import { clearOutgoing, outgoingId } from "@/sync/collection";
import { cleanupMedia, contentPrefix, uploadPrefix } from "@/sync/media";
import { outgoingHashes, putSyncBatches } from "@/sync/metadata";
import { transferConcurrently } from "@/sync/concurrency";
import {
  batchMedia,
  createMediaDownloader,
  mediaBundleName,
  mediaHashes,
  packMediaBundle,
} from "@/sync/media-bundles";
import type { SyncDecision, SyncStorage } from "@/sync/model";
import type { PackedSync } from "@/sync/processing";
import {
  applyDownload,
  decisionId,
  localCollection,
  newerCopy,
  type SyncRun,
} from "@/sync/run";
import { localVersions } from "@/sync/tracking";

export function driveStorageUsage(files: DriveFile[]): SyncStorage {
  let bytes: number | null = 0;
  for (const file of files) {
    const raw = file.quotaBytesUsed ?? file.size;
    const size =
      typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(size) || !Number.isSafeInteger(bytes + size)) {
      bytes = null;
      break;
    }
    bytes += size;
  }
  return { bytes, files: files.length, updated: Date.now() };
}
const collectionKind = "collection";

type SavedDecision = SyncDecision & { id: typeof decisionId; name: string };
const collectionProperties = (hash: string) => ({
  srsKind: collectionKind,
  hash,
});

function supersededBy(file: DriveFile) {
  let ids: unknown;
  try {
    ids = JSON.parse(file.description ?? "[]");
  } catch {
    throw new Error("sync_invalid_snapshot");
  }
  if (
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== "string" || id === file.id)
  )
    throw new Error("sync_invalid_snapshot");
  return ids as string[];
}

function collectionHeads(copies: DriveFile[]) {
  const replaced = new Set(copies.flatMap(supersededBy));
  const heads = copies.filter(({ id }) => !replaced.has(id));
  if (copies.length && !heads.length) throw new Error("sync_invalid_snapshot");
  return { heads, replaced };
}

function mediaFiles(files: DriveFile[]) {
  const indexed = new Map<string, DriveFile>();
  for (const file of files)
    for (const hash of mediaHashes(file)) indexed.set(hash, file);
  return indexed;
}

async function transferMedia(
  run: SyncRun,
  account: string,
  files: DriveFile[],
) {
  const uploads = await db.syncMeta
    .where("id")
    .startsWith(uploadPrefix)
    .primaryKeys();
  const missing = await db.syncMedia.where("missing").equals(1).count();
  if (!uploads.length && !missing) return;
  const existing = mediaFiles(files);
  const toUpload: [string, Blob][] = [];
  for (const key of uploads) {
    const hash = key.slice(uploadPrefix.length);
    if (existing.has(hash)) {
      await db.syncMeta.delete(key);
      continue;
    }
    const blob = (await db.syncMeta.get(contentPrefix + hash))?.blob;
    if (!(blob instanceof Blob)) throw new Error("sync_invalid_media");
    toUpload.push([hash, blob]);
  }
  if (toUpload.length) {
    await run.report("media", 0, toUpload.length);
    let done = 0;
    await transferConcurrently(batchMedia(toUpload), async (batch) => {
      run.checkCancelled();
      const [hash, blob] = batch[0]!;
      const file =
        batch.length === 1
          ? await uploadFile(
              `media.${hash}`,
              blob,
              { srsKind: "media", hash },
              account,
            )
          : await uploadFile(
              await mediaBundleName(batch),
              await packMediaBundle(batch, driveTransferSignal()),
              {
                srsKind: "media-bundle",
                ...Object.fromEntries(batch.map(([hash]) => [`m${hash}`, "1"])),
              },
              account,
            );
      for (const [hash] of batch) existing.set(hash, file);
      files.push(file);
      // Persist confirmed uploads before dropping their retry markers.
      done += batch.length;
      await run.report("media", done, toUpload.length);
    });
    await saveDriveFiles(account, files);
    await db.syncMeta.bulkDelete(toUpload.map(([hash]) => uploadPrefix + hash));
  }
  if (missing) {
    const download = createMediaDownloader(account, driveTransferSignal());
    await run.processWork({ action: "media" }, (hash) => {
      const file = existing.get(hash);
      return file ? download(file, hash) : Promise.resolve(undefined);
    });
  }
}

async function acknowledgeUpload(
  outgoing: PackedSync,
  file: DriveFile,
  files: DriveFile[],
) {
  const hashes = await db.syncMeta
    .where("id")
    .startsWith(outgoingHashes)
    .primaryKeys();
  const existing = hashes.length
    ? mediaFiles(files)
    : new Map<string, DriveFile>();
  await db.transaction("rw", db.syncMeta, async () => {
    const uploads = [];
    for (const key of hashes) {
      const hash = key.slice(outgoingHashes.length);
      if (
        !existing.has(hash) &&
        (await db.syncMeta
          .where("id")
          .equals(contentPrefix + hash)
          .count())
      )
        uploads.push({ id: uploadPrefix + hash });
    }
    await putSyncBatches(db.syncMeta, uploads);
    await db.syncMeta.put({
      id: "collection-base",
      account: outgoing.account,
      file: file.id,
      hash: outgoing.hash,
      generation: outgoing.generation,
      mediaGeneration: outgoing.mediaGeneration,
    });
    await clearOutgoing();
  });
}

async function publishCollection(
  run: SyncRun,
  outgoing: PackedSync,
  files: DriveFile[],
) {
  await run.report("upload", 0, 1);
  const file = await uploadFile(
    outgoing.name,
    outgoing.blob,
    collectionProperties(outgoing.hash),
    outgoing.account,
    JSON.stringify(outgoing.parents),
  );
  files.push(file);
  await saveDriveFiles(outgoing.account, files);
  await run.report("upload", 1, 1);
  return file;
}

export async function synchronizeDrive(
  run: SyncRun,
  account: string,
  decision?: SyncDecision,
): Promise<void> {
  await run.report("check", 0, 0);
  const files = await readDriveFiles(account);
  run.checkCancelled();
  run.setStorage(driveStorageUsage(files));
  let outgoing = (await db.syncMeta.get(outgoingId)) as PackedSync | undefined;
  if (outgoing?.account === account) {
    const committed = files.find(
      (file) =>
        file.name === outgoing!.name &&
        file.appProperties?.srsKind === collectionKind &&
        file.appProperties.hash === outgoing!.hash &&
        file.description === JSON.stringify(outgoing!.parents) &&
        file.size === String(outgoing!.blob.size),
    );
    if (committed) {
      await acknowledgeUpload(outgoing, committed, files);
      outgoing = undefined;
    }
  }
  const copies = files.filter(
    (file) => file.appProperties?.srsKind === collectionKind,
  );
  const { heads, replaced } = collectionHeads(copies);
  const {
    base: current,
    generation,
    mediaGeneration,
    empty,
    dirty,
  } = await localCollection(account);
  const parents = copies.map(({ id }) => id).sort();
  const head = heads[0];
  const headHash = head?.appProperties?.hash;
  // A cloud conflict winner can be republished with identical bytes under a new Drive ID.
  const matchesBase =
    !!current &&
    !!head &&
    (head.id === current.file || (!!headHash && headHash === current.hash));
  const newerId = await newerCopy(account);
  const newer = heads.some(({ id }) => id === newerId);
  const conflict =
    heads.length > 1 || (!!head && dirty && !matchesBase) || newer;
  const canUpload = !empty;
  const token = JSON.stringify([account, generation, conflict, parents, newer]);
  let saved = (await db.syncMeta.get(decisionId)) as SavedDecision | undefined;
  if (saved && saved.token !== token) {
    await db.syncMeta.delete(decisionId);
    saved = undefined;
  }
  const requested = decision ?? saved;
  if (
    conflict &&
    (requested?.token !== token ||
      !(requested.keep === "local"
        ? canUpload
        : heads.some(({ id }) => id === requested.keep)))
  ) {
    run.setChoice({
      token,
      canUpload,
      newer,
      copies: heads.map(({ id, createdTime }) => ({
        id,
        created: createdTime,
      })),
    });
    return;
  }
  if (!conflict && decision) {
    run.setChoice(null);
    return;
  }
  if (conflict && requested && saved?.keep !== requested.keep) {
    // Reuse the same publication name if resolving a conflict is interrupted.
    saved = {
      id: decisionId,
      token: requested.token,
      keep: requested.keep,
      name: `collection.${crypto.randomUUID()}.json.gz`,
    };
    await db.syncMeta.put(saved);
  }
  run.setChoice(null);

  const selected = conflict ? heads.find(({ id }) => id === saved?.keep) : head;
  const uploadLocal = conflict ? saved?.keep === "local" : dirty;
  const remove = new Set(replaced);
  if (uploadLocal) {
    if (
      !outgoing ||
      outgoing.account !== account ||
      outgoing.generation !== generation ||
      JSON.stringify(outgoing.parents) !== JSON.stringify(parents)
    ) {
      if (outgoing) await discardDriveUpload(outgoing.account, outgoing.name);
      await run.report("prepare", 0, 0);
      await run.processWork({
        action: "capture",
        account,
        generation,
        parents,
        mediaGeneration,
        includeMediaHashes:
          !matchesBase || mediaGeneration !== current?.mediaGeneration,
      });
      outgoing = (await db.syncMeta.get(outgoingId)) as PackedSync;
    }
    if (generation !== (await localVersions()).generation)
      throw new Error("sync_collection_changed");
    const matching =
      heads.length === 1 && headHash === outgoing.hash ? head : undefined;
    if (matching) await discardDriveUpload(outgoing.account, outgoing.name);
    const file = matching ?? (await publishCollection(run, outgoing, files));
    await acknowledgeUpload(outgoing, file, files);
    for (const id of parents) if (id !== file.id) remove.add(id);
  } else if (selected && (!matchesBase || conflict)) {
    const hash = selected.appProperties?.hash;
    if (!hash || !/^[a-f0-9]{64}$/.test(hash))
      throw new Error("sync_invalid_snapshot");
    await run.report("download", 0, 0, "bytes");
    const blob = await downloadFile(selected.id, account, (done, total) => {
      void run.report("download", done, total, "bytes").catch(console.warn);
    });
    const source = "sync-work-collection";
    await db.syncMeta.put({ id: source, blob });
    await run.report("apply", 0, 0);
    const loaded = await applyDownload(run, {
      action: "apply",
      source,
      hash,
      allowNewer: selected.id === newerId,
      base: {
        id: "collection-base",
        account,
        file: selected.id,
        hash,
        generation,
        mediaGeneration,
      },
    });
    // Checks again, now asking about the newer copy.
    if (!loaded) return synchronizeDrive(run, account);
    if (outgoing) await discardDriveUpload(outgoing.account, outgoing.name);
    await notify();
    await notify(undefined, "settings");
    if (heads.length > 1 && saved) {
      const pinned = await publishCollection(
        run,
        {
          id: outgoingId,
          account,
          parents,
          generation,
          mediaGeneration,
          hash,
          blob,
          name: saved.name,
        },
        files,
      );
      await db.syncMeta.put({
        id: "collection-base",
        account,
        file: pinned.id,
        hash,
        generation,
        mediaGeneration,
      });
      for (const id of parents) remove.add(id);
    }
    await run.processWork({ action: "rebuild" });
  }

  const obsolete = copies.filter(({ id }) => remove.has(id));
  for (const file of obsolete) {
    run.checkCancelled();
    await deleteFile(file.id, account);
    files.splice(files.indexOf(file), 1);
  }
  if (obsolete.length) await saveDriveFiles(account, files);
  await transferMedia(run, account, files);

  await cleanupMedia();
  run.setStorage(driveStorageUsage(files));
  await run.complete();
}
