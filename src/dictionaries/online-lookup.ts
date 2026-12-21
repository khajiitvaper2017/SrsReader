import type { LookupResult } from "@/dictionaries/model";
import {
  nechybujteCacheKey,
  nechybujteUrl,
  normalizeCzechReflexive,
  parseNechybujte,
} from "@/dictionaries/nechybujte";
import {
  spanishDictCacheKey,
  spanishDictUrl,
  parseSpanishDict,
} from "@/dictionaries/spanishdict";
import { folded } from "@/languages/text";
import { db } from "@/platform/database/db";
import { t } from "@/shared/i18n/i18n";

const pending = new Map<string, Promise<LookupResult>>();
let retryAt = 0;

function rateLimited() {
  return new Error(
    t("spanishdict_rate_limited", {
      seconds: Math.ceil((retryAt - Date.now()) / 1000),
    }),
  );
}

export function lookupOnline(id: string, term: string, refresh: boolean) {
  const czech = id === "nechybujte";
  const query = czech
    ? folded(normalizeCzechReflexive(term), "cs")
    : spanishDictCacheKey(term);
  const cacheKey = czech ? nechybujteCacheKey : spanishDictCacheKey;
  const key = czech ? nechybujteCacheKey(query) : query;
  const cache = czech ? db.nechybujte : db.spanishdict;
  const requestId = id + ":" + key;
  const existing = pending.get(requestId);
  if (existing) return existing;

  async function load(): Promise<LookupResult> {
    if (!refresh) {
      const stored = await cache.get(key);
      if (stored) return stored.result;
    }
    if (!czech && retryAt > Date.now()) throw rateLimited();
    const url = czech ? nechybujteUrl : spanishDictUrl;
    const response = await fetch(url + encodeURIComponent(query), {
      credentials: "omit",
      signal: AbortSignal.timeout(12000),
    });
    if (!czech && response.status === 429) {
      const after = response.headers.get("Retry-After") ?? "";
      const retry = /^\d+$/u.test(after)
        ? Date.now() + Number(after) * 1000
        : Date.parse(after);
      retryAt = Number.isFinite(retry)
        ? Math.max(Date.now() + 1000, retry)
        : Date.now() + 60000;
      throw rateLimited();
    }
    if (!response.ok && response.status !== 404)
      throw new Error(
        t(czech ? "nechybujte_request_failed" : "spanishdict_request_failed", {
          status: response.status,
        }),
      );
    const parse = czech ? parseNechybujte : parseSpanishDict;
    const result =
      response.status === 404
        ? { words: [], unresolved: [] }
        : parse(await response.text());
    const aliases = new Map<string, LookupResult>();
    for (const word of result.words)
      aliases.set(cacheKey(word.lemma), {
        ...result,
        words: result.words.toSorted(
          (a, b) => Number(b.id === word.id) - Number(a.id === word.id),
        ),
      });
    if (czech)
      result.words.sort(
        (a, b) =>
          Number(folded(b.lemma, "cs") === query) -
          Number(folded(a.lemma, "cs") === query),
      );
    aliases.set(key, result);
    await cache.bulkPut(
      [...aliases].map(([term, result]) => ({ term, result })),
    );
    return result;
  }

  async function request() {
    if (czech) return load();
    try {
      // Another SpanishDict request may populate an alias while we wait.
      const hit = !refresh && (await cache.get(key));
      return hit
        ? hit.result
        : await navigator.locks.request("srs-reader-spanishdict", load);
    } catch (error) {
      console.warn("[SrsReader] SpanishDict lookup failed", {
        term: key,
        error,
      });
      throw error;
    }
  }
  const result = request().finally(() => pending.delete(requestId));
  pending.set(requestId, result);
  return result;
}
