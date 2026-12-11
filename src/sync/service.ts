import { browser } from "wxt/browser";
import { broadcast, notify } from "@/background/events";
import {
  cancelSyncProcessing,
  processSync,
  retainSyncHost,
} from "@/imports/commands";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { t } from "@/shared/i18n/i18n";
import {
  authStatus,
  cancelGoogle,
  connectGoogle,
  disconnectGoogle,
  initializeAuth,
} from "@/sync/auth";
import {
  cancelDriveTransfers,
  clearDriveUploads,
  deleteFile,
  discardDriveUpload,
  downloadFile,
  driveTransferSignal,
  listFiles,
  uploadFile,
  type DriveFile,
} from "@/sync/drive";
import { readDriveFiles, saveDriveFiles } from "@/sync/drive-index";
import {
  clearOutgoing,
  collectionIsEmpty,
  outgoingId,
} from "@/sync/collection";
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
import {
  type CollectionBase,
  type SyncChoice,
  type SyncDecision,
  type SyncProgress,
  type SyncStatus,
  type SyncStorage,
  type SyncTransferState,
} from "@/sync/model";
import { isLargeValueReadError, type PackedSync } from "@/sync/processing";
import {
  cancelServerTransfers,
  commitObject,
  deleteServerCollection,
  downloadMedia,
  downloadObject,
  mediaBatches,
  missingMedia,
  serverLogin,
  serverLogout,
  serverSession,
  serverState,
  serverUrl,
  uploadMedia,
  uploadObject,
  type ServerObject,
} from "@/sync/server";
import {
  serverHashesId,
  serverOutgoingId,
  type ServerOutgoing,
} from "@/sync/server-rows";
import { localVersions, withoutSyncTracking } from "@/sync/tracking";
import { reviewSyncLock } from "@/sync/contracts";

const storageKey = "syncTransfer";
const periodicAlarm = "srs-reader-sync";
const editAlarm = "srs-reader-sync-edits";
const retryAlarm = "srs-reader-sync-retry";
const emptyTransfer = (): SyncTransferState => ({
  provider: "google",
  account: null,
  automatic: true,
  lastSuccess: null,
  error: null,
  authorizationRequired: false,
  failures: 0,
  authFailures: 0,
  retryAt: 0,
  storage: null,
});
// Silent renewal can fail briefly (startup, offline, a stale Chrome token).
// Background syncs retry before asking the user to sign in again.
const silentAuthAttempts = 4;
let transfer = emptyTransfer();
let initialized: Promise<void> | undefined;
let active: Promise<void> | undefined;
let storageRequest: Promise<void> | undefined;
let connecting = false;
let disconnecting = false;
let cancelled = false;
let progress: SyncProgress | null = null;
let lastProgressReport = 0;
let started = false;
let stateWrites = Promise.resolve();
let pending = 0;
let choice: SyncChoice | null = null;
let mediaPending = false;
let retainedHost: ReturnType<typeof retainSyncHost> | undefined;

async function refreshPending() {
  const base = await db.syncMeta.get("collection-base");
  pending = Number(
    (await localVersions()).generation !==
      (base?.account === transfer.account ? (base?.generation ?? 0) : 0),
  );
  mediaPending = Boolean(
    (await db.syncMedia.where("missing").equals(1).count()) ||
    (await db.syncMeta.where("id").startsWith(uploadPrefix).count()),
  );
}

