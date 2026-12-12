import {
  isProperNameMeaning,
  meaningTags,
  type LookupWord,
} from "@/dictionaries/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";

export const verb = (word: LookupWord) =>
  dictionaryTagValues(word.meanings, "UPOS").includes("VERB");

// These spellings are often separate dictionary entries. Only collapse a
// determiner when a nominal continuation and the base entry are both present.
export function determiner(form: string, next: string, entries: LookupWord[]) {
  if (!/^(?:\p{Lu}|\p{Ll}+e[nmrs]?$)/u.test(next)) return;
  if (form === "beiden") return entries.find((w) => w.lemma === "beide");
  const base = /^(?:den|dem|des)$/u.test(form)
    ? "der"
    : /^(ein|kein|mein|dein|ihr|sein|unser)e[nmrs]?$/u.exec(form)?.[1];
  if (base)
    return entries.find(
      (w) =>
        w.lemma === base &&
        (base !== "sein" ||
          dictionaryTagValues(w.meanings, "UPOS").includes("DET")),
    );
}

export function adjective(
  form: string,
  previous: string,
  next: string,
  entries: LookupWord[],
) {
  if (
    !/e[nmrs]?$/u.test(form) ||
    /^(?:einig|meist|viel|wenig|ander|jed)e[nmrs]?$/u.test(form)
  )
    return;
  if (entries[0]!.forms.some((f) => f.includes("comparative"))) return;
  const stem = form.replace(/e[nmrs]?$/u, "");
  // A modifier may be separated from its noun by another adjective.
  if (
    !(stem === "gleich" && /^(?:der|die|das|den|dem|des)$/iu.test(previous)) &&
    !/^\p{Lu}/u.test(next) &&
    !(
      /^(?:der|die|das|den|dem|des|ein\w*)$/iu.test(previous) &&
      /^\p{Ll}+e[nmrs]?$/u.test(next)
    )
  )
    return;
  return entries.find(
    (w) =>
      (w.lemma === stem || w.lemma === stem + "e") &&
      w.forms.some((f) => /strong|weak|mixed|Deklination/iu.test(f)) &&
      dictionaryTagValues(w.meanings, "UPOS").includes("ADJ"),
  );
}

export function finiteVerb(
  form: string,
  previous: string,
  next: string,
  entries: LookupWord[],
) {
  const first = entries[0]!;
  // "besuchte er" and "er besuchte die" are verbs. In "die besuchte Stadt"
  // the very same spelling belongs to the adjective.
  const finiteContext =
    /^(?:er|sie|es|wir|man|sich)$/iu.test(next) ||
    ((/^(?:er|sie|es|wir|man)$/iu.test(previous) ||
      /^\p{Lu}/u.test(previous)) &&
      ((!next && !form.endsWith("te")) ||
        /^(?:dass|wie|warum|wer|ob|der|die|das|den|dem|des)$/iu.test(next)));
  if (
    finiteContext &&
    /t(?:e|en)?$/u.test(form) &&
    first.lemma.endsWith("t") &&
    dictionaryTagValues(first.meanings, "UPOS").includes("ADJ")
  ) {
    const stem = first.lemma.replace(/([dt])et$|t$/u, "$1");
    const base = entries.find(
      (w) =>
        w.lemma === stem + "en" &&
        verb(w) &&
        w.forms.some((f) => f.includes("third-person singular present")),
    );
    if (base) return base;
  }
  const imperative = first.forms.some((f) => f.includes("imperative"));
  if (/[äöü]/u.test(form) && /[aou]e/u.test(first.lemma)) {
    const standard = entries.find(
      (w) =>
        /[äöü]/u.test(w.lemma) &&
        verb(w) &&
        w.lemma
          .replaceAll("ü", "ue")
          .replaceAll("ä", "ae")
          .replaceAll("ö", "oe") === first.lemma,
    );
    if (standard) return standard;
  }
  if (
    imperative &&
    (previous || form === "hat") &&
    !/^(?:du|ihr)$/iu.test(previous)
  ) {
    const finite = entries.find(
      (w) =>
        w.forms.some((f) =>
          /third-person singular present indicative/u.test(f),
        ) && verb(w),
    );
    if (finite) return finite;
    if (form.endsWith("t") && /^\p{Lu}|^(?:er|sie|es|man|wer)$/u.test(previous))
      return entries.find(
        (w) => w.lemma === form.slice(0, -1) + "en" && verb(w),
      );
  }

  // A strong past plural may look like another infinitive ("sie riefen").
  // Demand the same stem and an attested vowel change (ie → u).
  if (
    /ie\p{Ll}+en$/u.test(form) &&
    first.lemma === form &&
    verb(first) &&
    /^\p{Lu}|^(?:sie|wir)$/u.test(previous)
  ) {
    const infinitive = form.replace(/ie(?=\p{Ll}+en$)/u, "u");
    return entries.find(
      (w) =>
        w.lemma === infinitive &&
        w.forms.some(
          (f) =>
            f.includes("plural") && /past|preterite|subjunctive-ii/u.test(f),
        ) &&
        verb(w),
    );
  }
}

