import { germanCompoundEtymology } from "@/dictionaries/etymology";
import type {
  CardDocument,
  CardEncounter,
  CardStudyDetails,
  VerbClass,
} from "@/cards/model";
import { nounArticle } from "@/cards/noun-article";
import { filterReflexiveSenses } from "@/cards/reflexive-senses";
import { lookupCardWord } from "@/cards/dictionary-word";
import { germanReflexiveBase, withoutGermanSubject } from "@/languages/text";
import {
  meaningsForEncounter,
  readingCardIdentity,
} from "@/cards/encounter-key";
import { prepareDictionarySnapshot } from "@/cards/snapshot";
import { dictionaryDisplay } from "@/dictionaries/display";
import { getSettings } from "@/settings/store";
import { dictionaryIpa } from "@/dictionaries/ipa";
import { dictionaryPronunciations } from "@/dictionaries/pronunciation";
import { isProperNameMeaning, type Meaning } from "@/dictionaries/model";
import { verbClassForms } from "@/drills/paradigm";
import { frequencyMeaning, matchesVerbClass } from "@/srs/frequency-senses";
import {
  dictionaryPartsOfSpeech,
  dictionaryTagValues,
  importedPartLabels,
  importedPartValues,
  matchesImportedGender,
  meaningsForImportedParts,
} from "@/dictionaries/grammar";
import {
  dictionaryInflections,
  type DictionaryInflection,
} from "@/dictionaries/inflections";
import { db } from "@/platform/database/db";
import { t } from "@/shared/i18n/i18n";
import type { Vocabulary } from "@/vocabulary/model";
import { applyDefinitionOverrides } from "@/vocabulary/definitions";
import { cardStyles, withCardStyles } from "@/cards/styles";

function lexicalClass(meanings: Meaning[], imported: string[]) {
  if (imported.some((part) => /^phrase$/i.test(part))) return undefined;
  const supplied = importedPartValues(imported);
  const parts = supplied.length
    ? supplied
    : dictionaryTagValues(meanings, "UPOS");
  const noun = parts.some((part) => part === "NOUN" || part === "PROPN");
  const verb = parts.some((part) => part === "VERB" || part === "AUX");
  return noun === verb ? undefined : noun ? "noun" : "verb";
}

