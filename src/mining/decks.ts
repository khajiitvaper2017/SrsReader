import { readerNoteType } from "@/cards/defaults";
import { saveCardStyles } from "@/cards/styles";
import { cardEncounterKey } from "@/cards/encounter-key";
import type { CardEncounter } from "@/cards/model";
import { prepareReaderCard } from "@/cards/storage";
import { lookupMany } from "@/dictionaries/lookup";
import { normalize } from "@/languages/text";
import { cacheContexts } from "@/examples/sentences";
import type { MiningPreview, MiningWord } from "@/mining/analysis";
import { encounterKind } from "@/mining/parsed";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { rpc } from "@/platform/messaging/send";
import { getSettings } from "@/settings/store";
import { t } from "@/shared/i18n/i18n";
import type { Deck } from "@/srs/deck-model";
import { deckTree } from "@/srs/deck-tree";
import { headwordId } from "@/dictionaries/pronunciation";
import { freshWordFromSnapshot } from "@/vocabulary/service";
import { dictionaryRevisions, snapshotInPlace } from "@/vocabulary/snapshot";
import { useMinedSentence, wordWriteTables } from "@/vocabulary/storage";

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

async function freshEntries<T>(
  batch: T[],
  wordOf: (entry: T) => { id: string; lemma: string },
) {
  const lemmas = batch.map((entry) => wordOf(entry).lemma);
  const saved = new Set(
    (await db.vocabulary.where("lemma").anyOf(lemmas).primaryKeys()).map(
      headwordId,
    ),
  );
  return batch.filter((entry) => !saved.has(headwordId(wordOf(entry).id)));
}

async function loadDefinitions(
  batch: MiningWord[],
  language: string,
  examples: MiningPreview["examples"],
) {
  const fresh = await freshEntries(batch, (word) => word);
  if (!fresh.length) return [];
  // headwordsOnly bypasses the lookup cache, so this batch owns its
  // definitions and can embed images without cloning the entire tree.
  const definitions = await lookupMany(
    fresh.map((word) => word.lemma),
    language,
    false,
    true,
    undefined,
    { headwordsOnly: true },
  );
  return fresh.flatMap((word) => {
    const resolved = definitions
      .get(normalize(word.lemma))
      ?.words.find((w) => w.id === word.id);
    return resolved?.meanings.some((m) => m.tags !== "ipa")
      ? [{ resolved, encounters: examples(word.index) }]
      : [];
  });
}

