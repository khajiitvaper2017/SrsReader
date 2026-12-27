import {
  germanOpeningClass,
  germanMiningPart,
  preferGermanSense,
  rankGermanWords,
} from "../src/dictionaries/german-ranking";
import {
  germanContext,
  germanNominalContinuation,
  germanLiteralNounPhrase,
  germanFalsePhrase,
  type ScanToken,
} from "../src/reader/german-context";
import {
  matchGermanCompounds,
  germanCompoundLemma,
  followsGermanTitle,
} from "../src/dictionaries/german-compounds";
import { test, expect } from "@playwright/test";
import { DOMParser } from "linkedom";
import { displayedWords } from "../src/dictionaries/display";
import { phraseMatchesPartOfSpeech } from "../src/reader/phrase-matching";
import {
  periodEndsSentence,
  takesAbbreviationPeriod,
  uncertainAbbreviation,
} from "../src/reader/dotted-terms";
import { ankiFieldText } from "../src/anki/field-text";
import { germanNounField, nounArticle } from "../src/cards/noun-article";
import { filterReflexiveSenses } from "../src/cards/reflexive-senses";
import {
  germanReflexiveBase,
  joinedGermanCompound,
  germanSuspendedStarts,
  separateGermanPeriods,
  withoutGermanSubject,
} from "../src/languages/text";
import {
  exampleFormRank,
  isCompleteExample,
  preparedRows,
} from "../src/examples/matching";
import {
  sentenceSegments,
  sentenceTranslationText,
} from "../src/languages/sentences";
import { miningText } from "../src/mining/text";
import {
  frequencyHeadwordRank,
  importedFrequencyCoverage,
} from "../src/srs/frequency-headword";
import { headwordId } from "../src/dictionaries/pronunciation";
import { parseConllu, udpipeInput } from "../src/languages/conllu";
import {
  germanCompoundEtymology,
  germanEtymologyParts,
} from "../src/dictionaries/etymology";

import {
  cardEncounterKey,
  compatibleFormKey,
  meaningsForEncounter,
} from "../src/cards/encounter-key";
import { verbClassForms } from "../src/drills/paradigm";
import {
  matchesVerbClass,
  noteVerbClass,
  verbClasses,
} from "../src/srs/frequency-senses";
import { stateOf, stateForEncounter } from "../src/vocabulary/state";
import {
  ipaDataSchema,
  ipaDefinitions,
  isProperNameMeaning,
  type Meaning,
  type LookupResult,
} from "../src/dictionaries/model";
import {
  dictionaryPronunciations,
  preferredIpaMeanings,
} from "../src/dictionaries/pronunciation";
import {
  analysisTerms,
  normalizeTokens,
  occurrenceGrammar,
  type AnalysisToken,
} from "../src/languages/analysis";

// Card HTML helpers use the DOMParser pages provide.
globalThis.DOMParser ??= DOMParser as unknown as typeof globalThis.DOMParser;

test("Zeit surname tags are separate from the common feminine noun", () => {
  const meaning = (tags: string) => ({ dictionaryId: "Wiktionary", tags });
  expect(isProperNameMeaning(meaning("n fem"))).toBe(false);
  expect(isProperNameMeaning(meaning("s fem"))).toBe(false);
  expect(isProperNameMeaning(meaning("name fem masc prop-n surn"))).toBe(true);
  expect(isProperNameMeaning(meaning("vorn fem mask s"))).toBe(true);
});

test("German dialogue keeps the original offsets and identifies Mia as a name", () => {
  const sentence = "„Wie ist dein Name?“ „Ich heiße Mia.“";
  const input = udpipeInput(sentence, "de");
  expect(input.text).toBe('"Wie ist dein Name?" "Ich heiße Mia."');
  const start = sentence.indexOf("Mia");
  const parsed = parseConllu(
    [
      `1\tMia\tMia\tPROPN\tNE\t_\t0\troot\t_\tTokenRange=${start}:${start + 3}`,
      `2\t"\t"\tPUNCT\t$(\t_\t1\tpunct\t_\tTokenRange=${sentence.length - 1}:${sentence.length}`,
    ].join("\n"),
    sentence,
    input,
  );
  expect(parsed[0]!.tokens[1]!.form).toBe("“");
  expect(analysisTerms(parsed, sentence, "key", "de")).toEqual([
    expect.objectContaining({
      start,
      end: start + 3,
      terms: ["Mia"],
      properName: true,
      partsOfSpeech: ["PROPN"],
    }),
  ]);
});

test("wrapped Grimm sentences keep both sides of the highlight", () => {
  const dialogue =
    "»Ich sehe,\ndas geht nicht,« sprach der Mann, »spinn lieber, vielleicht kannst du\ndas besser.«";
  const story =
    "Und dann kam die alte Großmutter auch\r\nnoch lebendig heraus und konnte kaum atmen.";
  const text = `${dialogue} Sie setzte sich hin.\u2029${story}`;
  const segments = sentenceSegments(text, "de");
  expect([...segments].map(({ segment }) => segment.trim())).toEqual([
    dialogue,
    "Sie setzte sich hin.",
    story,
  ]);
  for (const [word, expected] of [
    ["vielleicht", dialogue],
    ["kaum", story],
  ]) {
    const start = text.indexOf(word!);
    const sentence = segments.containing(start)!;
    const offset = start - sentence.index;
    expect(sentence.segment.trim()).toBe(expected);
    expect(sentence.segment.slice(offset, offset + word!.length)).toBe(word);
  }
  const paragraphs =
    "Ein Titel\r\n  \r\nEin Absatz ohne Punkt\u2029Ein neuer Absatz.";
  expect(
    [...sentenceSegments(paragraphs, "de")]
      .map(({ segment }) => segment.trim())
      .filter(Boolean),
  ).toEqual(["Ein Titel", "Ein Absatz ohne Punkt", "Ein neuer Absatz."]);
});

test("the wrapped Marienkind sentence is translated as one sentence", () => {
  const sentence =
    "Sie waren\r\naber so arm, daß sie nicht mehr das tägliche Brot hatten und nicht\nwußten, was sie ihm sollten zu essen geben.";
  expect(sentenceTranslationText(sentence)).toBe(
    "Sie waren aber so arm, daß sie nicht mehr das tägliche Brot hatten und nicht wußten, was sie ihm sollten zu essen geben.",
  );
});

test("mining keeps a subtitle without final punctuation separate from the next cue", () => {
  const cues = [
    "Hierher!",
    "Schnell!",
    "Um dich zu erinnern … Wiederherzustellen … Für immer die Deine, Carlotta",
    "Gut gemacht, Ezio! Silvio ist besiegt.",
    "Sind sie zu spät?",
  ];
  const text = miningText(cues.join("\r\n"), "de");
  const start = text.indexOf("Gut");
  const sentence = sentenceSegments(text, "de").containing(start)!;
  expect(sentence.index).toBe(start);
  expect(sentence.segment.trim()).toBe("Gut gemacht, Ezio!");
  expect(udpipeInput(text, "de").text).toContain("Carlotta\n\nGut gemacht");
  const wrapped = "Ich frage mich,\nob du dich noch an mich erinnerst.";
  expect(miningText(wrapped, "de")).toBe(wrapped);
});

test("Grimm mining skips the Gutenberg boilerplate and English prose", () => {
  const first = "Vor einem großen Walde lebte ein Holzhacker mit seiner Frau.";
  const last = "Auch das Gold blieb an dem Finger und ging nicht ab.";
  const text = [
    "The Project Gutenberg eBook of Deutsche Märchen",
    "*** START OF THE PROJECT GUTENBERG EBOOK DEUTSCHE MÄRCHEN ***",
    first,
    "This eBook is for the use of anyone anywhere in the United States.",
    last,
    "*** END OF THE PROJECT GUTENBERG EBOOK DEUTSCHE MÄRCHEN ***",
    "Project Gutenberg License",
  ].join("\n\n");
  expect(miningText(text, "de")).toBe([first, last].join("\u2029"));
});

test("ging nicht ab resolves to abgehen and keeps offsets after a paragraph", () => {
  const text = "Das Gold blieb.\u2029Es ging nicht ab.";
  const input = udpipeInput(text, "de");
  expect(input.text).toBe("Das Gold blieb.\n\nEs ging nicht ab.");
  const token = (id: number, form: string, details: string) => {
    const start = input.text.indexOf(form);
    return `${id}\t${form}\t${details}\tTokenRange=${start}:${start + form.length}`;
  };
  const parsed = parseConllu(
    [
      token(1, "Es", "es\tPRON\tPPER\t_\t2\tnsubj\t_"),
      token(2, "ging", "gehen\tVERB\tVVFIN\tVerbForm=Fin\t0\troot\t_"),
      token(3, "nicht", "nicht\tPART\tPTKNEG\t_\t2\tadvmod\t_"),
      token(4, "ab", "ab\tADP\tPTKVZ\tPartType=Vbp\t2\tcompound:prt\t_"),
    ].join("\n"),
    text,
    input,
  );
  const spans = analysisTerms(parsed, text, "key", "de");
  const [verb, particle] = ["ging", "ab"].map((form) =>
    spans.find((span) => span.start === text.indexOf(form)),
  );
  expect(verb?.terms).toEqual(["abgehen", "gehen", "ging"]);
  expect(particle?.terms).toEqual(["abgehen"]);
  expect(particle?.partsOfSpeech).toEqual(["VERB"]);
  expect(particle?.related).toEqual(verb?.related);
});

test("automatic review examples require a complete-looking start and end", () => {
  for (const fragment of [
    "das geht nicht,« sprach der Mann, »spinn lieber, vielleicht kannst du",
    "noch lebendig heraus und konnte kaum atmen.",
    "»noch lebendig heraus und konnte kaum atmen.«",
    "Er konnte kaum atmen,«",
    "Er konnte kaum atmen;",
    "Er konnte kaum atmen",
  ])
    expect(isCompleteExample(fragment)).toBe(false);

  for (const sentence of [
    "»Du kannst das besser.«",
    "Warum konnte er kaum atmen?",
    "「そうだったの？」",
    "2026 war ein gutes Jahr.",
  ])
    expect(isCompleteExample(sentence)).toBe(true);
});

test("German verb forms listed with their subject are one form", () => {
  const forms = ["erhält", "er/sie/es erhält", "erhielt", "er/sie/es erhielt"];
  expect([...new Set(forms.map(withoutGermanSubject))]).toEqual([
    "erhält",
    "erhielt",
  ]);
  expect(withoutGermanSubject("es regnet")).toBe("regnet");
  expect(withoutGermanSubject("erhalten")).toBe("erhalten");
});

test("a parser's verb tag does not pick an obsolete verb for Nein", () => {
  const word = (lemma: string, tags: string) => ({
    id: lemma,
    lemma,
    reading: "",
    language: "de",
    forms: [],
    meanings: [{ dictionaryId: "wty-de-de", tags } as never],
  });
  // UDPipe reads "Nein, es ist alles okay." as the imperative of neinen.
  const words = [
    word("nein", "intj"),
    word("Nein", "n neut"),
    word("neinen", "V veraltet"),
  ];
  expect(
    rankGermanWords(words, "Nein", words, {
      parserLemma: "neinen",
      partsOfSpeech: ["VERB"],
    })[0]!.lemma,
  ).toBe("nein");
});

test("the first paragraphs of Goethe, Kafka and Mises keep their lemmas", () => {
  const parse = (text: string, rows: string[]) => {
    const input = udpipeInput(text, "de");
    let from = 0;
    const conllu = rows.map((row, index) => {
      const [form, details] = row.split(" ") as [string, string];
      const start = input.text.indexOf(form, from);
      from = start + form.length;
      return `${index + 1}\t${form}\t${details.replaceAll(";", "\t")}\tTokenRange=${start}:${from}`;
    });
    return analysisTerms(
      parseConllu(conllu.join("\n"), text, input),
      text,
      "key",
      "de",
    );
  };
  // Goethe: HDT lemmatizes "könnt ihr" as sie.
  const ihr = parse("Was könnt ihr?", [
    "Was was;PRON;PWS;_;2;obj;_",
    "könnt können;AUX;VMFIN;VerbForm=Fin;0;root;_",
    "ihr sie;PRON;PPER;Case=Nom|Person=3;2;nsubj;_",
    "? ?;PUNCT;$.;_;2;punct;_",
  ]);
  expect(ihr.find((span) => span.start === 10)?.terms).toEqual(["ihr"]);
  // Kafka: "habe" is the main verb, not an auxiliary of the next clause.
  const habe = parse("habe ich das Geld beisammen, mache ich es.", [
    "habe haben;AUX;VAFIN;VerbForm=Fin;6;aux;_",
    "ich ich;PRON;PPER;_;6;nsubj;_",
    "das der;DET;ART;_;4;det;_",
    "Geld Geld;NOUN;NN;_;6;obj;_",
    "beisammen beisammen;ADV;ADV;_;6;advmod;_",
    ", ,;PUNCT;$,;_;6;punct;_",
    "mache machen;VERB;VVFIN;VerbForm=Fin;0;root;_",
  ]);
  expect(habe.find((span) => span.start === 0)?.terms).toContain("haben");
  expect(habe.find((span) => span.start === 0)?.terms).not.toContain("machen");
  // Goethe: a present participle is a form of its verb.
  const meaning = (tags: string) => [
    { dictionaryId: "wty-de-en", tags } as never,
  ];
  const word = (lemma: string, tags: string) => ({
    id: lemma,
    lemma,
    reading: "",
    language: "de",
    forms: [],
    meanings: meaning(tags),
  });
  const reichend = [
    word("reich", "adj"),
    word("weich", "adj"),
    word("reichen", "v"),
  ];
  expect(
    rankGermanWords(reichend, "reichend", reichend, {
      parserLemma: "reichend",
      partsOfSpeech: ["ADJ"],
    })[0]!.lemma,
  ).toBe("reichen");
  // Kafka: zu before an infinitive or after a participle is not a phrase.
  expect(germanFalsePhrase("sehen zu", " müssen, und", "Beine nicht ")).toBe(
    true,
  );
  expect(
    germanFalsePhrase("zu haben", ", der sich", "Schmerz empfunden "),
  ).toBe(true);
  expect(germanFalsePhrase("zu haben", ".", "Karten sind ")).toBe(false);
  expect(germanFalsePhrase("sah zu", ", wie er", "Er ")).toBe(false);
  // Mises: "-politik" shares the start of Geldtheorie.
  expect(
    [
      ...germanSuspendedStarts(
        "ein Hauptwerk der Geldtheorie und -politik begrüßt",
      ),
    ].map((list) => [list[1], list[2]]),
  ).toEqual([["Geldtheorie", " und -politik"]]);
  expect(
    [...germanSuspendedStarts("Geldtheorie, -politik und -geschichte")][0]?.[2],
  ).toBe(", -politik und -geschichte");
  expect([...germanSuspendedStarts("Geld- und Kreditpolitik")]).toEqual([]);
  // Mises: a footnote number after a period is not part of the word.
  expect(separateGermanPeriods("Stimmen etabliert.1 Er", " ")).toBe(
    "Stimmen etabliert 1 Er",
  );
});