function cardStudyDetails(
  language: string,
  meanings: Meaning[],
  inflections: DictionaryInflection[],
  encounter?: CardEncounter,
  imported: string[] = [],
  verb?: { lemma: string; verbClass: VerbClass },
): CardStudyDetails {
  const study: CardStudyDetails = {
    partsOfSpeech: encounter
      ? encounter.pos
          .split(",")
          .filter(Boolean)
          .map((pos) =>
            t(`sentence_grammar.pos.${pos}`, {
              defaultValue: pos,
              nsSeparator: false,
            }),
          )
      : imported.length
        ? importedPartLabels(imported)
        : dictionaryPartsOfSpeech(meanings),
    forms: [],
    ipa: dictionaryPronunciations(meanings),
  };
  if (encounter) {
    study.grammar = Object.entries(encounter.feats)
      .sort(([left], [right]) => left.localeCompare(right, "en"))
      .map(([feature, value]) => {
        const translated = value
          .split(",")
          .map((part) =>
            t(`sentence_grammar.values.${feature}.${part}`, {
              defaultValue: part,
              nsSeparator: false,
            }),
          )
          .join(" / ");
        return /^(Animacy|Gender|Number|Case|Tense|VerbForm|Aspect|Voice|Mood|Polarity|Person)$/u.test(
          feature,
        )
          ? translated
          : `${t(`sentence_grammar.features.${feature}`, {
              defaultValue: feature,
              nsSeparator: false,
            })}: ${translated}`;
      });
  }
  const kind = lexicalClass(meanings, imported);
  if (
    kind === "noun" ||
    encounter?.pos.split(",").some((pos) => pos === "NOUN" || pos === "PROPN")
  ) {
    const genders = dictionaryTagValues(
      meanings.filter((meaning) =>
        dictionaryTagValues([meaning], "UPOS").some(
          (part) => part === "NOUN" || part === "PROPN",
        ),
      ),
      "Gender",
    );
    study.article = nounArticle(language, encounter?.feats.Gender, genders);
    if (genders.length > 1) return study;
  }
  // Other languages get the plural only, for plural audio.
  if (!kind || (language !== "de" && kind !== "noun")) return study;
  const categories =
    kind === "noun"
      ? [
          {
            key: "study_form_plural",
            // "Nominativ Plural", "nominative plural", or "plural" where
            // nouns have no cases; not a gendered or definite form.
            matches: (label: string) =>
              /\bplural\b/iu.test(label) &&
              (/\bnominativ(?:e)?\b/iu.test(label) ||
                !/\b(?:genitiv|genitive|dativ|dative|akkusativ|accusative|instrumental|locative|lokativ|vocative|vokativ|ablative|partitive|prepositional|oblique)\b/iu.test(
                  label,
                )) &&
              !/person|partizip|participle|feminine|masculine|neuter|diminutive|(?<!in)definite/iu.test(
                label,
              ),
          },
          ...(language === "de"
            ? [
                {
                  key: "study_form_genitive",
                  matches: (label: string) =>
                    /\b(?:genitiv|genitive)\b/iu.test(label) &&
                    /\bsingular\b/iu.test(label),
                },
              ]
            : []),
        ]
      : [
          {
            key: "study_form_present",
            matches: (label: string) =>
              /(?:3\.\s*person|third.person)/iu.test(label) &&
              /\bsingular\b/iu.test(label) &&
              /\b(?:präsens|present)\b/iu.test(label) &&
              /\b(?:indikativ|indicative)\b/iu.test(label),
          },
          {
            key: "study_form_past",
            matches: (label: string) =>
              /(?:3\.\s*person|third.person)/iu.test(label) &&
              /\bsingular\b/iu.test(label) &&
              /\b(?:präteritum|past|preterite)\b/iu.test(label),
          },
          {
            key: "study_form_participle",
            matches: (label: string) =>
              /\bpartizip\s+(?:perfekt|ii|2)\b|\bpast\s+participle\b/iu.test(
                label,
              ),
          },
        ];
  for (const category of categories) {
    let forms = [
      ...new Set(
        inflections
          .filter((entry) =>
            entry.labels.some(
              (label) =>
                !/\b(?:konjunktiv|subjunctive|conditional|imperativ|imperative|passiv|passive)\b/iu.test(
                  label,
                ) && category.matches(label),
            ),
          )
          .map((entry) =>
            kind === "verb" && language === "de"
              ? withoutGermanSubject(entry.form)
              : entry.form,
          ),
      ),
    ];
    if (kind === "verb" && verb)
      forms = verbClassForms(verb.lemma, verb.verbClass, category.key, forms);
    if (!forms.length) continue;
    study.forms.push({ label: t(category.key), value: forms.join(" / ") });
    if (category.key === "study_form_plural") study.plural = forms[0];
  }
  return study;
}

