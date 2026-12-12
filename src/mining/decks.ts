import { readerNoteType } from "@/cards/defaults";
import { saveCardStyles } from "@/cards/styles";
import { prepareReaderCard } from "@/cards/storage";
import { lookupMany } from "@/dictionaries/lookup";
import { normalize } from "@/languages/text";
import { cacheContexts } from "@/examples/sentences";
import type { MiningWord } from "@/mining/analysis";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { rpc } from "@/platform/messaging/send";
import { getSettings } from "@/settings/store";
import { t } from "@/shared/i18n/i18n";
import type { Deck } from "@/srs/deck-model";
import { deckTree } from "@/srs/deck-tree";
import { freshWordFromSnapshot } from "@/vocabulary/service";
import { dictionaryRevisions, snapshotInPlace } from "@/vocabulary/snapshot";
import { wordWriteTables } from "@/vocabulary/storage";

export const miningSplits = ["none", "source", "dictionary", "part"] as const;
export type MiningSplit = (typeof miningSplits)[number];

export function miningGroups(words: MiningWord[], split: MiningSplit) {
  const groups = new Map<string, MiningWord[]>();
  for (const entry of words) {
    let key = "all";
    if (split !== "none") {
      if (entry.properName) key = "names";
      else if (split === "part")
        key = entry.part ? `pos.${entry.part}` : "other";
      else if (split === "source")
        key =
          entry.count >= 5 ? "often" : entry.count > 1 ? "repeated" : "once";
      else
        key =
          entry.rank === undefined
            ? "unranked"
            : entry.rank <= 5000
              ? "common"
              : "rare";
    }
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  return Array.from(groups, ([key, words]) => ({
    key,
    words,
    label: key.startsWith("pos.")
      ? t(`sentence_grammar.${key}`, {
          defaultValue: t("mining_group_other"),
          nsSeparator: false,
        })
      : t(`mining_group_${key}`),
  })).sort((a, b) => b.words.length - a.words.length);
}

export type MiningGroup = ReturnType<typeof miningGroups>[number];

const batchSize = 200;

async function freshEntries<T extends { word: { id: string } }>(batch: T[]) {
  const saved = await db.vocabulary.bulkGet(batch.map(({ word }) => word.id));
  return batch.filter((_, index) => !saved[index]);
}

async function loadDefinitions(batch: MiningWord[], language: string) {
  const fresh = await freshEntries(batch);
  if (!fresh.length) return [];
  // headwordsOnly bypasses the lookup cache, so this batch owns its
  // definitions and can embed images without cloning the entire tree.
  const definitions = await lookupMany(
    fresh.map(({ word }) => word.lemma),
    language,
    false,
    true,
    undefined,
    { headwordsOnly: true },
  );
  return fresh.flatMap(({ word, encounter }) => {
    const resolved = definitions
      .get(normalize(word.lemma))
      ?.words.find((w) => w.id === word.id);
    return resolved?.meanings.some((m) => m.tags !== "ipa")
      ? [{ resolved, encounter }]
      : [];
  });
}

async function prepareGroups(
  groups: MiningGroup[],
  language: string,
  nativeLanguage: string,
  created: number,
) {
  const revisions = await dictionaryRevisions();
  const scopedStyles = new Map<string, string>();
  const seen = new Set<string>();
  const prepared = [];
  for (const group of groups) {
    const records = [];
    let batch = await loadDefinitions(
      group.words.slice(0, batchSize),
      language,
    );
    for (let offset = batchSize; ; offset += batchSize) {
      // Start the next dictionary read while rendering the current batch.
      // Keep the extra memory bounded, including on phones.
      const [next, rendered] = await Promise.all([
        offset < group.words.length
          ? loadDefinitions(
              group.words.slice(offset, offset + batchSize),
              language,
            )
          : undefined,
        render(batch),
      ]);
      records.push(...rendered);
      if (!next) break;
      batch = next;
    }
    prepared.push({ label: group.label, records });
  }
  async function render(batch: Awaited<ReturnType<typeof loadDefinitions>>) {
    const records = [];
    for (const { resolved, encounter } of batch) {
      if (seen.has(resolved.id)) continue;
      const saved = freshWordFromSnapshot(
        await snapshotInPlace(resolved, revisions),
      );
      const { note, card, assets, styles } = await prepareReaderCard(
        saved,
        encounter,
        created,
        nativeLanguage,
        scopedStyles,
      );
      saved.readingCardId = card.id;
      records.push({
        word: saved,
        context: encounter.context,
        note,
        card,
        assets,
        styles,
      });
      seen.add(resolved.id);
    }
    return records;
  }
  return prepared;
}

export async function saveMiningDeck(
  name: string,
  language: string,
  split: MiningSplit,
  groups: MiningGroup[],
) {
  name = name.trim();
  if (!name || name.length > 200 || name.includes("::") || /\p{Cc}/u.test(name))
    throw new Error(t("study_deck_name_invalid"));
  const result = await srsWrite(async () => {
    const settings = await getSettings();
    if (!settings.studyLanguages.includes(language))
      throw new Error(t("mining_language_unavailable"));
    const created = Date.now();
    const root: Deck = {
      id: crypto.randomUUID(),
      name,
      language,
      parentId: null,
      created,
    };
    // Media reads, hashing and rendering must finish before the atomic write.
    const prepared = await prepareGroups(
      groups,
      language,
      settings.nativeLanguage,
      created,
    );
    return db.transaction("rw", [...wordWriteTables(), db.decks], async () => {
      const decks = await db.decks.where("language").equals(language).toArray();
      if (
        deckTree(decks).some(
          (deck) => deck.parentId === null && deck.label === name,
        )
      )
        throw new Error(t("study_deck_name_exists"));

      const styles = new Map<string, string>();
      let count = 0;
      for (const group of prepared) {
        const deck =
          split === "none"
            ? root
            : {
                ...root,
                id: crypto.randomUUID(),
                name: group.label,
                parentId: root.id,
              };
        let added = 0;
        for (
          let offset = 0;
          offset < group.records.length;
          offset += batchSize
        ) {
          // Another tab may have saved a word while its definitions were loading.
          const records = await freshEntries(
            group.records.slice(offset, offset + batchSize),
          );
          if (!records.length) continue;
          for (const { card, styles: sections } of records) {
            card.deckId = deck.id;
            for (const [key, css] of sections) styles.set(key, css);
          }
          await db.vocabulary.bulkAdd(records.map((r) => r.word));
          await db.notes.bulkAdd(records.map((r) => r.note));
          await db.cards.bulkAdd(records.map((r) => r.card));
          const assets = records.flatMap((r) => r.assets);
          if (assets.length) await db.cardAssets.bulkPut(assets);
          await cacheContexts(records);
          added += records.length;
        }
        if (added && deck !== root) await db.decks.add(deck);
        count += added;
      }
      if (!count) throw new Error(t("mining_no_new_words"));
      await saveCardStyles(readerNoteType(), styles);
      await db.decks.add(root);
      return { deck: root, count };
    });
  });
  // The transaction has committed even if the background worker is restarting.
  await rpc({ action: "invalidate" }).catch(console.warn);
  return result;
}
