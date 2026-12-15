import type { VerbClass } from "@/cards/model";
import type { DictionaryInflection } from "@/dictionaries/inflections";
import type { DrillCell } from "@/drills/model";

// German and English Wiktionary form labels, mapped to UD feature values.
const words: Record<string, [string, string]> = {
  nominativ: ["Case", "Nom"],
  nominative: ["Case", "Nom"],
  genitiv: ["Case", "Gen"],
  genitive: ["Case", "Gen"],
  dativ: ["Case", "Dat"],
  dative: ["Case", "Dat"],
  akkusativ: ["Case", "Acc"],
  accusative: ["Case", "Acc"],
  singular: ["Number", "Sing"],
  plural: ["Number", "Plur"],
  first: ["Person", "1"],
  second: ["Person", "2"],
  third: ["Person", "3"],
  präsens: ["Tense", "Pres"],
  present: ["Tense", "Pres"],
  präteritum: ["Tense", "Past"],
  preterite: ["Tense", "Past"],
  indikativ: ["Mood", "Ind"],
  indicative: ["Mood", "Ind"],
  imperativ: ["Mood", "Imp"],
  imperative: ["Mood", "Imp"],
};
// Forms outside the drilled paradigm: other moods, adjective declension,
// derived words, and forms a learner should not be asked to produce.
const excluded =
  /\b(?:konjunktiv|subjunctive|conditional|passiv|passive|positiv|positive|komparativ|comparative|superlativ|superlative|stark|starken|strong|schwach|schwachen|weak|gemischt|gemischten|mixed|diminutiv\w*|diminutive|obsolete|archaic|veraltet|dated|rare|regional|dialect\w*|alt-of|abbreviation|nonstandard|colloquial|umgangssprachlich)\b/iu;
const variant = /\b(?:variante|variant|alternative)\b/iu;

/** UD features of one form label, or undefined when it is not drilled. */
function labelCells(label: string): DrillCell[] {
  const text = label
    .toLocaleLowerCase("de")
    .replace(
      /\b([123])\.\s*person\b/gu,
      (_, person: string) => ["first", "second", "third"][Number(person) - 1]!,
    )
    .replace(/-person\b/gu, "");
  if (excluded.test(text)) return [];
  if (/\b(?:partizip\s+(?:perfekt|ii|2)|past\s+participle)\b/iu.test(text))
    return [{ VerbForm: "Part", Tense: "Past" }];
  if (/\b(?:partizip|participle)\b/iu.test(text)) return [];
  const values = new Map<string, Set<string>>();
  for (const token of text.split(/\s+/u))
    for (const part of token.split("/")) {
      const feature = words[part];
      if (!feature) continue;
      const set = values.get(feature[0]) ?? new Set<string>();
      set.add(feature[1]);
      values.set(feature[0], set);
    }
  if (!values.has("Number")) return [];
  const finite =
    values.has("Person") || values.has("Tense") || values.has("Mood");
  if (finite) {
    if (values.has("Case")) return [];
    const mood = values.get("Mood") ?? new Set(["Ind"]);
    if (mood.has("Imp")) {
      values.set("Mood", new Set(["Imp"]));
      values.delete("Tense");
      values.set("Person", new Set(["2"]));
    } else {
      if (!values.has("Person") || !values.has("Tense")) return [];
      values.set("Mood", mood);
    }
  } else if (!values.has("Case")) return [];
  let cells: DrillCell[] = [{}];
  for (const [feature, options] of values)
    cells = cells.flatMap((cell) =>
      [...options].map((value) => ({ ...cell, [feature]: value })),
    );
  return cells;
}

export function cellKey(cell: DrillCell) {
  return Object.entries(cell)
    .sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(([feature, value]) => `${feature}=${value}`)
    .join("|");
}

export type ParadigmCell = { cell: DrillCell; forms: string[] };

function sourceCells(
  inflections: DictionaryInflection[],
  lemma: string,
  noun: boolean,
) {
  const cells = new Map<
    string,
    { cell: DrillCell; forms: string[]; variants: string[] }
  >();
  for (const { form, labels } of inflections)
    for (const label of labels)
      for (const cell of labelCells(label)) {
        if (noun !== "Case" in cell) continue;
        const key = cellKey(cell);
        const entry = cells.get(key) ?? { cell, forms: [], variants: [] };
        const list = variant.test(label) ? entry.variants : entry.forms;
        if (!list.includes(form)) list.push(form);
        cells.set(key, entry);
      }
  const result = new Map<string, ParadigmCell>(
    [...cells].map(([key, { cell, forms, variants }]) => [
      key,
      {
        cell,
        forms: [...forms, ...variants.filter((form) => !forms.includes(form))],
      },
    ]),
  );
  if (noun && result.size) {
    // A table lists only the singular forms that differ from the headword.
    for (const Case of ["Nom", "Gen", "Dat", "Acc"]) {
      const cell = { Case, Number: "Sing" };
      const key = cellKey(cell);
      const listed = result.get(key);
      const standard = cells.get(key)?.forms ?? [];
      if (!listed) result.set(key, { cell, forms: [lemma] });
      // The dative -e ("dem Hause") is optional.
      else if (
        !standard.length ||
        listed.forms.every((form) => form === `${lemma}e`)
      )
        listed.forms = [lemma, ...listed.forms.filter((f) => f !== lemma)];
    }
  }
  return result;
}

/**
 * The attested forms of a word by grammar cell. When several dictionaries
 * list a cell, only forms they agree on are kept, and a cell they disagree on
 * is dropped. Standard forms come before variants.
 */
export function paradigm(
  sources: DictionaryInflection[][],
  lemma: string,
  noun: boolean,
) {
  const tables = sources
    .map((source) => sourceCells(source, lemma, noun))
    .filter((table) => table.size);
  const keys = new Set(tables.flatMap((table) => [...table.keys()]));
  const result = new Map<string, ParadigmCell>();
  for (const key of keys) {
    const listed = tables.flatMap((table) => table.get(key) ?? []);
    const forms = listed[0]!.forms.filter((form) =>
      listed.every((entry) => entry.forms.includes(form)),
    );
    if (forms.length) result.set(key, { cell: listed[0]!.cell, forms });
  }
  return result;
}

/**
 * Whether a verb's preterite differs from the regular -te pattern, as in
 * ging, kam, brachte, or hatte.
 */
export function isIrregularVerb(
  lemma: string,
  preterite: string[],
  ending = "te",
) {
  return preterite.some((form) => {
    const [finite, ...particles] = form.split(/\s+/u);
    const particle = particles.join("");
    const base =
      particle && lemma.startsWith(particle)
        ? lemma.slice(particle.length)
        : lemma;
    const stem = base.replace(/e?n$/u, "");
    return (
      !!finite &&
      finite !== `${stem}${ending}` &&
      finite !== `${stem}e${ending}` &&
      // -eln/-ern verbs keep their stem: wandern -> wanderte.
      finite !== `${base.replace(/n$/u, "")}${ending}`
    );
  });
}

/** Dictionaries list both verbs' forms together, without their class. */
export function verbClassForms(
  lemma: string,
  verbClass: VerbClass,
  key: string,
  forms: string[],
) {
  const matching = forms.filter(
    (form) =>
      (key === "study_form_participle"
        ? form.endsWith("en")
        : isIrregularVerb(
            lemma,
            [form],
            key === "study_form_present" ? "t" : "te",
          )) ===
      (verbClass === "Strong"),
  );
  // "bewegt" is the present tense of both verbs.
  return matching.length ? matching : forms;
}