export async function prepareStudyDocument(
  document: CardDocument,
  saved?: Vocabulary,
): Promise<CardDocument> {
  const reader = document.noteType.id.startsWith("reader:");
  if (!document.note.wordId) return document;
  const encounter = document.note.encounter;
  const imported = document.note.importedPartsOfSpeech ?? [];
  const word = saved ?? (await db.vocabulary.get(document.note.wordId));
  if (!word)
    return reader && (encounter || imported.length)
      ? {
          ...document,
          study: cardStudyDetails(
            document.note.language,
            [],
            [],
            encounter,
            imported,
          ),
        }
      : document;
  const { importedGenders } = readingCardIdentity(document.note, word.lemma);
  const frequency = document.note.frequency;
  const settings = { ...(await getSettings()), studyLanguage: word.language };
  const live =
    (await lookupCardWord(word.lemma, word.reading, settings, { imported }))
      ?.meanings ?? [];
  const liveDictionaries = new Set(live.map((meaning) => meaning.dictionaryId));
  const visible = (id: string) =>
    !word.hiddenDictionaries?.includes(id) &&
    dictionaryDisplay(id, settings) !== "hide";
  let meanings = meaningsForImportedParts(
    applyDefinitionOverrides(
      [
        ...word.meanings.filter(
          (meaning) =>
            meaning.tags !== "ipa" &&
            !liveDictionaries.has(meaning.dictionaryId),
        ),
        ...live.filter((meaning) => meaning.tags !== "ipa"),
        ...(reader ? await dictionaryIpa(word) : []),
      ],
      word,
    ),
    imported,
  );
  const hasCommonNoun =
    reader &&
    word.language === "de" &&
    !encounter?.pos.includes("PROPN") &&
    !importedPartValues(imported).includes("PROPN") &&
    meanings.some(
      (meaning) =>
        !isProperNameMeaning(meaning) &&
        dictionaryTagValues([meaning], "UPOS").includes("NOUN"),
    );
  const { verbClass } = document.note;
  const entries = [...word.meanings, ...live];
  const matchesStudy = (meaning: Pick<Meaning, "dictionaryId" | "tags">) =>
    (!frequency || frequencyMeaning(meaning, frequency.gender)) &&
    (!hasCommonNoun || !isProperNameMeaning(meaning)) &&
    (!verbClass || matchesVerbClass(meaning, verbClass, entries)) &&
    (!importedGenders?.length ||
      matchesImportedGender(meaning, importedGenders));
  meanings = meanings.filter(
    (meaning) => matchesStudy(meaning) && visible(meaning.dictionaryId),
  );
  // Redirect forms have no sense ID, so they cannot distinguish lexical genders.
  const ambiguousGender =
    dictionaryTagValues(
      meanings.filter((meaning) =>
        dictionaryTagValues([meaning], "UPOS").some(
          (part) => part === "NOUN" || part === "PROPN",
        ),
      ),
      "Gender",
    ).length > 1;
  if (encounter)
    meanings = meaningsForEncounter(meanings, encounter, word.lemma);
  const kind = lexicalClass(meanings, imported);
  const lemma = germanReflexiveBase(word.language, word.lemma) ?? word.lemma;
  const inflections =
    reader &&
    !ambiguousGender &&
    (word.language === "de" ? kind : kind === "noun")
      ? await dictionaryInflections(lemma, meanings)
      : [];
  const study = cardStudyDetails(
    word.language,
    meanings,
    inflections,
    encounter,
    imported,
    verbClass && { lemma, verbClass },
  );
  const compound =
    reader && word.language === "de"
      ? germanCompoundEtymology(meanings, word.lemma)
      : undefined;
  if (compound)
    study.forms.push({
      label: t("compound_parts"),
      value: compound.map(({ term }) => term).join(" + "),
    });
  if (imported.some((part) => /^phrase$/i.test(part)))
    study.article = undefined;
  else if (importedGenders?.length)
    study.article = nounArticle(word.language, undefined, importedGenders);
  else if (frequency?.gender)
    study.article = nounArticle(word.language, frequency.gender, []);
  else if (/\s/u.test(word.lemma)) study.article = undefined;
  const fresh = meanings.filter((meaning) =>
    liveDictionaries.has(meaning.dictionaryId),
  );
  const field = document.noteType.bindings.definitions;
  let stored =
    reader && field !== undefined ? (document.note.fields[field] ?? "") : "";
  if (stored.includes("srs-meaning")) {
    // Study documents are prepared in pages, which parse HTML natively.
    const html = new DOMParser().parseFromString(
      `<html><body>${stored}</body></html>`,
      "text/html",
    );
    for (const section of html.querySelectorAll(
      "section.srs-meaning[data-dictionary]",
    )) {
      const dictionaryId = section.getAttribute("data-dictionary")!;
      const tags =
        section.querySelector(":scope > .srs-tags")?.textContent ?? "";
      if (
        liveDictionaries.has(dictionaryId) ||
        !visible(dictionaryId) ||
        !matchesStudy({ dictionaryId, tags })
      )
        section.remove();
    }
    // The live definitions below start with their own part of speech.
    if (fresh.length) html.querySelector("[data-srs-pos]")?.remove();
    stored = html.body.innerHTML;
  }
  let css = document.noteType.css;
  if (fresh.length) {
    const { html, styles, dictionaryAssets } = await prepareDictionarySnapshot(
      { id: document.note.wordId, meanings: fresh },
      { live: true },
    );
    stored += html;
    study.dictionaryAssets = dictionaryAssets;
    // Shown, not saved: its styles join this document's note type styles.
    css = withCardStyles(css, cardStyles(css), styles);
  }
  study.definitions =
    germanReflexiveBase(word.language, word.lemma) ||
    encounter?.feats.Reflex?.split(",").includes("Yes")
      ? filterReflexiveSenses(stored)
      : stored;
  return { ...document, noteType: { ...document.noteType, css }, study };
}
