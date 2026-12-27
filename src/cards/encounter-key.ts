import { normalize } from "@/languages/text";
import type { AnalysisToken, OccurrenceGrammar } from "@/languages/analysis";
import type { CardEncounter, Note, NounGender, VerbClass } from "@/cards/model";
import {
  definitionParts,
  dictionaryTagValues,
  withoutRareGenders,
} from "@/dictionaries/grammar-tags";
import type { Meaning } from "@/dictionaries/model";
import { germanNounField } from "@/cards/noun-article";

export type EncounterIdentity = {
  context: { surface: string; language?: string };
  pos: string;
  feats: Record<string, string>;
};

export function cardEncounterKey(encounter: EncounterIdentity): string {
  return JSON.stringify([
    normalize(encounter.context.surface)
      .trim()
      .replace(/\s+/gu, " ")
      .toLocaleLowerCase(encounter.context.language || "und"),
    encounter.pos,
    Object.entries(encounter.feats)
      .sort(([left], [right]) => left.localeCompare(right, "en"))
      .map(([feature, value]) => [
        feature,
        [...new Set(value.split(","))].sort().join(","),
      ]),
    ...(encounter.context.language === "de" &&
    (!encounter.pos || encounter.pos === "VERB")
      ? ["de"]
      : []),
  ]);
}

export type ReadingCardIdentity = {
  encounterKey?: string;
  importedGenders?: readonly string[];
  frequencyGender?: NounGender;
  verbClass?: VerbClass;
};

export function readingCardIdentity(
  note: Note,
  lemma = "",
): ReadingCardIdentity {
  if (note.encounter) return { encounterKey: cardEncounterKey(note.encounter) };
  if (note.frequency?.gender) return { frequencyGender: note.frequency.gender };
  const { verbClass } = note;
  if (note.importedGenders)
    return { importedGenders: note.importedGenders, verbClass };
  if (!note.sourceId && !Array.isArray(note.source?.importedNotes))
    return { verbClass };
  const gender =
    note.language === "de" ? germanNounField(lemma).gender : undefined;
  return { importedGenders: gender ? [gender] : [], verbClass };
}

export function importedGendersMatch(
  importedGenders: readonly string[],
  pos: string,
  gender?: string,
) {
  return (
    !importedGenders.length ||
    ((!pos ||
      pos.split(",").some((part) => part === "NOUN" || part === "PROPN")) &&
      (!gender ||
        gender.split(",").some((value) => importedGenders.includes(value))))
  );
}

// Keys are compared within one dictionary word. A separated German verb
// may have been mined on the particle alone. Offline scans have no POS.
export function compatibleVerbKey(keys: string[], key: string) {
  if (!key.endsWith(',"de"]')) return;
  const [, pos] = JSON.parse(key) as [string, string];
  const compatible = keys.filter(
    (candidate) =>
      candidate.endsWith(',"de"]') &&
      (pos === "VERB" || JSON.parse(candidate)[1] === "VERB"),
  );
  // Never pick arbitrarily between separately mined forms.
  if (compatible.length === 1) return compatible[0];
}

const wordClass = (pos: string) =>
  ({ PROPN: "NOUN", ADV: "ADJ", AUX: "VERB" })[pos] ?? pos;

/**
 * The saved card for another form of the same word: "den Flug" and "viele
 * Flüge" belong to "der Flug". Nouns of another gender are another word. The
 * parts of a compound ("Abschiebe|flug") have no word class or gender.
 */
export function compatibleFormKey(keys: string[], key: string) {
  const read = (value: string) => {
    const [surface, pos, feats] = JSON.parse(value) as [
      string,
      string,
      [string, string][],
    ];
    return { surface, pos: wordClass(pos), feats: new Map(feats) };
  };
  const current = read(key);
  const compatible = keys.filter((candidate) => {
    const saved = read(candidate);
    if (!saved.pos || !current.pos) return true;
    if (saved.pos !== current.pos) return false;
    // German verb forms are matched by compatibleVerbKey.
    if (current.pos === "VERB")
      return (
        !key.endsWith(',"de"]') &&
        saved.feats.get("Reflex") === current.feats.get("Reflex")
      );
    const gender = current.feats.get("Gender")?.split(",");
    const savedGender = saved.feats.get("Gender")?.split(",");
    return (
      current.pos !== "NOUN" ||
      !gender ||
      !savedGender ||
      gender.some((value) => savedGender.includes(value))
    );
  });
  return (
    compatible.find((saved) => read(saved).surface === current.surface) ??
    compatible[0]
  );
}

