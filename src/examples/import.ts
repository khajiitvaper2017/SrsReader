import { exampleIndexLimit, type Corpus } from "@/examples/model";
import { languageCode, languageIso3, languageName } from "@/languages/codes";
import { wordAnalyzer } from "@/languages/morphology";
import { folded } from "@/languages/text";
import { db } from "@/platform/database/db";
import type { ImportProgress } from "@/shared/download";
import { readDownload } from "@/shared/download";
import { t } from "@/shared/i18n/i18n";
import { mediaHash } from "@/sync/transfer";
import bzip2 from "bzip2";

async function saveCorpus(language: string, corpus: Blob, count: number) {
  await db.exampleCorpora.put({ language, corpus, count, updated: Date.now() });
  return count;
}

export async function installExampleCorpus(
  language: string,
  blob: Blob | undefined,
  progress: (value: ImportProgress) => void,
) {
  language = languageCode(language);
  if (!blob) {
    const iso3 = languageIso3(language);
    if (!iso3)
      throw new Error(
        t("no_tatoeba_download_is_listed_for_import_a", {
          value1: languageName(language),
        }),
      );
    progress({ phase: t("downloading_examples"), done: 0, total: 0 });
    const prepared = language === "de";
    const response = await fetch(
      prepared
        ? "https://srs-reader-examples.kanalgera.workers.dev/de-v1.zip"
        : `https://downloads.tatoeba.org/exports/per_language/${iso3}/${iso3}_sentences_detailed.tsv.bz2`,
      { credentials: "omit" },
    );
    if (!response.ok)
      throw new Error(
        t("example_download_failed", { status: response.status }),
      );
    blob = await readDownload(response, t("downloading_examples"), progress);
    if (prepared) {
      if (
        (await mediaHash(blob)) !==
        "86467a1a1a77f6281c0acfc9613d66c0ecfec3b95130673cad5dfbedb3ba82bb"
      )
        throw new Error(t("invalid_word_form_data"));
      return saveCorpus(language, blob, 251972);
    }
  }
  progress({ phase: t("reading_examples"), done: 0, total: 0 });
  const corpus: Corpus = { sentences: [], index: Object.create(null) };
  const seen = new Set<string>();
  let previousCode: string | undefined;
  let matchesLanguage = false;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  function accept(text: string) {
    pending += text;
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      const [id, code, sentence, author] = line.split("\t");
      if (
        !id ||
        !code ||
        !sentence ||
        !author ||
        !Number.isSafeInteger(Number(id)) ||
        Number(id) <= 0
      )
        throw new Error(
          t("import_tatoeba_s_detailed_tsv_export_with_sentence"),
        );
      if (code !== previousCode) {
        previousCode = code;
        matchesLanguage = languageCode(code) === language;
      }
      if (
        !matchesLanguage ||
        author === "\\N" ||
        seen.has(sentence) ||
        sentence.length < 4 ||
        sentence.length > 220
      )
        continue;
      seen.add(sentence);
      corpus.sentences.push([Number(id), sentence.normalize("NFC"), author]);
    }
  }
  if ((await blob.slice(0, 3).text()) === "BZh") {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const bits = bzip2.array(bytes);
    const size = bzip2.header(bits);
    for (;;) {
      const chunk = bzip2.decompress(bits, size);
      if (chunk === -1) break;
      accept(decoder.decode(chunk, { stream: true }));
      progress({
        phase: t("reading_examples"),
        done: corpus.sentences.length,
        total: 0,
      });
    }
  } else {
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        accept(decoder.decode(value, { stream: true }));
      }
    } finally {
      reader.releaseLock();
    }
  }
  accept(decoder.decode() + "\n");
  seen.clear();
  if (!corpus.sentences.length)
    throw new Error(
      t("no_attributed_sentences_were_found_in_this_file", {
        value1: languageName(language),
      }),
    );
  corpus.sentences.sort(
    (a, b) =>
      Math.abs(a[1].length - 65) - Math.abs(b[1].length - 65) || a[0] - b[0],
  );
  await indexSentences(corpus, language, progress);
  progress({
    phase: t("saving_examples"),
    done: corpus.sentences.length,
    total: corpus.sentences.length,
  });
  const compressed = await new Response(
    new Blob([JSON.stringify(corpus)])
      .stream()
      .pipeThrough(new CompressionStream("gzip")),
  ).blob();
  return saveCorpus(language, compressed, corpus.sentences.length);
}

async function indexSentences(
  corpus: Corpus,
  language: string,
  progress: (value: ImportProgress) => void,
) {
  const analyze = await wordAnalyzer(language);
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  const phase = t("indexing_examples");
  for (const [position, [, sentence]] of corpus.sentences.entries()) {
    const remember = (key: string) => {
      const matches = (corpus.index[key] ??= []);
      if (matches.length < exampleIndexLimit && matches.at(-1) !== position)
        matches.push(position);
    };
    for (const { isWordLike, segment } of segmenter.segment(sentence)) {
      if (!isWordLike) continue;
      remember(folded(segment, language));
      const lemma = analyze?.(segment);
      if (lemma) remember(folded(lemma, language));
    }
    if (position % 1000 === 0)
      progress({ phase, done: position, total: corpus.sentences.length });
  }
}
