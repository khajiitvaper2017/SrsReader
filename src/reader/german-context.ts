import {
  adjective,
  article,
  commandVerb,
  determiner,
  directVerb,
  finiteVerb,
  inflectedNoun,
  strongPast,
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
import {
  germanOpeningClass,
  onlyProperNames,
} from "@/dictionaries/german-ranking";
import {
  folded,
  germanCapitals,
  germanDeclensionBase,
  germanDirection,
  normalize,
} from "@/languages/text";

type Range = { start: number; end: number };
export type ScanToken = Range & {
  term: string;
  hint?: { occurrence: Occurrence; terms: string[]; related?: Range[] };
};

const particle =
  /^(?:ab|an|auf|aus|bei|dar|durch|ein|entgegen|fest|fort|her|heraus|hervor|hin|los|mit|nach|nieder|statt|teil|um|unter|vor|voraus|weg|weiter|wider|wieder|zu|zurück|zusammen)$/u;
const pronoun = /^(?:ich|du|er|sie|es|wir|ihr|man)$/iu;
const boundary = /[.!?;:,–—\u2029]/u;
const functionWord =
  /^(?:aber|alle|als|also|am|an|ans|auch|auf|aufs|aus|beim|bei|bis|da|damit|dann|darauf|darum|dass|denn|deshalb|dies|diese[rmns]?|doch|durch|einmal|für|gegen|hier|im|in|ins|je|manche|mit|nach|nicht|nun|ob|oder|ohne|seit|so|sondern|über|um|und|unter|vom|von|vor|wann|warum|was|wenn|wer|wie|wo|während|weil|zu|zum|zur|zwischen)$/u;

export function germanFalsePhrase(surface: string, tail: string, before = "") {
  // "redet mit und ohne Mikrofon" does not contain mitreden.
  if (/^\S+\s+mit$/u.test(surface) && /^\s+und\s+ohne\b/u.test(tail))
    return true;
  // In "sie lässt da nicht ..." da is an adverb: a particle ends its clause.
  if (
    /^(?:\S+\s+da|[Dd]a\s+\S+)$/u.test(surface) &&
    /^\s+(?!(?:und|oder|aber)\s)\p{L}/u.test(tail)
  )
    return true;
  // "Wir sind so gut durchgekommen" is not a request ("Sei so gut!").
  if (/^\S+\s+so\s+gut$/iu.test(surface) && /^\s+(?!und\s)\p{L}/u.test(tail))
    return true;
  // "am nächsten Tag" is "on the next day", not "nearest".
  if (/^am\s+nächsten$/iu.test(surface) && /^\s+\p{Lu}/u.test(tail))
    return true;
  // "unter anderem Namen" is "under another name", not "among other things".
  if (/^unter\s+anderem$/iu.test(surface) && /^\s+\p{Lu}/u.test(tail))
    return true;
  // The dictionary has these only as another spelling or a longer wish.
  if (/^(?:so\s+viel|alles\s+gute)$/iu.test(surface)) return true;
  if (/^wie\s+ist\s+es$/iu.test(surface) && /^\s+\p{L}/u.test(tail))
    return true;
  if (
    /^noch\s+so$/iu.test(surface) &&
    /\b(?:dabei|auch|immer)\s+$/iu.test(before)
  )
    return true;
  // "das Sie konzentriert sein lässt" is not "sein lassen" (to stop doing).
  if (
    /^sein\s+l[aä]ss/iu.test(surface) &&
    /(?:\bge\p{Ll}+|iert|ig|lich)\s+$/u.test(before)
  )
    return true;
  // "soll ich nicht doch lieber" is not the exclamation "nicht doch!".
  if (/^nicht\s+doch$/iu.test(surface) && /^\s+\p{L}/u.test(tail)) return true;
  // A location in "vom Bett aus" cannot be the verb ausbetten.
  if (
    /^\p{Lu}\p{Ll}+\s+aus$/u.test(surface) &&
    /\b(?:vom|von dem|von der)\s+$/iu.test(before)
  )
    return true;
  // After a dative preposition, "der Weise" cannot be the wise man.
  if (
    /^der\s+Weise$/u.test(surface) &&
    /\b(?:in|auf|nach|von|mit|zu|aus|bei)\s+$/iu.test(before)
  )
    return true;
  // Before an infinitive, zu marks it: "nicht sehen zu müssen" is not zusehen.
  if (/^\S+\s+zu$/u.test(surface) && /^\s+\p{Ll}+e?n\b/u.test(tail))
    return true;
  // After a participle, "empfunden zu haben" is a perfect infinitive, not
  // the idiom "zu haben" (available).
  if (
    /^zu\s+(?:haben|sein)$/u.test(surface) &&
    /\b(?!(?:waren|wären|sind|seien)\s)(?:ge\p{Ll}+|\p{Ll}+(?:en|iert))\s+$/u.test(
      before,
    )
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
    /^(?:[Dd](?:ie|er|as|em|en|es)|[Ee]in(?:e[nmrs]?)?)\s+(?:\d+-)?\p{Ll}+e[nmrs]?$/u.test(
      surface,
    ) &&
    /^(?:,[^\S\u2029]+\p{Ll}+e[nmrs]?)*[^\S\u2029]+(?:\p{Ll}+e[nmrs]?\s+)?(?:\p{Lu}|wie\b)/u.test(
      tail,
    )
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
  /^(?:habe?|hast|hat|haben|habt|h[aä]tte(?:st|n|t)?|werde|wirst|wird|werden|werdet|wurde(?:st|n|t)?)$/iu;
const copula =
  /^(?:bin|bist|ist|sind|sei(?:d|en|st|et)?|w[aä]r(?:e|e?st|en|e?t)?)$/iu;

function participle(
  form: string,
  entries: LookupWord[],
  auxiliary: string,
  previous = "",
) {
  const first = entries[0]!;
  if (first.forms.some((f) => f.includes("comparative"))) return;
  const withSein = copula.test(auxiliary);
  const listedParticiple = first.meanings.some((m) =>
    meaningTags(m).includes("ptcpl"),
  );
  // "ist gefallen" comes from fallen, "hat mir gefallen" from gefallen.
  if (!withSein && form === "gefallen" && first.lemma === form && verb(first))
    return first;
  // "wurde verrückt" describes a change of state.
  if (
    first.lemma === form &&
    /^(?:bekannt|gerecht|verrückt)$/u.test(form) &&
    /^(?:werd|wird|wurd)/iu.test(auxiliary)
  )
    return first;
  // Only follow direct links, never a chain via a variant (getroffen → triefen)
  // or a dated alternative (gefangen → fahen).
  const current = (w: LookupWord) =>
    verb(w) &&
    !w.meanings.some((m) =>
      /\b(?:veraltet|obsolete|arch|dated)\b/iu.test(m.tags),
    );
  const base = entries.find(
    (w) =>
      w.forms.length === 1 &&
      /^(?:past participle|Partizip Perfekt)$/u.test(w.forms[0]!) &&
      current(w),
  );
  if (base) {
    if (!withSein || base.lemma === "werden") return base;
    // "ist verschwunden" describes an event, "ist geschlossen" a state.
    const tags = base.meanings
      .flatMap(meaningTags)
      .map((tag) => tag.toLowerCase());
    return tags.includes("vi") && !tags.includes("vt") ? base : undefined;
  }
  if (
    /(?:t|en)$/u.test(form) &&
    (form.startsWith("ge") ||
      listedParticiple ||
      (first.lemma === form &&
        dictionaryTagValues(first.meanings, "UPOS").includes("ADJ"))) &&
    (!withSein || verb(first))
  ) {
    const stem = form.slice(2, -1).replace(/([dt])e$/u, "$1");
    // Some dictionaries label participles "extended infinitive".
    const linked = entries.find(
      (w) =>
        w.forms.length === 1 &&
        /^active infinitive (?:(?:ir)?regular )?extended$/u.test(w.forms[0]!) &&
        current(w),
    );
    // "hat etwas gehört" can have a participle indexed only as a
    // variant. A dative in "hat mir gehört" supports the longer verb.
    if (
      /^h/iu.test(auxiliary) &&
      !/^(?:mir|dir|ihm|ihr|uns|euch|ihnen|wem|dazu)$/iu.test(previous) &&
      first.lemma === form.slice(0, -1) + "en"
    ) {
      const shorter = entries.find(
        (w) =>
          w.lemma === stem + "en" && w.forms.includes("variant") && verb(w),
      );
      if (shorter) return shorter;
    }
    // "geleitet" competes with geleiten, "gewährt" with gewähren.
    // Only prefer the shorter stem over a competing verb for -det/-tet.
    if (linked) {
      if (linked === first && auxiliary) return linked;
      if (/[dt]et$/u.test(form) && linked.lemma === stem + "en") return linked;
      const competing = entries.some(
        (w) =>
          w !== linked &&
          !(w === first && listedParticiple) &&
          current(w) &&
          !w.forms.includes("variant") &&
          !w.meanings.some((m) => meaningTags(m).includes("formal")),
      );
      if (!competing) return linked;
    }
  }
  if (
    !withSein &&
    (/^(?:h|wurd)/iu.test(auxiliary) ||
      (/[dt]et$/u.test(form) && /^werd|^wird/iu.test(auxiliary)))
  ) {
    // Some regular participles point to a present form through a variant.
    // Do not follow a second inflection ("recht" → rechten → rechen).
    if (
      first.lemma.endsWith("t") &&
      dictionaryTagValues(first.meanings, "UPOS").includes("ADJ")
    )
      return entries.find(
        (w) =>
          w.lemma === first.lemma.replace(/([dt])et$|t$/u, "$1") + "en" &&
          (!w.forms.includes("variant") || w.forms.length <= 2) &&
          verb(w),
      );
    return strongPast(form, entries);
  }
}

function initialForm(
  text: string,
  words: ScanToken[],
  i: number,
  openings: Map<ScanToken, string>,
) {
  const word = words[i]!;
  const next = words[i + 1];
  if (
    germanCapitals.test(word.term) &&
    next &&
    germanCapitals.test(next.term) &&
    !text.slice(word.end, next.start).trim()
  ) {
    const lower = folded(word.term, "de");
    if (
      functionWord.test(lower) ||
      article.test(lower) ||
      /e[nmrs]?$/u.test(lower)
    )
      return lower;
  }
  if (!/^\p{Lu}\p{Ll}/u.test(word.term)) return;
  const previous = words[i - 1];
  const before = text.slice(previous?.end ?? 0, word.start);
  const lower = folded(word.term, "de");
  const initial = previous
    ? /[.!?:…\u2029([][\s„“»«"'–—)\]-]*$/u.test(before)
    : /^[\s(„“»«"'–—-]*$/u.test(before);
  if (initial) {
    openings.set(word, lower);
    // Short answers and interrupted speech may have no following word.
    if (functionWord.test(lower) || /^(?:Ich|Du|Wir|Er|Es)$/u.test(word.term))
      return lower;
  }
  if (
    !next ||
    !/^[^\S\u2029]*[„“»«"']?$/u.test(text.slice(word.end, next.start))
  )
    return;
  // Titles can start mid-sentence. "Die Theorie" has an article while
  // "die Seine" has a river name.
  if (
    /^(?:Die|Das|Der|(?:Ihr|Sein)(?:e[nmrs]?)?)$/u.test(word.term) &&
    /^(?:\p{Lu}|\p{Ll}+e[nmrs]?$)/u.test(next.term) &&
    !article.test(previous?.term ?? "")
  )
    return lower;
  // Verse lines can capitalize determiners and prepositions mid-sentence.
  if (
    before.includes("\n") &&
    (article.test(lower) || functionWord.test(lower)) &&
    (/^\p{Lu}/u.test(next.term) || article.test(next.term))
  )
    return lower;
  const footnote =
    previous &&
    /^\d{1,3}$/u.test(previous.term) &&
    text[previous.start - 1] === ".";
  if (!initial && !footnote) return;
  if (article.test(lower) || lower === "man") return lower;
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

// Both fallen and fällen have the forms fällt and fällst. A subject
// can follow the verb ("Fällt der Groschen?"). Prefer the transitive
// reading only with object evidence ("einen Baum", "die du fällst").
function fallVerb(entries: LookupWord[], before: string, next: string) {
  const dative = /\b(?:mir|dir|ihm|ihr|uns|euch|ihnen|wem)\s+$/iu.test(before);
  const object =
    /^(?:den|einen|eine|ihn|keinen|keine)$/u.test(next) ||
    (/\b(?:er|sie|du|man|wer)\s+$/iu.test(before) &&
      (/^(?:die|das|sie)$/u.test(next) || /^\p{Lu}/u.test(next))) ||
    (!next &&
      /\b(?:den|die|das|einen?)\s+(?:er|sie|du|man)\s+$/iu.test(before));
  const lemma = object && !dative ? "fällen" : "fallen";
  return entries.find((w) => w.lemma === lemma && verb(w));
}

function contextualEntry(
  word: ScanToken,
  previous: string,
  next: string,
  form: string,
  entries: LookupWord[],
  context: { before: string; copular: boolean; precedingPhrase: string },
) {
  // The merged dictionary keeps just a present link on "passiert", even
  // in "Was ist passiert?".
  if (
    form === "passiert" &&
    (context.copular || /^(?:was|das|es|nichts|etwas)$/iu.test(previous))
  )
    return entries.find((w) => w.lemma === "passieren" && verb(w));
  if (
    (form === "weißt" && (/^du$/iu.test(previous) || next === "du")) ||
    (form === "weiß" &&
      (/^(?:ich|er|sie|es|man|wer|jeder|jemand|niemand)$/iu.test(previous) ||
        (/^\p{Lu}/u.test(previous) &&
          /^(?:noch|nicht|was|wie|warum|wo|dass)$/u.test(next)) ||
        /^(?:ich|er|sie|es|man)$/u.test(next)))
  )
    return entries.find((w) => w.lemma === "wissen");
  if (germanCapitals.test(form) && article.test(previous)) {
    const noun = entries.find(
      (w) =>
        folded(w.lemma, "de") === folded(form, "de") &&
        dictionaryTagValues(w.meanings, "UPOS").includes("NOUN"),
    );
    if (noun && !noun.meanings.some((m) => meaningTags(m).includes("pl")))
      return noun;
  }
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
    // A subject can disambiguate an inflected verb from an adjective
    // or possessive. Preserve "wenn ich meine Mutter sehe".
    if (
      (form.endsWith("e") &&
        (previous === "Ich" ||
          (previous === "ich" && !/^\p{Lu}/u.test(next)) ||
          next === "ich")) ||
      (form.endsWith("en") &&
        !copula.test(form) &&
        /^(?:wir|sie)$/iu.test(next))
    ) {
      const finite = entries.find(
        (w) => w.lemma === (form.endsWith("e") ? form + "n" : form) && verb(w),
      );
      if (finite) return finite;
    }
    const classes =
      entries[0]!.lemma === form
        ? dictionaryTagValues(entries[0]!.meanings, "UPOS")
        : [];
    const base =
      determiner(form, next, entries) ??
      directVerb(entries) ??
      (classes.includes("ADJ") &&
      !classes.includes("ADV") &&
      !classes.includes("ADP") &&
      !context.copular &&
      !/^(?:sein|werden|bleiben)$/u.test(next)
        ? commandVerb(form, next, entries, false)
        : undefined) ??
      (context.copular
        ? undefined
        : finiteVerb(form, previous, next, entries, context.precedingPhrase)) ??
      adjective(form, previous, next, entries);
    if (base) return base;
  }
  if (initial) {
    if (entries.length === 1 && article.test(form))
      return determiner(form, next, entries) ?? entries[0];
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
  // "gelang" is the past of gelingen. From gelangen it could only be a command.
  if (first.lemma === form + "en" && verb(first)) {
    const past = entries.find(
      (w) =>
        w !== first &&
        verb(w) &&
        w.forms.some((f) =>
          /third-person singular (?:past|indicative preterite)|3\. Person Singular.*Präteritum/iu.test(
            f,
          ),
        ),
    );
    if (past) return past;
  }
  if (!context.copular && /^(?:sie|wir)$/iu.test(previous)) {
    const past = strongPast(form, entries);
    if (past) return past;
  }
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

// Skip a comma-delimited relative or temporal clause only when its
// opening word is recognizable. Other clause boundaries stop the search.
function beforeInset(text: string, words: ScanToken[], end: number) {
  for (let i = end; i > 0 && i > end - 24; i--) {
    const start = words[i]!;
    const gap = text.slice(words[i - 1]!.end, start.start);
    if (!boundary.test(gap)) continue;
    if (
      gap.trim() === "," &&
      i + 1 < end &&
      words[i + 1]?.term !== "zu" &&
      /^(?:der|die|das|den|dem|dessen|deren|welche[rsnm]?|als|während|nachdem|bevor)$/u.test(
        start.term,
      )
    )
      return i;
    break;
  }
}

// Batch spelling probes with the normal lookup. Only a clause-final
// particle can require a second lookup, shared across all text blocks.
export function germanContext(text: string, words: ScanToken[]) {
  const forms = new Map<ScanToken, string>();
  const openings = new Map<ScanToken, string>();
  const endings: number[] = [];
  const particles = new Map<number, number>();
  for (const [i, word] of words.entries()) {
    const next = words[i + 1];
    const form = initialForm(text, words, i, openings);
    if (form) forms.set(word, form);
    if (
      (particle.test(word.term) || germanDirection.test(word.term)) &&
      (!next ||
        boundary.test(text.slice(word.end, next.start)) ||
        (word.term === "heraus" && /^(?:und|oder|aber)$/u.test(next.term)) ||
        (word.term === "ab" && /^(?:von|vom)$/u.test(next.term)) ||
        (word.term === "mit" &&
          next.term === "und" &&
          !/^(?:ohne|mit)$/u.test(words[i + 2]?.term ?? "")) ||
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
    const matchesFor = (term: string) =>
      matches.get(normalize(term))?.words ?? [];
    const tags = (word: LookupWord) =>
      dictionaryTagValues(word.meanings, "UPOS");
    function openingEntry(
      word: ScanToken,
      lower: string,
      following: string,
      gap: string,
    ) {
      const exact = matchesFor(word.term);
      const alternatives = matchesFor(lower);
      if (!alternatives.length) return;
      // A declined determiner or adjective before a noun takes precedence
      // over a surname and over a verb reached through the inflection.
      if (
        !pronoun.test(following) &&
        (article.test(lower) || /^\p{Lu}/u.test(following))
      ) {
        const modifier =
          determiner(lower, following, alternatives) ??
          adjective(lower, "", following, alternatives);
        if (modifier) return modifier;
      }
      const direct = alternatives.find((w) => w.lemma === lower);
      const punctuation = /^[^\S\u2029]*[,.!?…]/u.test(gap);
      if (direct) {
        const classes = tags(direct);
        if (
          classes.includes("VERB") &&
          pronoun.test(following) &&
          lower.endsWith("en")
        )
          return direct;
        if (classes.includes("PRON")) {
          const base = germanDeclensionBase(lower, true);
          const personal = alternatives.find(
            (w) => w.lemma === base && tags(w).includes("PRON"),
          );
          // A reference chain from "Dich" also reaches formal Sie.
          if (
            personal &&
            !(base === "sie" && exact.some((w) => w.lemma === "Sie"))
          )
            return personal;
          if (
            !exact.some(
              (w) => w.lemma === word.term && tags(w).includes("PRON"),
            )
          )
            return direct;
        }
        const next = matchesFor(following);
        const context = punctuation
          ? ["PUNCT"]
          : next.length && participle(following, next, "")
            ? ["Part"]
            : next.filter((w) => w.lemma === following).flatMap(tags);
        if (germanOpeningClass(classes, context)) return direct;
        const lowerNext = /^\p{Ll}/u.test(following);
        const isAdjective = classes.includes("ADJ");
        if (classes.includes("SCONJ")) return direct;
        // Short reactions can share a spelling with a technical noun.
        if (
          isAdjective &&
          /^[^\S\u2029]*[.!]/u.test(gap) &&
          exact.some(
            (w) => w.lemma === word.term && tags(w).includes("NOUN"),
          ) &&
          !classes.includes("NOUN") &&
          !classes.includes("VERB")
        )
          return direct;
        if (
          classes.includes("ADP") &&
          following &&
          (article.test(following) ||
            /^\p{Lu}/u.test(following) ||
            !exact.some((w) => w.lemma === word.term))
        )
          return direct;
        if (
          classes.includes("INTJ") &&
          lowerNext &&
          (!isAdjective ||
            context.includes("ADP") ||
            context.includes("VERB") ||
            /['’]/u.test(following))
        )
          return direct;
        if (
          (punctuation || lowerNext) &&
          (isAdjective ? onlyProperNames(exact) : classes.includes("ADV"))
        )
          return direct;
      }
      // Dialogue can omit the subject of a modal ("Muss schwer sein").
      if (following && !article.test(following)) {
        const modal = alternatives.find(
          (w) =>
            /^(?:müssen|können|sollen|wollen|dürfen|mögen|werden)$/u.test(
              w.lemma,
            ) &&
            w.forms.length === 1 &&
            w.forms[0]!.includes("first/third-person singular") &&
            verb(w),
        );
        if (modal) {
          // Preserve a name before a surname ("Will Carlton") unless
          // an infinitive supports a question ("Will Dad uns testen?").
          if (
            /^\p{Lu}/u.test(following) &&
            !pronoun.test(following) &&
            exact.some((w) => w.lemma === word.term && onlyProperNames([w])) &&
            !/^[^.!?;\u2029]*\s\p{Ll}+(?:en|ern|eln)\?/u.test(
              text.slice(word.end, word.end + 120),
            )
          )
            return;
          return modal;
        }
      }
      const commandPause =
        (/^[^\S\u2029]*!/u.test(gap) &&
          alternatives.some((w) =>
            w.meanings.some((m) => meaningTags(m).includes("vi")),
          )) ||
        (gap.trim() === "," &&
          /^,\s*(?:was\b|[^.!?;\u2029]{0,50}\bzu\s+\p{Ll}+n\b|\p{Lu}\p{L}*!)/u.test(
            text.slice(word.end, word.end + 75),
          ));
      return openingVerb(
        word.term,
        lower,
        following,
        punctuation,
        commandPause,
        exact,
        alternatives,
      );
    }
    function openingVerb(
      surface: string,
      lower: string,
      following: string,
      punctuation: boolean,
      commandPause: boolean,
      exact: LookupWord[],
      alternatives: LookupWord[],
    ) {
      // A reference chain from a pronoun can reach an unrelated verb.
      if (pronoun.test(lower) || functionWord.test(lower)) return;
      // A finite auxiliary can start a question even without a personal
      // pronoun. Keep plural nouns such as "Waren aus China" available.
      if (following && (copula.test(lower) || auxiliaryForm.test(lower))) {
        const plural = exact.find(
          (w) =>
            surface === w.lemma + "n" &&
            w.forms.some((f) => f.includes("plural")) &&
            tags(w).includes("NOUN"),
        );
        if (
          plural &&
          matchesFor(following).some(
            (w) => w.lemma === following && tags(w).includes("ADP"),
          )
        )
          return plural;
        return alternatives.find(verb);
      }
      if (
        following &&
        (following === "nicht" ||
          pronoun.test(following) ||
          article.test(following) ||
          alternatives.some((w) => w.forms.some((f) => /imperativ/iu.test(f))))
      ) {
        const finite = alternatives.find(
          (w) =>
            verb(w) &&
            w.forms.length === 1 &&
            /first.*singular present|1\. Person Singular.*Präsens/iu.test(
              w.forms[0]!,
            ),
        );
        if (finite) return finite;
      }
      // An isolated participle ("Verstanden?") is stronger than a rare
      // oblique noun form. A directly attested noun still wins.
      if (
        punctuation &&
        exact.length &&
        exact.every((w) => w.forms.some((f) => /dative|Dativ/iu.test(f)))
      ) {
        const past = alternatives.find(
          (w) =>
            verb(w) &&
            w.forms.some((f) =>
              /past participle|plural past|Partizip Perfekt/iu.test(f),
            ),
        );
        if (past) return past;
      }
      const finite = directVerb(alternatives);
      if (finite) return finite;
      const noun = exact.some(
        (w) =>
          w.lemma === surface &&
          tags(w).includes("NOUN") &&
          !onlyProperNames([w]),
      );
      const command = commandVerb(
        lower,
        following,
        alternatives,
        (noun && particle.test(following)) ||
          commandPause ||
          (punctuation && (!noun || lower.endsWith("te"))),
      );
      if (command) return command;
      // A name alone is weak evidence against an attested finite verb.
      if (following && onlyProperNames(exact))
        return alternatives.find(
          (w) =>
            verb(w) &&
            w.forms.some((form) =>
              /\b(?:indicative|subjunctive|imperative|Indikativ|Konjunktiv|Imperativ)\b/iu.test(
                form,
              ),
            ),
        );
    }
    let auxiliary = "";
    for (const [i, word] of words.entries()) {
      const previous = words[i - 1];
      const next = words[i + 1];
      if (
        (previous && boundary.test(text.slice(previous.end, word.start))) ||
        /^(?:aber|sondern|denn)$/iu.test(word.term) ||
        // Coordinated subjects and participles share the auxiliary
        // ("Haben Sie und Bill ...?", "hat gesucht und nichts gefunden").
        // A new subject or finite plural verb starts another predicate
        // ("haben ... und spielen jetzt verrückt").
        (/^(?:und|oder)$/iu.test(word.term) &&
          next &&
          (pronoun.test(next.term) ||
            (next.term.endsWith("en") &&
              matchesFor(next.term).some(
                (w) => w.lemma === next.term && verb(w),
              ))))
      )
        auxiliary = "";
      if (auxiliaryForm.test(word.term) || copula.test(word.term))
        auxiliary = word.term;
      const gap = text.slice(word.end, next?.start);
      const following =
        next && /^[^\S\u2029]*[„“»«"']?$/u.test(gap) ? next.term : "";
      const lower = openings.get(word);
      const spelling = lower ?? word.term;
      if (/^fäll(?:st|t)$/u.test(spelling)) {
        const fall = fallVerb(
          matchesFor(spelling),
          text.slice(words[i - 3]?.start ?? 0, word.start),
          following,
        );
        if (fall) {
          hint(word, fall.lemma, spelling);
          continue;
        }
      }
      const opening = lower && openingEntry(word, lower, following, gap);
      if (opening) {
        hint(word, opening.lemma, lower);
        continue;
      }
      const form = forms.get(word) ?? normalize(word.term);
      const entries = matches.get(form)?.words;
      if (!entries?.length) continue;
      const aux =
        auxiliaryForm.test(following) || copula.test(following)
          ? following
          : !next ||
              boundary.test(text.slice(word.end, next.start)) ||
              /^(?:und|oder)$/u.test(following) ||
              (/^ge.+(?:t|en)$/u.test(form) &&
                /^(?:nach|von|für|mit)$/u.test(following))
            ? auxiliary
            : "";
      const preceding =
        previous && !text.slice(previous.end, word.start).trim()
          ? previous.term
          : "";
      const entry =
        (aux &&
          entries.length > 1 &&
          participle(form, entries, aux, preceding)) ||
        contextualEntry(word, preceding, following, form, entries, {
          before: text.slice(
            words[i - 2]?.start ?? previous?.start ?? word.start,
            word.start,
          ),
          copular: copula.test(aux),
          precedingPhrase: text.slice(words[i - 3]?.start ?? 0, word.start),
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
      let fromPhrase = false;
      for (let j = i - 1; j >= 0 && j >= i - 64; j--) {
        const next = words[j + 1]!;
        const gap = text.slice(words[j]!.end, next.start);
        if (boundary.test(gap)) {
          // "vom Standpunkt aus" can follow an entire relative clause.
          if (fromPhrase) break;
          const inset = gap.trim() === "," && beforeInset(text, words, j);
          if (!inset) break;
          j = inset - 1;
        }
        const word = words[j]!;
        if (/^(?:sondern|denn|weil|dass|wenn|obwohl)$/u.test(word.term)) break;
        if (end.term === "aus" && /^(?:von|vom)$/u.test(word.term))
          fromPhrase = true;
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
        // Use the same dictionary row that supplied a sentence-opening
        // verb. "Pass" only has a noun, while "pass" links to passen.
        const local = word.hint?.occurrence.local;
        const entries = matches.get(
          local?.form ?? forms.get(word) ?? normalize(word.term),
        )?.words;
        const entry = local?.lemma
          ? entries?.find((w) => w.lemma === local.lemma)
          : entries?.[0];
        if (!entry) continue;
        const tags = dictionaryTagValues(entry.meanings, "UPOS");
        if (!tags.includes("VERB") || tags.includes("NUM")) continue;
        // "nach der langen Sitzung": langen is also a verb.
        if (
          (/^\p{Lu}/u.test(next.term) ||
            (/^(?:und|oder)$/u.test(next.term) &&
              /^\p{Ll}+e[nmrs]?$/u.test(words[j + 2]?.term ?? "") &&
              /^\p{Lu}/u.test(words[j + 3]?.term ?? ""))) &&
          entries?.some((w) =>
            dictionaryTagValues(w.meanings, "UPOS").includes("ADJ"),
          )
        )
          continue;
        // "sah vom Bett aus, dass ..." describes a vantage point.
        if (
          fromPhrase &&
          entry.lemma === "sehen" &&
          /^(?:vom|von)$/u.test(next.term)
        )
          break;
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
  return {
    forms: [...forms.values(), ...openings.values()],
    resolve,
    particles,
  };
}