test("a noun ending a parsed sentence is not read as an abbreviation", () => {
  const text = "Ich mag das Essen, die Musik.";
  const end = text.indexOf("Musik") + "Musik".length;
  const word = (lemma: string, forms: string[] = []) => ({
    id: lemma,
    lemma,
    reading: "",
    language: "de",
    meanings: [{} as never],
    forms,
  });
  const final = periodEndsSentence(text, end);
  expect(final).toBe(true);
  expect(uncertainAbbreviation("Mrs. Robinson", 0, 4, true)).toBe(true);
  expect(uncertainAbbreviation("Hi.\u2029Sch.\u2029Ok.", 4, 8, true)).toBe(
    true,
  );
  expect(uncertainAbbreviation("Haus Nr. 5", 5, 8, true)).toBe(false);
  expect(
    takesAbbreviationPeriod(
      "Sam",
      periodEndsSentence("Sam... was ist los?", 3),
      [word("Sam")],
      [word("Samland", ["abbreviation"])],
      "de",
    ),
  ).toBe(false);
  expect(
    takesAbbreviationPeriod(
      "Musik",
      final,
      [word("Musik")],
      [word("musik.", ["abbreviation"])],
      "de",
    ),
  ).toBe(false);
  // Mid-sentence, a real abbreviation still takes its period.
  expect(
    takesAbbreviationPeriod(
      "Nr",
      periodEndsSentence("Haus Nr. 5", 7),
      undefined,
      [word("Nr.", ["abbreviation"])],
      "de",
    ),
  ).toBe(true);
});

test("nouns, adjectives and verbs win over rarer lookalikes", () => {
  const top = (
    surface: string,
    parserLemma: string,
    pos: string,
    entries: [lemma: string, tags: string, ...forms: string[]][],
  ) => {
    const words = entries.map(([lemma, tags, ...forms]) => ({
      ...germanWord(lemma, tags),
      forms,
    }));
    return rankGermanWords(words, surface, words, {
      parserLemma,
      partsOfSpeech: [pos],
    })[0]!.lemma;
  };
  expect(
    top("Reifen", "Reife", "NOUN", [
      ["Reife", "n fem no-pl", "dative plural"],
      ["Reifen", "n masc"],
    ]),
  ).toBe("Reifen");
  expect(
    top("Marke", "Mark", "NOUN", [
      ["Mark", "n fem", "variant"],
      ["Marke", "n fem"],
    ]),
  ).toBe("Marke");
  expect(
    top("Täuschen", "Täuschen", "NOUN", [
      ["Tausch", "n masc", "dative plural"],
      ["täuschen", "v weak", "gerund"],
    ]),
  ).toBe("täuschen");
  expect(
    top("Mieten", "Mieten", "NOUN", [
      ["Miete", "n fem", "nominative/genitive/dative/accusative plural"],
      ["mieten", "v weak", "gerund"],
    ]),
  ).toBe("Miete");
  expect(
    top("Klare", "klar", "ADJ", [
      ["Klarer", "n masc", "nominative/accusative plural"],
      ["klar", "adj"],
    ]),
  ).toBe("klar");
  expect(
    top("Schau", "schau", "VERB", [
      ["schau", "adj"],
      ["schauen", "v weak"],
    ]),
  ).toBe("schauen");
  expect(
    top("Erste", "erst", "ADJ", [
      ["Erste", "n fem"],
      ["erst", "adv"],
    ]),
  ).toBe("Erste");
  expect(
    top("Ist", "sein", "AUX", [
      ["Ist", "S Neut"],
      ["sein", "v irreg"],
    ]),
  ).toBe("sein");
});

test("danke and bitte are verbs only with ich or an article", () => {
  const token = (
    id: string,
    form: string,
    lemma: string,
    upos: string,
    head: string,
    deprel: string,
  ): AnalysisToken => ({
    id,
    form,
    lemma,
    upos,
    xpos: "",
    feats: {},
    head,
    deprel,
  });
  const bitte = token("2", "bitte", "bitten", "VERB", "0", "root");
  const lemma = (...tokens: AnalysisToken[]) =>
    normalizeTokens({ tokens }, "de").tokens.at(-1)!.lemma;
  expect(lemma(bitte)).toBe("bitte");
  expect(lemma(token("1", "Ich", "ich", "PRON", "2", "nsubj"), bitte)).toBe(
    "bitten",
  );
});

test("UDPipe lemmas of common subtitle words are corrected", () => {
  const read = (...rows: [string, string, string, string, string][]) =>
    normalizeTokens(
      {
        tokens: rows.map(([form, lemma, upos, head, deprel], index) => ({
          id: `${index + 1}`,
          form,
          lemma,
          upos,
          xpos: "",
          feats: {},
          head,
          deprel,
        })),
      },
      "de",
    ).tokens.map((token) => token.lemma);
  expect(read(["ihm", "es", "PRON", "0", "root"])).toEqual(["er"]);
  // UDPipe can keep the mark on the last word and call it punctuation.
  expect(read(["ihn!", "ihn!", "PUNCT", "0", "root"])).toEqual(["er"]);
  expect(read(["Na", "Na", "X", "0", "root"])).toEqual(["na"]);
  expect(read(["Mehrere", "mehr", "ADV", "0", "root"])).toEqual(["mehrere"]);
  expect(read(["Fangen", "Fangen", "VERB", "0", "root"])).toEqual(["fangen"]);
  expect(read(["Romanen", "Romane", "NOUN", "0", "root"])).toEqual(["Roman"]);
  expect(
    read(["5", "5", "NUM", "2", "nummod"], ["kg", "kg", "NOUN", "0", "root"]),
  ).toEqual(["5", "Kilogramm"]);
  expect(
    read(
      ["lauter", "laut", "ADJ", "2", "amod"],
      ["Preise", "Preis", "NOUN", "0", "root"],
    ),
  ).toEqual(["lauter", "Preis"]);
  expect(
    read(
      ["ein", "ein", "DET", "3", "det"],
      ["lauter", "laut", "ADJ", "3", "amod"],
      ["Knall", "Knall", "NOUN", "0", "root"],
    ),
  ).toEqual(["ein", "laut", "Knall"]);
  expect(
    read(
      ["auf", "auf", "ADP", "2", "case"],
      ["Hilfe", "Hilfe", "NOUN", "3", "obl"],
      ["angewiesen", "anweisen", "VERB", "0", "root"],
    )[2],
  ).toBe("angewiesen");
});

test("UDPipe verb guesses follow the written prefix and imperative", () => {
  const read = (
    form: string,
    lemma: string,
    xpos: string,
    feats: Record<string, string> = {},
    children: [string, string, string][] = [],
  ) =>
    normalizeTokens(
      {
        tokens: [
          { id: "1", form, lemma, upos: "VERB", xpos, feats, head: "0" },
          ...children.map(([form, lemma, deprel], index) => ({
            id: `${index + 2}`,
            form,
            lemma,
            upos: "AUX",
            xpos: "",
            feats: {},
            head: "1",
            deprel,
          })),
        ].map((token) => ({ deprel: "root", ...token })),
      },
      "de",
    ).tokens[0]!.lemma;
  const imperative = { Mood: "Imp" };
  expect(read("hingerichtet", "einrichten", "VVPP")).toBe("hinrichten");
  expect(read("weggeworfen", "vorwerfen", "VVPP")).toBe("wegwerfen");
  expect(read("rumzuspinnen", "ausspinnen", "VVIZU")).toBe("rumspinnen");
  expect(read("ausgezogen", "ausziehen", "VVPP")).toBe("ausziehen");
  expect(read("Reiß", "Reiss", "VVFIN", imperative)).toBe("reißen");
  expect(read("Nimm", "nehmen", "VVIMP", imperative)).toBe("nehmen");
  expect(read("Ja", "ja", "VVIMP", imperative)).toBe("ja");
  expect(read("gehört", "gehören", "VVPP", {}, [["hab", "haben", "aux"]])).toBe(
    "hören",
  );
  expect(
    read("gehört", "hören", "VVPP", {}, [
      ["hat", "haben", "aux"],
      ["mir", "ich", "obl:arg"],
    ]),
  ).toBe("gehören");
});

test("another form of a saved noun shares its card, another gender does not", () => {
  const key = (surface: string, pos: string, feats: Record<string, string>) =>
    cardEncounterKey({ context: { surface, language: "de" }, pos, feats });
  const saved = key("Flug", "NOUN", { Case: "Nom", Gender: "Masc" });
  expect(
    compatibleFormKey([saved], key("Flüge", "NOUN", { Number: "Plur" })),
  ).toBe(saved);
  // "flug" in "Abschiebeflug" has no grammar of its own.
  expect(compatibleFormKey([saved], key("flug", "", {}))).toBe(saved);
  expect(
    compatibleFormKey(
      [key("Band", "NOUN", { Gender: "Fem" })],
      key("Band", "NOUN", { Gender: "Neut" }),
    ),
  ).toBeUndefined();
});

test("Na at the start of a sentence is not sodium", () => {
  const words = [germanWord("Na", "symbol"), germanWord("na", "intj")];
  expect(
    rankGermanWords(words, "Na", words, {
      parserLemma: "na",
      partsOfSpeech: ["ADV"],
    })[0]!.lemma,
  ).toBe("na");
});

test("dots and marks around a German word are separated before parsing", () => {
  const text = '…überhaupt… reinlassen sollen?"';
  const input = udpipeInput(text, "de");
  expect(input.text).toBe('… überhaupt… reinlassen sollen?"');
  const [sentence] = parseConllu(
    "1\tüberhaupt…\tüberhaupt…\tADV\tADV\t_\t0\troot\t_\tTokenRange=2:12",
    text,
    input,
  );
  expect(normalizeTokens(sentence!, "de").tokens[0]).toMatchObject({
    form: "überhaupt",
    lemma: "überhaupt",
    start: 1,
    end: 10,
  });
  expect(udpipeInput("...hätte gut...aber *lacht* •Ja", "de").text).toBe(
    "... hätte gut... aber  lacht   Ja",
  );
  // "sie's" is two words, a name with "'s" is one.
  expect(udpipeInput("wenn sie’s nimmt. Anna's Auto", "de").text).toBe(
    "wenn sie 's nimmt. Anna's Auto",
  );
  // A space before the dots hides the particle of "atmest ein", so only
  // conjunctions, which become verbs with dots on them, get one.
  expect(udpipeInput("Weil… du atmest ein…", "de").text).toBe(
    "Weil … du atmest ein…",
  );
  expect(udpipeInput("Gefällt's Ihnen?", "de").text).toBe("Gefällt 's Ihnen?");
  expect(udpipeInput("WIR LIEBEN SAURE FRITTEN Push!", "de").text).toBe(
    "wir lieben saure fritten Push!",
  );
  for (const kept of ["Die Lehrer*innen lernen C# und 5*3.", "Gut. Ja!"])
    expect(udpipeInput(kept, "de").text).toBe(kept);
});

test("sentence-ending periods stay outside German word spans", () => {
  const text =
    "Ich heiße Mia.Der Mann kommt. Dr. Meier nennt z.B. 3.14 und www.Example.Com.";
  const input = udpipeInput(text, "de");
  expect(input.text).toBe(text.replace("Mia.Der", "Mia. Der"));
  expect(separateGermanPeriods(text, " ")).toBe(
    text.replace("Mia.Der", "Mia Der"),
  );
  const parsed = parseConllu(
    [
      "1\tMia\tMia\tPROPN\tNE\t_\t0\troot\t_\tTokenRange=10:13",
      "2\t.\t.\tPUNCT\t$.\t_\t1\tpunct\t_\tTokenRange=13:14",
      "3\tDer\tder\tDET\tART\t_\t4\tdet\t_\tTokenRange=15:18",
    ].join("\n"),
    text,
    input,
  );
  expect(
    parsed[0]!.tokens.map(({ form, start, end }) => [form, start, end]),
  ).toEqual([
    ["Mia", 10, 13],
    [".", 13, 14],
    ["Der", 14, 17],
  ]);
  const previous = parseConllu(
    [
      "1\tMia.“\tMia.“\tNOUN\tNN\t_\t0\troot\t_\tTokenRange=0:5",
      "2\tDr.\tDoktor\tNOUN\tNN\t_\t1\tappos\t_\tTokenRange=6:9",
    ].join("\n"),
    "Mia.“ Dr.",
  );
  expect(
    normalizeTokens(previous[0]!, "de").tokens.map(({ form, end }) => [
      form,
      end,
    ]),
  ).toEqual([
    ["Mia", 3],
    ["Dr.", 9],
  ]);
});

test("a locative drüben is not an infinitive headed by sein", () => {
  const text = "Dein Hund ist da drüben!";
  const parsed = parseConllu(
    [
      "1\tist\tsein\tAUX\tVAFIN\tVerbForm=Fin\t2\taux\t_\tTokenRange=10:13",
      "2\tdrüben\tdrüben\tVERB\tVVINF\tVerbForm=Inf\t0\troot\t_\tTokenRange=17:23",
    ].join("\n"),
    text,
  );
  const normalized = normalizeTokens(parsed[0]!, "de");
  expect(normalized.tokens.map(({ upos, deprel }) => [upos, deprel])).toEqual([
    ["AUX", "cop"],
    ["ADV", "root"],
  ]);
  expect(
    occurrenceGrammar(normalized, normalized.tokens[1]!).group,
  ).toBeUndefined();
});

test("German noun attachments are not separable particles in ist aus or lebte ein", () => {
  for (const [text, token, pos, relation, start] of [
    ["Der Hund auf dem Bild ist aus Gold.", "aus", "ADP", "case", 26],
    [
      "Vor einem großen Walde lebte ein Holzhacker mit seiner Frau.",
      "ein",
      "DET",
      "det",
      29,
    ],
  ] as const) {
    const parsed = parseConllu(
      `1\t${token}\t${token}\t${pos}\t_\t_\t2\t${relation}\t_\tTokenRange=${start}:${start + token.length}`,
      text,
    );
    const [surface] = analysisTerms(parsed, text, "key", "de");
    expect(surface?.nominalAttachment).toBe(true);
    expect(
      phraseMatchesPartOfSpeech(
        ["VERB", pos],
        ["VERB"],
        true,
        surface?.nominalAttachment,
      ),
    ).toBe(false);
  }
  expect(phraseMatchesPartOfSpeech(["VERB", "PART"], ["VERB"], true)).toBe(
    true,
  );
});

test("an Anki phonetic reading covers the same through headword only", () => {
  const covered = importedFrequencyCoverage([
    { language: "de", lemma: "durch", reading: "/dʊʁç/" },
    { language: "de", lemma: "Lernen", reading: "/ˈlɛʁnən/" },
    { language: "ja", lemma: "生", reading: "せい" },
  ]);
  expect(covered({ language: "de", lemma: "durch", reading: "" })).toBe(true);
  expect(covered({ language: "de", lemma: "durch", reading: "/dʊrç/" })).toBe(
    false,
  );
  expect(covered({ language: "de", lemma: "lernen", reading: "" })).toBe(false);
  expect(covered({ language: "ja", lemma: "生", reading: "" })).toBe(false);
});

