import { z } from "zod";
import type { CardEncounter } from "@/cards/model";
import { isCompleteExample } from "@/examples/matching";
import { exampleWordLimit } from "@/examples/sentence-model";
import { wordSegments } from "@/languages/text";

export const miningRecordSchema = z.object({
  id: z.string(),
  language: z.string(),
  title: z.string(),
  url: z.string(),
  created: z.number().finite(),
  /** Percentage of the text that UDPipe analyzed. */
  coverage: z.number().optional(),
  /** Gzipped ParsedSource. */
  data: z.instanceof(Blob),
});
/** An analyzed source, kept on this device to mine more words from it later. */
export type MiningRecord = z.infer<typeof miningRecordSchema>;

/** Marks the second part of a separated verb, which is not another use. */
export const repeatedPart = -1;
export type ParsedSource = {
  words: {
    id: string;
    lemma: string;
    reading: string;
    part: string;
    properName: boolean;
    count: number;
  }[];
  /** Each distinct [part of speech, features], which tokens refer to. */
  grammar: [string, [string, string][]][];
  sentences: {
    text: string;
    tokens: [word: number, start: number, end: number, grammar: number][];
  }[];
};

const exampleLimit = 10;

/** Examples of one card share its part of speech and, for nouns, its gender. */
export function encounterKind({
  pos,
  feats,
}: Pick<CardEncounter, "pos" | "feats">) {
  return /^(?:NOUN|PROPN)$/u.test(pos) ? `${pos}:${feats.Gender ?? ""}` : pos;
}

/**
 * Finds a word's best sentences: few other unknown words first, then short
 * ones. Without `accept`, all of them use the word in its most common kind.
 */
export function sentencePicker(
  parsed: ParsedSource,
  source: Pick<MiningRecord, "title" | "url" | "language">,
  knownWords: ReadonlySet<string>,
) {
  const { language, title, url } = source;
  const mined = Date.now();
  const uses = new Map<number, [sentence: number, token: number][]>();
  for (const [index, { tokens }] of parsed.sentences.entries())
    for (const [position, [word, , , grammar]] of tokens.entries()) {
      if (grammar === repeatedPart) continue;
      const list = uses.get(word);
      if (list) list.push([index, position]);
      else uses.set(word, [[index, position]]);
    }
  const measured = new Map<
    number,
    { length: number; unknown: { start: number; end: number }[] }
  >();
  function measure(index: number) {
    let result = measured.get(index);
    if (!result) {
      const { text, tokens } = parsed.sentences[index]!;
      const understood = tokens.filter(([word]) => {
        const { id, properName } = parsed.words[word]!;
        return properName || knownWords.has(id);
      });
      const words = [...wordSegments(text, language)].flatMap((part) =>
        part.isWordLike
          ? [{ start: part.index, end: part.index + part.segment.length }]
          : [],
      );
      result = {
        length: words.length,
        unknown: words.filter(
          (word) =>
            !understood.some(
              ([, start, end]) => start < word.end && end > word.start,
            ),
        ),
      };
      measured.set(index, result);
    }
    return result;
  }
  return (
    word: number,
    accept?: (encounter: CardEncounter) => boolean,
  ): CardEncounter[] => {
    let found = (uses.get(word) ?? []).map(([sentence, token]) => {
      const { text, tokens } = parsed.sentences[sentence]!;
      const [, start, end, grammar] = tokens[token]!;
      const [pos, features] = parsed.grammar[grammar]!;
      const encounter: CardEncounter = {
        context: {
          language,
          sentence: text,
          surface: text.slice(start, end),
          start,
          end,
          title,
          url,
          mined,
        },
        pos,
        feats: Object.fromEntries(features),
      };
      return { sentence, encounter };
    });
    if (accept) found = found.filter(({ encounter }) => accept(encounter));
    else {
      // "sein" shares one dictionary ID for the verb and possessive.
      // For the verb card prefer unambiguous examples if any appear.
      const { lemma, part } = parsed.words[word]!;
      if (language === "de" && lemma === "sein" && part === "VERB") {
        const verbs = found.filter(({ encounter }) =>
          /^(?:bin|bist|ist|sind|seid|war|waren)$/iu.test(
            encounter.context.surface,
          ),
        );
        if (verbs.length) found = verbs;
      }
      const kinds = Map.groupBy(found, ({ encounter }) =>
        encounterKind(encounter),
      );
      // Parts of compounds have no grammar; prefer the word on its own.
      found =
        [...kinds].sort(
          ([a, left], [b, right]) =>
            Number(!a) - Number(!b) || right.length - left.length,
        )[0]?.[1] ?? [];
    }
    const ranked = [
      ...new Map(
        found.map((entry) => [entry.encounter.context.sentence, entry]),
      ).values(),
    ]
      .map(({ sentence, encounter }) => {
        const { length, unknown } = measure(sentence);
        const own = parsed.sentences[sentence]!.tokens.filter(
          (token) => token[0] === word,
        );
        const others = unknown.filter(
          (part) =>
            !own.some(([, start, end]) => start < part.end && end > part.start),
        ).length;
        return {
          encounter,
          cost: length + 4 * others,
          readable:
            length > 2 &&
            length <= exampleWordLimit &&
            isCompleteExample(encounter.context.sentence),
        };
      })
      .sort(
        (a, b) => Number(b.readable) - Number(a.readable) || a.cost - b.cost,
      );
    // A heading or an endless sentence is used only when nothing else is left.
    const readable = ranked.filter((entry) => entry.readable);
    return (readable.length ? readable : ranked.slice(0, 1))
      .slice(0, exampleLimit)
      .map(({ encounter }) => encounter);
  };
}