async function changed() {
  await broadcast({ event: "changed", scope: "sync" });
}
async function persist() {
  const value = structuredClone(transfer);
  stateWrites = stateWrites
    .catch(() => {})
    .then(() => browser.storage.local.set({ [storageKey]: value }));
  await stateWrites;
  await changed();
}
async function initialize() {
  initialized ??= (async () => {
    const stored = (await browser.storage.local.get(storageKey))[storageKey] as
      Partial<SyncTransferState> | undefined;
    transfer = {
      ...emptyTransfer(),
      ...Object.fromEntries(
        Object.entries(stored ?? {}).filter(([key]) =>
          Object.hasOwn(transfer, key),
        ),
      ),
    };
    initializeAuth();
  })();
  await initialized;
}
function checkCancelled() {
  if (cancelled)
    throw Object.assign(new Error(t("sync_cancelled")), {
      code: "SYNC_AUTH_CANCELLED",
    });
}
async function report(
  phase: SyncProgress["phase"],
  done: number,
  total: number,
  unit?: SyncProgress["unit"],
) {
  const now = performance.now();
  const announce =
    progress?.phase !== phase ||
    done === total ||
    now - lastProgressReport >= 100;
  progress = { phase, done, total, unit };
  if (announce) {
    lastProgressReport = now;
    await changed();
  }
}
async function processWork(
  request: Parameters<typeof processSync>[0],
  loadMedia?: Parameters<typeof processSync>[2],
) {
  checkCancelled();
  await (retainedHost ??= retainSyncHost());
  checkCancelled();
  await processSync(
    request,
    (value) => {
      void report(value.phase, value.done, value.total, value.unit).catch(
        console.warn,
      );
    },
    loadMedia,
  );
  checkCancelled();
}
function errorCode(error: unknown) {
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  )
    return error.code;
  return error instanceof Error ? error.message : String(error);
}
function driveStorageUsage(files: DriveFile[]): SyncStorage {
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
async function bindAccount(account: string, provider = transfer.provider) {
  if (transfer.account === account && transfer.provider === provider) return;
  await clearOutgoing();
  await clearDriveUploads();
  await db.syncMeta.where("id").startsWith(uploadPrefix).delete();
  await db.syncMeta.delete(serverOutgoingId);
  choice = null;
  transfer = {
    ...emptyTransfer(),
    account,
    provider,
    automatic: transfer.automatic,
  };
  await persist();
}

/** The connected account of the selected provider. */
async function currentAccount() {
  if (transfer.provider !== "server") return (await authStatus()).account;
  const session = await serverSession();
  return session
    ? { id: `server:${session.username}`, email: session.username }
    : null;
}

async function assertAccount() {
  const auth = await authStatus();
  if (!auth.account)
    throw Object.assign(new Error(t("sync_auth_required")), {
      code: "SYNC_AUTH_REQUIRED",
    });
  if (transfer.account !== auth.account.id)
    throw Object.assign(new Error(t("sync_account_changed")), {
      code: "SYNC_ACCOUNT_CHANGED",
    });
  return auth.account;
}
const collectionKind = "collection";
const decisionId = "collection-decision";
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

async function transferMedia(account: string, files: DriveFile[]) {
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
    await report("media", 0, toUpload.length);
    let done = 0;
    await transferConcurrently(batchMedia(toUpload), async (batch) => {
      checkCancelled();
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
      await report("media", done, toUpload.length);
    });
    await saveDriveFiles(account, files);
    await db.syncMeta.bulkDelete(toUpload.map(([hash]) => uploadPrefix + hash));
  }
  if (missing) {
    const download = createMediaDownloader(account, driveTransferSignal());
    await processWork({ action: "media" }, (hash) => {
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

async function publishCollection(outgoing: PackedSync, files: DriveFile[]) {
  await report("upload", 0, 1);
  const file = await uploadFile(
    outgoing.name,
    outgoing.blob,
    collectionProperties(outgoing.hash),
    outgoing.account,
    JSON.stringify(outgoing.parents),
  );
  files.push(file);
  await saveDriveFiles(outgoing.account, files);
  await report("upload", 1, 1);
  return file;
}

async function synchronize(decision?: SyncDecision) {
  const account = (await assertAccount()).id;
  await report("check", 0, 0);
  const files = await readDriveFiles(account);
  checkCancelled();
  transfer.storage = driveStorageUsage(files);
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
  const base = (await db.syncMeta.get("collection-base")) as
    CollectionBase | undefined;
  const { generation, mediaGeneration } = await localVersions();
  const current = base?.account === account ? base : undefined;
  const empty = !current && generation === 0 && (await collectionIsEmpty());
  const dirty = current ? generation !== current.generation : !empty;
  const parents = copies.map(({ id }) => id).sort();
  const head = heads[0];
  const headHash = head?.appProperties?.hash;
  // A cloud conflict winner can be republished with identical bytes under a new Drive ID.
  const matchesBase =
    !!current &&
    !!head &&
    (head.id === current.file || (!!headHash && headHash === current.hash));
  const conflict = heads.length > 1 || (!!head && dirty && !matchesBase);
  const canUpload = !empty;
  const token = JSON.stringify([account, generation, conflict, parents]);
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
    choice = {
      token,
      canUpload,
      copies: heads.map(({ id, createdTime }) => ({
        id,
        created: createdTime,
      })),
    };
    return;
  }
  if (!conflict && decision) {
    choice = null;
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
  choice = null;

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
      await report("prepare", 0, 0);
      await processWork({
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
    const file = matching ?? (await publishCollection(outgoing, files));
    await acknowledgeUpload(outgoing, file, files);
    for (const id of parents) if (id !== file.id) remove.add(id);
  } else if (selected && (!matchesBase || conflict)) {
    const hash = selected.appProperties?.hash;
    if (!hash || !/^[a-f0-9]{64}$/.test(hash))
      throw new Error("sync_invalid_snapshot");
    await report("download", 0, 0, "bytes");
    const blob = await downloadFile(selected.id, account, (done, total) => {
      void report("download", done, total, "bytes").catch(console.warn);
    });
    const source = "sync-work-collection";
    await db.syncMeta.put({ id: source, blob });
    await report("apply", 0, 0);
    await processWork({
      action: "apply",
      source,
      hash,
      base: {
        id: "collection-base",
        account,
        file: selected.id,
        hash,
        generation,
        mediaGeneration,
      },
    });
    if (outgoing) await discardDriveUpload(outgoing.account, outgoing.name);
    await notify();
    await notify(undefined, "settings");
    if (heads.length > 1 && saved) {
      const pinned = await publishCollection(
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
    await processWork({ action: "rebuild" });
  }

  const obsolete = copies.filter(({ id }) => remove.has(id));
  for (const file of obsolete) {
    checkCancelled();
    await deleteFile(file.id, account);
    files.splice(files.indexOf(file), 1);
  }
  if (obsolete.length) await saveDriveFiles(account, files);
  await transferMedia(account, files);
  await cleanupMedia();
  await db.syncMeta.delete(decisionId);
  transfer.lastSuccess = Date.now();
  transfer.storage = driveStorageUsage(files);
  transfer.failures = 0;
  transfer.authFailures = 0;
  transfer.retryAt = 0;
  transfer.error = null;
  transfer.authorizationRequired = false;
  await browser.alarms.clear(retryAlarm);
  await persist();
}

async function recordFailure(error: unknown, background = false) {
  const code = errorCode(error);
  const status =
    error instanceof Error && "status" in error ? Number(error.status) : 0;
  const userAction = [
    "SYNC_AUTH_SCOPE",
    "SYNC_ACCOUNT_CHANGED",
    "SYNC_PERMISSION_REQUIRED",
  ].includes(code);
  const renewalFailed = status === 401 || code === "SYNC_AUTH_REQUIRED";
  if (renewalFailed && background) transfer.authFailures++;
  const retryAuth =
    renewalFailed && background && transfer.authFailures < silentAuthAttempts;
  transfer.authorizationRequired = userAction || (renewalFailed && !retryAuth);
  const temporary =
    retryAuth ||
    code === "SYNC_NETWORK" ||
    isLargeValueReadError(error) ||
    error instanceof TypeError ||
    (error instanceof Error &&
      "temporary" in error &&
      error.temporary === true) ||
    status === 408 ||
    status === 429 ||
    status >= 500;
  const retrying =
    temporary &&
    !transfer.authorizationRequired &&
    (transfer.automatic || retryAuth) &&
    !cancelled;
  // A background sync that retries on its own shows no error: pressing Sync
  // would only have done the same. Manual syncs still report failures.
  if (!retryAuth && !(background && retrying)) transfer.error = code;
  if (retrying) {
    transfer.failures++;
    const retryAfter =
      error instanceof Error && "retryAfter" in error
        ? Number(error.retryAfter) || 0
        : 0;
    transfer.retryAt =
      Date.now() +
      Math.max(
        retryAfter,
        Math.min(300_000, 1000 * 2 ** Math.min(transfer.failures, 9)),
      );
    await browser.alarms.create(retryAlarm, { when: transfer.retryAt });
  }
  await persist();
  return temporary;
}
export async function syncStatus(): Promise<SyncStatus> {
  await initialize();
  const auth = await authStatus();
  const server = transfer.provider === "server";
  const account = server ? await currentAccount() : auth.account;
  return {
    provider: transfer.provider,
    serverConfigured: !!serverUrl,
    configured: server ? !!serverUrl : auth.configured,
    connected: account !== null,
    account,
    automatic: transfer.automatic,
    lastSuccess: transfer.lastSuccess,
    pending,
    choice,
    mediaPending,
    progress,
    error: transfer.error,
    authorizationRequired:
      transfer.authorizationRequired || (!server && auth.authorizationRequired),
    storage:
      !server && auth.account?.id === transfer.account
        ? transfer.storage
        : null,
    running: !!active || !!storageRequest || connecting || disconnecting,
  };
}
export async function refreshSyncStorage() {
  await initialize();
  if (active) return active;
  if (storageRequest) return storageRequest;
  if (
    connecting ||
    disconnecting ||
    transfer.retryAt > Date.now() ||
    transfer.provider === "server"
  )
    return;
  cancelled = false;
  storageRequest = navigator.locks.request(
    "srs-reader-google-sync",
    async () => {
      try {
        const account = await assertAccount();
        await report("storage", 0, 0);
        const files = await readDriveFiles(account.id);
        checkCancelled();
        await assertAccount();
        transfer.storage = driveStorageUsage(files);
        transfer.authFailures = 0;
        if (transfer.authorizationRequired) {
          transfer.authorizationRequired = false;
          transfer.error = null;
        }
        await persist();
      } catch (error) {
        await recordFailure(error, true);
        throw error;
      }
    },
  );
  try {
    await storageRequest;
  } finally {
    storageRequest = undefined;
    progress = null;
    await changed();
  }
}
export async function syncNow(decision?: SyncDecision, background = false) {
  await initialize();
  if (storageRequest) await storageRequest.catch(() => {});
  if (active) return active;
  if (connecting || disconnecting) return;
  cancelled = false;
  active = navigator.locks.request("srs-reader-google-sync", async () => {
    try {
      transfer.error = null;
      transfer.authorizationRequired = false;
      await changed();
      const run =
        transfer.provider === "server" ? synchronizeServer : synchronize;
      try {
        await run(decision);
      } catch (error) {
        if (errorCode(error) !== "sync_collection_changed") throw error;
        await run({ token: "", keep: "" });
      }
    } catch (error) {
      const retryable = await recordFailure(error, background);
      if (!retryable && !cancelled && !transfer.authorizationRequired)
        await db.syncMeta.delete(decisionId);
      throw error;
    } finally {
      progress = null;
      const release = await retainedHost?.catch(() => undefined);
      retainedHost = undefined;
      release?.();
      await db.syncMeta.where("id").startsWith("sync-work-").delete();
      await refreshPending();
    }
  });
  try {
    await active;
  } finally {
    active = undefined;
    await changed();
    if (!cancelled && !transfer.authorizationRequired && !choice && pending > 0)
      await scheduleEdits();
  }
}
export async function connectSync(replaceAccount = false) {
  await initialize();
  if (connecting || disconnecting || active || storageRequest) return;
  connecting = true;
  cancelled = false;
  await changed();
  try {
    const account = await connectGoogle(replaceAccount);
    checkCancelled();
    await bindAccount(account.id, "google");
    transfer.authorizationRequired = false;
    transfer.error = null;
    transfer.failures = 0;
    transfer.authFailures = 0;
    transfer.retryAt = 0;
    await persist();
  } catch (error) {
    await recordFailure(error);
    throw error;
  } finally {
    connecting = false;
    await changed();
  }
  await syncNow();
}
export async function cancelSync() {
  cancelled = true;
  cancelDriveTransfers();
  cancelServerTransfers();
  await cancelSyncProcessing();
  await cancelGoogle();
  if (active) await active.catch(() => {});
  if (storageRequest) await storageRequest.catch(() => {});
  progress = null;
  await changed();
}
export async function disconnectSync() {
  await initialize();
  if (disconnecting) return;
  disconnecting = true;
  try {
    await cancelSync();
    if (transfer.provider === "server") await serverLogout();
    else await disconnectGoogle();
    choice = null;
    await clearDriveUploads();
    transfer.error = null;
    transfer.authorizationRequired = false;
    transfer.failures = 0;
    transfer.retryAt = 0;
    await browser.alarms.clear(editAlarm);
    await browser.alarms.clear(retryAlarm);
    await persist();
  } finally {
    disconnecting = false;
    await changed();
  }
}
export async function resetDrivePreview(account: string) {
  return driveStorageUsage(
    await listFiles(account, AbortSignal.timeout(10_000)),
  );
}

export async function resetExtension(confirmedAccount: string | null) {
  await initialize();
  if (connecting || disconnecting || active || storageRequest)
    throw new Error(t("reset_extension_sync_busy"));
  disconnecting = true;
  try {
    await srsWrite(async () => {
      if ((await db.importTasks.get("current"))?.status === "running")
        throw new Error(t("reset_extension_import_busy"));
      if (transfer.provider === "server") {
        const account = await currentAccount();
        if ((account?.id ?? null) !== confirmedAccount)
          throw new Error(t("reset_extension_account_changed"));
        if (account) {
          transfer.automatic = false;
          await persist();
          await deleteServerCollection();
          await serverLogout();
        }
      }
      const auth = await authStatus();
      if (transfer.provider !== "server") {
        if ((auth.account?.id ?? null) !== confirmedAccount)
          throw new Error(t("reset_extension_account_changed"));
        if (!auth.account && (auth.boundAccount || transfer.account))
          throw new Error(t("reset_extension_reconnect"));
      }
      if (transfer.provider !== "server" && auth.account) {
        // A partial Drive wipe must not prompt the automatic uploader to refill it.
        transfer.automatic = false;
        await persist();
        const { id } = auth.account;
        await transferConcurrently(await listFiles(id), (file) =>
          deleteFile(file.id, id),
        );
      }
      await clearDriveUploads();
      for (const name of await caches.keys()) await caches.delete(name);
      await db.transaction("rw", db.tables, async () => {
        await withoutSyncTracking(async () => {
          for (const table of db.tables) await table.clear();
        });
      });
      await disconnectGoogle();
      await browser.alarms.clear(editAlarm);
      await browser.alarms.clear(retryAlarm);
      await browser.storage.local.clear();
      await browser.storage.session.clear();
      transfer = emptyTransfer();
      pending = 0;
      choice = null;
      mediaPending = false;
    });
    await notify();
  } finally {
    disconnecting = false;
    await changed();
  }
}

export async function setAutomaticSync(enabled: boolean) {
  await initialize();
  if (disconnecting) return;
  transfer.automatic = enabled;
  await persist();
  if (enabled) void automaticSync(true).catch(console.warn);
  else {
    await browser.alarms.clear(editAlarm);
    await browser.alarms.clear(retryAlarm);
  }
}
export async function automaticSync(reconnect = false) {
  await initialize();
  if (
    !transfer.automatic ||
    (transfer.authorizationRequired &&
      !(reconnect && transfer.error === "SYNC_AUTH_REQUIRED")) ||
    active ||
    transfer.retryAt > Date.now() ||
    connecting ||
    storageRequest ||
    disconnecting
  )
    return;
  if (!(await currentAccount())) return;
  await navigator.locks.request(
    reviewSyncLock,
    { ifAvailable: true },
    async (lock) => {
      if (lock) await syncNow(undefined, true).catch(() => {});
    },
  );
}
export async function scheduleEdits() {
  await initialize();
  if (disconnecting) return;
  await refreshPending();
  await changed();
  if (
    transfer.automatic &&
    !transfer.authorizationRequired &&
    (await currentAccount())
  )
    await browser.alarms.create(editAlarm, { when: Date.now() + 30_000 });
}
export function startSync() {
  if (started) return;
  started = true;
  browser.alarms.onAlarm.addListener((alarm) => {
    if ([periodicAlarm, editAlarm, retryAlarm].includes(alarm.name))
      void automaticSync().catch(console.warn);
  });
  globalThis.addEventListener("online", () => {
    void automaticSync(true).catch(console.warn);
  });
  void initialize()
    .then(async () => {
      await refreshPending();
      if (!(await browser.alarms.get(periodicAlarm)))
        await browser.alarms.create(periodicAlarm, { periodInMinutes: 5 });
      if (transfer.retryAt > Date.now())
        await browser.alarms.create(retryAlarm, { when: transfer.retryAt });
    })
    .catch(console.warn);
}

async function serverAccount() {
  const account = await currentAccount();
  if (!account)
    throw Object.assign(new Error(t("sync_auth_required")), {
      code: "SYNC_AUTH_REQUIRED",
    });
  if (transfer.account !== account.id)
    throw Object.assign(new Error(t("sync_account_changed")), {
      code: "SYNC_ACCOUNT_CHANGED",
    });
  return account.id;
}

async function finishServerPush(
  outgoing: ServerOutgoing,
  account: string,
  version: number,
) {
  const { mediaGeneration } = await localVersions();
  await db.transaction("rw", db.syncMeta, async () => {
    await db.syncMeta.put({
      id: "collection-base",
      account,
      file: String(version),
      generation: outgoing.generation,
      mediaGeneration,
    } satisfies CollectionBase);
    await db.syncMeta.put({
      id: serverHashesId,
      account,
      blob: outgoing.hashes,
    });
    await db.syncMeta.delete(serverOutgoingId);
  });
}

async function pushServer(
  account: string,
  generation: number,
  snapshot: boolean,
  base: number,
) {
  await report("prepare", 0, 0);
  await processWork({ action: "serverPrepare", generation, snapshot });
  const outgoing = (await db.syncMeta.get(serverOutgoingId)) as ServerOutgoing;
  if (outgoing.empty && !snapshot) {
    // Only untracked rows changed: nothing to send.
    await finishServerPush(outgoing, account, base);
    return;
  }
  await report("upload", 0, outgoing.blob.size, "bytes");
  const object = await uploadObject(outgoing.blob, (done, total) => {
    void report("upload", done, total, "bytes").catch(console.warn);
  });
  checkCancelled();
  await db.syncMeta.put({ ...outgoing, account, object, base });
  const version = await commitObject(
    object,
    snapshot ? "snapshot" : "delta",
    base,
  );
  if (version === null) {
    await db.syncMeta.delete(serverOutgoingId);
    throw new Error("sync_collection_changed");
  }
  await finishServerPush(outgoing, account, version);
}

async function pullServer(
  account: string,
  objects: ServerObject[],
  fromSnapshot: boolean,
  version: number,
  generation: number,
  mediaGeneration: number,
) {
  const total = objects.reduce((sum, object) => sum + object.size, 0);
  let done = 0;
  const sources: string[] = [];
  await report("download", 0, total, "bytes");
  for (const [index, object] of objects.entries()) {
    const before = done;
    const blob = await downloadObject(object, (bytes) => {
      void report("download", before + bytes, total, "bytes").catch(
        console.warn,
      );
    });
    done += object.size;
    checkCancelled();
    const id = `sync-work-server-${index}`;
    await db.syncMeta.put({ id, blob });
    sources.push(id);
  }
  await report("apply", 0, 0);
  await processWork({
    action: "serverApply",
    sources,
    fromSnapshot,
    base: {
      id: "collection-base",
      account,
      file: String(version),
      generation,
      mediaGeneration,
    },
  });
  await notify();
  await notify(undefined, "settings");
  await processWork({ action: "rebuild" });
}

async function transferServerMedia(account: string) {
  const mediaMarker = `server-media:${account}`;
  const { mediaGeneration } = await localVersions();
  const synced = (await db.syncMeta.get(mediaMarker))?.generation;
  if (synced !== mediaGeneration) {
    const rows = await db.syncMedia.toArray();
    const hashes = [
      ...new Set(rows.flatMap(({ item }) => (item ? [item.hash] : []))),
    ];
    const local: string[] = [];
    for (const hash of hashes)
      if (
        await db.syncMeta
          .where("id")
          .equals(contentPrefix + hash)
          .count()
      )
        local.push(hash);
    const missing = await missingMedia(local);
    if (missing.length) {
      const sizes = new Map(
        rows.flatMap(({ item }) => (item ? [[item.hash, item.bytes]] : [])),
      );
      let done = 0;
      await report("media", 0, missing.length);
      for (const batch of mediaBatches(
        missing,
        (hash) => sizes.get(hash) ?? 0,
      )) {
        checkCancelled();
        const files: [string, Blob][] = [];
        for (const hash of batch) {
          const blob = (await db.syncMeta.get(contentPrefix + hash))?.blob;
          if (blob instanceof Blob) files.push([hash, blob]);
        }
        if (files.length) await uploadMedia(files);
        done += batch.length;
        await report("media", done, missing.length);
      }
    }
    await db.syncMeta.put({ id: mediaMarker, generation: mediaGeneration });
  }
  const needed = await db.syncMedia.where("missing").equals(1).toArray();
  if (needed.length) {
    // Download in 32 MB batches ahead of the worker, which installs each file.
    const sizes = new Map(
      needed.flatMap((row) =>
        row.hash ? [[row.hash, row.item?.bytes ?? 0] as const] : [],
      ),
    );
    const batches = mediaBatches([...sizes.keys()], (hash) => sizes.get(hash)!);
    const batchOf = new Map(
      batches.flatMap((batch, index) => batch.map((hash) => [hash, index])),
    );
    const loads = new Map<number, Promise<Map<string, Blob>>>();
    await processWork({ action: "media" }, async (hash) => {
      const index = batchOf.get(hash);
      if (index === undefined) return undefined;
      let load = loads.get(index);
      if (!load) {
        const batch = batches[index]!;
        load = downloadMedia(
          batch,
          batch.reduce((sum, item) => sum + sizes.get(item)!, 0),
        );
        loads.set(index, load);
      }
      const files = await load.catch(() => new Map<string, Blob>());
      const blob = files.get(hash);
      files.delete(hash);
      if (!files.size) loads.delete(index);
      return blob;
    });
  }
}

async function synchronizeServer(decision?: SyncDecision) {
  const account = await serverAccount();
  await report("check", 0, 0);
  let state = await serverState();
  checkCancelled();
  const interrupted = (await db.syncMeta.get(serverOutgoingId)) as
    ServerOutgoing | undefined;
  if (interrupted?.object && interrupted.account === account) {
    // A commit whose answer was lost is either applied or safely refused.
    const version = await commitObject(
      interrupted.object,
      interrupted.snapshot ? "snapshot" : "delta",
      interrupted.base ?? -1,
    );
    if (version !== null) {
      await finishServerPush(interrupted, account, version);
      state = await serverState();
    } else await db.syncMeta.delete(serverOutgoingId);
  }
  const stored = (await db.syncMeta.get("collection-base")) as
    CollectionBase | undefined;
  const base = stored?.account === account ? stored : undefined;
  const { generation, mediaGeneration } = await localVersions();
  const empty = !base && generation === 0 && (await collectionIsEmpty());
  const dirty = base ? generation !== base.generation : !empty;
  const baseVersion = base ? Number(base.file) : -1;
  const remoteChanged = state.version !== baseVersion;
  const serverEmpty = state.version === 0;
  const token = JSON.stringify([account, generation, state.version]);
  const keep =
    decision?.keep === "server" ||
    (decision?.keep === "local" && decision.token === token)
      ? decision.keep
      : undefined;
  const conflict = !serverEmpty && (base ? dirty && remoteChanged : !empty);
  if (conflict && !keep) {
    choice = { token, canUpload: !empty, copies: [{ id: "server" }] };
    return;
  }
  choice = null;
  const full = () =>
    pullServer(
      account,
      [
        ...(state.snapshot ? [state.snapshot] : []),
        ...state.deltas.filter(
          ({ version }) => (version ?? 0) > (state.snapshot?.version ?? 0),
        ),
      ],
      !!state.snapshot,
      state.version,
      generation,
      mediaGeneration,
    );
  if (keep === "server") {
    if (!serverEmpty) await full();
  } else if (keep === "local" || serverEmpty) {
    if (!empty) await pushServer(account, generation, true, state.version);
  } else if (!base) await full();
  else if (dirty) await pushServer(account, generation, false, state.version);
  else if (remoteChanged) {
    if (state.snapshot && baseVersion < (state.snapshot.version ?? 0))
      await full();
    else
      await pullServer(
        account,
        state.deltas.filter(({ version }) => (version ?? 0) > baseVersion),
        false,
        state.version,
        generation,
        mediaGeneration,
      );
  }
  await transferServerMedia(account);
  await db.syncMeta.delete(decisionId);
  transfer.lastSuccess = Date.now();
  transfer.failures = 0;
  transfer.authFailures = 0;
  transfer.retryAt = 0;
  transfer.error = null;
  transfer.authorizationRequired = false;
  await browser.alarms.clear(retryAlarm);
  await persist();
}

export async function connectServer(
  username: string,
  password: string,
  create: boolean,
) {
  await initialize();
  if (connecting || disconnecting || active || storageRequest) return;
  connecting = true;
  await changed();
  try {
    const session = await serverLogin(username, password, create);
    await bindAccount(`server:${session.username}`, "server");
    transfer.error = null;
    transfer.authorizationRequired = false;
    await persist();
  } finally {
    connecting = false;
    await changed();
  }
  void syncNow().catch(console.warn);
}
