import { ensureReaderCard } from "@/cards/storage";
import { lookupMany } from "@/dictionaries/lookup";
import { normalize } from "@/languages/text";
import { cacheContext } from "@/examples/sentences";
import type { MiningWord } from "@/mining/analysis";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { rpc } from "@/platform/messaging/send";
import { getSettings } from "@/settings/store";
import { t } from "@/shared/i18n/i18n";
import type { Deck } from "@/srs/deck-model";
import { deckTree } from "@/srs/deck-tree";
import { freshWord } from "@/vocabulary/service";
import { dictionaryRevisions, snapshot } from "@/vocabulary/snapshot";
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
    if (!(await getSettings()).studyLanguages.includes(language))
      throw new Error(t("mining_language_unavailable"));
    const created = Date.now();
    const root: Deck = {
      id: crypto.randomUUID(),
      name,
      language,
      parentId: null,
      created,
    };
    const prepared = await Promise.all(
      groups.map(async (group) => {
        const entries = [];
        for (let offset = 0; offset < group.words.length; offset += 100) {
          const batch = group.words.slice(offset, offset + 100);
          const saved = await db.vocabulary.bulkGet(
            batch.map(({ word }) => word.id),
          );
          const fresh = batch.filter((_, index) => !saved[index]);
          const definitions = await lookupMany(
            fresh.map(({ word }) => word.lemma),
            language,
            false,
          );
          const revisions = await dictionaryRevisions();
          for (const entry of fresh) {
            const word = definitions
              .get(normalize(entry.word.lemma))
              ?.words.find((word) => word.id === entry.word.id);
            if (word?.meanings.some((meaning) => meaning.tags !== "ipa"))
              entries.push({ ...entry, word: await snapshot(word, revisions) });
          }
        }
        return { ...group, words: entries };
      }),
    );
    return db.transaction("rw", [...wordWriteTables(), db.decks], async () => {
      const decks = await db.decks.where("language").equals(language).toArray();
      if (
        deckTree(decks).some(
          (deck) => deck.parentId === null && deck.label === name,
        )
      )
        throw new Error(t("study_deck_name_exists"));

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
        for (const { word, encounter } of group.words) {
          if (await db.vocabulary.get(word.id)) continue;
          const saved = freshWord(word);
          await db.vocabulary.add(saved);
          await cacheContext(word, encounter.context);
          const card = await ensureReaderCard(saved, encounter, created);
          await db.cards.update(card.id, { deckId: deck.id });
          added++;
        }
        if (added && deck !== root) await db.decks.add(deck);
        count += added;
      }
      if (!count) throw new Error(t("mining_no_new_words"));
      await db.decks.add(root);
      return { deck: root, count };
    });
  });
  // The transaction has committed even if the background worker is restarting.
  await rpc({ action: "invalidate" }).catch(console.warn);
  return result;
}
