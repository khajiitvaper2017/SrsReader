import { lookupCardWord } from "@/cards/dictionary-word";
import { nounArticle } from "@/cards/noun-article";
import { dictionaryTagValues } from "@/dictionaries/grammar";
import { dictionaryInflectionSources } from "@/dictionaries/inflections";
import type { Request } from "@/drills/contracts";
import type { DrillCell, DrillItem, DrillKind } from "@/drills/model";
import {
  cellKey,
  isIrregularVerb,
  paradigm,
  type ParadigmCell,
} from "@/drills/paradigm";
import { db } from "@/platform/database/db";
import type { Settings } from "@/settings/model";
import { deckIdsInTree } from "@/srs/deck-tree";
import { queueEntries } from "@/srs/queue-entries";

type ItemsRequest = Extract<Request, { action: "drillItems" }>;
type AnswerRequest = Extract<Request, { action: "drillAnswer" }>;

// Lookups are the expensive part; stop after this many words.
const wordBudget = 150;
const itemsPerWord = 2;

const plural = { Case: "Nom", Number: "Plur" };
const irregularCells: DrillCell[] = [
  { Mood: "Ind", Number: "Sing", Person: "3", Tense: "Pres" },
  { Mood: "Ind", Number: "Sing", Person: "3", Tense: "Past" },
  { Tense: "Past", VerbForm: "Part" },
];

function shuffle<T>(items: T[]) {
  for (let index = items.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [items[index], items[other]] = [items[other]!, items[index]!];
  }
  return items;
}

/** Cards in the scope whose words have been learned far enough to drill. */
async function drillCards(
  { language, deckId, pool }: ItemsRequest,
  settings: Settings,
) {
  const decks = await db.decks.where("language").equals(language).toArray();
  const entries = await queueEntries(
    language,
    deckId && deckId !== "mined" ? deckIdsInTree(decks, deckId) : undefined,
  );
  const words = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const schedule = entry.card;
    if (
      entry.suspended ||
      (deckId === "mined" && entry.deckId !== null) ||
      !schedule ||
      schedule.state === 0 ||
      (pool === "mature" &&
        (schedule.state !== 2 ||
          schedule.scheduledDays < settings.matureIntervalDays))
    )
      continue;
    const key = entry.wordId ?? `${entry.lemma}\u0000${entry.reading}`;
    if (!words.has(key)) words.set(key, entry);
  }
  return [...words.values()];
}

function formItem(
  cardId: string,
  lemma: string,
  kind: DrillKind,
  { cell, forms }: ParadigmCell,
): DrillItem {
  return {
    id: `${cardId}:${cellKey(cell)}`,
    cardId,
    lemma,
    kind,
    cell,
    answers: forms,
    missed: false,
  };
}

async function wordItems(
  cardId: string,
  lemma: string,
  reading: string,
  kinds: Set<DrillKind>,
  settings: Settings,
) {
  const word = await lookupCardWord(lemma, reading, settings);
  if (!word?.meanings.length) return [];
  const parts = dictionaryTagValues(word.meanings, "UPOS");
  const noun = parts.includes("NOUN") && /^\p{Lu}/u.test(lemma);
  const verb = parts.includes("VERB") && /^\p{Ll}/u.test(lemma);
  if (!noun && !verb) return [];
  const sources = await dictionaryInflectionSources(lemma, word.meanings);
  const table = paradigm(sources, lemma, noun);
  const items: DrillItem[] = [];
  const add = (kind: DrillKind, cell: DrillCell) => {
    const entry = table.get(cellKey(cell));
    if (entry) items.push(formItem(cardId, lemma, kind, entry));
  };
  if (noun) {
    if (kinds.has("article")) {
      const genders = dictionaryTagValues(
        word.meanings.filter((meaning) =>
          dictionaryTagValues([meaning], "UPOS").includes("NOUN"),
        ),
        "Gender",
      );
      const article = nounArticle("de", undefined, genders);
      if (article)
        items.push({
          id: `${cardId}:article`,
          cardId,
          lemma,
          kind: "article",
          answers: article.split("/"),
          choices: ["der", "die", "das"],
          missed: false,
        });
    }
    if (kinds.has("plural")) add("plural", plural);
  } else if (kinds.has("irregular")) {
    const past = table.get(cellKey(irregularCells[1]!))?.forms ?? [];
    if (past.length && isIrregularVerb(lemma, past))
      for (const cell of irregularCells) add("irregular", cell);
  }
  if (kinds.has("paradigm"))
    for (const entry of table.values())
      // Forms that repeat the headword are not worth asking.
      if (!entry.forms.includes(lemma))
        items.push(formItem(cardId, lemma, "paradigm", entry));
  const unique = new Map<string, DrillItem>();
  for (const item of items) if (!unique.has(item.id)) unique.set(item.id, item);
  return [...unique.values()];
}

/** A shuffled drill session, starting with forms missed before. */
export async function drillItems(request: ItemsRequest, settings: Settings) {
  const scoped = { ...settings, studyLanguage: request.language };
  const kinds = new Set(request.kinds);
  const misses = new Map(
    (
      await db.drillMisses.where("language").equals(request.language).toArray()
    ).map((miss) => [miss.id, miss]),
  );
  const missedCards = new Set([...misses.values()].map((miss) => miss.cardId));
  const cards = shuffle(await drillCards(request, scoped)).sort(
    (a, b) => Number(missedCards.has(b.id)) - Number(missedCards.has(a.id)),
  );
  const missed: DrillItem[] = [];
  const fresh: DrillItem[] = [];
  for (const card of cards.slice(0, wordBudget)) {
    if (
      missed.length + fresh.length >= request.limit &&
      !missedCards.has(card.id)
    )
      break;
    const items = await wordItems(
      card.id,
      card.lemma,
      card.reading,
      kinds,
      scoped,
    );
    for (const item of items) item.missed = misses.has(item.id);
    missed.push(...items.filter((item) => item.missed));
    fresh.push(
      ...shuffle(items.filter((item) => !item.missed)).slice(
        0,
        Math.max(0, itemsPerWord - items.filter((item) => item.missed).length),
      ),
    );
  }
  return shuffle(
    [
      ...missed.sort(
        (a, b) => misses.get(b.id)!.misses - misses.get(a.id)!.misses,
      ),
      ...shuffle(fresh),
    ].slice(0, request.limit),
  );
}

/** Counts a miss, or forgives one after a correct answer. */
export async function recordDrillAnswer({
  language,
  id,
  cardId,
  correct,
}: AnswerRequest) {
  await db.transaction("rw", db.drillMisses, async () => {
    const previous = await db.drillMisses.get(id);
    if (!correct)
      await db.drillMisses.put({
        id,
        cardId,
        language,
        misses: (previous?.misses ?? 0) + 1,
        missedAt: Date.now(),
      });
    else if (previous && previous.misses > 1)
      await db.drillMisses.put({ ...previous, misses: previous.misses - 1 });
    else if (previous) await db.drillMisses.delete(id);
  });
}
