import {
  isProperNameMeaning,
  meaningTags,
  type LookupWord,
} from "@/dictionaries/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import { germanDeclensionBase } from "@/languages/text";

export const article =
  /^(?:der|die|das|den|dem|des|(?:k?ein|mein|dein|sein|ihr|unser|euer)(?:e|er|es|en|em)?)$/iu;

export const verb = (word: LookupWord) =>
  dictionaryTagValues(word.meanings, "UPOS").includes("VERB");

// Ambiguous spellings such as "meinen" need a nominal continuation.
export function determiner(form: string, next: string, entries: LookupWord[]) {
  if (!/^(?:\p{Lu}|\p{Ll}+e[nmrs]?$)/u.test(next)) return;
  const base = germanDeclensionBase(form, true);
  return entries.find((w) => w.lemma === base);
}

// Commands share their stem with nouns ("Mach", "Warte") and adjectives.
// A bare stem needs an imperative reading, an object, or a conversational
// particle. Do not reinterpret arbitrary noun headings as commands.
export function commandVerb(
  form: string,
  next: string,
  entries: LookupWord[],
  standalone: boolean,
) {
  const object = /^(?:mich|mir|ihn|ihm|uns|euch|dich|dir|sie|es)$/u.test(next);
  const particle =
    /^(?:mal|schon|doch|bitte|kurz|einfach|hier|noch|nicht|gut)$/u.test(next);
  if (!object && !particle && !standalone && !article.test(next)) return;
  return entries.find((w) => {
    if (
      !verb(w) ||
      w.meanings.some((m) => /\b(?:obs|veraltet)\b/u.test(m.tags))
    )
      return false;
    if (
      (!w.forms.includes("variant") ||
        (particle && w.lemma === form + "en") ||
        (form.endsWith("e") && w.lemma === form + "n" && !!next)) &&
      w.forms.some((f) => /imperativ/iu.test(f))
    )
      return true;
    if (object && form.endsWith("t") && w.lemma === form.slice(0, -1) + "en")
      return true;
    // Some dictionaries list only the subjunctive of the -e form.
    return (
      ((form.endsWith("te") && w.lemma === form + "n") ||
        (w.lemma === form + "en" && !!next && w.forms.includes("variant"))) &&
      w.forms.some((f) => /subjunctive|Konjunktiv/iu.test(f))
    );
  });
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

// "beschlossen" has its own adjective entry beside beschließen.
export function strongPast(form: string, entries: LookupWord[]) {
  if (!form.endsWith("en") || verb(entries[0]!)) return;
  return entries.find(
    (w) =>
      verb(w) &&
      w.forms.some((f) =>
        /third-person plural past active|3\. Person Plural.*Präteritum/iu.test(
          f,
        ),
      ),
  );
}

// A bare finite form can be indexed first as an abbreviation or a
// contraction. A separable prefix needs its own evidence in the clause.
export function directVerb(entries: LookupWord[]) {
  const first = entries[0]!;
  // A present tense can coincide with another verb's participle
  // ("gefällt mir" vs "einen Baum gefällt"). Auxiliary clauses have
  // already selected their participle before this fallback.
  if (
    first.forms.length === 1 &&
    first.forms[0]!.endsWith("infinitive extended")
  )
    return entries.find(
      (w) =>
        w.forms.length === 1 &&
        w.forms[0]!.includes("singular present active indicative") &&
        verb(w),
    );
  if (first.forms[0] === "alternative" || first.forms[0] === "abbreviation")
    return entries.find(
      (w) =>
        w.forms.some((f) =>
          /(?:singular|plural) (?:past|present).*indicative|Indikativ Präsens/iu.test(
            f,
          ),
        ) && verb(w),
    );
  if (first.forms.some((f) => f.includes("main-clause")))
    return entries.find(
      (w) =>
        w !== first &&
        first.lemma.endsWith(w.lemma) &&
        w.forms.some((f) => f.includes("person")) &&
        verb(w),
    );
}

export function finiteVerb(
  form: string,
  previous: string,
  next: string,
  entries: LookupWord[],
  precedingPhrase: string,
) {
  const first = entries[0]!;
  // Wiktionary can reach a weak past via the adjective and its present
  // tense homograph (verkauften → verkauft → verkaufen).
  // "ich verwirrt" cannot be finite, but "ich vermutete" can.
  const subject = /^(?:er|sie|es|man|wer)$/iu;
  const agrees = (word: string) =>
    subject.test(word) ||
    (form.endsWith("te") && /^ich$/iu.test(word)) ||
    (form.endsWith("ten") && /^wir$/iu.test(word));
  // "Die von Max verkauften Bücher" still has a modifier.
  const modifier =
    /^\p{Lu}/u.test(next) &&
    /(?:^|\s)(?:von|durch|mit|für|bei|in|aus|nach)\s+(?:\p{L}+\s+)?\p{L}+\s+$/iu.test(
      precedingPhrase,
    );
  const afterSubject =
    agrees(previous) ||
    (/^\p{Lu}/u.test(previous) &&
      !/^(?:Ich|Wir|Du)$/u.test(previous) &&
      !article.test(previous) &&
      !/^Diese[rmns]?$/u.test(previous) &&
      !modifier);
  const past = /ten?$/u.test(form);
  const finiteContext =
    agrees(next) ||
    next === "sich" ||
    (afterSubject &&
      (past ||
        !next ||
        /^(?:dass|wie|warum|wer|ob|der|die|das|den|dem|des)$/iu.test(next))) ||
    (past &&
      /^(?:und|aber|oder|sondern)$/u.test(previous) &&
      (!next || article.test(next)));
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
        (((!w.forms.includes("variant") || w.forms.length <= 2) &&
          w.forms.some((f) =>
            /(?:second|third)-person singular present/u.test(f),
          )) ||
          // "benutzte" reaches benutzen via the participle and a spelling variant.
          (past &&
            first.meanings.some((m) => meaningTags(m).includes("ptcpl")) &&
            w.forms.some((f) => f.includes("present active subjunctive")))),
    );
    if (base) return base;
  }
  // "sah" and "wurde" also point to an abbreviation or a variant.
  if (
    (afterSubject || /^ich$/iu.test(previous)) &&
    (first.forms.includes("abbreviation") ||
      (first.forms.includes("variant") && !verb(first)))
  ) {
    const finite = entries.find(
      (w) =>
        w.forms.some((f) =>
          /^ich$/iu.test(previous)
            ? /first(?:\/third)?-person singular past/u.test(f)
            : /third-person singular (?:past|present)/u.test(f),
        ) && verb(w),
    );
    if (finite) return finite;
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
  // A non-lemma redirect may list a genitive variant and a standard
  // plural together ("Herren"). Require the regular spelling as well.
  if (tags.includes("non-lemma")) {
    const base = entries.find(
      (w) =>
        (form === w.lemma + "en" || form === w.lemma + "n") &&
        w.forms.some((f) => /\bplural\b/iu.test(f)) &&
        dictionaryTagValues(w.meanings, "UPOS").includes("NOUN"),
    );
    if (base) return base;
  }
  const marked =
    first.forms.includes("obsolete") ||
    tags.some((tag) => /^(?:dated|poet|arch)$/u.test(tag));
  const plural =
    tags.includes("pl") ||
    /^(?:viele|alle|beide|beiden|mehrere|wenige|einige|andere|hundert|tausend|\d+)$/iu.test(
      previous,
    );
  const gerund = entries.some((w) => w.forms.includes("gerund"));
  // "unter Weinen" has its own neuter noun, unlike "unter Tränen".
  if (
    gerund &&
    first.lemma === form &&
    /^(?:mit|unter|in)$/iu.test(previous) &&
    dictionaryTagValues(first.meanings, "Gender").includes("Neut")
  )
    return;
  // Singular neuter "das bewusste Streben" is not a plural of "Strebe".
  if (gerund && /^(?:das|ein|sein|ihr)\s+\p{Ll}+es?\s+$/iu.test(before)) return;
  const governed =
    /^(?:die|den|von|zu|mit|bei|ohne|für|durch|aus|in|unter|und|oder)$/iu.test(
      previous,
    ) ||
    /^\p{Ll}+en?$/u.test(previous) ||
    (tags.includes("no-pl") && /[’‘']\s+$/u.test(before));
  // "mit diesen Dingen", "mit überschüssigen Geldern" are not place names.
  const name =
    (article.test(previous) ||
      /^\p{Ll}+e[nmrs]?$/u.test(previous) ||
      (!/^\p{Lu}/u.test(previous) &&
        entries.some(
          (w) =>
            form === w.lemma + "er" &&
            w.forms.some((f) => /\bplural\b/iu.test(f)),
        ))) &&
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