test("missing or different IPA does not make another word", () => {
  const plain = '["de","für",""]';
  expect(headwordId('["de","für","/fyːɐ̯/"]')).toBe(plain);
  expect(headwordId('["de","für","/fyːɐ/"]')).toBe(plain);
  expect(headwordId(plain)).toBe(plain);
  expect(headwordId('["de","Für",""]')).not.toBe(plain);
  expect(headwordId('["ja","生","せい"]')).toBe('["ja","生","せい"]');
});

test("an inflected adjective is not an example of a verb with the same spelling", () => {
  const sentence =
    "Ich verbrachte das Wochenende damit, einen langen Roman zu lesen.";
  const index: Parameters<typeof preparedRows>[0] = {
    lang: { ADJ: [[690579, sentence, "Manfredo", 43, 49]] },
  };
  expect(preparedRows(index, "langen", ["VERB"])).toEqual([]);
  expect(preparedRows(index, "lang", ["ADV"])).toEqual([]);
  expect(preparedRows(index, "lang", ["ADJ"])).toHaveLength(1);
});

test("review examples require the whole word and prefer the card's exact form", () => {
  const rank = (
    sentence: string,
    surface: string,
    lemma: string,
    verified = false,
  ) => {
    const start = sentence.indexOf(surface);
    return exampleFormRank(
      sentence,
      start,
      start + surface.length,
      lemma,
      "de",
      verified,
    );
  };
  expect(rank("400 g (CHF 0.30/100 g)", "g", "Gesetz")).toBeUndefined();
  expect(
    rank("»Es ist rührend, Eddie«, sagte er.", "die", "Die", true),
  ).toBeUndefined();
  expect(
    rank("Wir sind nicht die Einzigen.", "die", "Die", true),
  ).toBeUndefined();
  expect(
    rank(
      "Deutsche Firmen können die Teile herstellen.",
      "herstellen",
      "herstellen",
    ),
  ).toBe(0);
  expect(
    rank(
      "Firmen haben beim Herstellen mitgeholfen.",
      "Herstellen",
      "herstellen",
    ),
  ).toBe(1);
  expect(
    rank("Das gilt für alle neuen Gesetze.", "Gesetze", "Gesetz", true),
  ).toBe(2);
});

test("frequency entries distinguish the article die from the noun Die", () => {
  expect(frequencyHeadwordRank("die", "Die", "de")).toBeUndefined();
  expect(frequencyHeadwordRank("die", "die", "de")).toBe(0);
  expect(frequencyHeadwordRank("Die", "Die", "de")).toBe(0);
  expect(frequencyHeadwordRank("hund", "Hund", "de")).toBe(1);
});

test("Anki field markup preserves German reflexive infinitives", () => {
  expect(ankiFieldText("<div>sich</div><div>hinlegen</div>")).toBe(
    "sich hinlegen",
  );
  expect(ankiFieldText("sich<br>erinnern[sound:word.mp3]")).toBe(
    "sich erinnern",
  );
  expect(germanReflexiveBase("de", "sich hinlegen")).toBe("hinlegen");
  expect(germanReflexiveBase("de", "sich erinnern")).toBe("erinnern");
});

test("sich leisten prefers the reflexive Wiktionary gloss when present", () => {
  const sense = (tag: string, gloss: string) =>
    `<li><div><div data-sc-content="tags"><span data-sc-content="tag">${tag}</span></div>${gloss}</div></li>`;
  const ordinary = sense("vt", "to perform") + sense("vt", "to provide");
  const reflexive = sense("vr", "to afford");
  const glossary = (senses: string) =>
    `<ol data-sc-content="glosses">${senses}</ol>`;
  expect(filterReflexiveSenses(glossary(ordinary + reflexive))).toBe(
    glossary(reflexive),
  );
  expect(filterReflexiveSenses(glossary(ordinary))).toBe(glossary(ordinary));
});

const examples = [
  [
    "15 Sprachen mit rund 500 Millionen Muttersprachlern ≠ mitsprechen",
    ["NOUN", "ADP"],
    ["VERB", "AUX"],
    true,
    false,
  ],
  [
    "Wir sprachen mit. → mitsprechen",
    ["VERB", "PART"],
    ["VERB", "AUX"],
    true,
    true,
  ],
  [
    "die Vereinigten Staaten → Vereinigte Staaten",
    ["ADJ", "NOUN"],
    ["NOUN", "PROPN"],
    true,
    true,
  ],
  [
    "auf jeden Fall remains a genuine phrase",
    ["ADP", "DET", "NOUN"],
    ["ADV"],
    false,
    true,
  ],
  [
    "no parser result preserves dictionary fallback",
    undefined,
    ["VERB"],
    true,
    true,
  ],
] as const;

for (const [sentence, parsed, expected, inflected, matches] of examples) {
  test(sentence, () => {
    expect(phraseMatchesPartOfSpeech(parsed, expected, inflected)).toBe(
      matches,
    );
  });
}

const band: AnalysisToken = {
  id: "2",
  form: "Band",
  lemma: "Band",
  upos: "NOUN",
  xpos: "NN",
  feats: { Number: "Sing" },
  head: "0",
  deprel: "root",
  deps: "_",
  misc: {},
};

function article(form: string, Gender: string, Case: string): AnalysisToken {
  return {
    ...band,
    id: "1",
    form,
    lemma: "der",
    upos: "DET",
    xpos: "ART",
    head: band.id,
    deprel: "det",
    feats: { Gender, Case, Number: "Sing", Definite: "Def", PronType: "Art" },
  };
}

function bandKey(Gender: string, Case: string) {
  return cardEncounterKey({
    context: { surface: "Band", language: "de" },
    pos: "NOUN",
    feats: { Gender, Case, Number: "Sing" },
  });
}

const volumeKey = bandKey("Masc", "Acc");
const musicKey = bandKey("Fem", "Nom");
const ribbonKey = bandKey("Neut", "Nom");
const savedVolume = {
  known: false,
  linkedCards: [
    {
      encounterKey: volumeKey,
      suspended: false,
      schedule: { state: 0, dueAt: 0, scheduledDays: 0 },
    },
  ],
};

for (const [sentence, form, Gender, Case] of [
  ["Ich lese den ersten Band dieser Buchreihe.", "den", "Masc", "Acc"],
  ["Die Band spielt heute Abend ein Konzert.", "Die", "Fem", "Nom"],
  ["Das rote Band ist sehr schön.", "Das", "Neut", "Nom"],
] as const) {
  test(`${sentence} — noun inherits article agreement`, () => {
    const start = sentence.indexOf("Band");
    const articleStart = sentence.indexOf(form);
    const parsed = {
      metadata: { text: sentence },
      tokens: [
        {
          ...article(form, Gender, Case),
          start: articleStart,
          end: articleStart + form.length,
        },
        { ...band, start, end: start + band.form.length },
      ],
    };
    const normalized = normalizeTokens(parsed, "de");
    const grammar = occurrenceGrammar(normalized, normalized.tokens[1]!);
    expect(grammar.sentence.tokens[1]!.feats).toEqual({
      Gender,
      Case,
      Number: "Sing",
    });
    expect(band.feats).toEqual({ Number: "Sing" });
    const surface = analysisTerms(
      [parsed],
      sentence,
      "0".repeat(64),
      "de",
    ).find((surface) => surface.start === start)!;
    expect(stateOf(savedVolume, 28, surface.encounterKey)).toBe(
      Gender === "Masc" ? "new" : "unknown",
    );
  });
}

test("noun agreement ignores unrelated articles and preserves explicit features", () => {
  const determiner = article("den", "Masc", "Acc");
  const unrelated = normalizeTokens(
    { metadata: {}, tokens: [{ ...determiner, head: "3" }, band] },
    "de",
  );
  expect(unrelated.tokens[1]!.feats).toEqual({ Number: "Sing" });
  const explicit = {
    ...band,
    feats: { Gender: "Neut", Case: "Dat", Number: "Sing" },
  };
  const normalized = normalizeTokens(
    { metadata: {}, tokens: [determiner, explicit] },
    "de",
  );
  expect(normalized.tokens[1]!.feats).toEqual(explicit.feats);
});

test("saving and reviewing another Band form does not merge learning states", () => {
  const savedMusic = {
    known: false,
    linkedCards: [
      ...savedVolume.linkedCards,
      {
        encounterKey: musicKey,
        suspended: false,
        schedule: {
          state: 2,
          dueAt: Number.MAX_SAFE_INTEGER,
          scheduledDays: 7,
        },
      },
    ],
  };
  expect(stateOf(savedMusic, 28, volumeKey)).toBe("new");
  expect(stateOf(savedMusic, 28, musicKey)).toBe("learning");
  expect(stateOf(savedMusic, 28, ribbonKey)).toBe("unknown");
  expect(stateOf(savedMusic, 28)).toBe("new");
  const suspended = {
    ...savedMusic,
    linkedCards: savedMusic.linkedCards.map((card) => ({
      ...card,
      suspended: card.encounterKey === volumeKey,
    })),
  };
  expect(stateOf(suspended, 28, volumeKey)).toBe("suspended");
  expect(stateOf(suspended, 28, musicKey)).toBe("learning");
});

test("live color updates and forgetting a Band card remain encounter-specific", () => {
  const young = { state: "learning", unlearned: true } as const;
  const fresh = { state: "new", unlearned: true } as const;
  const update = {
    ...fresh,
    encounterStates: { [volumeKey]: young, [musicKey]: fresh },
  };
  expect(stateForEncounter(update, volumeKey)).toEqual(young);
  expect(stateForEncounter(update, musicKey)).toEqual(fresh);
  expect(stateForEncounter(update, ribbonKey).state).toBe("unknown");
  const forgotten = {
    ...young,
    encounterStates: { [volumeKey]: young },
  };
  expect(stateForEncounter(forgotten, musicKey).state).toBe("unknown");
  expect(stateForEncounter(forgotten, volumeKey)).toEqual(young);
});

test("Wird Lernen als ein Prozess definiert? → Lernen", () => {
  const text = "Wird Lernen als ein Prozess definiert?";
  const token = { ...band, form: "Lernen", lemma: "lernen", start: 5, end: 11 };
  const [surface] = analysisTerms(
    [{ metadata: { text }, tokens: [token] }],
    text,
    "0".repeat(64),
    "de",
  );
  expect(surface?.terms).toEqual(["Lernen"]);
});

test("verwandte wunderschöne mathematik dafür → Mathematik", () => {
  const text =
    "Gott erschuf die Welt und verwandte wunderschöne mathematik dafür.";
  const token = {
    ...band,
    form: "mathematik",
    lemma: "mathematik",
    start: 49,
    end: 59,
  };
  const [surface] = analysisTerms(
    [{ metadata: { text }, tokens: [token] }],
    text,
    "0".repeat(64),
    "de",
  );
  expect(surface?.terms).toEqual(["Mathematik", "mathematik"]);
});

test("groß with an imported IPA reading keeps its card and dictionary definition", () => {
  const lemma = "groß";
  const general = {
    id: "dictionary",
    language: "de",
    lemma,
    reading: "",
    forms: ["comparative"],
    meanings: [
      {
        dictionaryId: "de-en",
        title: "German",
        revision: "1",
        attribution: "",
        sourceUrl: "",
        tags: "",
        definitions: ["large"],
      },
    ],
  };
  const reading = "/ɡʁoːs/";
  const card = {
    ...general,
    id: "imported",
    reading,
    forms: [],
    meanings: [],
  };
  const other = {
    ...general,
    id: "homograph",
    reading: "other",
  };
  const saved = new Map([[card.id, true]]);
  const lookup = () =>
    displayedWords(
      [card, general, other],
      { dictionaryPreferences: {}, nechybujte: false },
      [],
      [lemma],
      saved,
    );
  expect(lookup()).toEqual([
    { ...card, meanings: general.meanings, forms: general.forms },
    other,
  ]);
  saved.set(general.id, true);
  expect(lookup().map((word) => word.id)).toEqual([
    card.id,
    general.id,
    other.id,
  ]);
  expect(dictionaryPronunciations([], reading)).toEqual([reading]);
  expect(dictionaryPronunciations([], "かな")).toEqual([]);
});

test("Anki nouns match reading encounters using the article's gender", () => {
  expect(germanNounField("der Bullshit")).toEqual({
    lemma: "Bullshit",
    gender: "Masc",
  });
  expect(germanNounField("die beste Lösung")).toEqual({
    lemma: "die beste Lösung",
  });
  const importedCards = [
    { importedGenders: ["Fem"], suspended: false, schedule: null },
  ];
  const word = { known: false, linkedCards: importedCards };
  expect(stateOf(word, 28, musicKey)).toBe("new");
  expect(stateOf(word, 28, ribbonKey)).toBe("unknown");
  expect(
    stateForEncounter(
      {
        state: "new",
        unlearned: true,
        encounterStates: {},
        nonEncounterCards: importedCards,
      },
      musicKey,
      28,
    ).state,
  ).toBe("new");
  expect(
    stateOf(
      {
        known: false,
        linkedCards: [{ ...importedCards[0]!, importedGenders: [] }],
      },
      28,
      ribbonKey,
    ),
  ).toBe("new");
});

for (const [gender, article] of [
  ["Masc", "der"],
  ["Fem", "die"],
  ["Neut", "das"],
] as const) {
  test(`${article} Band displays its article despite mixed dictionary genders`, () => {
    expect(nounArticle("de", gender, ["Masc", "Fem", "Neut"])).toBe(article);
  });
}

test("ambiguous noun articles are displayed instead of silently omitted", () => {
  expect(nounArticle("de", undefined, ["Neut", "Fem", "Masc"])).toBe(
    "der/die/das",
  );
  expect(nounArticle("de", undefined, ["Fem"])).toBe("die");
  expect(nounArticle("de", undefined, [])).toBeUndefined();
});

test("noun articles follow the study language instead of applying German articles globally", () => {
  expect(nounArticle("es", "Fem", ["Masc", "Fem"])).toBe("la");
  expect(nounArticle("fr", "Masc", ["Masc", "Fem"])).toBe("le");
  expect(nounArticle("el", "Neut", ["Neut"])).toBe("το");
  expect(nounArticle("nl", undefined, ["Masc", "Fem"])).toBe("de");
  expect(nounArticle("en", undefined, [])).toBeUndefined();
  expect(nounArticle("cs", "Fem", ["Fem"])).toBeUndefined();
});

test("merged IPA entries preserve transcriptions and dialect or context labels", () => {
  const data = ipaDataSchema.parse({
    reading: "'n",
    transcriptions: [
      { ipa: "/n̩/" },
      { ipa: "/m̩/", tags: ["often", "before a labial"] },
    ],
  });
  const definitions = ipaDefinitions(data) as {
    content: { content: string };
  }[];
  expect(definitions.map((definition) => definition.content.content)).toEqual([
    "/n̩/",
    "/m̩/ (often, before a labial)",
  ]);
  expect(
    ipaDataSchema.safeParse({
      reading: "'n",
      transcriptions: [{ ipa: 5 }],
    }).success,
  ).toBe(false);
});