export function cardsForEncounter<T extends ReadingCardIdentity>(
  cards: readonly T[],
  key: string,
): readonly T[] {
  const exact = cards.filter((card) => card.encounterKey === key);
  if (exact.length) return exact;
  if (cards.length && key.endsWith(',"de"]')) {
    const compatible = compatibleVerbKey(
      [
        ...new Set(
          cards.flatMap((card) =>
            card.encounterKey ? [card.encounterKey] : [],
          ),
        ),
      ],
      key,
    );
    if (compatible)
      return cards.filter((card) => card.encounterKey === compatible);
  }
  const form = compatibleFormKey(
    cards.flatMap((card) => (card.encounterKey ? [card.encounterKey] : [])),
    key,
  );
  const otherForm = form
    ? cards.filter((card) => card.encounterKey === form)
    : [];
  if (
    !cards.some(
      (card) => card.importedGenders !== undefined || card.frequencyGender,
    )
  )
    return otherForm;
  const [, pos, feats] = JSON.parse(key) as [
    string,
    string,
    [string, string][],
  ];
  const gender = feats.find(([feature]) => feature === "Gender")?.[1];
  const imported = cards.filter(
    (card) =>
      card.importedGenders !== undefined &&
      importedGendersMatch(card.importedGenders, pos, gender),
  );
  if (imported.length) return imported;
  const frequency = cards.filter(
    (card) =>
      card.frequencyGender &&
      importedGendersMatch([card.frequencyGender], pos, gender),
  );
  return frequency.length ? frequency : otherForm;
}

export function grammarFeatures(
  grammar: OccurrenceGrammar,
  components?: AnalysisToken[],
) {
  const { sentence, tokenIds, group } = grammar;
  if (group) return { pos: "VERB", feats: { ...group.feats } };
  const tokens =
    components ??
    sentence.tokens.filter((token) => tokenIds.includes(token.id));
  const feats: Record<string, string> = {};
  for (const token of tokens)
    for (const [feature, value] of Object.entries(token.feats))
      feats[feature] = [
        ...new Set(
          [feats[feature], value]
            .filter(Boolean)
            .flatMap((part) => part!.split(",")),
        ),
      ]
        .sort()
        .join(",");
  return {
    pos: [...new Set(tokens.map((token) => token.upos))].sort().join(","),
    feats,
  };
}

export function meaningsForEncounter(
  meanings: Meaning[],
  encounter: CardEncounter,
  lemma: string,
): Meaning[] {
  const parts = encounter.pos
    .split(",")
    .filter(Boolean)
    .flatMap((pos) => definitionParts(pos, encounter.context.language));
  // Parts of compounds have no grammar: "Menschen" in "Menschenzimmer" is the
  // noun, not the interjection "Mensch!".
  if (
    !parts.length &&
    encounter.context.language === "de" &&
    /^\p{Lu}/u.test(lemma) &&
    dictionaryTagValues(meanings, "UPOS").includes("NOUN")
  )
    parts.push("NOUN");
  if (
    encounter.feats.VerbForm === "Part" &&
    parts.some((part) => part === "ADJ" || part === "ADV")
  )
    parts.push("VERB", "AUX");
  let matching = meanings;
  for (const feature of ["UPOS", "Gender", "Animacy", "Aspect"]) {
    const actual =
      feature === "UPOS" ? parts : (encounter.feats[feature]?.split(",") ?? []);
    const fits = (values: string[]) =>
      actual.some((value) => values.includes(value));
    // The parser calls "her" in "hinter dir her" a preposition, but the
    // dictionaries have only the adverb. Never hide every definition.
    if (!fits(dictionaryTagValues(matching, feature))) continue;
    matching = matching.filter((meaning) => {
      const allowed = dictionaryTagValues([meaning], feature);
      return (
        meaning.dictionaryId === "personal" ||
        meaning.customDefinitions !== undefined ||
        !allowed.length ||
        fits(allowed)
      );
    });
  }
  return encounter.feats.Gender ? matching : withoutRareGenders(matching);
}