async function prepareGroups(
  groups: MiningGroup[],
  { source: { language }, examples }: MiningPreview,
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
      examples,
    );
    for (let offset = batchSize; ; offset += batchSize) {
      // Start the next dictionary read while rendering the current batch.
      // Keep the extra memory bounded, including on phones.
      const [next, rendered] = await Promise.all([
        offset < group.words.length
          ? loadDefinitions(
              group.words.slice(offset, offset + batchSize),
              language,
              examples,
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
    for (const { resolved, encounters } of batch) {
      if (seen.has(resolved.id)) continue;
      const saved = freshWordFromSnapshot(
        await snapshotInPlace(resolved, revisions),
      );
      const { note, card, assets, styles } = await prepareReaderCard(
        saved,
        encounters[0],
        created,
        nativeLanguage,
        scopedStyles,
      );
      saved.readingCardId = card.id;
      records.push({
        word: saved,
        encounters,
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

function cacheEncounters(
  records: {
    word: { id: string; language: string };
    encounters: CardEncounter[];
  }[],
) {
  return cacheContexts(
    records.flatMap(({ word, encounters }) =>
      encounters.map(({ context }) => ({ word, context })),
    ),
  );
}

/**
 * Finds the saved deck a mined deck's words can join. A frequency deck cannot
 * take them: refreshing it deletes new words its dictionary does not list.
 */
export function joinableDeck(
  decks: Deck[],
  parentId: string | null,
  name: string,
) {
  const node = deckTree(decks).find(
    (deck) => deck.parentId === parentId && deck.label === name,
  );
  const deck = node && decks.find((deck) => deck.id === node.id);
  return { taken: !!node, deck: deck?.dictionaryId ? undefined : deck };
}

/** Adds the chosen words to the deck with this name, or to a new one. */
export async function saveMiningDeck(
  name: string,
  split: MiningSplit,
  groups: MiningGroup[],
  preview: MiningPreview,
) {
  const { language } = preview.source;
  name = name.trim();
  if (!name || name.length > 200 || name.includes("::") || /\p{Cc}/u.test(name))
    throw new Error(t("study_deck_name_invalid"));
  const result = await srsWrite(async () => {
    const settings = await getSettings();
    if (!settings.studyLanguages.includes(language))
      throw new Error(t("mining_language_unavailable"));
    const created = Date.now();
    // Media reads, hashing and rendering must finish before the atomic write.
    const prepared = await prepareGroups(
      groups,
      preview,
      settings.nativeLanguage,
      created,
    );
    return db.transaction("rw", [...wordWriteTables(), db.decks], async () => {
      const decks = await db.decks.where("language").equals(language).toArray();
      const existing = joinableDeck(decks, null, name);
      if (existing.taken && !existing.deck)
        throw new Error(t("study_deck_name_exists"));
      const root: Deck = existing.deck ?? {
        id: crypto.randomUUID(),
        name,
        language,
        parentId: null,
        created,
      };

      const styles = new Map<string, string>();
      let count = 0;
      for (const group of prepared) {
        const saved =
          split === "none"
            ? root
            : joinableDeck(decks, root.id, group.label).deck;
        const deck: Deck = saved ?? {
          id: crypto.randomUUID(),
          name: group.label,
          language,
          parentId: root.id,
          created,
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
            ({ word }) => word,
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
          await cacheEncounters(records);
          added += records.length;
        }
        if (added && !saved) await db.decks.add(deck);
        count += added;
      }
      if (!count) throw new Error(t("mining_no_new_words"));
      await saveCardStyles(readerNoteType(), styles);
      if (!existing.deck) await db.decks.add(root);
      return { deck: root, count };
    });
  });
  // The transaction has committed even if the background worker is restarting.
  await rpc({ action: "invalidate" }).catch(console.warn);
  return result;
}

/**
 * Gives cards already mined from this source its current best sentences. A
 * studied card keeps the word form it teaches; schedules never change.
 */
export async function refreshMinedSentences({
  source,
  saved,
  examples,
}: MiningPreview) {
  const count = await srsWrite(() =>
    db.transaction("rw", wordWriteTables(), async () => {
      let count = 0;
      for (let offset = 0; offset < saved.length; offset += batchSize) {
        const batch = new Map(
          saved
            .slice(offset, offset + batchSize)
            .map((word) => [word.id, word.index]),
        );
        const notes = await db.notes
          .where("wordId")
          .anyOf([...batch.keys()])
          .filter(
            ({ encounter, noteTypeId }) =>
              noteTypeId.startsWith("reader:") &&
              encounter?.context.title === source.title &&
              encounter.context.url === source.url,
          )
          .toArray();
        if (!notes.length) continue;
        const cards = new Map(
          (
            await db.cards
              .where("noteId")
              .anyOf(notes.map((note) => note.id))
              .toArray()
          ).map((card) => [card.noteId, card]),
        );
        const records = [];
        for (const { id, wordId, encounter } of notes) {
          const card = cards.get(id);
          if (!card) continue;
          const index = batch.get(wordId!)!;
          const kind = encounterKind(encounter!);
          const unstudied = card.schedule?.reps === 0;
          const encounters = examples(
            index,
            // A new card mined from part of a compound can take a better use.
            unstudied && !kind
              ? undefined
              : (entry) => encounterKind(entry) === kind,
          );
          if (!encounters.length) continue;
          const key = cardEncounterKey(encounter!);
          const best = unstudied
            ? encounters[0]
            : examples(index, (entry) => cardEncounterKey(entry) === key)[0];
          if (best) await useMinedSentence(card, best);
          records.push({
            word: { id: wordId!, language: source.language },
            encounters,
          });
        }
        if (records.length) await cacheEncounters(records);
        count += records.length;
      }
      return count;
    }),
  );
  await rpc({ action: "invalidate" }).catch(console.warn);
  return count;
}
