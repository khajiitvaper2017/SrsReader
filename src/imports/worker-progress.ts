import type { ImportProgress } from "@/shared/download";

// Each message also writes the task to IndexedDB. Keep phase changes and
// completion immediate without posting a message for every note or media file.
export function workerProgress() {
  let phase: string | undefined;
  let last = 0;
  return (progress: ImportProgress) => {
    const now = performance.now();
    const complete = progress.total > 0 && progress.done === progress.total;
    if (phase === progress.phase && !complete && now - last < 100) return;
    phase = progress.phase;
    last = now;
    self.postMessage({ progress });
  };
}
