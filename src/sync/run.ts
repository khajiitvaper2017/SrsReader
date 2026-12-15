import { db } from "@/platform/database/db";
import { collectionFormat, collectionIsEmpty } from "@/sync/collection";
import type {
  CollectionBase,
  SyncProgress,
  SyncChoice,
  SyncStorage,
} from "@/sync/model";
import type { SyncWork } from "@/sync/processing";
import { localVersions } from "@/sync/tracking";

export const decisionId = "collection-decision";
const newerCopyId = "newer-collection";

export type SyncRun = {
  checkCancelled: () => void;
  report: (
    phase: SyncProgress["phase"],
    done: number,
    total: number,
    unit?: SyncProgress["unit"],
  ) => Promise<void>;
  processWork: (
    request: SyncWork,
    loadMedia?: (hash: string) => Promise<Blob | undefined>,
  ) => Promise<void>;
  setChoice: (choice: SyncChoice | null) => void;
  setStorage: (storage: SyncStorage) => void;
  complete: () => Promise<void>;
};

/** The copy found to come from a newer app version, until this app is updated. */
export async function newerCopy(account: string) {
  const found = await db.syncMeta.get(newerCopyId);
  return found?.account === account && found.format === collectionFormat
    ? (found.copy as string)
    : undefined;
}

/** Loads a download; false if it is from a newer version and needs consent. */
export async function applyDownload(
  run: SyncRun,
  work: Extract<SyncWork, { action: "apply" | "serverApply" }>,
) {
  try {
    await run.processWork(work);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "sync_newer_version")
      throw error;
    await db.syncMeta.put({
      id: newerCopyId,
      account: work.base.account,
      copy: work.base.file,
      format: collectionFormat,
    });
    return false;
  }
  await db.syncMeta.delete(newerCopyId);
  return true;
}

// A recovered upload can change the base, so read this after recovery.
export async function localCollection(account: string) {
  const stored = (await db.syncMeta.get("collection-base")) as
    CollectionBase | undefined;
  const base = stored?.account === account ? stored : undefined;
  const { generation, mediaGeneration } = await localVersions();
  const empty = !base && generation === 0 && (await collectionIsEmpty());
  const dirty = base ? generation !== base.generation : !empty;

  return { base, generation, mediaGeneration, empty, dirty };
}
