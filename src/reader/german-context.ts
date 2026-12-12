import {
  adjective,
  determiner,
  finiteVerb,
  inflectedNoun,
  verb,
} from "@/reader/german-inflection";
import type { NounGender } from "@/cards/model";
import { germanSenseGender } from "@/reader/german-agreement";
import {
  meaningTags,
  type LookupResult,
  type LookupWord,
} from "@/dictionaries/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import type { Occurrence } from "@/languages/analysis";
import { folded, normalize } from "@/languages/text";

type Range = { start: number; end: number };
export type ScanToken = Range & {
  term: string;
  hint?: { occurrence: Occurrence; terms: string[]; related?: Range[] };
};

const particle =
  /^(?:ab|an|auf|aus|bei|dar|durch|ein|entgegen|fest|fort|her|heraus|hervor|hin|los|mit|nach|nieder|statt|teil|um|unter|vor|voraus|weg|weiter|wider|wieder|zu|zurück|zusammen)$/u;
const pronoun = /^(?:ich|du|er|sie|es|wir|ihr|man)$/iu;
const article =
  /^(?:der|die|das|den|dem|des|(?:k?ein|mein|dein|sein|ihr|unser|euer)(?:e|er|es|en|em)?)$/iu;
const boundary = /[.!?;:,–—\u2029]/u;
const functionWord =
  /^(?:aber|alle|als|also|am|an|ans|auch|auf|aufs|aus|beim|bei|bis|da|damit|dann|darauf|darum|dass|denn|deshalb|dies|diese[rmns]?|doch|durch|einmal|für|gegen|hier|im|in|ins|je|manche|mit|nach|nicht|nun|ob|oder|ohne|seit|so|sondern|über|um|und|unter|vom|von|vor|wann|warum|was|wenn|wer|wie|wo|während|weil|zu|zum|zur|zwischen)$/u;

export function germanFalsePhrase(surface: string, tail: string, before = "") {
  // After a dative preposition, "der Weise" cannot be the wise man.
  if (
    /^der\s+Weise$/u.test(surface) &&
    /\b(?:in|auf|nach|von|mit|zu|aus|bei)\s+$/iu.test(before)
  )
    return true;
  // "in der" does not contract to "im". Keep longer idioms like "in der Tat".
  if (/^in\s+(?:der|die|den)$/iu.test(surface)) return true;
  if (
    /^von\s+(?:gestern|heute|morgen)$/iu.test(surface) &&
    /\bvon (?:morgen|gestern|heute)\b/iu.test(tail.slice(0, 75))
  )
    return true;
  if (/^[Dd](?:ie|er|as|em|en|es)\s+gleiche[nmrs]?$/u.test(surface))
    return true;
  if (/^und\s+wie$/iu.test(surface) && /^\s*,/u.test(tail)) return true;
  if (/^[-‐‑]/u.test(tail) && /^\S+\s+\p{Lu}/u.test(surface)) return true;
  // A lowercase modifier is not a nominalized adjective ("die Alten").
  return (
    /^(?:[Dd](?:ie|er|as|em|en|es)|[Ee]in(?:e[nmrs]?)?)\s+\p{Ll}+e[nmrs]?$/u.test(
      surface,
    ) && /^[^\S\u2029]+(?:\p{Ll}+e[nmrs]?\s+)?(?:\p{Lu}|wie\b)/u.test(tail)
  );
}

// Avoid swallowing a preposition ("steht auf dem Tisch"), article ("lebte
// ein Jahr") or the start of a fixed expression ("trat ab und zu auf").
export function germanNominalContinuation(phrase: string, tail: string) {
  if (
    /^\S+\s+(?:ab|hin)$/u.test(phrase) &&
    /^\s+und\s+(?:zu|wieder)\b/u.test(tail)
  )
    return true;
  return (
    /^\S+\s+(?:ab|an|auf|aus|bei|durch|ein|für|in|mit|nach|über|um|unter|vor|zu)$/u.test(
      phrase,
    ) &&
    /^[^\S\u2029]+(?!(?:und|oder|aber|denn|sondern|weil|dass|wenn|als|ob|während|bevor|bis)\b)\p{L}/u.test(
      tail,
    )
  );
}

