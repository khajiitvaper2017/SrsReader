import { useSyncExternalStore } from "react";
import type { ImportProgress } from "@/shared/download";
import { studyWorkLock } from "@/sync/contracts";

let running = 0;
let locked: Promise<void>;
let unlock = () => {};
let current: ImportProgress | undefined;
const listeners = new Set<() => void>();

function report(progress?: ImportProgress) {
  current = progress;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// Resolves once no sync runs. No sync starts until unlock() is called.
function holdSync() {
  return new Promise<void>((resolve, reject) => {
    navigator.locks
      .request(studyWorkLock, { mode: "shared" }, () => {
        const { promise, resolve: release } = Promise.withResolvers<void>();
        unlock = release;
        resolve();
        return promise;
      })
      .catch(reject);
  });
}

/**
 * Shows study work in the shared alerts and holds back syncing until the
 * outermost call ends.
 */
export async function withSrsProgress<T>(
  work: (report: (progress: ImportProgress) => void) => Promise<T>,
) {
  // Nested calls share one lock: a waiting sync would block a second request.
  if (!running++) locked = holdSync();
  try {
    await locked;
    return await work(report);
  } finally {
    if (!--running) {
      report();
      unlock();
    }
  }
}

export const useSrsProgress = () =>
  useSyncExternalStore(subscribe, () => current);