// Prefer a standard noun plural over obsolete forms, a gerund or the
// declension of a nominalized adjective. A bare plural label alone is
// insufficient evidence to replace an independently defined singular.
export function inflectedNoun(
  form: string,
  previous: string,
  entries: LookupWord[],
  before: string,
) {
  const first = entries[0]!;
  const tags = first.meanings.flatMap(meaningTags);
  if (tags.includes("pl-only")) return;
  const genitive =
    /^(?:des|eines)$/iu.test(previous) ||
    /^(?:des|eines)\s+\p{Ll}+en\s+$/iu.test(before);
  if (
    genitive &&
    form.endsWith("s") &&
    first.meanings.every(isProperNameMeaning)
  ) {
    const base = entries.find(
      (w) =>
        w.lemma === form.slice(0, -1) &&
        dictionaryTagValues(w.meanings, "UPOS").includes("NOUN"),
    );
    if (base) return base;
  }
  const marked =
    first.forms.includes("obsolete") ||
    tags.some((tag) => /^(?:dated|poet|arch)$/u.test(tag));
  const plural =
    tags.includes("pl") ||
    /^(?:viele|alle|beide|beiden|mehrere|wenige|einige|andere)$/iu.test(
      previous,
    );
  const gerund = entries.some((w) => w.forms.includes("gerund"));
  // Singular neuter "das bewusste Streben" is not a plural of "Strebe".
  if (gerund && /^(?:das|ein|sein|ihr)\s+\p{Ll}+es?\s+$/iu.test(before)) return;
  const governed =
    /^(?:die|den|von|zu|mit|bei|ohne|für|durch|aus|und|oder)$/iu.test(
      previous,
    ) ||
    /^\p{Ll}+en?$/u.test(previous) ||
    (tags.includes("no-pl") && /[’‘']\s+$/u.test(before));
  const name =
    /^(?:die|den)$/iu.test(previous) &&
    first.meanings.every(isProperNameMeaning);
  if (!marked && !plural && !name && !(governed && gerund)) return;
  return entries.find(
    (w) =>
      (tags.includes("arch") ||
        !w.meanings.some((m) => meaningTags(m).includes("pl-only"))) &&
      w.lemma !== form &&
      w.forms.some(
        (f) => /\bplural\b/iu.test(f) && !/strong|weak|mixed/u.test(f),
      ) &&
      !w.forms.some((f) => /obsolete|rare|variant|abbreviation/u.test(f)) &&
      !w.meanings.some((m) => /\b(?:dated|poet|arch)\b/u.test(m.tags)) &&
      !w.meanings.every(isProperNameMeaning) &&
      dictionaryTagValues(w.meanings, "UPOS").includes("NOUN"),
  );
}