// A genitive noun phrase can complete the literal noun inside an adverbial
// expression ("im Grunde des Sees"). Preserve idioms used on their own.
export function germanLiteralNounPhrase(phrase: string, tail: string) {
  return (
    /^(?:im|am|zum|zur|in der|auf dem|auf jeden)\s+\S+$/u.test(phrase) &&
    /^\s+(?:des|eines)\s+(?:\p{Ll}+en\s+)?\p{Lu}/u.test(tail)
  );
}

const auxiliaryForm =
  /^(?:habe|hast|hat|haben|habt|h[aä]tte(?:st|n|t)?|werde|wirst|wird|werden|werdet|wurde(?:st|n|t)?)$/iu;
const copula = /^(?:bin|bist|ist|sind|seid|war(?:st|en|t)?)$/iu;

function participle(entries: LookupWord[], auxiliary: string) {
  if (entries[0]!.forms.some((f) => f.includes("comparative"))) return;
  const base = entries.find(
    (w) => w.forms.includes("past participle") && verb(w),
  );
  if (
    !base &&
    !copula.test(auxiliary) &&
    /^ha(?:t|b)|^hätt|^wurd/iu.test(auxiliary)
  ) {
    // Some regular past participles are indexed as present forms only.
    const adj = entries[0]!;
    if (
      adj.lemma.endsWith("t") &&
      dictionaryTagValues(adj.meanings, "UPOS").includes("ADJ")
    )
      return entries.find(
        (w) => w.lemma === adj.lemma.slice(0, -1) + "en" && verb(w),
      );
  }
  if (!base) return;
  // "wird bekannt" describes a change of state.
  if (
    /^(?:werd|wird|wurd)/iu.test(auxiliary) &&
    entries[0]?.lemma === "bekannt"
  )
    return;
  if (!copula.test(auxiliary)) return base;
  // "ist verschwunden" describes an event. With a transitive verb,
  // "ist geschlossen" can describe a state. Keep the adjective first.
  const tags = base.meanings.flatMap(meaningTags);
  if (tags.includes("vi") && !tags.includes("vt")) return base;
}

