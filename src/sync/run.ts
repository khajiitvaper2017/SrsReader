import { db } from "@/platform/database/db";
import { collectionIsEmpty } from "@/sync/collection";
import type {
  CollectionBase,
  SyncProgress,
  SyncChoice,
  SyncStorage,
} from "@/sync/model";
import type { SyncWork } from "@/sync/processing";
import { localVersions } from "@/sync/tracking";

export const decisionId = "collection-decision";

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