test("merged IPA displays only its first pronunciation even when another source exists", () => {
  const meaning = (ipas: string[]): Meaning => ({
    dictionaryId: "ipa",
    title: "IPA",
    revision: "1",
    attribution: "",
    sourceUrl: "",
    tags: "ipa",
    definitions: ipaDefinitions({
      reading: "",
      transcriptions: ipas.map((ipa) => ({ ipa })),
    }),
  });
  for (const [headword, merged] of [
    [
      "[hɛɐ̯ˈfoːɐ̯ˌbʁɪŋən]",
      [
        "[hɛɐ̯ˈfoːɐ̯ˌbʀɪŋən]",
        "[hɛɐ̯ˈfoːɐ̯ˌbʁɪŋən]",
        "/ˌbʀaχtə hɛɐ̯ˈfoːɐ̯/",
        "/hɛɐ̯ˈfoːɐ̯ɡəˌbʀaχt/",
      ],
    ],
    ["[ˈʃpʁɛçn̩]", ["/ˈʃprɛçən/", "[-çn̩]", "/'ʃpra:x/", "/gə'ʃpro:xən/"]],
  ] as const) {
    const selected = preferredIpaMeanings([
      { merged: true, meanings: [meaning([...merged])] },
      { merged: false, meanings: [meaning([headword])] },
    ]);
    expect(dictionaryPronunciations(selected)).toEqual([merged[0]]);
  }
});

test("IPA displays only its first pronunciation with its dictionary explanation", () => {
  const meanings: Meaning[] = [
    {
      dictionaryId: "ipa",
      title: "IPA",
      revision: "1",
      attribution: "",
      sourceUrl: "",
      tags: "ipa",
      definitions: ipaDefinitions(
        {
          reading: "Garage",
          transcriptions: [
            { ipa: "[ɡaˈʁaːʒə]", tags: ["🇩🇪"] },
            { ipa: "[ɡaˈʁaːʒə]", tags: ["🇩🇪"] },
            { ipa: "[ɡaˈʁaːʃ]", tags: ["🇦🇹"] },
          ],
        },
        { "🇩🇪": "Germany", "🇦🇹": "Austria" },
      ),
    },
  ];
  expect(dictionaryPronunciations(meanings)).toEqual(["[ɡaˈʁaːʒə] (Germany)"]);
});

function germanAnalysis(text: string, rows: [string, string][]) {
  const input = udpipeInput(text, "de");
  const parsed = parseConllu(
    rows
      .map(([form, details], index) => {
        const start = input.text.indexOf(form);
        return `${index + 1}\t${form}\t${details}\tTokenRange=${start}:${start + form.length}`;
      })
      .join("\n"),
    text,
    input,
  );
  return analysisTerms(parsed, text, "key", "de");
}

test("clause-final directions can belong to a separable verb", () => {
  const text = "Kommst du mit rein?";
  const spans = germanAnalysis(text, [
    ["Kommst", "kommen\tVERB\tVVFIN\tPerson=2|VerbForm=Fin\t0\troot\t_"],
    ["du", "du\tPRON\tPPER\t_\t1\tnsubj\t_"],
    ["mit", "mit\tADP\tAPPR\t_\t4\tcase\t_"],
    ["rein", "rein\tADJ\tADJD\tDegree=Pos\t1\tobl\t_"],
  ]);
  expect(spans.at(-1)?.terms).toEqual(["reinkommen"]);
  const matches = new Map(
    ["kommen", "reinkommen"].map(
      (lemma) =>
        [
          lemma === "kommen" ? "kommst" : lemma,
          { words: [germanWord(lemma, "v")], unresolved: [] },
        ] as const,
    ),
  );
  expect(offlineGerman(text, matches).at(-1)?.hint?.terms[0]).toBe(
    "reinkommen",
  );
  expect(
    offlineGerman("Das Wasser ist rein.", matches).at(-1)?.hint,
  ).toBeUndefined();
});

test("a misparsed separable particle in geht gleich can stand alone", () => {
  const text = "Mein Flieger geht gleich.";
  const spans = germanAnalysis(text, [
    ["Mein", "mein\tDET\tPPOSAT\t_\t2\tdet\t_"],
    ["Flieger", "Flieger\tNOUN\tNN\t_\t3\tnsubj\t_"],
    ["geht", "gehen\tVERB\tVVFIN\tVerbForm=Fin\t0\troot\t_"],
    ["gleich", "gleich\tADP\tPTKVZ\tPartType=Vbp\t3\tcompound:prt\t_"],
  ]);
  const [verb, particle] = ["geht", "gleich"].map((form) =>
    spans.find((span) => span.start === text.indexOf(form)),
  );
  expect(particle?.terms).toEqual(["gleichgehen"]);
  expect(particle?.separableVerb).toEqual({
    lemma: "gleichgehen",
    terms: ["gleich"],
    partsOfSpeech: ["ADP"],
  });
  expect(verb?.separableVerb).toEqual({
    lemma: "gleichgehen",
    terms: ["gehen", "geht"],
    partsOfSpeech: ["VERB"],
  });
});

function germanWord(lemma: string, tags: string) {
  return {
    id: lemma,
    lemma,
    reading: "",
    language: "de",
    forms: [],
    meanings: [{ dictionaryId: "Wiktionary", tags } as Meaning],
  };
}

test("German verb questions keep the noun available after ranking", () => {
  const noun = germanWord("Spiele", "n pl");
  const verb = germanWord("spielen", "v");
  expect(
    rankGermanWords([noun, verb], "Spiele", [noun], {
      parserLemma: "spielen",
      partsOfSpeech: ["VERB"],
    }),
  ).toEqual([verb, noun]);
  expect(
    rankGermanWords([verb, noun], "Spiele", [noun], { parserLemma: "Spiel" }),
  ).toEqual([noun, verb]);
});

function offlineGerman(text: string, matches: Map<string, LookupResult>) {
  const words: ScanToken[] = [...text.matchAll(/\p{L}+/gu)].map(
    ({ 0: term, index: start }) => ({
      term,
      start,
      end: start + term.length,
    }),
  );
  const context = germanContext(text, words);
  for (const join of context.resolve(matches)) join.apply();
  return words;
}

test("German dialogue openings use the dictionary reading that fits the reply", () => {
  for (const [text, lemma, tags, form = ""] of [
    ["Ist alles in Ordnung?", "sein", "v"],
    ["Ich...", "ich", "pron"],
    ["Wie?", "wie", "adv"],
    ["Nein?", "nein", "intj"],
    ["Falls sie noch lebt", "falls", "conj"],
    ["Jetzt gehst du.", "jetzt", "adv"],
    ["Gute Frage.", "gut", "adj", "positive weak"],
    ["Warte mal.", "warten", "v", "singular present subjunctive-i"],
    ["Mach schon.", "machen", "v", "2. Person Singular Imperativ"],
    [
      "Spiel nicht mit dem Feuer.",
      "spielen",
      "v",
      "2. Person Singular Imperativ",
    ],
    ["Pass auf dich auf.", "passen", "v vi", "2. Person Singular Imperativ"],
    ["Lauf!", "laufen", "v vi", "2. Person Singular Imperativ"],
    [
      "Versuch, es zu verstehen.",
      "versuchen",
      "v",
      "2. Person Singular Imperativ",
    ],
    [
      "Würde passen.",
      "werden",
      "v",
      "first/third-person singular past active subjunctive-ii",
    ],
    [
      "Muss schwer sein.",
      "müssen",
      "v",
      "first/third-person singular present active indicative",
    ],
    ["Perfekt.", "perfekt", "adj"],
    ["Macht euch bereit.", "machen", "v", "third-person singular present"],
    ["Weiß nicht.", "wissen", "v", "first/third-person singular present"],
  ] as const) {
    const opening = text.match(/^\p{L}+/u)![0];
    const base = { ...germanWord(lemma, tags), forms: [form] };
    const matches = new Map([
      [opening, { words: [germanWord(opening, "n")], unresolved: [] }],
      [opening.toLowerCase(), { words: [base], unresolved: [] }],
    ]);
    expect(
      offlineGerman(text, matches)[0]?.hint?.occurrence.local?.lemma,
      text,
    ).toBe(lemma);
  }
});

test("German dialogue distinguishes possessives, imperatives and contractions", () => {
  const matches = new Map<string, LookupResult>();
  function add(form: string, ...words: LookupResult["words"]) {
    matches.set(form, { words, unresolved: [] });
  }
  add("Meine", germanWord("Meine", "Vorn Neut S"));
  add("meine", germanWord("mein", "det"), {
    ...germanWord("meinen", "v"),
    forms: ["singular present indicative"],
  });
  add("meinen", germanWord("mein", "det"), germanWord("meinen", "v"));
  add("ihre", germanWord("ihr", "det"), germanWord("es", "pron"));
  add("lass", germanWord("lass", "adj"), {
    ...germanWord("lassen", "v"),
    forms: [
      "variant",
      "first/third-person singular present active subjunctive-i",
    ],
  });
  add("recht", germanWord("recht", "adj adv"), {
    ...germanWord("rechen", "v"),
    forms: [
      "variant",
      "first/third-person singular present active subjunctive-i",
      "first/third-person plural past active subjunctive-ii",
    ],
  });
  add("erwähnt", germanWord("erwähnt", "adj"), {
    ...germanWord("erwähnen", "v"),
    forms: ["variant", "second-person plural present active subjunctive-i"],
  });
  add("Krieg", germanWord("Krieg", "n masc"));
  add("krieg", {
    ...germanWord("kriegen", "v"),
    forms: ["2. Person Singular Imperativ Präsens Aktiv"],
  });
  add(
    "weiß",
    germanWord("weiß", "adj"),
    { ...germanWord("weißen", "v"), forms: ["2. Person Singular Imperativ"] },
    {
      ...germanWord("wissen", "v"),
      forms: ["first/third-person singular present active indicative"],
    },
  );
  add(
    "tut",
    { ...germanWord("Kaschgaisch", "n"), forms: ["abbreviation"] },
    {
      ...germanWord("tun", "v"),
      forms: ["third-person singular present active indicative"],
    },
  );
  add("liebe", germanWord("lieb", "adj"), germanWord("lieben", "v"));
  add(
    "wisst",
    {
      ...germanWord("weiterwissen", "v"),
      forms: ["second-person plural present active indicative main-clause"],
    },
    {
      ...germanWord("wissen", "v"),
      forms: ["second-person plural present active subjunctive-i"],
    },
  );
  add(
    "geht",
    { ...germanWord("gehts", "ums"), forms: ["alternative"] },
    {
      ...germanWord("gehen", "v"),
      forms: ["third-person singular present active indicative"],
    },
  );
  add("Verstanden", {
    ...germanWord("Verstand", "n"),
    forms: ["dative plural definite"],
  });
  add("verstanden", {
    ...germanWord("verstehen", "v"),
    forms: ["first/third-person plural past active indicative"],
  });
  const hint = (text: string, i: number) =>
    offlineGerman(text, matches)[i]?.hint?.occurrence.local?.lemma;
  expect(hint("Meine Mutter.", 0)).toBe("mein");
  expect(hint("Wenn ich meine Mutter sehe.", 2)).toBe("mein");
  expect(hint("Ich meine, es reicht.", 1)).toBe("meinen");
  expect(hint("Was meinen Sie?", 1)).toBe("meinen");
  expect(hint("Ich brauche Ihre Hilfe.", 2)).toBe("ihr");
  expect(hint("Lass mich raten.", 0)).toBe("lassen");
  expect(hint("Lass gut sein.", 0)).toBe("lassen");
  add("Will", germanWord("Will", "Vorn Mask S"), germanWord("Willi", "n"));
  add("will", {
    ...germanWord("wollen", "v"),
    forms: ["first/third-person singular present active indicative"],
  });
  expect(hint("Will Carlton ist tot.", 0)).toBeUndefined();
  expect(hint("Will Dad uns testen?", 0)).toBe("wollen");
  add("weit", germanWord("weit", "adj adv"), {
    ...germanWord("weiten", "v"),
    forms: [
      "variant",
      "first/third-person singular present active subjunctive-i",
    ],
  });
  expect(hint("Weit weg.", 0)).not.toBe("weiten");
  add("Dich", germanWord("Dich", "pron"), {
    ...germanWord("Sie", "pron"),
    forms: ["alternative", "variant"],
  });
  add("dich", germanWord("dich", "pron"), germanWord("du", "pron"));
  expect(hint("Dich kenne ich.", 0)).toBe("du");
  add("Rede", germanWord("Rede", "n"));
  add("rede", {
    ...germanWord("reden", "v"),
    forms: ["variant", "2. Person Singular Imperativ Präsens Aktiv"],
  });
  expect(hint("Rede mit mir.", 0)).toBe("reden");
  add("Pass", germanWord("Pass", "n"));
  add("pass", {
    ...germanWord("passen", "v vi"),
    forms: ["2. Person Singular Imperativ"],
  });
  add("aufpassen", germanWord("aufpassen", "v"));
  expect(hint("Pass auf dich auf.", 0)).toBe("aufpassen");
  expect(hint("Die Rede war kurz.", 1)).toBeUndefined();
  expect(hint("Jetzt lass mich in Ruhe!", 1)).toBe("lassen");
  expect(hint("Es geht mir gut.", 1)).toBe("gehen");
  expect(hint("Verstanden?", 0)).toBe("verstehen");
  expect(hint("Hab ich recht?", 2)).toBeUndefined();
  expect(hint("Ganz recht.", 1)).toBeUndefined();
  expect(hint("Er hat euch nie erwähnt.", 4)).toBe("erwähnen");
  expect(hint("Krieg.", 0)).toBeUndefined();
  expect(hint("Weiß sie davon?", 0)).toBe("wissen");
  expect(hint("Er tut mir leid.", 1)).toBe("tun");
  expect(hint("Ich liebe Kinder.", 1)).toBe("lieben");
  expect(hint("Ihr wisst das schon.", 1)).toBe("wissen");
});

test("German plural nouns and participles keep competing names and finite verbs in context", () => {
  const matches = new Map<string, LookupResult>([
    [
      "Geister",
      {
        words: [
          germanWord("Geister", "name fem masc prop-n surn"),
          { ...germanWord("Geist", "n masc"), forms: ["nominative plural"] },
        ],
        unresolved: [],
      },
    ],
    [
      "gehört",
      {
        words: [
          {
            ...germanWord("gehören", "v"),
            forms: ["third-person singular present active indicative"],
          },
          { ...germanWord("hören", "v"), forms: ["variant"] },
        ],
        unresolved: [],
      },
    ],
  ]);
  const last = (text: string) =>
    offlineGerman(text, matches).at(-1)?.hint?.occurrence.local?.lemma;
  expect(last("Ich sehe Geister.")).toBe("Geist");
  expect(last("Herr Geister.")).toBeUndefined();
  expect(last("Ich habe etwas gehört.")).toBe("hören");
  expect(last("Das hat mir gehört.")).toBeUndefined();
  expect(last("Wem das gehört?")).toBeUndefined();
});

