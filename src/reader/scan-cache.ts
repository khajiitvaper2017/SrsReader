import type { ScanResult } from "@/reader/contracts";

// Recently scanned texts, least recently stored first. Pinned entries (subtitle
// cues repeated in the source, player, and list) are kept beyond the regular
// limit so each cue is parsed once. Deleting an entry also drops its pin and
// pending retry.
export function createScanCache(limit = 256, pinnedLimit = 4096) {
  const results = new Map<string, ScanResult>();
  const pinned = new Set<string>();
  const retries = new Map<string, number>();

  function remove(key: string) {
    results.delete(key);
    pinned.delete(key);
    retries.delete(key);
  }

  return {
    retries: retries as ReadonlyMap<string, number>,
    get: (key: string) => results.get(key),
    values: () => results.values(),
    delete: remove,
    set(key: string, result: ScanResult, pin = false) {
      if (result.retryAt) retries.set(key, result.retryAt);
      else retries.delete(key);
      results.delete(key);
      results.set(key, result);
      if (pin) pinned.add(key);
      for (const old of pinned) {
        if (pinned.size <= pinnedLimit) break;
        remove(old);
      }
      if (results.size - pinned.size <= limit) return;
      for (const old of results.keys())
        if (!pinned.has(old)) {
          results.delete(old);
          return;
        }
    },
    clear() {
      results.clear();
      pinned.clear();
      retries.clear();
    },
  };
}
