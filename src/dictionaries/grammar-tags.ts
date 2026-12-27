import {
  isProperNameMeaning,
  meaningTags,
  type LookupWord,
  type Meaning,
} from "@/dictionaries/model";

export const tagFeatures = new Map<string, [string, string[]]>(
  [
    ["UPOS", "NOUN,PROPN", "n noun s substantiv"],
    ["UPOS", "PROPN", "propn proper-noun"],
    ["UPOS", "VERB,AUX", "v verb"],
    ["UPOS", "ADJ", "adj adjective"],
    ["UPOS", "ADV", "adv adverb"],
    ["UPOS", "PRON,DET", "pron pronoun"],
    ["UPOS", "DET", "det determiner"],
    ["UPOS", "ADP", "prep preposition postposition"],
    ["UPOS", "CCONJ,SCONJ", "conj conjunction"],
    ["UPOS", "NUM", "num numeral"],
    ["UPOS", "INTJ", "int interj interjection intj"],
    ["UPOS", "PART", "particle ptkl"],
    ["Animacy", "Anim", "anim animate"],
    ["Animacy", "Inan", "inanim inanimate"],
    ["Gender", "Masc", "m masc masculine mask"],
    ["Gender", "Fem", "f fem feminine"],
    ["Gender", "Neut", "neut neuter"],
    ["Aspect", "Imp", "impf imperfective"],
    ["Aspect", "Perf", "pf perfective"],
    ["Number", "Sing", "sg singular"],
    ["Number", "Plur", "pl plural"],
    ["Case", "Nom", "nom nominative"],
    ["Case", "Gen", "gen genitive"],
    ["Case", "Dat", "dat dative"],
    ["Case", "Acc", "acc accusative"],
    ["Case", "Voc", "voc vocative"],
    ["Case", "Loc", "loc locative"],
    ["Case", "Ins", "ins instrumental"],
    ["VerbForm", "Inf", "inf infinitive"],
    ["VerbForm", "Part", "participle"],
    ["Voice", "Act", "active"],
    ["Voice", "Pass", "passive"],
    ["Tense", "Past", "past"],
    ["Tense", "Pres", "pres present"],
    ["Tense", "Fut", "fut future"],
    ["Mood", "Ind", "ind indicative"],
    ["Mood", "Cnd", "cond conditional"],
    ["Mood", "Imp", "imp imperative"],
    ["Reflex", "Yes", "vr refl reflexive"],
    ["VerbClass", "Strong", "strong unreg"],
    ["VerbClass", "Weak", "weak"],
  ].flatMap(([feature, values, aliases]) =>
    aliases!.split(" ").map((alias) => [alias, [feature!, values!.split(",")]]),
  ),
);

// German dictionaries split forms like "scheinbar", "genug" and "jeder" across entries.
export function definitionParts(pos: string, language?: string): string[] {
  if (language === "de") {
    if (pos === "ADJ" || pos === "ADV") return ["ADJ", "ADV", "DET"];
    if (pos === "DET") return ["DET", "PRON", "ADJ", "ADV"];
    if (pos === "PRON") return ["PRON", "DET"];
  }
  return [pos];
}

export function dictionaryTagValues(
  meanings: Pick<Meaning, "dictionaryId" | "tags">[],
  feature: string,
): string[] {
  return [
    ...new Set(
      meanings.flatMap((meaning) =>
        meaningTags(meaning).flatMap((tag) => {
          const explicit = tag.match(/^([A-Z][\w[\]]*)=(.+)$/u);
          if (explicit)
            return explicit[1] === feature ? explicit[2]!.split(",") : [];
          const rule = tagFeatures.get(tag.toLowerCase());
          if (rule?.[0] === feature) return rule[1];
          return feature === "UPOS" && tag.toLowerCase() === "vr"
            ? ["VERB", "AUX"]
            : [];
        }),
      ),
    ),
  ];
}

export function matchesImportedGender(
  meaning: Pick<Meaning, "dictionaryId" | "tags">,
  genders: readonly string[],
) {
  const tagged = dictionaryTagValues([meaning], "Gender");
  return !tagged.length || genders.some((gender) => tagged.includes(gender));
}

// Dictionaries shorten regions to flags: 🇩🇪BY is Bavaria, plain 🇩🇪 is standard.
const uncommonTag =
  /^(?:🇦🇹|🇨🇭|🇱🇮|🇩🇪.|regio|dialect|austrian|swiss|bavarian|swabian|alemannic|rare|uncmmn|dated|arch|obs|veralt)/iu;

/**
 * Leaves out a noun's rare gender, which is another word: "das Mensch" is
 * Austrian for a woman. A gender is rare when every entry marks it as regional,
 * rare or dated. Entries with a common gender stay, dialect or not.
 */
export function withoutRareGenders(meanings: Meaning[]) {
  const isUncommon = (meaning: Meaning) =>
    meaningTags(meaning).some((tag) => uncommonTag.test(tag));
  const common = dictionaryTagValues(
    meanings.filter(
      (meaning) => !isUncommon(meaning) && !isProperNameMeaning(meaning),
    ),
    "Gender",
  );
  if (!common.length) return meanings;
  return meanings.filter(
    (meaning) =>
      meaning.customDefinitions !== undefined ||
      !isUncommon(meaning) ||
      dictionaryTagValues([meaning], "Gender").every((gender) =>
        common.includes(gender),
      ),
  );
}

const obsoleteTag = /^(?:veraltet|obsolete|obs|archaic)$/iu;

/** Whether every sense of a word that names its part of speech is obsolete. */
export function obsoleteOnly(word: Pick<LookupWord, "meanings">) {
  const senses = word.meanings.filter(
    (meaning) => dictionaryTagValues([meaning], "UPOS").length,
  );
  return (
    senses.length > 0 &&
    senses.every((meaning) =>
      meaningTags(meaning).some((tag) => obsoleteTag.test(tag)),
    )
  );
}