test("capitalized German forms keep lowercase inflections and standalone pronouns", () => {
  const auxiliary = "_\tAUX\tVAFIN\tVerbForm=Fin";
  const name = "Vorn Neut S";
  for (const [text, analysis, lemma, tags, noun] of [
    ["Sind sie zu spät?", auxiliary, "sein", "v irreg", name],
    ["Sind drin!", "sein\tAUX\tVAFIN\tVerbForm=Fin", "sein", "v irreg", name],
    ["Waren sie hier?", auxiliary, "sein", "v irreg", "n pl"],
    ["Macht ihr das?", "_\tVERB\tVVFIN\tVerbForm=Fin", "machen", "v", "n fem"],
    [
      "Alles, was Sie brauchen!",
      "all\tDET\tPIS\tPronType=Tot",
      "alles",
      "pron neut",
      "Vorn Fem Mask S",
    ],
    ["Nichts passiert.", "nichts\tPRON\tPIS\t_", "nichts", "pron", "n neut"],
  ] as const) {
    const form = text.split(/[ ,]/u)[0]!;
    const lower = form.toLowerCase();
    const span = germanAnalysis(text, [[form, analysis + "\t0\troot\t_"]])[0]!;
    const exact = germanWord(form, noun);
    const base = {
      ...germanWord(lemma, tags),
      forms: tags.startsWith("v") ? ["plural present indicative"] : [],
    };
    expect(span.terms).toContain(form);
    expect(span.terms).toContain(lower);
    const candidates = [exact, base];
    if (span.parserLemma && span.parserLemma !== lemma)
      candidates.push(germanWord(span.parserLemma, "det"));
    expect(rankGermanWords(candidates, form, [exact], span)[0]).toBe(base);
    const matches = new Map([
      [form, { words: [exact], unresolved: [] }],
      [lower, { words: [base], unresolved: [] }],
    ]);
    expect(offlineGerman(text, matches)[0]?.hint?.occurrence.local?.lemma).toBe(
      lemma,
    );
  }
});

test("German opening adjectives require a dictionary reading before a participle", () => {
  for (const [form, participle, lemma, label, adjective] of [
    ["Gut", "gemacht", "machen", "active infinitive extended", true],
    ["Schön", "gesagt", "sagen", "past participle", true],
    ["Stark", "gespielt", "spielen", "Partizip Perfekt", true],
    ["Klasse", "gemacht", "machen", "past participle", true],
    ["Geld", "gespart", "sparen", "past participle", false],
  ] as const) {
    const text = form + " " + participle + ", Ezio!";
    const lower = form.toLowerCase();
    const base = germanWord(lemma, "v");
    const matches = new Map<string, LookupResult>();
    matches.set(form, { words: [germanWord(form, "n neut")], unresolved: [] });
    matches.set(participle, {
      words: [{ ...base, forms: [label] }],
      unresolved: [],
    });
    if (adjective)
      matches.set(lower, { words: [germanWord(lower, "adj")], unresolved: [] });
    expect(germanOpeningClass(adjective ? ["ADJ"] : [], ["Part"])).toBe(
      adjective ? "ADJ" : undefined,
    );
    expect(offlineGerman(text, matches)[0]?.hint?.occurrence.local?.lemma).toBe(
      adjective ? lower : undefined,
    );
    expect(
      offlineGerman("Herr " + form + " kommt.", matches)[1]?.hint,
    ).toBeUndefined();
  }
});

test("German UDPipe ranking keeps grammatical In, Die and Jahre without losing alternatives", () => {
  for (const [surface, lemma, pos, tags, other] of [
    ["In", "in", "ADP", "prep", "Inspektion"],
    ["Die", "der", "DET", "det", "Die"],
    ["Jahre", "Jahr", "NOUN", "n neut", "Jahre"],
    ["Leute", "Leut", "NOUN", "n masc", "Leute"],
  ] as const) {
    const base = {
      ...germanWord(lemma, tags),
      forms: pos === "NOUN" ? ["nominative plural"] : [],
    };
    const exact = germanWord(
      other,
      surface === "Leute" ? "n pl pl-only" : surface === "Jahre" ? "n pl" : "n",
    );
    const ranked = rankGermanWords(
      [exact, base],
      surface,
      pos === "NOUN" ? [exact, base] : [exact],
      { parserLemma: lemma, partsOfSpeech: [pos] },
    );
    expect(ranked).toEqual(surface === "Leute" ? [exact, base] : [base, exact]);
  }
  expect(germanFalsePhrase("in die", " Ferne")).toBe(true);
  expect(germanFalsePhrase("die große", ", innige Liebe")).toBe(true);
  expect(germanFalsePhrase("Am nächsten", " Tag…")).toBe(true);
  expect(germanFalsePhrase("am nächsten", " liegt")).toBe(false);
  expect(germanFalsePhrase("lässt da", " nicht mit sich reden")).toBe(true);
  expect(germanFalsePhrase("lässt da", " und geht")).toBe(false);
  expect(germanFalsePhrase("nicht doch", " besser")).toBe(true);
  expect(germanFalsePhrase("Da sind", " Sie nicht der Erste")).toBe(true);
  expect(germanFalsePhrase("unter anderem", " Namen")).toBe(true);
  expect(germanFalsePhrase("unter anderem", " deshalb")).toBe(false);
  expect(germanFalsePhrase("so viel", " lesen")).toBe(true);
  expect(germanFalsePhrase("sind so gut", " durchgekommen")).toBe(true);
  expect(germanFalsePhrase("sein lässt", " und", "konzentriert ")).toBe(true);
  expect(germanFalsePhrase("sein lassen", ".", "kannst du ")).toBe(false);
  expect(germanFalsePhrase("redet mit", " und ohne Mikrofon")).toBe(true);
  // Suche nach and Gewinne zu are indexed via a variant, not a direct inflection.
  expect(
    phraseMatchesPartOfSpeech(["NOUN", "ADP"], ["VERB", "AUX"], false, true),
  ).toBe(false);
});

test("acht Tage, einem and mußte share the card of their base word", () => {
  const top = (
    surface: string,
    entries: [lemma: string, tags: string, ...forms: string[]][],
    context: Parameters<typeof rankGermanWords>[3] = {},
  ) => {
    const words = entries.map(([lemma, tags, ...forms]) => ({
      ...germanWord(lemma, tags),
      forms,
    }));
    return rankGermanWords(words, surface, words, context)[0]!.lemma;
  };
  const plural = "nominative/genitive/accusative plural";
  const tage: Parameters<typeof top>[1] = [
    ["Tage", "n inf masc pl pl-only"],
    ["Tag", "n masc strong", plural],
  ];
  expect(top("Tage", tage)).toBe("Tag");
  expect(
    top("Tage", tage, { parserLemma: "Tag", partsOfSpeech: ["NOUN"] }),
  ).toBe("Tag");
  expect(
    top("Hüte", [
      ["Hüte", "n pl"],
      ["Hut", "n masc strong", plural],
    ]),
  ).toBe("Hut");
  expect(
    top("Leute", [
      ["Leute", "n pl pl-only"],
      ["Leut", "n arch masc neut strong", plural],
    ]),
  ).toBe("Leute");
  for (const [form, base] of [
    ["einem", "ein"],
    ["jeden", "jeder"],
    ["andern", "anderer"],
    ["beiden", "beide"],
    ["allem", "all"],
    ["mir", "ich"],
  ] as const)
    expect(
      top(form, [
        [form, "pron"],
        [base, "pron", "dative"],
      ]),
    ).toBe(base);
  expect(
    top("alles", [
      ["alles", "pron neut"],
      ["all", "det", "nominative singular neuter"],
    ]),
  ).toBe("alles");
  // "Das will ich meinen" has the verb, not the possessive.
  const meinen: Parameters<typeof top>[1] = [
    ["meinen", "v weak"],
    ["mein", "det poss", "dative plural"],
  ];
  expect(top("meinen", meinen)).toBe("meinen");
  expect(
    top("meinen", meinen, { parserLemma: "meinen", partsOfSpeech: ["VERB"] }),
  ).toBe("meinen");
  const past = "first/third-person plural past active subjunctive-ii";
  expect(
    top("suchte", [
      ["suchten", "v sl weak"],
      ["suchen", "v weak", past],
    ]),
  ).toBe("suchen");
  expect(
    top("gelangen", [
      ["gelangen", "v vi weak"],
      ["gelingen", "v vi strong", past],
    ]),
  ).toBe("gelangen");
  expect(
    top(
      "mußte",
      [
        ["mußte", "non-lemma"],
        ["müssen", "v", "alt-of"],
      ],
      { parserLemma: "müßen", partsOfSpeech: ["AUX"] },
    ),
  ).toBe("müssen");
});

test("German offline parsing reads gelang, Sie beschlossen and verloren hatte as past verbs", () => {
  const matches = new Map<string, LookupResult>();
  for (const [form, headword, tags, base, label] of [
    ["gelang", "gelangen", "v weak", "gelingen", "singular"],
    ["beschlossen", "beschlossen", "adj", "beschließen", "plural"],
    ["verloren", "verloren", "adj", "verlieren", "plural"],
  ] as const)
    matches.set(form, {
      words: [
        germanWord(headword, tags),
        {
          ...germanWord(base, "v strong"),
          forms: [`first/third-person ${label} past active indicative`],
        },
      ],
      unresolved: [],
    });
  const hint = (text: string, form: string) =>
    offlineGerman(text, matches).find((word) => word.term === form)?.hint
      ?.occurrence.local?.lemma;
  expect(hint("und gelang es ihm", "gelang")).toBe("gelingen");
  expect(hint("Sie beschlossen, zu gehen", "beschlossen")).toBe("beschließen");
  expect(hint("was er verloren hatte", "verloren")).toBe("verlieren");
  expect(hint("weil sie verloren sind", "verloren")).toBeUndefined();
});

test("German verse capitals and plural nouns keep their sentence roles", () => {
  const matches = new Map<string, LookupResult>();
  const plural = (lemma: string) => ({
    ...germanWord(lemma, "n"),
    forms: ["nominative/genitive/dative/accusative plural"],
  });
  matches.set("Herren", {
    words: [
      germanWord("Herren", "non-lemma"),
      { ...plural("Herr"), forms: ["genitive singular variant", "plural"] },
    ],
    unresolved: [],
  });
  matches.set("Tränen", {
    words: [
      plural("Träne"),
      { ...germanWord("tränen", "v"), forms: ["gerund"] },
    ],
    unresolved: [],
  });
  matches.set("meine", { words: [germanWord("mein", "det")], unresolved: [] });
  matches.set("unter", {
    words: [germanWord("unter", "prep")],
    unresolved: [],
  });
  const hints = (text: string) =>
    offlineGerman(text, matches).flatMap((w) =>
      w.hint ? [w.hint.occurrence.local?.lemma] : [],
    );
  expect(hints("Die Herren traten ein.")).toEqual(["Herr"]);
  expect(germanFalsePhrase("Bett aus", ", daß er", "sah vom ")).toBe(true);
  matches.set("Weinen", {
    words: [
      germanWord("Weinen", "S Neut"),
      { ...germanWord("Wein", "n masc"), forms: ["dative plural"] },
      { ...germanWord("weinen", "v"), forms: ["gerund"] },
    ],
    unresolved: [],
  });
  expect(hints("unter Weinen")).toEqual([]);
  expect(hints("In Tränen")).toEqual(["Träne"]);
  expect(hints("Tausend Tränen")).toEqual(["Träne"]);
  expect(hints("Seht,\nMeine Kinder!")).toEqual(["mein"]);
  expect(hints("Alles, was ist\nUnter dem Himmel")).toEqual(["unter"]);
});

test("German weak past verbs and participles retain their adjectival readings", () => {
  const matches = new Map<string, LookupResult>();
  for (const [form, adj, lemma, sentence, modifier] of [
    [
      "verkauften",
      "verkauft",
      "verkaufen",
      "Die Händler verkauften Äpfel.",
      "Die von Max verkauften Bücher fehlen.",
    ],
    [
      "vermutete",
      "vermutet",
      "vermuten",
      "Er vermutete einen Fehler.",
      "Die vermutete Ursache war falsch.",
    ],
    [
      "erklärte",
      "erklärt",
      "erklären",
      "Der Zeuge erklärte, dass er schlief.",
      "Das erklärte Ziel bleibt bestehen.",
    ],
  ] as const) {
    matches.set(form, {
      words: [
        { ...germanWord(adj, "adj"), forms: ["singular feminine weak"] },
        {
          ...germanWord(lemma, "v"),
          forms: [
            "singular feminine weak",
            "third-person singular present active indicative",
          ],
        },
      ],
      unresolved: [],
    });
    const selected = (text: string) =>
      offlineGerman(text, matches).find((w) => w.term === form)?.hint
        ?.occurrence.local?.lemma;
    expect(selected(sentence)).toBe(lemma);
    expect(selected(modifier)).toBe(adj);
  }
  matches.set("geleitet", {
    words: [
      germanWord("geleiten", "v"),
      { ...germanWord("leiten", "v"), forms: ["active infinitive extended"] },
    ],
    unresolved: [],
  });
  const last = (text: string) =>
    offlineGerman(text, matches).at(-1)?.hint?.occurrence.local?.lemma;
  expect(last("Sie hat den Chor geleitet.")).toBe("leiten");
  expect(last("Der Kurs wurde von ihr geleitet.")).toBe("leiten");
  expect(
    offlineGerman("Sie geleitet die Gäste.", matches)[1]?.hint,
  ).toBeUndefined();
  matches.set("getroffen", {
    words: [
      germanWord("getroffen", "adj"),
      { ...germanWord("triefen", "v"), forms: ["variant", "Partizip Perfekt"] },
      { ...germanWord("treffen", "v"), forms: ["active infinitive extended"] },
    ],
    unresolved: [],
  });
  expect(last("Die Entscheidung wurde getroffen.")).toBe("treffen");
  matches.set("sah", {
    words: [
      { ...germanWord("Jakutisch", "n"), forms: ["abbreviation"] },
      {
        ...germanWord("sehen", "v"),
        forms: ["first/third-person singular past active indicative"],
      },
    ],
    unresolved: [],
  });
  matches.set("aussehen", {
    words: [germanWord("aussehen", "v")],
    unresolved: [],
  });
  expect(last("Ach, was ich sah,")).toBe("sehen");
  expect(
    offlineGerman("Man sah vom Bett aus, daß er schlief.", matches)[1]?.hint
      ?.occurrence.local?.lemma,
  ).toBe("sehen");
  matches.set("verwirrt", {
    words: [
      germanWord("verwirrt", "adj"),
      {
        ...germanWord("verwirren", "v"),
        forms: ["third-person singular present active indicative"],
      },
    ],
    unresolved: [],
  });
  expect(last("Daß ich verwirrt,")).toBeUndefined();
  expect(last("Er verwirrt.")).toBe("verwirren");
  matches.set("geformt", {
    words: [
      germanWord("geformt", "adj"),
      { ...germanWord("formen", "v"), forms: ["active infinitive extended"] },
    ],
    unresolved: [],
  });
  expect(
    offlineGerman("Ich habe sie geformt nach meinem Bilde.", matches)[3]?.hint
      ?.occurrence.local?.lemma,
  ).toBe("formen");
});