function initialForm(text: string, words: ScanToken[], i: number) {
  const word = words[i]!;
  const next = words[i + 1];
  if (
    !next ||
    !/^\p{Lu}\p{Ll}/u.test(word.term) ||
    !/^[^\S\u2029]*[„“»«"']?$/u.test(text.slice(word.end, next.start))
  )
    return;
  const previous = words[i - 1];
  const before = text.slice(previous?.end ?? 0, word.start);
  const lower = folded(word.term, "de");
  // Titles can start mid-sentence. "Die Theorie" has an article while
  // "die Seine" has a river name.
  if (
    /^(?:Die|Das|Der)$/u.test(word.term) &&
    /^(?:\p{Lu}|\p{Ll}+e[nmrs]?$)/u.test(next.term) &&
    !article.test(previous?.term ?? "")
  )
    return lower;
  const footnote =
    previous &&
    /^\d{1,3}$/u.test(previous.term) &&
    text[previous.start - 1] === ".";
  if (
    previous &&
    !footnote &&
    !/[.!?:…\u2029([][\s„“»«"'–—)\]-]*$/u.test(before)
  )
    return;
  if (!previous && !/^[\s(„“»«"'–—-]*$/u.test(before)) return;
  if (functionWord.test(lower) || article.test(lower) || lower === "man")
    return lower;
  if (
    word.term === "Sie" &&
    /^(?:ist|hat|wird|war|würde|kann|soll|muss|darf)$/u.test(next.term)
  )
    return lower;
  // In an imperative clause the initial word can be an adjective as well
  // ("Vermehrt die ...!"). Require a verb in the dictionary below.
  // "Fragen Sie ...", "Kosten die Schuhe ...". Leave standalone headings
  // and capitalized nouns inside a sentence alone.
  if (
    /^(?:Ich|Du|Wir|Er|Es)$/u.test(word.term) ||
    pronoun.test(next.term) ||
    (/^\p{Lu}/u.test(next.term) && /^\s*[,!]/u.test(text.slice(next.end))) ||
    (/^(?:Morgen|Heute|Gestern)$/u.test(word.term) &&
      words[i + 2] &&
      pronoun.test(words[i + 2]!.term) &&
      !text.slice(next.end, words[i + 2]!.start).trim()) ||
    (/^(?:der|die|das|ein|eine)$/u.test(next.term) &&
      /^[^.!?;:\u2029]*[?!]/u.test(text.slice(next.end)))
  )
    return lower;
}

function contextualEntry(
  word: ScanToken,
  previous: string,
  next: string,
  form: string,
  entries: LookupWord[],
  context: { before: string; copular: boolean },
) {
  if (
    (form === "weißt" && (/^du$/iu.test(previous) || next === "du")) ||
    (form === "weiß" &&
      (/^(?:ich|er|sie|es|man)$/iu.test(previous) ||
        /^(?:ich|er|sie|es|man)$/u.test(next)))
  )
    return entries.find((w) => w.lemma === "wissen");
  const initial = form !== normalize(word.term);
  if (
    initial &&
    pronoun.test(next) &&
    !functionWord.test(form) &&
    !article.test(form) &&
    !pronoun.test(form)
  ) {
    const infinitive = entries.find((w) => w.lemma === form && verb(w));
    if (infinitive) return infinitive;
  }
  if (entries.length > 1 && /^\p{Ll}/u.test(form)) {
    const base =
      determiner(form, next, entries) ??
      adjective(form, previous, next, entries) ??
      (context.copular ? undefined : finiteVerb(form, previous, next, entries));
    if (base) return base;
  }
  if (initial) {
    if (pronoun.test(form) || article.test(form) || functionWord.test(form))
      return entries.find((w) => w.lemma === form);
    if (/^\p{Lu}/u.test(next) && !pronoun.test(next))
      return entries.find((w) =>
        dictionaryTagValues(w.meanings, "UPOS").includes("ADJ"),
      );
    if (/^(?:morgen|heute|gestern)$/u.test(form))
      return entries.find(
        (w) =>
          w.lemma === form &&
          dictionaryTagValues(w.meanings, "UPOS").includes("ADV"),
      );
    return entries.find(verb);
  }
  const first = entries[0]!;
  // Past plural and participle can share a spelling ("erschienen sie").
  if (/en$/u.test(form) && /^(?:sie|wir)$/u.test(next) && entries.length > 1) {
    const past = entries.find(
      (w) => w.forms.includes("past participle") && verb(w),
    );
    if (past) return past;
  }
  // Some dictionaries list inflected spellings as separate, untagged
  // headwords. Prefer the explicit inflection link ("läuft" → "laufen").
  if (
    entries.length > 1 &&
    first.meanings.length &&
    first.lemma === form &&
    /^\p{Ll}/u.test(form) &&
    (first.meanings.every(
      (meaning) => !meaning.tags || meaning.tags === "non-lemma",
    ) ||
      first.meanings.every((meaning) =>
        /^(?:v )?(?:sg|pl|sing|v)$/iu.test(meaning.tags),
      ))
  ) {
    // A chain of cross-references from a possessive like "ihre" can
    // eventually lead to a verb. Require an actual verb inflection.
    const base = entries.find(
      (w) =>
        w.forms.length === 1 &&
        /\b(?:past|present|indicative|imperative|subjunctive|participle)\b/iu.test(
          w.forms[0]!,
        ) &&
        verb(w),
    );
    if (base) return base;
  }
  if (entries.length > 1 && /^\p{Lu}/u.test(form))
    return inflectedNoun(form, previous, entries, context.before);
  // "Der Gast zieht": the competing past form of zeihen requires "ihr".
  if (
    form.endsWith("t") &&
    /^\p{Lu}/u.test(previous) &&
    previous !== "Ihr" &&
    first.forms.some((label) => label.includes("second-person plural"))
  )
    return entries.find((w) => w.lemma === form.slice(0, -1) + "en" && verb(w));
}

// Batch spelling probes with the normal lookup. Only a clause-final
// particle can require a second lookup, shared across all text blocks.
export function germanContext(text: string, words: ScanToken[]) {
  const forms = new Map<ScanToken, string>();
  const endings: number[] = [];
  const particles = new Map<number, number>();
  for (const [i, word] of words.entries()) {
    const next = words[i + 1];
    const form = initialForm(text, words, i);
    if (form) forms.set(word, form);
    if (
      particle.test(word.term) &&
      (!next ||
        boundary.test(text.slice(word.end, next.start)) ||
        (word.term === "heraus" && /^(?:und|oder|aber)$/u.test(next.term)) ||
        (word.term === "auf" && next.term === "gegen"))
    )
      endings.push(i);
  }

  function resolve(matches: Map<string, LookupResult>) {
    let key: string | undefined;
    function hint(
      word: ScanToken,
      lemma: string,
      form: string,
      related?: Range[],
      senseGender?: NounGender,
    ) {
      const { start, end, term } = word;
      key ??= crypto.randomUUID();
      word.hint = {
        occurrence: { key, start, end, local: { lemma, form, senseGender } },
        terms: form === term ? [term] : [form, term],
        related,
      };
    }
    let auxiliary = "";
    for (const [i, word] of words.entries()) {
      const previous = words[i - 1];
      const next = words[i + 1];
      if (
        (previous && boundary.test(text.slice(previous.end, word.start))) ||
        /^(?:und|oder|aber|sondern|denn)$/iu.test(word.term)
      )
        auxiliary = "";
      if (auxiliaryForm.test(word.term) || copula.test(word.term))
        auxiliary = word.term;
      const form = forms.get(word) ?? normalize(word.term);
      const entries = matches.get(form)?.words;
      if (!entries?.length) continue;
      const following =
        next &&
        /^[^\S\u2029]*[„“»«"']?$/u.test(text.slice(word.end, next.start))
          ? next.term
          : "";
      const aux =
        auxiliaryForm.test(following) || copula.test(following)
          ? following
          : !next || boundary.test(text.slice(word.end, next.start))
            ? auxiliary
            : "";
      const preceding =
        previous && !text.slice(previous.end, word.start).trim()
          ? previous.term
          : "";
      const entry =
        (aux && entries.length > 1 && participle(entries, aux)) ||
        contextualEntry(word, preceding, following, form, entries, {
          before: text.slice(
            words[i - 2]?.start ?? previous?.start ?? word.start,
            word.start,
          ),
          copular: copula.test(aux),
        });
      if (entry) hint(word, entry.lemma, form);
      else {
        const gender = germanSenseGender(entries[0]!, text, words, i, matches);
        if (gender) hint(word, form, form, undefined, gender);
      }
    }

    const joins = [];
    for (const i of endings) {
      const end = words[i]!;
      for (let j = i - 1; j >= 0; j--) {
        const word = words[j]!;
        const next = words[j + 1]!;
        if (boundary.test(text.slice(word.end, next.start))) break;
        if (
          pronoun.test(word.term) ||
          article.test(word.term) ||
          particle.test(word.term)
        )
          continue;
        if (
          /^\p{Lu}/u.test(word.term) &&
          (!word.hint || word.hint.occurrence.local?.senseGender)
        )
          continue;
        const entries = matches.get(
          forms.get(word) ?? normalize(word.term),
        )?.words;
        const lemmaHint = word.hint?.occurrence.local?.lemma;
        const entry = lemmaHint
          ? entries?.find((w) => w.lemma === lemmaHint)
          : entries?.[0];
        if (!entry) continue;
        const tags = dictionaryTagValues(entry.meanings, "UPOS");
        if (!tags.includes("VERB") || tags.includes("NUM")) continue;
        // "nach der langen Sitzung": langen is also a verb.
        if (
          /^\p{Lu}/u.test(next.term) &&
          entries?.some((w) =>
            dictionaryTagValues(w.meanings, "UPOS").includes("ADJ"),
          )
        )
          continue;
        const lemma = end.term + entry.lemma;
        joins.push({
          lemma,
          apply() {
            if (
              !matches
                .get(lemma)
                ?.words.some((w) => w.lemma === lemma && verb(w))
            )
              return;
            const related = [word, end].map(({ start, end }) => ({
              start,
              end,
            }));
            // In "sah ihn lange an", a shorter phrase ("lange an")
            // can't take the particle away from its verb.
            particles.set(end.end, word.start);
            hint(word, lemma, lemma, related);
            hint(end, lemma, lemma, related);
          },
        });
        break;
      }
    }
    return joins;
  }
  return { forms: [...forms.values()], resolve, particles };
}
