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
  listFiles,
} from "@/sync/drive";
import { readDriveFiles } from "@/sync/drive-index";
import { driveStorageUsage, synchronizeDrive } from "@/sync/drive-sync";
import { clearOutgoing } from "@/sync/collection";
import { transferConcurrently } from "@/sync/concurrency";
import { uploadPrefix } from "@/sync/media";
import type {
  SyncChoice,
  SyncDecision,
  SyncProgress,
  SyncStatus,
  SyncTransferState,
} from "@/sync/model";
import { isLargeValueReadError } from "@/sync/processing";
import { decisionId, type SyncRun } from "@/sync/run";
import {
  cancelServerTransfers,
  deleteServerCollection,
  serverLogin,
  serverLogout,
  serverSession,
  serverUrl,
} from "@/sync/server";
import { serverOutgoingId } from "@/sync/server-rows";
import { synchronizeServer } from "@/sync/server-sync";
import { localVersions, withoutSyncTracking } from "@/sync/tracking";
import { reviewSyncLock, studyWorkLock } from "@/sync/contracts";
import { mergeDuplicateWords } from "@/vocabulary/duplicates";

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
let waiting: AbortController | undefined;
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
  const account = await currentAccount();
  if (!account)
    throw Object.assign(
      new Error(
        t(
          transfer.provider === "server"
            ? "sync_server_auth_required"
            : "sync_auth_required",
        ),
      ),
      {
        code: "SYNC_AUTH_REQUIRED",
      },
    );
  if (transfer.account !== account.id)
    throw Object.assign(new Error(t("sync_account_changed")), {
      code: "SYNC_ACCOUNT_CHANGED",
    });
  return account.id;
}

// Runs after a sync, so two devices do not both change the same words.
async function joinDuplicates() {
  try {
    if (await mergeDuplicateWords()) await notify(undefined, "collection");
  } catch (error) {
    // The sync itself succeeded; the next one tries again.
    console.warn(error);
  }
}

const run: SyncRun = {
  checkCancelled,
  report,
  processWork,
  setChoice(value) {
    choice = value;
  },
  setStorage(value) {
    transfer.storage = value;
  },
  async complete() {
    await db.syncMeta.delete(decisionId);
    transfer.lastSuccess = Date.now();
    transfer.failures = 0;
    transfer.authFailures = 0;
    transfer.retryAt = 0;
    transfer.error = null;
    transfer.authorizationRequired = false;
    await browser.alarms.clear(retryAlarm);
    await persist();
    await joinDuplicates();
  },
};

async function synchronize(decision?: SyncDecision) {
  const account = await assertAccount();
  const sync =
    transfer.provider === "server" ? synchronizeServer : synchronizeDrive;
  await sync(run, account, decision);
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
        const files = await readDriveFiles(account);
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
  const synchronizeAlone = async () => {
    try {
      transfer.error = null;
      transfer.authorizationRequired = false;
      await changed();
      try {
        await synchronize(decision);
      } catch (error) {
        if (errorCode(error) !== "sync_collection_changed") throw error;
        await synchronize({ token: "", keep: "" });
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
  };
  waiting = new AbortController();
  // A background sync skips study work and is retried; the user's own waits.
  active = navigator.locks.request(
    studyWorkLock,
    background ? { ifAvailable: true } : { signal: waiting.signal },
    async (lock) => {
      if (lock)
        await navigator.locks.request(
          "srs-reader-google-sync",
          synchronizeAlone,
        );
    },
  );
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
  waiting?.abort();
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
      const syncs =
        transfer.automatic &&
        !transfer.authorizationRequired &&
        (await currentAccount());
      if (!syncs) await joinDuplicates();
    })
    .catch(console.warn);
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