test("German separable verbs span inserted clauses but not independent clauses", () => {
  const matches = new Map<string, LookupResult>();
  for (const [form, lemma, particle, sentence] of [
    [
      "legte",
      "legen",
      "vor",
      "Er legte den Brief, den er gestern erhalten hatte, zur Prüfung vor.",
    ],
    [
      "wertete",
      "werten",
      "ab",
      "Die Bank wertete im Mai, als der Kurs fiel, und im Juni, als er stieg, ab.",
    ],
    ["hängt", "hängen", "ab", "Das Ergebnis hängt ab von der Nachfrage."],
    ["ruhte", "ruhen", "aus", "Er ruhte sich von der Anstrengung aus."],
    [
      "schrieb",
      "schreiben",
      "mit",
      "Sie schrieb jedes einzelne Wort mit und stellte Fragen.",
    ],
  ] as const) {
    const joined = particle + lemma;
    matches.set(form, { words: [germanWord(lemma, "v")], unresolved: [] });
    matches.set(joined, { words: [germanWord(joined, "v")], unresolved: [] });
    const parts = offlineGerman(sentence, matches).filter(
      (w) => w.hint?.occurrence.local?.lemma === joined,
    );
    expect(parts.map((w) => w.term)).toEqual([form, particle]);
    expect(
      parts[0]?.hint?.related?.map(({ start, end }) =>
        sentence.slice(start, end),
      ),
    ).toEqual([form, particle]);
  }
  matches.set("hatte", { words: [germanWord("haben", "v")], unresolved: [] });
  matches.set("zuhaben", {
    words: [germanWord("zuhaben", "v")],
    unresolved: [],
  });
  for (const text of [
    "Sie schlug, wie man sie gebeten hatte, das zu vermeiden, die Tür zu.",
    "Sie schrieb mit und ohne Stift.",
    "Er legte das Buch weg, sie las vor.",
    "Sie schrieb lange. Er kam mit.",
  ])
    expect(offlineGerman(text, matches).some((w) => w.hint?.related)).toBe(
      false,
    );
});

test("German offline parsing distinguishes Fragen Sie, Band der Reihe and separated verbs", () => {
  const matches = new Map<string, LookupResult>();
  for (const [form, lemma] of [
    ["fragen", "fragen"],
    ["band", "binden"],
    ["rufe", "rufen"],
    ["anrufen", "anrufen"],
    ["rief", "rufen"],
    ["hervorrufen", "hervorrufen"],
    ["spiegelt", "spiegeln"],
    ["widerspiegeln", "widerspiegeln"],
    ["steht", "stehen"],
    ["aufstehen", "aufstehen"],
  ] as const)
    matches.set(form, { words: [germanWord(lemma, "v")], unresolved: [] });
  function parse(text: string) {
    const words = offlineGerman(text, matches);
    return words
      .filter((word) => word.hint)
      .map((word) => [word.term, word.hint?.occurrence.local?.lemma]);
  }
  expect(parse("„Fragen Sie bitte!“")).toEqual([["Fragen", "fragen"]]);
  expect(parse("Der letzte Band der Reihe?")).toEqual([]);
  expect(parse("Ich rufe dich an.")).toEqual([
    ["rufe", "anrufen"],
    ["an", "anrufen"],
  ]);
  expect(parse("Ich rufe dich auf.")).toEqual([]);
  expect(parse("Sie rief Änderungen hervor.")).toEqual([
    ["rief", "hervorrufen"],
    ["hervor", "hervorrufen"],
  ]);
  expect(parse("Es spiegelt die Lage wider.")).toEqual([
    ["spiegelt", "widerspiegeln"],
    ["wider", "widerspiegeln"],
  ]);
  expect(parse("Sie steht auf dem Balkon.")).toEqual([]);
  expect(parse("Sie steht dort. Auf geht’s!")).toEqual([]);
  expect(germanNominalContinuation("steht auf", " dem Balkon.")).toBe(true);
  expect(germanNominalContinuation("steht auf", " und geht.")).toBe(false);
});

test("German offline parsing ignores indirect verb links and obsolete noun variants", () => {
  const matches = new Map<string, LookupResult>([
    [
      "ihre",
      {
        words: [
          germanWord("ihre", ""),
          { ...germanWord("stutzen", "v"), forms: ["accusative", "past"] },
        ],
        unresolved: [],
      },
    ],
    [
      "Preise",
      {
        words: [
          { ...germanWord("Prise", "n fem"), forms: ["obsolete"] },
          { ...germanWord("Preis", "n masc"), forms: ["nominative plural"] },
        ],
        unresolved: [],
      },
    ],
    [
      "weiß",
      {
        words: [
          germanWord("weiß", "adj"),
          {
            ...germanWord("wissen", "v"),
            forms: ["first/third-person singular present indicative"],
          },
        ],
        unresolved: [],
      },
    ],
  ]);
  const words = offlineGerman("Man weiß, dass ihre Preise steigen.", matches);
  expect(words[1]?.hint?.occurrence.local?.lemma).toBe("wissen");
  expect(words[3]?.hint).toBeUndefined();
  expect(words[4]?.hint?.occurrence.local?.lemma).toBe("Preis");
  expect(
    offlineGerman("Die Wand ist weiß.", matches).at(-1)?.hint,
  ).toBeUndefined();
});

test("German offline parsing keeps in der, die kleinen Läden and in der Tat distinct", () => {
  expect(germanFalsePhrase("in der", " Stadt")).toBe(true);
  expect(germanFalsePhrase("in der Tat", ".")).toBe(false);
  expect(germanFalsePhrase("der Weise", " zu denken", "in ")).toBe(true);
  expect(germanFalsePhrase("der Weise", " antwortete")).toBe(false);
  expect(germanFalsePhrase("die kleinen", " Läden")).toBe(true);
  expect(germanFalsePhrase("die Kleinen", " spielen.")).toBe(false);
});

test("German offline parsing resolves In, hat and Preisen without changing waren", () => {
  const matches = new Map<string, LookupResult>([
    ["in", { words: [germanWord("in", "prep")], unresolved: [] }],
    [
      "hat",
      {
        words: [
          { ...germanWord("haten", "v"), forms: ["imperative"] },
          {
            ...germanWord("haben", "v"),
            forms: ["third-person singular present indicative"],
          },
        ],
        unresolved: [],
      },
    ],
    [
      "Preisen",
      {
        words: [
          { ...germanWord("preisen", "v"), forms: ["gerund"] },
          { ...germanWord("Preis", "n"), forms: ["dative plural"] },
        ],
        unresolved: [],
      },
    ],
    [
      "waren",
      {
        words: [
          germanWord("waren", "v pl"),
          {
            ...germanWord("sein", "v"),
            forms: ["first/third-person plural indicative preterite"],
          },
          { ...germanWord("stoßen", "v"), forms: ["plural past"] },
        ],
        unresolved: [],
      },
    ],
  ]);
  matches.set("schauen", {
    words: [
      germanWord("schauen", "v"),
      { ...germanWord("schau", "adj"), forms: ["plural weak"] },
    ],
    unresolved: [],
  });
  expect(
    offlineGerman("Schauen Sie!", matches)[0]?.hint?.occurrence.local?.lemma,
  ).toBe("schauen");
  const words = offlineGerman(
    "In Berlin hat man mit Preisen gerechnet. Sie waren hoch.",
    matches,
  );
  expect(words[0]?.hint?.occurrence.local?.lemma).toBe("in");
  expect(words[2]?.hint?.occurrence.local?.lemma).toBe("haben");
  expect(words[5]?.hint?.occurrence.local?.lemma).toBe("Preis");
  expect(words[8]?.hint?.occurrence.local?.lemma).toBe("sein");
  expect(
    offlineGerman("Gestern waren sie da.", matches)[1]?.hint?.occurrence.local
      ?.lemma,
  ).toBe("sein");
});

test("German offline parsing distinguishes besuchte er from die besuchte Stadt", () => {
  const matches = new Map<string, LookupResult>([
    [
      "besuchte",
      {
        words: [
          {
            ...germanWord("besucht", "adj"),
            forms: ["singular feminine strong/mixed"],
          },
          {
            ...germanWord("besuchen", "v"),
            forms: [
              "singular feminine strong/mixed",
              "third-person singular present indicative",
            ],
          },
        ],
        unresolved: [],
      },
    ],
  ]);
  const target = (text: string) =>
    offlineGerman(text, matches)[1]?.hint?.occurrence.local?.lemma;
  expect(target("Dann besuchte er Berlin.")).toBe("besuchen");
  expect(target("Die besuchte Stadt.")).toBe("besucht");
});

test("German subtitle headwords prefer the linked verb or superlative", () => {
  for (const [surface, tags, lemma, part, forms] of [
    [
      "festgestellt",
      "v ptcpl",
      "feststellen",
      "v",
      ["active infinitive extended"],
    ],
    [
      "benutzt",
      "v ptcpl",
      "benutzen",
      "v",
      ["variant", "second-person plural present active subjunctive-i"],
    ],
    [
      "ermöglicht",
      "v ptcpl",
      "ermöglichen",
      "v",
      ["third-person singular present active indicative"],
    ],
    [
      "bleibt",
      "v sg",
      "bleiben",
      "v",
      ["third-person singular present active indicative"],
    ],
    [
      "besten",
      "adj",
      "gut",
      "adj",
      ["singular masculine/feminine/neuter superlative predicative"],
    ],
  ] as const) {
    const head = germanWord(surface, tags);
    const base = { ...germanWord(lemma, part), forms: [...forms] };
    const words = [head, base];
    expect(rankGermanWords([...words], surface, words, {}), surface).toEqual([
      base,
      head,
    ]);
  }
  const wollen = {
    ...germanWord("wollen", "adj not-comp reltnl"),
    forms: ["second-person singular present active indicative"],
  };
  expect(germanMiningPart(wollen, ["ADJ", "VERB"])).toBe("VERB");
  expect(
    germanMiningPart({ ...wollen, forms: ["singular feminine weak"] }, [
      "ADJ",
      "VERB",
    ]),
  ).toBe("ADJ");
});

test("German dialogue distinguishes a finite verb from a participle and its adjective", () => {
  const matches = new Map<string, LookupResult>();
  const present = "third-person singular present active indicative";
  const extended = "active infinitive extended";
  const add = (form: string, ...words: LookupResult["words"]) =>
    matches.set(form, { words, unresolved: [] });
  const word = (lemma: string, tags: string, ...forms: string[]) => ({
    ...germanWord(lemma, tags),
    forms,
  });
  add(
    "gefällt",
    word("fällen", "v weak", extended),
    word("gefallen", "v vi strong", present),
  );
  add(
    "fällt",
    word("fällen", "v weak", present),
    word("fallen", "v vi strong", present),
  );
  add("einfallen", germanWord("einfallen", "v"));
  add(
    "gefühlt",
    word("gefühlt", "v ptcpl"),
    word("fühlen", "v weak", extended),
  );
  const ending = "singular feminine positive weak";
  add(
    "benutzte",
    word("benutzt", "adj", ending),
    word(
      "benutzen",
      "v weak",
      ending,
      "variant",
      "second-person plural present active subjunctive-i",
    ),
  );
  matches
    .get("benutzte")!
    .words[0]!.meanings.push(germanWord("benutzt", "v ptcpl").meanings[0]!);
  for (const [text, form, lemma] of [
    ["Mir gefällt deine Kette.", "gefällt", "gefallen"],
    ["Gefällt mir.", "Gefällt", "gefallen"],
    ["Er hat einen Baum gefällt.", "gefällt", "fällen"],
    ["Sie fällt in einen tiefen Schlaf.", "fällt", "fallen"],
    ["Mir fällt nichts ein.", "fällt", "einfallen"],
    ["Fällt dir nichts Besseres ein?", "Fällt", "einfallen"],
    ["Fällt der Groschen?", "Fällt", "fallen"],
    ["Dann fällt jeder tot um.", "fällt", "fallen"],
    ["Er fällt einen Baum.", "fällt", "fällen"],
    ["Sie fällt die Entscheidung.", "fällt", "fällen"],
    ["Wie hast du dich gefühlt?", "gefühlt", "fühlen"],
    ["Er benutzte die Waffe.", "benutzte", "benutzen"],
    ["Die benutzte Waffe.", "benutzte", "benutzt"],
  ] as const) {
    const hit = offlineGerman(text, matches).find(
      (token) => token.term === form,
    )!;
    expect(
      hit.hint?.occurrence.local?.lemma ?? matches.get(form)?.words[0]?.lemma,
      text,
    ).toBe(lemma);
  }
});

test("German subtitle participles prefer verbs with a shared or following auxiliary", () => {
  for (const [text, form, lemma, label, tags] of [
    [
      "Chris ist im See gestorben.",
      "gestorben",
      "sterben",
      "Partizip Perfekt",
      "v vi strong",
    ],
    [
      "Du wärst beinahe gestorben.",
      "gestorben",
      "sterben",
      "Partizip Perfekt",
      "v vi strong",
    ],
    ["Was ist passiert?", "passiert", "passieren", "present", "v weak"],
    ["Was passiert hier?", "passiert", "passieren", "present", "v weak"],
    [
      "Er ist durchlässig geworden.",
      "geworden",
      "werden",
      "past participle",
      "v irreg",
    ],
    [
      "Haben Sie und Bill Peter getötet?",
      "getötet",
      "töten",
      "active infinitive extended",
      "v vt weak",
    ],
    [
      "Das Auto wurde gestohlen.",
      "gestohlen",
      "stehlen",
      "active infinitive irregular extended",
      "v strong",
    ],
    [
      "Wir haben gesucht und nichts gefunden.",
      "gefunden",
      "finden",
      "active infinitive extended",
      "v strong",
    ],
    [
      "Die, die du verloren hast.",
      "verloren",
      "verlieren",
      "first/third-person plural past active indicative",
      "v strong",
    ],
    [
      "Wenn du dich versteckt hast.",
      "versteckt",
      "verstecken",
      "third-person singular present active indicative",
      "v weak",
    ],
  ] as const) {
    const matches = new Map<string, LookupResult>([
      [
        form,
        {
          words: [
            germanWord(form, "adj"),
            { ...germanWord(lemma, tags), forms: [label] },
          ],
          unresolved: [],
        },
      ],
    ]);
    const token = offlineGerman(text, matches).find(
      (word) => word.term === form,
    );
    expect(token?.hint?.occurrence.local?.lemma, text).toBe(lemma);
  }
});

