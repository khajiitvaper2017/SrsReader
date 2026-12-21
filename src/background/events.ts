import { clearWordLists } from "@/vocabulary/list";
import { clearLookupCache } from "@/dictionaries/lookup";
import { scanCache } from "@/reader/cache";
import { getWords } from "@/vocabulary/storage";
import type {
  ChangeMessage,
  ChangeScope,
  RuntimeEvent,
} from "@/platform/messaging/events";
import { getSettings, refreshUISettings } from "@/settings/store";
import { readingWordState, type WordStateUpdate } from "@/vocabulary/state";
import { browser } from "wxt/browser";
import { updateMiningMenuTitle } from "@/mining/context-menu";

export async function broadcast(message: RuntimeEvent) {
  void browser.runtime.sendMessage(message).catch(() => {});
  // Extension tabs already receive the runtime message. Only websites need a second route.
  for (const tab of await browser.tabs.query({ url: "*://*/*" }))
    if (tab.id) void browser.tabs.sendMessage(tab.id, message).catch(() => {});
}

export async function notify(
  wordId?: string,
  scope: ChangeScope = wordId ? "vocabulary" : "collection",
) {
  clearWordLists();
  if (scope !== "sync") scanCache.results = new Map();
  if (!wordId && scope !== "srs") clearLookupCache();
  if (
    scope === "settings" ||
    scope === "collection" ||
    scope === "dictionaries"
  )
    await refreshUISettings().catch(console.warn);
  if (scope === "settings" || scope === "collection")
    await updateMiningMenuTitle();
  const [[word], settings] = wordId
    ? await Promise.all([getWords([wordId]), getSettings()])
    : [[], undefined];
  const matureIntervalDays = settings?.matureIntervalDays ?? 0;
  const rolloverHour = settings?.rolloverHour;
  const encounterStates: WordStateUpdate["encounterStates"] = {};
  for (const card of word?.linkedCards || [])
    if (
      card.encounterKey !== undefined &&
      encounterStates[card.encounterKey] === undefined
    )
      encounterStates[card.encounterKey] = readingWordState(
        word,
        matureIntervalDays,
        card.encounterKey,
        rolloverHour,
      );
  const message: ChangeMessage = {
    scope,
    event: "changed",
    word: wordId
      ? {
          id: wordId,
          ...readingWordState(
            word,
            matureIntervalDays,
            undefined,
            rolloverHour,
          ),
          encounterStates,
          nonEncounterCards: word?.linkedCards
            .filter((card) => card.encounterKey === undefined)
            .map(
              ({
                importedGenders,
                frequencyGender,
                verbClass,
                suspended,
                schedule,
              }) => ({
                importedGenders,
                frequencyGender,
                verbClass,
                suspended,
                schedule,
              }),
            ),
          hiddenDictionaries: word?.hiddenDictionaries,
          expandedDictionaries: word?.expandedDictionaries,
        }
      : undefined,
  };
  await broadcast(message);
}
