import {
  exampleIndexLimit,
  type Corpus,
  type Example,
  type ExamplesResult,
} from "@/examples/model";
import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js";
import { exampleFormRank, preparedRows } from "@/examples/matching";
import { languageCode } from "@/languages/codes";
import { analyzeWords } from "@/languages/morphology";
import { folded } from "@/languages/text";
import { t } from "@/shared/i18n/i18n";
import { db } from "@/platform/database/db";

let cached:
  | { language: string; revision: number; value: ReturnType<typeof loadCorpus> }
  | undefined;

async function loadCorpus(blob: Blob) {
  if ((await blob.slice(0, 2).text()) === "PK") {
    const reader = new ZipReader(new BlobReader(blob), {
      useWebWorkers: false,
    });
    return reader.getEntries();
  }
  const corpus: Corpus = await new Response(
    blob.stream().pipeThrough(new DecompressionStream("gzip")),
  ).json();
  Object.setPrototypeOf(corpus.index, null);
  return corpus;
}

async function getCorpus(language: string) {
  language = languageCode(language);
  const saved = await db.exampleCorpora.get(language);
  if (!saved) return;
  if (cached?.language !== language || cached.revision !== saved.updated)
    cached = {
      language,
      revision: saved.updated,
      value: loadCorpus(saved.corpus),
    };
  return cached.value;
}

export async function exampleCorpusInfo(language: string) {
  if (!language) return { count: 0, installed: false };
  const corpus = await db.exampleCorpora.get(languageCode(language));
  return { count: corpus?.count || 0, installed: !!corpus };
}

function example(
  id: number,
  sentence: string,
  author: string,
  start: number,
  end: number,
): Example {
  return {
    id,
    author,
    context: {
      sentence,
      surface: sentence.slice(start, end),
      start,
      end,
      url: `https://tatoeba.org/en/sentences/show/${id}`,
      title: `Tatoeba · ${author}`,
      mined: 0,
    },
  };
}

export async function wordExamples(
  lemma: string,
  language: string,
  surface: string,
  parts: string[] = [],
  minimumWords = 1,
): Promise<ExamplesResult> {
  language = languageCode(language);
  const corpus = await getCorpus(language);
  if (!corpus) return { installed: false, examples: [] };
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  if (Array.isArray(corpus)) {
    const shard =
      new TextEncoder().encode(lemma).reduce((sum, byte) => sum + byte, 0) %
      128;
    const entry = corpus.find((file) => file.filename === `${shard}.json`);
    if (!entry || entry.directory) throw new Error(t("invalid_word_form_data"));
    const index = JSON.parse(await entry.getData(new TextWriter()));
    const examples = preparedRows(index, lemma, parts)
      .filter(
        ([, sentence]) =>
          minimumWords <= 1 ||
          [...segmenter.segment(sentence)].filter((w) => w.isWordLike).length >=
            minimumWords,
      )
      .map((row) => example(...row))
      .sort(
        (a, b) =>
          Number(b.context.surface === surface) -
          Number(a.context.surface === surface),
      )
      .slice(0, exampleIndexLimit);
    return { installed: true, examples };
  }
  const query = [...segmenter.segment(lemma)]
    .filter((word) => word.isWordLike)
    .map((word) => folded(word.segment, language));
  const key = folded(lemma, language);
  const surfaceQuery = [...segmenter.segment(surface)]
    .filter((word) => word.isWordLike)
    .map((word) => folded(word.segment, language));
  const reflexive =
    language === "cs" && query.length === 2 && /^(se|si)$/u.test(query[1]!);
  const capitalized =
    language === "de" && query.length === 1 && /^\p{Lu}/u.test(lemma);
  const foldForm = (word: string, form = word) =>
    capitalized && !/^\p{Lu}/u.test(word) ? "" : folded(form, language);
  const findMatch = (words: string[], tokens: string[]) => {
    if (!tokens.length) return;
    if (!reflexive) {
      const start = words.findIndex((_, i) =>
        tokens.every((token, j) => words[i + j] === token),
      );
      return start < 0 ? undefined : tokens.map((_, i) => start + i);
    }
    const matched: number[] = [];
    for (const token of tokens) {
      const index = words.findIndex(
        (word, i) => word === token && !matched.includes(i),
      );
      if (index < 0) return;
      matched.push(index);
    }
    return matched.sort((a, b) => a - b);
  };
  const preferred: number[] = [];
  const surfaceFirst = surfaceQuery[0];
  if (surfaceFirst) {
    const consider = (position: number) => {
      const sentence = corpus.sentences[position]![1];
      if (!folded(sentence, language).includes(surfaceFirst)) return;
      const words = [...segmenter.segment(sentence)].filter(
        (word) => word.isWordLike,
      );
      if (
        words.length >= minimumWords &&
        findMatch(
          words.map((word) => foldForm(word.segment)),
          surfaceQuery,
        )
      )
        preferred.push(position);
    };
    // The index includes the first eight sentences for every surface token.
    // Only a full list can hide later matches (e.g. capitalization or phrases).
    const indexed = corpus.index[surfaceFirst] ?? [];
    for (const position of indexed) consider(position);
    if (indexed.length === exampleIndexLimit)
      for (
        let i = indexed.at(-1)! + 1;
        i < corpus.sentences.length && preferred.length < 8;
        i++
      )
        consider(i);
  }
  const reflexiveAnalyses =
    reflexive && preferred.length < 8
      ? await analyzeWords(Object.keys(corpus.index), language)
      : undefined;
  const positions = new Set([
    ...preferred,
    ...(reflexive
      ? corpus.sentences.keys()
      : [
          ...(corpus.index[key] || []),
          ...(corpus.index[query[0] || key] || []),
        ]),
  ]);
  const result: Example[] = [];
  for (const position of positions) {
    const [id, sentence, author] = corpus.sentences[position]!;
    const words = [...segmenter.segment(sentence)].filter(
      (word) => word.isWordLike,
    );
    if (words.length < minimumWords) continue;
    const foldedWords = words.map((word) => foldForm(word.segment));
    const surfaceMatch = findMatch(foldedWords, surfaceQuery);
    if (reflexive && !surfaceMatch && !foldedWords.includes(query[1]!))
      continue;
    let match = surfaceMatch;
    if (!match) {
      if (reflexive) {
        match = findMatch(
          foldedWords.map((word) =>
            /^(se|si)$/u.test(word)
              ? word
              : folded(reflexiveAnalyses?.get(word) || word, language).replace(
                  / (se|si)$/u,
                  "",
                ),
          ),
          query,
        );
      } else {
        match = findMatch(foldedWords, query);
        if (!match && query.length === 1) {
          const analyses = await analyzeWords(
            words.map((word) => word.segment),
            language,
          );
          match = findMatch(
            words.map((word) =>
              foldForm(word.segment, analyses.get(word.segment)),
            ),
            query,
          );
        }
      }
    }
    if (!match) continue;
    const start = words[match[0]!]!.index;
    const last = words[match[match.length - 1]!]!;
    const end = last.index + last.segment.length;
    if (
      exampleFormRank(sentence, start, end, lemma, language, true) === undefined
    )
      continue;
    result.push(example(id, sentence, author, start, end));
    if (result.length === 8) break;
  }
  return { installed: true, examples: result };
}
