import { cacheName, rwkvAssets } from "@/srs/engines/rwkv/asset-names";
import { loadMeta, reviewSequence } from "@/srs/engines/rwkv/storage";
import type { SchedulingPreferences as Settings } from "@/srs/preferences";

export function cacheKey(settings: Settings) {
  const { weightHash, specHash } = rwkvAssets(settings.rwkvSize);
  return JSON.stringify([
    weightHash,
    specHash,
    "w8-s8-features-v2-chronological",
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    settings.rolloverHour,
  ]);
}

export async function rwkvStatus(settings: Settings) {
  const meta = await loadMeta();
  const total = await reviewSequence();
  const cache = await caches.open(cacheName);
  const downloaded = !!(await cache.match(
    rwkvAssets(settings.rwkvSize).weightsUrl,
  ));
  const processed = meta?.key === cacheKey(settings) ? meta.cursor : 0;
  return {
    downloaded,
    processed,
    total,
    ready:
      downloaded &&
      !!meta &&
      meta.key === cacheKey(settings) &&
      processed === total,
  };
}
