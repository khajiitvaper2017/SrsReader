import { folded, germanCapitals, germanDirection } from "@/languages/text";
import { multiwordRange } from "@/languages/conllu";
import { z } from "zod";
import { cardEncounterKey, grammarFeatures } from "@/cards/encounter-key";

export const occurrenceSchema = z
  .object({
    // Local hints are scoped to one scan and never stored as UDPipe analyses.
    key: z.string().length(64).or(z.uuid()),
    local: z
      .object({
        lemma: z.string().min(1).max(1000),
        form: z.string().min(1).max(1000),
        senseGender: z.enum(["Masc", "Fem", "Neut"]).optional(),
      })
      .optional(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    phrases: z.array(z.string().max(1000)).optional(),
    // The reader's ranking of the word's dictionary candidates. A lookup of
    // a scanned word keeps it, so the word's color and popup always agree.
    ranked: z.array(z.string().max(1000)).max(200).optional(),
  })
  .refine(({ key, local }) => (local ? key.length === 36 : key.length === 64));
export type Occurrence = z.infer<typeof occurrenceSchema>;

export type AnalysisToken = {
  id: string;
  form: string;
  lemma: string;
  upos: string;
  xpos: string;
  feats: Record<string, string>;
  head: string;
  deprel: string;
  deps: string;
  misc: Record<string, string>;
  start?: number;
  end?: number;
};
export type AnalysisSentence = {
  metadata: Record<string, string>;
  tokens: AnalysisToken[];
};
export type SurfaceAnalysis = {
  start: number;
  end: number;
  terms: string[];
  partsOfSpeech: string[];
  encounterKey: string;
  properName: boolean;
  nominalAttachment?: true;
  occurrence: Occurrence;
  related?: { start: number; end: number }[];
  // Parsers can mistake an adverb for a separable particle; the joined verb
  // is kept only when a dictionary has it.
  separableVerb?: { lemma: string; terms: string[]; partsOfSpeech: string[] };
  // UDPipe's own lemma for this token, when no construction (aux, separable
  // particle, reflexive) replaced it; checked against the dictionaries.
  parserLemma?: string;
};
export type OccurrenceGrammar = {
  language?: string;
  splitAbbreviation?: boolean;
  sentence: AnalysisSentence;
  tokenIds: string[];
  group?: {
    form: string;
    lemma: string;
    feats: Record<string, string>;
    tokenIds: string[];
  };
};
export type AnalysisRecord = {
  key: string;
  language?: string;
  text: string;
  analysis?: { sentences: AnalysisSentence[] };
  retryAt?: number;
};

function reflexive(token: AnalysisToken) {
  return token.deprel === "expl:pv" && /^(se|si)$/iu.test(token.form);
}

function separableParticle(token: AnalysisToken) {
  return (
    token.deprel === "compound:prt" &&
    (token.xpos === "PTKVZ" || token.feats.PartType === "Vbp") &&
    /^[\p{L}\p{M}]+$/u.test(token.lemma)
  );
}

function predicateOf(
  token: AnalysisToken,
  byId: Map<string, AnalysisToken>,
  copulas: Map<string, AnalysisToken>,
) {
  if (separableParticle(token)) {
    const verb = byId.get(token.head);
    if (verb?.upos === "VERB") token = verb;
  }
  let seen: Set<string> | undefined;
  while (/^aux(?::pass)?$/u.test(token.deprel) || reflexive(token)) {
    // German modals (STTS VM*) keep their own meaning, unlike haben/sein/werden.
    if (seen?.has(token.id) || /^VM/u.test(token.xpos)) break;
    (seen ??= new Set()).add(token.id);
    const parent = byId.get(token.head);
    // In "nichts zu gestehen haben" and "ist zu lesen" haben and sein are
    // verbs of their own. In "gesagt zu haben" zu does not precede the head.
    if (
      /^(?:haben|sein)$/u.test(token.lemma) &&
      (parent?.xpos === "VVIZU" ||
        byId.get(String(Number(parent?.id) - 1))?.xpos === "PTKZU")
    )
      break;
    // An auxiliary never depends on a finite verb, so the parser mislabeled
    // a main verb ("habe ich einmal das Geld beisammen").
    if (!parent || parent.feats.VerbForm === "Fin") break;
    if (!/^(VERB|AUX)$/u.test(parent.upos)) {
      // In a past copular clause, auxiliaries attach to the nominal predicate.
      const copula = copulas.get(parent.id);
      if (copula) return copula;
      if (parent.feats.VerbForm !== "Part") break;
    }
    token = parent;
  }
  return token;
}

function separableLemma(predicate: AnalysisToken, group: AnalysisToken[]) {
  const particle = group.find(
    (part) => part.head === predicate.id && separableParticle(part),
  );
  const prefix = particle?.lemma.toLocaleLowerCase("de");
  return prefix &&
    predicate.lemma !== "_" &&
    // unternehmen is one word: "Nehmen Sie die Waffe unter" is not it.
    !(prefix === "unter" && predicate.lemma === "nehmen") &&
    !predicate.lemma.startsWith(prefix)
    ? prefix + predicate.lemma
    : undefined;
}

function predicateTerms(predicate: AnalysisToken, group: AnalysisToken[]) {
  const clitic = group.find(
    (part) => part.head === predicate.id && reflexive(part),
  );
  const separable = separableLemma(predicate, group);
  return [
    ...(separable ? [separable] : []),
    ...(clitic && /^(VERB|AUX)$/u.test(predicate.upos)
      ? [`${predicate.lemma} ${clitic.form.toLocaleLowerCase("cs")}`]
      : []),
    ...(predicate.lemma === "_" ? [] : [predicate.lemma]),
  ];
}

// CoNLL-U lists each contraction before its component tokens. Resolve their
// surface and the dependency groups once for the entire sentence.
function indexSentence(tokens: AnalysisToken[]) {
  const byId = new Map<string, AnalysisToken>();
  const copulas = new Map<string, AnalysisToken>();
  const components = new Map<AnalysisToken, AnalysisToken[]>();
  const surfaces = new Map<AnalysisToken, AnalysisToken>();
  let contraction: AnalysisToken | undefined;
  let inMultiword: ReturnType<typeof multiwordRange> | undefined;
  for (const token of tokens) {
    byId.set(token.id, token);
    if (token.deprel === "cop" && !copulas.has(token.head))
      copulas.set(token.head, token);
    if (token.id.includes("-")) {
      contraction = token;
      inMultiword = multiwordRange(token.id);
      components.set(token, []);
    } else if (contraction && inMultiword?.(token.id)) {
      components.get(contraction)!.push(token);
      surfaces.set(token, contraction);
    }
  }
  const groups = new Map<string, AnalysisToken[]>();
  const links = new Map<
    AnalysisToken,
    { predicate: AnalysisToken; head: AnalysisToken }
  >();
  for (const token of tokens) {
    if (!/^\d+$/u.test(token.id)) continue;
    const predicate = predicateOf(token, byId, copulas);
    const head =
      token.deprel === "expl:pass"
        ? (byId.get(token.head) ?? token)
        : predicate;
    links.set(token, { predicate, head });
    const group = groups.get(head.id) || [];
    group.push(token);
    groups.set(head.id, group);
  }
  return { groups, links, components, surfaces };
}

export function occurrenceGrammar(
  sentence: AnalysisSentence,
  token: AnalysisToken,
  index = indexSentence(sentence.tokens),
): OccurrenceGrammar {
  const components = index.components.get(token) ?? [token];
  const grammar: OccurrenceGrammar = {
    sentence,
    tokenIds: components.map((part) => part.id),
  };
  // A contraction retains separate component analyses, not one invented lemma.
  if (components.length !== 1) return grammar;
  const predicate = index.links.get(token)?.head ?? token;
  if (
    !/^(VERB|AUX)$/u.test(predicate.upos) &&
    predicate.feats.VerbForm !== "Part"
  )
    return grammar;
  const group = index.groups.get(predicate.id);
  if (!group || group.length < 2) return grammar;
  const feats = { ...predicate.feats };
  const auxiliaries = group.filter((part) =>
    /^aux(?::pass)?$/u.test(part.deprel),
  );
  const finite = auxiliaries.find((part) => part.feats.VerbForm === "Fin");
  if (finite) {
    for (const feature of ["Person", "Number", "Mood", "VerbForm"])
      if (finite.feats[feature]) feats[feature] = finite.feats[feature]!;
  }
  if (auxiliaries.some((part) => part.feats.Mood === "Cnd")) {
    feats.Mood = "Cnd";
    // An l-participle alone does not make a present conditional a past tense.
    if (!auxiliaries.some((part) => part.feats.Tense === "Past"))
      delete feats.Tense;
    else feats.Tense = "Past";
  } else {
    const tense =
      auxiliaries.find((part) => part.feats.Tense === "Fut")?.feats.Tense ||
      (predicate.feats.Tense === "Past" ? "Past" : undefined) ||
      auxiliaries.find((part) => part.feats.Tense === "Past")?.feats.Tense ||
      finite?.feats.Tense;
    if (tense) feats.Tense = tense;
  }
  if (group.some((part) => /^(aux|expl):pass$/u.test(part.deprel)))
    feats.Voice = "Pass";
  if (group.some(reflexive)) feats.Reflex = "Yes";
  if (group.some((part) => part.feats.Polarity === "Neg"))
    feats.Polarity = "Neg";
  grammar.group = {
    form: group.map((part) => part.form).join(" "),
    lemma: predicateTerms(predicate, group)[0]!,
    feats,
    tokenIds: group.map((part) => part.id),
  };
  return grammar;
}

/**
 * UDPipe returns Swiss "ss" lemmas for German "ß" (Spaß -> Spass). Restore
 * "ß" where the lemma's text before each "ss" matches the form's text before
 * an "ß", with umlauts matching their base vowel (Füße -> Fuß). Other stems
 * keep their "ss" (ließ -> lassen, weißt -> wissen).
 */
function germanEszett(form: string, lemma: string) {
  if (!form.includes("ß") || lemma.includes("ß")) return lemma;
  const fold = (text: string) =>
    text
      .toLocaleLowerCase("de")
      .replace(/[äöü]/gu, (letter) => ({ ä: "a", ö: "o", ü: "u" })[letter]!);
  const converted = fold(form.replace(/ß/gu, "ss"));
  const eszetts = new Set<number>();
  let shift = 0;
  for (const match of form.matchAll(/ß/gu)) eszetts.add(match.index + shift++);
  const folded = fold(lemma);
  const doubles = [...lemma.matchAll(/ss/gu)].map((match) => match.index);
  return doubles.length === eszetts.size &&
    doubles.every(
      (index) =>
        eszetts.has(index) &&
        converted.slice(0, index + 2) === folded.slice(0, index + 2),
    )
    ? lemma.replace(/ss/gu, "ß")
    : lemma;
}

// STTS word classes UDPipe still reports when it tags a token as foreign (X).
const sttsClasses: [RegExp, string][] = [
  [/^ADJ[AD]$/u, "ADJ"],
  [/^NN$/u, "NOUN"],
  [/^ADV$/u, "ADV"],
  [/^VV/u, "VERB"],
];

const interjections =
  /^(?:ach|aha?|aua|ähm?|hallo|hey|hi|hm|mhm|na|nein|oh|ok|tja|tschüss?)$/u;
const units = new Map([
  ["mm", "Millimeter"],
  ["cm", "Zentimeter"],
  ["m", "Meter"],
  ["km", "Kilometer"],
  ["g", "Gramm"],
  ["kg", "Kilogramm"],
  ["l", "Liter"],
  ["h", "Stunde"],
]);
// UDPipe gives es for ihm, and no lemma when it reads "ihn!" as one token.
const pronouns = new Map([
  ["ich", "ich"],
  ["mich", "ich"],
  ["mir", "ich"],
  ["du", "du"],
  ["dich", "du"],
  ["dir", "du"],
  ["er", "er"],
  ["ihn", "er"],
  ["ihm", "er"],
  ["wir", "wir"],
  ["uns", "wir"],
  ["euch", "ihr"],
  ["sie", "sie"],
  ["ihnen", "sie"],
]);
const verbPrefix =
  "(?:herum|herunter|herüber|hinunter|zurück|zusammen|vorbei|weiter|nieder|runter|rüber|unter|durch|heraus|herein|hinaus|hinein|raus|rein|rauf|fort|nach|auf|aus|bei|ein|her|hin|los|mit|rum|vor|weg|ab|an|um|zu)";
const prefixedForm = new RegExp(`^(${verbPrefix})(?:ge|zu)(\\p{L})`, "u");
const prefixedLemma = new RegExp(`^(${verbPrefix})((\\p{L})\\p{L}+n)$`, "u");

/** UDPipe guesses einrichten for "hingerichtet" and vorwerfen for "weggeworfen". */
function writtenPrefix(form: string, lemma: string) {
  const written = prefixedForm.exec(form.toLocaleLowerCase("de"));
  const guessed = written && prefixedLemma.exec(lemma);
  return guessed && guessed[1] !== written[1] && guessed[3] === written[2]
    ? written[1]! + guessed[2]!
    : lemma;
}

/** The infinitive of a regular imperative: Reiß -> reißen, Sammel -> sammeln. */
function imperativeInfinitive(form: string) {
  const stem = form.toLocaleLowerCase("de").replace(/e$/u, "");
  return stem + (/[^i]e[lr]$/u.test(stem) ? "n" : "en");
}

/** "Ich habe es gehört" is hören, "Das hat mir gehört" is gehören. */
function heardOrOwned(token: AnalysisToken, tokens: AnalysisToken[]) {
  const children = tokens.filter(({ head }) => head === token.id);
  const next = tokens[tokens.indexOf(token) + 1];
  if (![...children, next].some((word) => word?.lemma === "haben"))
    return token.lemma;
  return children.some(
    ({ deprel, form, lemma }) =>
      lemma === "dazu" ||
      (/^(?:obl:arg|iobj)$/u.test(deprel) &&
        /^(?:mir|dir|ihm|ihr|ihnen|wem)$/iu.test(form)),
  )
    ? "gehören"
    : "hören";
}

const germanLemmaCorrections = new Map([
  ["schwillen", "schwellen"],
  // A speaker of a Romance language is rarer than a novel.
  ["Romane", "Roman"],
  ["Fremd", "Fremder"],
]);

/**
 * Participles whose adjective means something else than the verb: "auf Hilfe
 * angewiesen" (dependent) and "aufgebracht sein" (outraged).
 */
function isAdjectiveParticiple(token: AnalysisToken, tokens: AnalysisToken[]) {
  if (/^angewiesen$/iu.test(token.form))
    return tokens.some(
      (word) =>
        word.lemma === "auf" &&
        tokens.some(({ id, head }) => id === word.head && head === token.id),
    );
  if (/^entfernt$/iu.test(token.form))
    return token.upos === "ADJ" || token.deprel === "advmod";
  return (
    /^aufgebracht$/iu.test(token.form) &&
    (token.deprel === "advmod" ||
      tokens.some(
        ({ head, lemma }) => head === token.id && /^i?sein$/u.test(lemma),
      )) &&
    !tokens.some(({ form }) => form === "worden")
  );
}

export function normalizeTokens(
  parsed: AnalysisSentence,
  language: string | undefined,
): AnalysisSentence {
  // An English loan such as "crazy" in "meiner crazy Tante" is a German adjective.
  const sentence =
    language === "de"
      ? {
          ...parsed,
          tokens: parsed.tokens.map((token) => {
            const upos =
              token.upos === "X" &&
              sttsClasses.find(([xpos]) => xpos.test(token.xpos))?.[1];
            return upos ? { ...token, upos } : token;
          }),
        }
      : parsed;
  const determiners = new Map<string, AnalysisToken>();
  const locations = new Set<string>();
  const words = sentence.tokens.filter(({ upos }) => upos !== "PUNCT");
  const governed = new Set(
    sentence.tokens
      .filter(
        ({ deprel, form }) =>
          deprel === "det" || (deprel === "nsubj" && /^ich$/iu.test(form)),
      )
      .map(({ head }) => head),
  );
  if (language === "de") {
    const tokens = new Map(sentence.tokens.map((token) => [token.id, token]));
    for (const token of sentence.tokens) {
      if (token.upos === "DET" && token.deprel === "det")
        determiners.set(token.head, token);
      if (
        token.upos !== "AUX" ||
        token.lemma !== "sein" ||
        token.deprel !== "aux"
      )
        continue;
      const head = tokens.get(token.head);
      if (
        head?.upos === "VERB" &&
        head.feats.VerbForm === "Inf" &&
        /^(?:da|dort|draußen|drinnen|drüben|hier|hinten|oben|unten|vorn)$/iu.test(
          head.lemma,
        )
      )
        locations.add(head.id);
    }
  }
  return {
    ...sentence,
    tokens: sentence.tokens.map((token, index) => {
      const quotes = /^["“”„‟«»]+|["“”„‟«»]+$/gu;
      let form = token.form.replace(quotes, "");
      let lemma = token.lemma.replace(quotes, "");
      if (language === "de") {
        const punctuation = /^[‘’‚‛]+|(?:[‘’‚‛!?…]|\.{2,})+$/gu;
        // The apostrophe of "’s" (es) is part of the word.
        if (form !== "’s") form = form.replace(punctuation, "");
        lemma = lemma.replace(punctuation, "");
        // UDPipe writes "-" when it has no lemma ("weggeweht").
        if (lemma === "-" && /^\p{L}/u.test(form)) lemma = form;
        if (
          form === lemma &&
          token.feats.Abbr !== "Yes" &&
          /^[\p{L}\p{M}]{2,}\.$/u.test(form)
        ) {
          form = form.slice(0, -1);
          lemma = form;
        }
        // UDPipe can call the last word of "Ich erschieß Sie." an abbreviation.
        if (pronouns.has(form.replace(/\.$/u, "").toLocaleLowerCase("de")))
          form = form.replace(/\.$/u, "");
        // "der 25-jährige Mörder" is 25-jährig.
        if (token.upos === "ADJ" && /^\d+-jährige[nmrs]?$/u.test(form))
          lemma = form.replace(/e[nmrs]?$/u, "");
        // "[Hallen verstummt]": a plural cannot verstummt, so Hallen is the verb.
        if (
          token.upos === "NOUN" &&
          sentence.tokens.length === 4 &&
          sentence.tokens[0]!.form === "[" &&
          index === 1 &&
          token.feats.Number === "Plur" &&
          /^\p{Lu}\p{Ll}+en$/u.test(form) &&
          /^(?:ver|be|er|ent|zer)\p{Ll}+t$/u.test(sentence.tokens[2]!.form)
        ) {
          lemma = form.toLocaleLowerCase("de");
          token = { ...token, upos: "VERB", xpos: "VVINF", feats: {} };
        }
        if (
          germanCapitals.test(lemma) &&
          token.feats.Abbr !== "Yes" &&
          /^(DET|ADP|ADJ|ADV|VERB|AUX|PRON|CCONJ|SCONJ)$/u.test(token.upos)
        )
          lemma = lemma.toLocaleLowerCase("de");
        if (token.upos === "AUX" && lemma === "isein") lemma = "sein";
        // Colloquial directions can be tagged as adjectives. The dictionary
        // still has to confirm the joined verb before it wins the lookup.
        if (
          germanDirection.test(form) &&
          /^(ADJ|ADV)$/u.test(token.upos) &&
          /^(obl|advmod)$/u.test(token.deprel) &&
          (!sentence.tokens[index + 1] ||
            sentence.tokens[index + 1]?.upos === "PUNCT") &&
          sentence.tokens.some(
            (head) => head.id === token.head && head.upos === "VERB",
          )
        )
          token = {
            ...token,
            upos: "ADV",
            xpos: "PTKVZ",
            deprel: "compound:prt",
            feats: {},
          };
        // "Hast du es?" is not hasten (to hurry).
        if (lemma === "hasten" && /^hast$/iu.test(form)) lemma = "haben";
        // "Danke." and "Bitte?" are verbs or nouns only with ich or an article.
        if (/^(?:danke|bitte)$/iu.test(form) && !governed.has(token.id)) {
          lemma = form.toLocaleLowerCase("de");
          token = { ...token, upos: "INTJ" };
        }
        // UDPipe reads "weitere" (further) and "lieber" (rather) as weit and lieb.
        if (token.upos === "ADJ" && /^weitere[nmrs]?$/iu.test(form))
          lemma = "weiter";
        if (token.deprel === "advmod" && /^lieber$/iu.test(form)) {
          token = { ...token, upos: "ADV" };
          lemma = "lieber";
        }
        lemma = lemma.replace(/^['’]tschuldig/iu, "entschuldig");
        lemma = germanLemmaCorrections.get(lemma) ?? lemma;
        if (/^VV(?:PP|IZU)$/u.test(token.xpos))
          lemma = writtenPrefix(form, lemma);
        if (
          token.upos === "VERB" &&
          token.feats.Mood === "Imp" &&
          !lemma.endsWith("n") &&
          // UDPipe reads these exclamations as requests.
          !/^(?:ja|scheiße)$/iu.test(form)
        )
          lemma = imperativeInfinitive(form);
        // Tags that disagree: "[Lenzen leise]" is a name, not lenzen.
        if (
          token.xpos === "NN" &&
          token.upos === "VERB" &&
          sentence.tokens[index - 1]?.form === "[" &&
          /^\p{Lu}\p{Ll}/u.test(form)
        ) {
          token = { ...token, upos: "NOUN", feats: {} };
          lemma = form;
        }
        // "eine Falle" is a trap, "im Falle" is the old dative of Fall.
        if (
          form === "Falle" &&
          !sentence.tokens.some(
            (word) => word.head === token.id && /em$/iu.test(word.form),
          )
        )
          lemma = "Falle";
        if (token.upos === "VERB" && /^gehört$/iu.test(form))
          lemma = heardOrOwned(token, sentence.tokens);
        const pronoun = pronouns.get(form.toLocaleLowerCase("de"));
        if (pronoun) {
          lemma = pronoun;
          if (token.upos === "PUNCT") token = { ...token, upos: "PRON" };
        }
        if (/^mehrere[nr]?$/iu.test(form)) {
          lemma = "mehrere";
          token = { ...token, upos: "DET" };
        }
        const interjection = form.replace(/!$/u, "").toLocaleLowerCase("de");
        if (interjections.test(interjection) && !governed.has(token.id)) {
          lemma = interjection;
          token = { ...token, upos: "INTJ" };
        }
        // Only nouns are capitalized: "Fangen!" is fangen, "Sieben." is sieben.
        if (
          form === lemma &&
          /^\p{Lu}\p{Ll}/u.test(form) &&
          /^(?:VERB|AUX|NUM|ADV|ADP|DET|PRON)$/u.test(token.upos)
        )
          lemma = lemma.toLocaleLowerCase("de");
        if (form === "Komm") {
          lemma = "kommen";
          token = { ...token, upos: "VERB" };
        }
        const before = sentence.tokens[index - 1];
        if (form === "Gute" && /^alles$/iu.test(before?.form ?? "")) {
          lemma = "gut";
          token = { ...token, upos: "ADJ" };
        }
        // Without a number in front, "kg" can also be a language code.
        if (before?.upos === "NUM") lemma = units.get(form) ?? lemma;
        // "lauter Fehler" is "nothing but mistakes", "ein lauter Knall" is loud.
        if (
          form === "lauter" &&
          token.deprel === "amod" &&
          !determiners.has(token.head)
        ) {
          lemma = "lauter";
          token = { ...token, upos: "ADV" };
        }
        // "Reiner Zufall." is not a person called Reiner.
        if (
          form === "Reiner" &&
          words.length === 2 &&
          words[0]?.id === token.id
        ) {
          lemma = "rein";
          token = { ...token, upos: "ADJ" };
        }
        if (isAdjectiveParticiple(token, sentence.tokens)) {
          lemma = form.toLocaleLowerCase("de");
          token = { ...token, upos: "ADJ", feats: {} };
        }
        // UDPipe reads "weiß"/"weißt" as rare "weißen" (to whitewash) instead of "wissen".
        if (
          lemma === "weißen" &&
          /^weißt?$/iu.test(form) &&
          !(
            token.feats.Person === "3" &&
            /t$/u.test(form) &&
            sentence.tokens.some(
              (subject) =>
                subject.head === token.id &&
                subject.deprel === "nsubj" &&
                subject.lemma !== "du",
            )
          )
        )
          lemma = "wissen";
        lemma = germanEszett(form, lemma);
        // An attributive present participle ("angehender") is its own
        // adjective ("angehend"), not the infinitive UDPipe returns.
        if (
          token.upos === "ADJ" &&
          /n$/u.test(lemma) &&
          form
            .toLocaleLowerCase("de")
            .startsWith(`${lemma.toLocaleLowerCase("de")}d`)
        )
          lemma = `${lemma}d`;
      }
      if (
        token.deprel === "aux" &&
        token.lemma === "sein" &&
        locations.has(token.head)
      )
        return { ...token, deprel: "cop" };
      if (locations.has(token.id))
        return { ...token, upos: "ADV", xpos: "ADV", feats: {} };
      const previous = sentence.tokens[index - 1];
      if (
        token.start !== undefined &&
        previous?.end === token.start &&
        /\p{L}$/u.test(previous.form)
      ) {
        form = form.replace(/^[-‐‑]+(?=\p{L})/u, "");
        lemma = lemma.replace(/^[-‐‑]+(?=\p{L})/u, "");
      } else if (index === 0) {
        // A subtitle dialogue dash ("-Treten Sie ein.") is not part of the word.
        form = form.replace(/^[-‐‑–—]+(?=\p{L})/u, "");
        lemma = lemma.replace(/^[-‐‑–—]+(?=\p{L})/u, "");
      }
      if (
        language === "de" &&
        (token.upos === "NOUN" || token.upos === "PROPN") &&
        /[-‐‑]/u.test(form)
      ) {
        lemma = form
          .toLocaleLowerCase("de")
          .startsWith(lemma.toLocaleLowerCase("de"))
          ? form.slice(0, lemma.length)
          : form;
      }
      let feats = token.feats;
      const determiner =
        token.upos === "NOUN" || token.upos === "PROPN"
          ? determiners.get(token.id)
          : undefined;
      // HDT can lemmatize "könnt ihr" as sie. A nominative ihr is always the
      // second person plural; only dative ihr ("gib ihr") is sie.
      if (
        language === "de" &&
        /^ihr$/iu.test(form) &&
        token.feats.Case === "Nom"
      )
        lemma = "ihr";
      // German nouns are capitalized even where the text, such as automatic subtitles, is not.
      if (language === "de" && token.upos === "NOUN" && /^\p{Ll}/u.test(lemma))
        lemma = lemma[0]!.toLocaleUpperCase("de") + lemma.slice(1);
      // HDT may put noun agreement only on its linked determiner.
      if (determiner)
        for (const feature of ["Gender", "Case", "Number"]) {
          const value = determiner.feats[feature];
          if (!feats[feature] && value) {
            if (feats === token.feats) feats = { ...feats };
            feats[feature] = value;
          }
        }
      if (
        !form ||
        (form === token.form && lemma === token.lemma && feats === token.feats)
      )
        return token;
      const start =
        token.start === undefined
          ? undefined
          : token.start + token.form.indexOf(form);
      return {
        ...token,
        form,
        lemma,
        feats,
        start,
        end: start === undefined ? undefined : start + form.length,
      };
    }),
  };
}

export function analysisTerms(
  sentences: AnalysisSentence[],
  text: string,
  key: string,
  language: string | undefined,
): SurfaceAnalysis[] {
  return sentences.flatMap((sentence) => {
    const normalized = normalizeTokens(sentence, language);
    const { tokens } = normalized;
    const index = indexSentence(tokens);
    const { groups, links, surfaces } = index;
    return tokens.flatMap((token) => {
      if (token.start === undefined || token.end === undefined) return [];
      if (token.id.includes(".") || surfaces.has(token)) return [];
      const components = index.components.get(token) ?? [token];
      if (!/[\p{L}\p{M}\p{N}]/u.test(token.form)) return [];
      const terms: string[] = [];
      const detached =
        separableParticle(token) && links.get(token)?.predicate !== token;
      for (const part of components) {
        const predicate = links.get(part)!.predicate;
        const lemmas = predicateTerms(
          predicate,
          groups.get(predicate.id) ?? [],
        );
        terms.push(...(detached ? lemmas.slice(0, 1) : lemmas));
        if (!detached && part.lemma !== "_") terms.push(part.lemma);
      }
      const surface = text.slice(token.start, token.end);
      if (!detached) terms.push(surface);
      const predicate =
        components.length === 1
          ? links.get(components[0]!)?.predicate
          : undefined;
      const joined =
        predicate && separableLemma(predicate, groups.get(predicate.id) ?? []);
      // Exact-case matches hide inflections indexed under the lowercase
      // spelling. Keep both spellings without breaking up a verb group.
      if (
        language === "de" &&
        predicate === token &&
        !joined &&
        (token.lemma === "_" || terms[0] === token.lemma) &&
        /^\p{Lu}\p{Ll}/u.test(surface) &&
        /^(?:VERB|AUX|DET|PRON|ADP|ADJ|ADV|CCONJ|SCONJ|INTJ|PART|NUM)$/u.test(
          token.upos,
        )
      )
        terms.push(folded(surface, "de"));
      const separableVerb = joined
        ? detached
          ? {
              lemma: joined,
              terms: [...new Set([token.lemma, surface])],
              partsOfSpeech: [token.upos],
            }
          : {
              lemma: joined,
              terms: [...new Set(terms.filter((term) => term !== joined))],
              partsOfSpeech: [predicate.upos],
            }
        : undefined;
      const related = new Set(
        components
          .flatMap((part) => groups.get(links.get(part)!.head.id) || [])
          .map((part) =>
            part.start === undefined ? surfaces.get(part) : part,
          ),
      );
      const ranges = [...related].flatMap((part) =>
        part?.start !== undefined && part.end !== undefined
          ? [{ start: part.start, end: part.end }]
          : [],
      );
      return [
        {
          start: token.start,
          end: token.end,
          terms: [...new Set(terms)],
          partsOfSpeech: components.flatMap((part) => [
            links.get(part)!.predicate.upos,
            ...(part.feats.VerbForm === "Part" ? ["VERB", "AUX"] : []),
          ]),
          encounterKey: cardEncounterKey({
            context: { surface, language },
            ...grammarFeatures(
              occurrenceGrammar(normalized, token, index),
              components,
            ),
          }),
          properName: components.some(
            (part) =>
              !part.feats.NameType?.split(",").includes("Nat") &&
              (part.upos === "PROPN" || !!part.feats.NameType),
          ),
          nominalAttachment:
            components.some(
              (part) =>
                (part.upos === "DET" && part.deprel === "det") ||
                (part.upos === "ADP" && part.deprel === "case"),
            ) || undefined,
          occurrence: { key, start: token.start, end: token.end },
          related: ranges.length > 1 ? ranges : undefined,
          ...(separableVerb && { separableVerb }),
          ...(components.length === 1 &&
            !detached &&
            components[0]!.lemma !== "_" &&
            terms[0] === components[0]!.lemma && {
              parserLemma: components[0]!.lemma,
            }),
        },
      ];
    });
  });
}