test("German auxiliary choice distinguishes fallen and gefallen and keeps modern fangen", () => {
  const matches = new Map<string, LookupResult>([
    [
      "gefallen",
      {
        words: [
          germanWord("gefallen", "v vi strong"),
          {
            ...germanWord("fallen", "v vi strong"),
            forms: ["Partizip Perfekt"],
          },
        ],
        unresolved: [],
      },
    ],
    [
      "gefangen",
      {
        words: [
          germanWord("gefangen", "adj"),
          {
            ...germanWord("fangen", "v strong"),
            forms: ["active infinitive extended"],
          },
          { ...germanWord("fahen", "v dated"), forms: ["past participle"] },
        ],
        unresolved: [],
      },
    ],
  ]);
  const last = (text: string) =>
    offlineGerman(text, matches).at(-1)?.hint?.occurrence.local?.lemma;
  expect(last("Ihre Predigt hat mir sehr gefallen.")).toBe("gefallen");
  expect(last("Sie ist doch von einem Haus gefallen.")).toBe("fallen");
  expect(last("Wir haben ihn gefangen.")).toBe("fangen");
});

test("German prepositions and changes of state resist competing verb readings", () => {
  const matches = new Map<string, LookupResult>();
  matches.set("laut", {
    words: [
      germanWord("laut", "adj prep"),
      {
        ...germanWord("lauten", "v"),
        forms: [
          "variant",
          "first/third-person singular present active subjunctive-i",
        ],
      },
    ],
    unresolved: [],
  });
  matches.set("Laut", { words: [germanWord("Laut", "n")], unresolved: [] });
  matches.set("spielen", {
    words: [germanWord("spielen", "v")],
    unresolved: [],
  });
  matches.set("verrückt", {
    words: [
      germanWord("verrückt", "adj"),
      {
        ...germanWord("verrücken", "v"),
        forms: ["third-person singular present active indicative"],
      },
    ],
    unresolved: [],
  });
  const lemmas = (text: string) =>
    offlineGerman(text, matches).map(
      (word) => word.hint?.occurrence.local?.lemma ?? word.term,
    );
  expect(lemmas("Laut unserer Akten.")[0]).toBe("laut");
  expect(lemmas("Laut Polizei.")[0]).toBe("laut");
  expect(lemmas("Nicht laut unserem Chef.")[1]).toBe("laut");
  expect(lemmas("Ein halbes Dorf wurde verrückt.").at(-1)).toBe("verrückt");
  expect(lemmas("Sie haben Angst und spielen jetzt verrückt.").at(-1)).toBe(
    "verrückt",
  );
  expect(lemmas("Ich habe ihn verrückt.").at(-1)).toBe("verrücken");
});

test("German offline parsing separates ist verschwunden from ist geschlossen", () => {
  const matches = new Map<string, LookupResult>();
  for (const [form, lemma, tag] of [
    ["verschwunden", "verschwinden", "v vi"],
    ["geschlossen", "schließen", "v vt"],
  ] as const)
    matches.set(form, {
      words: [
        germanWord(form, "adj"),
        { ...germanWord(lemma, tag), forms: ["past participle"] },
      ],
      unresolved: [],
    });
  const last = (text: string) =>
    offlineGerman(text, matches).at(-1)?.hint?.occurrence.local?.lemma;
  expect(last("Der Schlüssel ist gestern verschwunden.")).toBe("verschwinden");
  expect(last("Sie hat die Tür geschlossen.")).toBe("schließen");
  expect(last("Der Laden ist geschlossen.")).toBeUndefined();
  expect(last("Sie hat Zeit. Der Laden bleibt geschlossen.")).toBeUndefined();
});

test("German offline parsing ranks Band senses without discarding alternatives or guessing dem Band", () => {
  const noun = germanWord("Band", "n neut");
  const neuter = noun.meanings[0]!;
  const feminine = { ...neuter, tags: "n fem" };
  const masculine = { ...neuter, tags: "n masc" };
  noun.meanings.push(feminine, masculine);
  const matches = new Map<string, LookupResult>([
    ["Band", { words: [noun], unresolved: [] }],
    ["alte", { words: [germanWord("alt", "adj")], unresolved: [] }],
  ]);
  const gender = (text: string) =>
    offlineGerman(text, matches).at(-1)?.hint?.occurrence.local?.senseGender;
  expect(gender("Der alte Band")).toBe("Masc");
  expect(gender("Die alte Band")).toBe("Fem");
  expect(gender("Das alte Band")).toBe("Neut");
  expect(gender("Die Musik der Band")).toBe("Fem");
  expect(gender("Mit dem Band")).toBeUndefined();
  expect(gender("Der Band")).toBeUndefined();
  expect(
    offlineGerman("Der Band ist schwer.", matches)[1]?.hint?.occurrence.local
      ?.senseGender,
  ).toBe("Masc");
  expect(gender("Mit einer Band")).toBe("Fem");
  matches.set("Leiter", {
    words: [{ ...noun, lemma: "Leiter" }],
    unresolved: [],
  });
  expect(
    offlineGerman("Die Leiter sind da.", matches)[1]?.hint,
  ).toBeUndefined();
  matches.set("arbeiten", {
    words: [germanWord("arbeiten", "v")],
    unresolved: [],
  });
  expect(
    offlineGerman("Die Leiter arbeiten hier.", matches)[1]?.hint,
  ).toBeUndefined();
  expect(gender("Die alte. Band")).toBeUndefined();
  expect(preferGermanSense(noun.meanings, "Fem")).toEqual([
    feminine,
    neuter,
    masculine,
  ]);
  expect(noun.meanings).toEqual([neuter, feminine, masculine]);
});

test("German offline parsing distinguishes im Grunde des Sees and keeps plural-only Leute", () => {
  expect(germanLiteralNounPhrase("im grunde", " des Sees")).toBe(true);
  expect(germanLiteralNounPhrase("im grunde", " genommen")).toBe(false);
  const matches = new Map<string, LookupResult>();
  for (const [form, lemma, tag] of [
    ["Fragen", "Frage", "n pl"],
    ["Leute", "Leut", "n pl pl-only"],
  ] as const)
    matches.set(form, {
      words: [
        germanWord(form, tag),
        { ...germanWord(lemma, "n"), forms: ["nominative plural definite"] },
      ],
      unresolved: [],
    });
  expect(
    offlineGerman("Die Fragen", matches).at(-1)?.hint?.occurrence.local?.lemma,
  ).toBe("Frage");
  expect(offlineGerman("Die Leute", matches).at(-1)?.hint).toBeUndefined();
});

test("the third-person weißen lemma in Der Maler weißt keeps its meaning", () => {
  const [, , verb] = germanAnalysis("Der Maler weißt die Wand.", [
    ["Der", "der\tDET\tART\t_\t2\tdet\t_"],
    ["Maler", "Maler\tNOUN\tNN\t_\t3\tnsubj\t_"],
    ["weißt", "weißen\tVERB\tVVFIN\tPerson=3|VerbForm=Fin\t0\troot\t_"],
  ]);
  expect(verb?.terms).toEqual(["weißen", "weißt"]);
});

test("UDPipe's weißen lemma for Du weißt is read as wissen", () => {
  const text = "Du weißt, wo du sitzt.";
  const [, verb] = germanAnalysis(text, [
    ["Du", "du\tPRON\tPPER\t_\t2\tnsubj\t_"],
    ["weißt", "weißen\tVERB\tVVFIN\tPerson=1|VerbForm=Fin\t0\troot\t_"],
  ]);
  expect(verb?.terms).toEqual(["wissen", "weißt"]);
});

test("the modal in Du kannst losfahren keeps its own lemma", () => {
  const text = "Papa, du kannst losfahren.";
  const spans = germanAnalysis(text, [
    ["du", "du\tPRON\tPPER\t_\t3\tnsubj\t_"],
    ["kannst", "können\tAUX\tVMFIN\tVerbForm=Fin\t3\taux\t_"],
    ["losfahren", "losfahren\tVERB\tVVINF\tVerbForm=Inf\t0\troot\t_"],
  ]);
  const [modal, verb] = ["kannst", "losfahren"].map((form) =>
    spans.find((span) => span.start === text.indexOf(form)),
  );
  expect(modal?.terms).toEqual(["können", "kannst"]);
  expect(modal?.related).toBeUndefined();
  expect(verb?.terms).toEqual(["losfahren"]);
});

test("UDPipe's angehen lemma for angehender Astrophysiker is read as angehend", () => {
  const text = "Lukas, angehender Astrophysiker.";
  const spans = germanAnalysis(text, [
    ["Lukas", "Lukas\tPROPN\tNE\t_\t0\troot\t_"],
    ["angehender", "angehen\tADJ\tADJA\tCase=Nom\t3\tamod\t_"],
    ["Astrophysiker", "Astrophysiker\tNOUN\tNN\t_\t1\tappos\t_"],
  ]);
  const adjective = spans.find(
    (span) => span.start === text.indexOf("angehender"),
  );
  expect(adjective?.terms).toEqual(["angehend", "angehender"]);
});

test("a subtitle dialogue dash is not part of -Geschäftspartner", () => {
  const text = "-Geschäftspartner in was?";
  const [noun] = germanAnalysis(text, [
    [
      "-Geschäftspartner",
      "-Geschäftspartner\tNOUN\tNN\tGender=Masc\t0\troot\t_",
    ],
    ["in", "in\tADP\tAPPR\t_\t3\tcase\t_"],
    ["was", "was\tPRON\tPWS\t_\t1\tnmod\t_"],
  ]);
  expect(noun).toMatchObject({
    start: 1,
    end: text.indexOf(" "),
    terms: ["Geschäftspartner"],
  });
});

test("UDPipe's foreign X tag for meiner crazy Tante keeps the ADJA class", () => {
  const text = "mit meiner crazy Tante";
  const [, , adjective] = germanAnalysis(text, [
    ["mit", "mit\tADP\tAPPR\t_\t4\tcase\t_"],
    ["meiner", "mein\tDET\tPPOSAT\t_\t4\tdet\t_"],
    ["crazy", "crazy\tX\tADJA\t_\t4\tamod\t_"],
    ["Tante", "Tante\tNOUN\tNN\t_\t0\troot\t_"],
  ]);
  expect(adjective?.partsOfSpeech).toEqual(["ADJ"]);
});

test("UDPipe's Swiss Spass lemma for Viel Spaß keeps the ß", () => {
  const lemmaOf = (form: string, lemma: string, upos = "NOUN\tNN") =>
    germanAnalysis(form, [[form, `${lemma}\t${upos}\t_\t0\troot\t_`]])[0]
      ?.terms[0];
  expect(lemmaOf("Spaß", "Spass")).toBe("Spaß");
  expect(lemmaOf("Füße", "Fuss")).toBe("Fuß");
  expect(lemmaOf("heißt", "heissen", "VERB\tVVFIN")).toBe("heißen");
  expect(lemmaOf("ließ", "lassen", "VERB\tVVFIN")).toBe("lassen");
  expect(lemmaOf("aß", "essen", "VERB\tVVFIN")).toBe("essen");
});

test("UDPipe's reinnehmen guess for reingekommen is kept only as a parser lemma", () => {
  const text = "Wie bist du hier reingekommen?";
  const spans = germanAnalysis(text, [
    ["Wie", "wie\tADV\tPWAV\t_\t5\tadvmod\t_"],
    ["bist", "sein\tAUX\tVAFIN\tVerbForm=Fin\t5\taux:pass\t_"],
    ["du", "du\tPRON\tPPER\t_\t5\tnsubj:pass\t_"],
    ["hier", "hier\tADV\tADV\t_\t5\tadvmod\t_"],
    ["reingekommen", "reinnehmen\tVERB\tVVPP\tVerbForm=Part\t0\troot\t_"],
  ]);
  const [auxiliary, participle] = ["bist", "reingekommen"].map((form) =>
    spans.find((span) => span.start === text.indexOf(form)),
  );
  // The dictionary decides between the guess and the participle's real lemma.
  expect(participle?.parserLemma).toBe("reinnehmen");
  expect(participle?.terms).toContain("reingekommen");
  // An auxiliary's terms come from its verb, so they are not checked.
  expect(auxiliary?.parserLemma).toBeUndefined();
});

test("K.O.-Tropfen is looked up as the dictionary's K.-o.-Tropfen", () => {
  expect(joinedGermanCompound("K.O.-Tropfen")?.toLocaleLowerCase("de")).toBe(
    "k.-o.-tropfen",
  );
  expect(joinedGermanCompound("Ober-Bürgermeister")).toBe("Oberbürgermeister");
});

test("Wiktionary etymologies name compound parts in spelling order", () => {
  const parts = (text: string, lemma: string) =>
    germanEtymologyParts(text, lemma)?.map(({ term, affix }) =>
      affix ? `(${term})` : term,
    );
  expect(
    parts(
      "Determinativkompositum aus den Substantiven Verhör und Raum",
      "Verhörraum",
    ),
  ).toEqual(["Verhör", "Raum"]);
  expect(parts("ent- + tarnen", "enttarnen")).toEqual(["(ent-)", "tarnen"]);
  expect(
    parts(
      "Compound of Verhör (“interrogation”) +\u200e Raum (“room”).",
      "Verhörraum",
    ),
  ).toEqual(["Verhör", "Raum"]);
  expect(
    parts(
      "Determinativkompositum aus dem Stamm des Verbs schwimmen und dem Substantiv Bad",
      "Schwimmbad",
    ),
  ).toEqual(["schwimmen", "Bad"]);
  expect(
    parts(
      "Determinativkompositum aus den Substantiven Liebe und Brief sowie dem Fugenelement -s",
      "Liebesbrief",
    ),
  ).toEqual(["Liebe", "Brief", "(-s)"]);
  expect(parts("Liebe + -s- + Brief", "Liebesbrief")).toEqual([
    "Liebe",
    "(-s-)",
    "Brief",
  ]);
  expect(
    parts(
      "Determinativkompositum (Zusammensetzung) aus den Substantiven Mensch und Sprache sowie dem Fugenelement -en",
      "Menschensprache",
    ),
  ).toEqual(["Mensch", "Sprache", "(-en)"]);
  expect(
    parts(
      "strukturell: Derivation (Ableitung) zum Verb stürmen mit dem Derivatem (Ableitungsmorphem) er-",
      "erstürmen",
    ),
  ).toEqual(["(er-)", "stürmen"]);
  expect(
    parts(
      "gebildet aus der Partikel zu als Verbzusatz und dem Verb liefern",
      "zuliefern",
    ),
  ).toEqual(["(zu)", "liefern"]);
  expect(
    parts(
      "Ableitung (Motion, Movierung) des Femininums aus der männlichen Form Planer mit dem Derivatem (Ableitungsmorphem) -in",
      "Planerin",
    ),
  ).toEqual(["Planer", "(-in)"]);
  expect(
    parts(
      "Determinativkompositum aus dem Stamm „Pfarr“ des Substantivs Pfarre und dem Substantiv Gemeinde",
      "Pfarrgemeinde",
    ),
  ).toEqual(["Pfarre", "Gemeinde"]);
  expect(
    parts(
      "From Middle High German persōnlīcheit. By surface analysis, persönlich + -keit.",
      "Persönlichkeit",
    ),
  ).toEqual(["persönlich", "(-keit)"]);
  expect(parts("From ver + sorgen.", "versorgen")).toEqual(["(ver)", "sorgen"]);
  expect(parts("Seide + -en", "seiden")).toEqual(["Seide", "(-en)"]);
  expect(parts("Zauber + -er", "Zauberer")).toEqual(["Zauber", "(-er)"]);
  expect(
    parts(
      "Determinativkompositum aus den Substantiven Trumm und Bild sowie dem Fugenelement -er (plus Umlaut)",
      "Trümmerbild",
    ),
  ).toEqual(["Trumm", "Bild", "(-er)"]);
  // Kundgebung is kundgeben + -ung, not kund + geben.
  expect(parts("From kundgeben, kund + geben.", "Kundgebung")).toBeUndefined();
  // Historical sources and unrelated words are not parts.
  expect(
    parts("From Middle High German verhœren + rūm", "Verhörraum"),
  ).toBeUndefined();
  expect(parts("Haus + Tür", "Verhörraum")).toBeUndefined();
  expect(parts("Ableitung zum Verb verhören", "Verhör")).toBeUndefined();
});

