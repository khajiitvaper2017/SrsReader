import type { NounGender } from "@/cards/model";
import {
  dictionaryTagValues,
  matchesImportedGender,
} from "@/dictionaries/grammar";
import { isProperNameMeaning, type Meaning } from "@/dictionaries/model";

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
