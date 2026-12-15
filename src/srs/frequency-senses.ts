import type { Note, NounGender, VerbClass } from "@/cards/model";
import { definitionText } from "@/dictionaries/definitions";
import { sectionTexts } from "@/dictionaries/etymology";
import {
  dictionaryTagValues,
  matchesImportedGender,
  obsoleteOnly,
} from "@/dictionaries/grammar-tags";
import { isProperNameMeaning, type Meaning } from "@/dictionaries/model";
import type { Vocabulary } from "@/vocabulary/model";

export function frequencyMeaning(
  meaning: Pick<Meaning, "dictionaryId" | "tags">,
  gender?: NounGender,
) {
  if (isProperNameMeaning(meaning)) return false;
  if (!gender) return true;
  const parts = dictionaryTagValues([meaning], "UPOS");
  return (
    (!parts.length || parts.includes("NOUN")) &&
    matchesImportedGender(meaning, [gender])
  );
}

export function frequencyGenders(
  language: string,
  meanings: readonly Meaning[],
) {
  if (language !== "de") return [];
  return dictionaryTagValues(
    meanings.filter(
      (meaning) =>
        frequencyMeaning(meaning) &&
        dictionaryTagValues([meaning], "UPOS").includes("NOUN"),
    ),
    "Gender",
  ).filter(
    (gender): gender is NounGender =>
      gender === "Fem" || gender === "Masc" || gender === "Neut",
  );
}

type TaggedMeaning = Pick<Meaning, "dictionaryId" | "tags">;

/** The one class an entry is tagged with; "weak strong" is a single verb. */
function taggedVerbClass(meaning: TaggedMeaning) {
  if (!dictionaryTagValues([meaning], "UPOS").includes("VERB")) return;
  const classes = dictionaryTagValues([meaning], "VerbClass");
  return classes.length === 1 ? (classes[0] as VerbClass) : undefined;
}

/**
 * Both classes, in dictionary order, when one dictionary lists a strong and
 * a weak German verb under the same spelling (bewog and bewegte).
 */
export function verbClasses(
  language: string,
  meanings: readonly Meaning[],
): VerbClass[] {
  if (language !== "de") return [];
  // Dictionaries disagree on irregular weak verbs such as bringen, so classes
  // are compared only within one of them.
  for (const entries of Map.groupBy(
    meanings,
    (meaning) => meaning.dictionaryId,
  ).values()) {
    const classes = new Set(
      entries
        .filter((meaning) => !obsoleteOnly({ meanings: [meaning] }))
        .flatMap((meaning) => taggedVerbClass(meaning) ?? []),
    );
    if (classes.size > 1) return [...classes];
  }
  return [];
}

/** Entries without a class stay on both cards, like nouns without a gender. */
export function matchesVerbClass(
  meaning: TaggedMeaning,
  verbClass: VerbClass,
  meanings: readonly TaggedMeaning[],
) {
  const tagged = taggedVerbClass(meaning);
  if (tagged) return tagged === verbClass;
  // German Wiktionary marks only the strong one of two verbs.
  return (
    verbClass === "Weak" ||
    !dictionaryTagValues([meaning], "UPOS").includes("VERB") ||
    dictionaryTagValues([meaning], "VerbClass").length > 0 ||
    !meanings.some(
      (other) =>
        other.dictionaryId === meaning.dictionaryId &&
        taggedVerbClass(other) === "Strong",
    )
  );
}

const textWords = (text: string) =>
  text.toLocaleLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];

/**
 * The verb a card already teaches: the one whose listed forms include the
 * mined form, or whose definitions include the short answer.
 */
export function noteVerbClass(
  word: Pick<Vocabulary, "language" | "meanings">,
  note: Pick<Note, "encounter" | "reviewAnswer">,
): VerbClass | undefined {
  const classes = verbClasses(word.language, word.meanings);
  if (!classes.length) return;
  const { encounter } = note;
  const evidence = encounter
    ? [encounter.context.surface]
    : (note.reviewAnswer ?? "").replace(/\([^)]*\)/gu, "").split(/[,;/\n]/u);
  const matching = classes.filter((verbClass) => {
    const meanings = word.meanings.filter(
      (meaning) => taggedVerbClass(meaning) === verbClass,
    );
    const known = new Set(
      textWords(
        encounter
          ? sectionTexts(meanings, "Grammar").join(" ")
          : meanings
              .map(({ definitions }) => definitionText(definitions))
              .join(" "),
      ),
    );
    return evidence.some((text) => {
      const words = textWords(text);
      return words.length > 0 && words.every((word) => known.has(word));
    });
  });
  if (matching.length === 1) return matching[0];
  return encounter ? undefined : classes[0];
}