test("compound parts come from the structured Etymology section", () => {
  const meanings = [
    {
      definitions: [
        {
          type: "structured-content",
          content: [
            {
              tag: "details",
              data: { content: "details-entry-Etymology" },
              content: [
                { tag: "summary", content: "Etymologie" },
                {
                  tag: "div",
                  data: { content: "Etymology-content" },
                  content:
                    "Determinativkompositum aus den Substantiven Verhör und Raum",
                },
              ],
            },
          ],
        },
      ],
    },
  ] as Pick<Meaning, "definitions">[];
  expect(
    germanCompoundEtymology(meanings, "Verhörraum")?.map(({ term }) => term),
  ).toEqual(["Verhör", "Raum"]);
});

test("German compounds use an attested -er plural before trying shorter parts", async () => {
  const entries = new Map([
    ["Kinder", "Kind"],
    ["Kind", "Kind"],
    ["Er", "Er"],
    ["Zimmer", "Zimmer"],
  ]);
  const lookup = async (parts: string[]) => {
    const results = new Map<string, LookupResult>();
    for (const part of parts) {
      const lemma = entries.get(part);
      if (!lemma) continue;
      const word = {
        id: lemma,
        lemma,
        reading: "",
        language: "de",
        forms:
          part === "Kinder"
            ? ["nominative/genitive/accusative plural definite"]
            : [],
        meanings: [
          {
            dictionaryId: "de",
            title: "",
            revision: "",
            attribution: "",
            sourceUrl: "",
            tags: "noun",
            definitions: [],
          },
        ],
      };
      results.set(part, { words: [word], unresolved: [] });
    }
    return results;
  };
  const splits = await matchGermanCompounds(["Kinderzimmer"], lookup);
  entries.set("Mi", "Mi");
  entries.set("Es", "Es");
  const automatic = await matchGermanCompounds(
    ["Kinderzimmer", "Mises"],
    lookup,
    true,
  );
  expect(automatic.has("Mises")).toBe(false);
  expect(automatic.get("Kinderzimmer")).toEqual(splits.get("Kinderzimmer"));
  expect(splits.get("Kinderzimmer")).toEqual([
    { term: "Kind", start: 0, end: 6 },
    { term: "Zimmer", start: 6, end: 12 },
  ]);
});

test("compound heads use the dative plural and not a colloquial word", async () => {
  const entries: Record<string, LookupWord[]> = {
    Terrasse: [germanWord("Terrasse", "n fem")],
    Platten: [
      germanWord("Platten", "n col masc"),
      { ...germanWord("Platte", "n fem"), forms: ["nominative plural"] },
    ],
    Hortensien: [
      { ...germanWord("Hortensie", "n fem"), forms: ["nominative plural"] },
    ],
    Wegge: [germanWord("Wegge", "n masc")],
    "weg-": [germanWord("weg-", "pref")],
    weht: [{ ...germanWord("weh", "adj"), forms: ["Partizip Perfekt"] }],
    geweht: [
      { ...germanWord("wehen", "v weak"), forms: ["Partizip Perfekt"] },
      { ...germanWord("weh", "adj"), forms: ["Partizip Perfekt"] },
    ],
    "haupt-": [germanWord("haupt-", "pref")],
    Kommissar: [germanWord("Kommissar", "n masc")],
    "ver-": [germanWord("ver-", "pref")],
    Büsche: [{ ...germanWord("Busch", "n masc"), forms: ["plural"] }],
    Büschen: [{ ...germanWord("Busch", "n masc"), forms: ["variant"] }],
  };
  const splits = await matchGermanCompounds(
    [
      "Terrassenplatten",
      "Hortensien-Büschen",
      "Hauptkommissar",
      "weggeweht",
      "Verkommissar",
    ],
    async (parts) =>
      new Map(
        parts.flatMap((part) =>
          entries[part]
            ? [[part, { words: entries[part], unresolved: [] }] as const]
            : [],
        ),
      ),
    true,
  );
  expect(splits.get("Terrassenplatten")?.map(({ term }) => term)).toEqual([
    "Terrasse",
    "Platte",
  ]);
  const parts = (term: string) => splits.get(term)?.map(({ term }) => term);
  expect(parts("Hauptkommissar")).toEqual(["haupt-", "Kommissar"]);
  expect(parts("weggeweht")).toEqual(["weg-", "wehen"]);
  expect(parts("Verkommissar")).toBeUndefined();
  expect(splits.get("Hortensien-Büschen")?.map(({ term }) => term)).toEqual([
    "Hortensie",
    "Busch",
  ]);
});

test("missing German compounds keep the whole lemma and titles protect surnames", async () => {
  const nouns = new Map([
    ["Preis", "Preis"],
    ["Veränderungen", "Veränderung"],
    ["Militär", "Militär"],
    ["Probleme", "Problem"],
  ]);
  const splits = await matchGermanCompounds(
    ["Preisveränderungen", "Militärprobleme"],
    async (parts) => {
      const matches = new Map<string, LookupResult>();
      for (const part of parts) {
        const lemma = nouns.get(part);
        if (lemma)
          matches.set(part, {
            words: [
              {
                ...germanWord(lemma, "n"),
                forms: part === lemma ? [] : ["nominative plural"],
              },
            ],
            unresolved: [],
          });
      }
      return matches;
    },
    true,
  );
  for (const [surface, lemma] of [
    ["Preisveränderungen", "Preisveränderung"],
    ["Militärprobleme", "Militärproblem"],
  ] as const)
    expect(germanCompoundLemma(surface, splits.get(surface)!)).toBe(lemma);
  expect(followsGermanTitle("mit Frau ")).toBe(true);
  expect(followsGermanTitle("Herr Hans ")).toBe(true);
  expect(followsGermanTitle("Im ")).toBe(false);
});

test("German aufpassen keeps the Young card mined on the separated auf", () => {
  const key = (surface: string, pos: string, feats: Record<string, string>) =>
    cardEncounterKey({ context: { surface, language: "de" }, pos, feats });
  const saved = key("auf", "VERB", {
    VerbForm: "Fin",
    Person: "3",
    Number: "Plur",
    Tense: "Pres",
    Mood: "Ind",
  });
  const young = { state: "learning", unlearned: true } as const;
  const word = {
    known: false,
    linkedCards: [
      {
        encounterKey: saved,
        suspended: false,
        schedule: {
          state: 2,
          scheduledDays: 16,
          dueAt: Number.MAX_SAFE_INTEGER,
        },
      },
    ],
  };
  for (const current of [
    key("aufpassen", "VERB", { VerbForm: "Inf" }),
    key("aufpassen", "", {}),
  ]) {
    expect(stateOf(word, 28, current)).toBe("learning");
    expect(
      stateForEncounter(
        { ...young, encounterStates: { [saved]: young } },
        current,
      ),
    ).toEqual(young);
  }
  expect(stateOf(word, 28, key("Aufpassen", "NOUN", {}))).toBe("unknown");
});

test("German DIE VERWANDLUNG and IN DER NACHT keep dictionary spellings", () => {
  for (const [form, upos, expected] of [
    ["DIE", "DET", "die"],
    ["IN", "ADP", "in"],
    ["VERWANDLUNG", "NOUN", "VERWANDLUNG"],
  ] as const) {
    const parsed = normalizeTokens(
      { metadata: {}, tokens: [{ ...band, form, lemma: form, upos }] },
      "de",
    );
    expect(parsed.tokens[0]!.lemma).toBe(expected);
  }
  const noun = germanWord("Verwandlung", "n fem");
  const words = [germanWord("verwandeln", "v"), noun];
  expect(
    rankGermanWords(words, "VERWANDLUNG", words, {
      parserLemma: "VERWANDLUNG",
      partsOfSpeech: ["NOUN"],
    })[0],
  ).toBe(noun);
  const matches = new Map([
    ["in", { words: [germanWord("in", "prep")], unresolved: [] }],
  ]);
  expect(
    offlineGerman("IN DER NACHT", matches)[0]?.hint?.occurrence.local?.lemma,
  ).toBe("in");
});

test("strong and weak bewegen are separate verbs with their own forms", () => {
  const entry = (
    dictionaryId: string,
    tags: string,
    grammar = "",
    gloss = "",
  ): Meaning => ({
    dictionaryId,
    title: dictionaryId,
    revision: "",
    attribution: "",
    sourceUrl: "",
    tags,
    definitions: [
      {
        type: "structured-content",
        content: [
          {
            tag: "details",
            content: {
              tag: "div",
              data: { content: "Grammar-content" },
              content: grammar,
            },
          },
          {
            tag: "ol",
            data: { content: "glosses" },
            content: [{ tag: "li", content: gloss }],
          },
        ],
      },
    ],
  });
  const strong = entry(
    "en",
    "v strong vt",
    "past tense bewog, past participle bewogen",
    "to motivate; to persuade",
  );
  const weak = entry(
    "en",
    "v weak",
    "past tense bewegte, past participle bewegt",
    "to move; to stir",
  );
  const unmarked = entry("de", "V");
  const meanings = [strong, weak, unmarked, entry("de", "V unreg")];
  const word = { language: "de", meanings };
  expect(verbClasses("de", meanings)).toEqual(["Strong", "Weak"]);
  expect(matchesVerbClass(strong, "Weak", meanings)).toBe(false);
  expect(matchesVerbClass(unmarked, "Weak", meanings)).toBe(true);
  expect(matchesVerbClass(unmarked, "Strong", meanings)).toBe(false);
  expect(noteVerbClass(word, { reviewAnswer: "move (change place)" })).toBe(
    "Weak",
  );
  expect(noteVerbClass(word, {})).toBe("Strong");
  const mined = (surface: string) =>
    noteVerbClass(word, {
      encounter: {
        context: { surface, sentence: surface, start: 0, url: "", title: "" },
        pos: "VERB",
        feats: {},
      },
    });
  expect(mined("bewog")).toBe("Strong");
  expect(mined("bewegen")).toBeUndefined();
  for (const [key, forms, strongForms, weakForms] of [
    ["study_form_past", ["bewog", "bewegte"], ["bewog"], ["bewegte"]],
    ["study_form_participle", ["bewegt", "bewogen"], ["bewogen"], ["bewegt"]],
    ["study_form_present", ["bewegt"], ["bewegt"], ["bewegt"]],
  ] as const) {
    expect(verbClassForms("bewegen", "Strong", key, [...forms])).toEqual(
      strongForms,
    );
    expect(verbClassForms("bewegen", "Weak", key, [...forms])).toEqual(
      weakForms,
    );
  }
  const studied = {
    verbClass: "Weak" as const,
    suspended: false,
    schedule: { state: 2, dueAt: Date.now() + 864e5 * 40, scheduledDays: 40 },
  };
  const added = {
    verbClass: "Strong" as const,
    suspended: false,
    schedule: { state: 0, dueAt: 0, scheduledDays: 0 },
  };
  expect(stateOf({ known: false, linkedCards: [studied, added] }, 28)).toBe(
    "review",
  );
  expect(stateOf({ known: false, linkedCards: [added] }, 28)).toBe("new");
  // One entry with both tags is one verb; bringen only differs by dictionary.
  expect(verbClasses("de", [entry("en", "v strong weak")])).toEqual([]);
  expect(
    verbClasses("de", [entry("en", "v irreg weak"), entry("de", "V unreg")]),
  ).toEqual([]);
});

test("German cards keep overlapping adjective, adverb and determiner senses", () => {
  const senses = (
    surface: string,
    pos: string,
    tags: string[],
    language = "de",
  ) =>
    meaningsForEncounter(
      tags.flatMap((tag) => germanWord(surface, tag).meanings),
      {
        context: {
          language,
          surface,
          sentence: surface,
          start: 0,
          end: surface.length,
          url: "",
          title: "",
          mined: 0,
        },
        pos,
        feats: {},
      },
      surface,
    ).map((meaning) => meaning.tags);
  const scheinbar = ["adv", "adj not-comp"];
  expect(senses("scheinbar", "ADJ", scheinbar)).toEqual(scheinbar);
  expect(senses("scheinbar", "ADV", scheinbar)).toEqual(scheinbar);
  const genug = ["det", "pron", "adv", "adj"];
  expect(senses("genug", "DET", [...genug, "intj"])).toEqual(genug);
  expect(senses("jeder", "PRON", ["pron", "det"])).toEqual(["pron", "det"]);
  expect(senses("fast", "ADV", ["adj", "adv"], "en")).toEqual(["adv"]);
});

test("Menschen in Menschenzimmer is der Mensch, not the rare das Mensch", () => {
  const entry = (dictionaryId: string, tags: string): Meaning => ({
    dictionaryId,
    title: dictionaryId,
    revision: "",
    attribution: "",
    sourceUrl: "",
    tags,
    definitions: [tags],
  });
  const person = entry("en", "n masc weak");
  const mensch = entry("de", "S Mask");
  const meanings = [
    person,
    entry("en", "n 🇦🇹 derog dialect neut strong"),
    entry("en", "intj"),
    mensch,
    entry("de", "S Neut Bavarian abwert"),
    entry("de", "Int"),
  ];
  const encounter = (pos: string, feats: Record<string, string> = {}) => ({
    context: {
      language: "de",
      sentence: "Menschenzimmer",
      surface: "Menschen",
      start: 0,
      end: 8,
      url: "",
      title: "",
      mined: 0,
    },
    pos,
    feats,
  });
  expect(meaningsForEncounter(meanings, encounter(""), "Mensch")).toEqual([
    person,
    mensch,
  ]);
  // "wer hinter dir her ist": the parser says ADP, the dictionary only adv.
  const her = [entry("en", "adv"), entry("de", "Adv"), entry("en", "ipa")];
  expect(meaningsForEncounter(her, encounter("ADP"), "her")).toEqual(her);
  // A sentence that clearly uses the rare gender shows that word instead.
  expect(
    meaningsForEncounter(
      meanings,
      encounter("NOUN", { Gender: "Neut" }),
      "Mensch",
    ),
  ).toHaveLength(2);
  // Dialect senses of the same gender stay, and so do two common genders.
  for (const tags of [
    ["n fem", "n 🇨🇭 dialect fem"],
    ["n masc strong", "n fem"],
    ["n 🇦🇹 masc strong"],
  ]) {
    const kept = tags.map((tag) => entry("en", tag));
    expect(meaningsForEncounter(kept, encounter(""), "Matte")).toEqual(kept);
  }
});
