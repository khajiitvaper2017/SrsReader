import { useSyncExternalStore } from "react";
import type { ImportProgress } from "@/shared/download";

let running = 0;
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

/** Shows study work in the shared alerts until the outermost call ends. */
export async function withSrsProgress<T>(
  work: (report: (progress: ImportProgress) => void) => Promise<T>,
) {
  running++;
  try {
    return await work(report);
  } finally {
    if (!--running) report();
  }
}

export const useSrsProgress = () =>
  useSyncExternalStore(subscribe, () => current);
