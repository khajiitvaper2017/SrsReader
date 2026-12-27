import { logScanWarning, type ScanWarning } from "@/platform/messaging/events";
import {
  analysisTerms,
  normalizeTokens,
  occurrenceGrammar,
  type AnalysisRecord,
  type AnalysisSentence,
  type AnalysisToken,
  type Occurrence,
  type SurfaceAnalysis,
} from "@/languages/analysis";
import { parseConllu, udpipeInput } from "@/languages/conllu";
import { udpipeModel } from "@/languages/codes";
import { udpipePermission } from "@/languages/udpipe-permission";
import { db } from "@/platform/database/db";
import { isInflectionReference } from "@/dictionaries/model";
import { germanOpeningClass } from "@/dictionaries/german-ranking";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import { folded } from "@/languages/text";
import { getSettings } from "@/settings/store";
import type { Settings } from "@/settings/model";

const retryInterval = 10 * 60 * 1000;
const readerBudget = 512 * 1024;
const miningBudget = 16 * 1024;
const timeoutMs = 30_000;
const sharedRecords = 8;
const encoder = new TextEncoder();
const inFlight = new Map<string, Promise<AnalysisRecord>>();

function analysisChunks(text: string, language: string, budget: number) {
  const chunks: { text: string; start: number }[] = [];
  let start = 0;
  let current = "";
  let size = 0;
  if (encoder.encode(text).length <= budget)
    return text ? [{ text, start: 0 }] : [];
  function append(piece: string, length: number) {
    if (current && size + length > budget) {
      chunks.push({ text: current, start });
      start += current.length;
      current = "";
      size = 0;
    }
    current += piece;
    size += length;
  }
  for (const { segment } of new Intl.Segmenter(language, {
    granularity: "sentence",
  }).segment(text)) {
    const length = encoder.encode(segment).length;
    if (length <= budget) append(segment, length);
    else {
      // A sentence can exceed the service budget on pages without punctuation.
      for (const piece of segment.match(/\S+\s*|\s+/gu) || []) {
        const length = encoder.encode(piece).length;
        if (length > budget) {
          for (const character of piece) {
            append(character, encoder.encode(character).length);
          }
        } else append(piece, length);
      }
    }
  }
  if (current) chunks.push({ text: current, start });
  return chunks;
}

async function cacheKey(text: string, language: string, model: string) {
  const input = udpipeInput(text, language);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(
      JSON.stringify([
        "udpipe",
        model,
        text.includes("\u00ad") ? "ranges-without-soft-hyphens" : "ranges",
        ...(text.includes("\u2029") ? ["paragraph-separators"] : []),
        ...(input.insertions.length
          ? ["separated-periods"]
          : input.text === text
            ? []
            : ["normalized-quotes"]),
        ...(input.separatedMarks ? ["separated-marks"] : []),
        language,
        text,
      ]),
    ),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export type UDPipeTiming = {
  httpWorkMs: number;
  requests: number;
  cacheHits: number;
  sharedChunks: number;
};

function hasFullAnalysis(record: AnalysisRecord) {
  if (!record.analysis) return false;
  const lexicalText = /[\p{L}\p{M}\p{N}]/u;
  let end = 0;
  for (const sentence of record.analysis.sentences)
    for (const token of sentence.tokens) {
      if (token.start === undefined || token.end === undefined) continue;
      if (lexicalText.test(record.text.slice(end, token.start))) return false;
      end = Math.max(end, token.end);
    }
  return !lexicalText.test(record.text.slice(end));
}

export async function availableUdpipeModel(
  settings: Pick<Settings, "udpipe" | "udpipeModels">,
  language: string,
) {
  const model =
    settings.udpipe && udpipeModel(language, settings.udpipeModels[language]);
  return model && (await udpipePermission()) ? model : undefined;
}

type AnalysisRequest = {
  language: string;
  model: string;
  bulk: boolean;
  timing?: UDPipeTiming;
  warn: ScanWarning;
};

async function requestBatch(
  records: AnalysisRecord[],
  request: AnalysisRequest,
) {
  const { language, model, bulk, timing, warn } = request;
  const batch = records[0]!.key.slice(0, 8);
  const text = records.map((record) => record.text).join("\n\n");
  const input = udpipeInput(text, language);
  const delays = !bulk ? [0, 500, 1000] : records.length === 1 ? [0, 500] : [0];
  const body = new FormData();
  for (const [name, value] of Object.entries({
    model,
    tokenizer: "ranges",
    tagger: "",
    parser: "",
    output: "conllu",
  }))
    body.set(name, value);
  // Multipart string fields change LF to CRLF and invalidate token offsets.
  body.set(
    "data",
    new Blob([input.text.replaceAll("\u00ad", "")], {
      type: "text/plain;charset=utf-8",
    }),
    "text.txt",
  );

  let sentences: AnalysisSentence[] = [];
  let attempted = false;
  for (const [index, delay] of delays.entries()) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if ((await availableUdpipeModel(await getSettings(), language)) !== model)
      break;
    const started = performance.now();
    let responseAt: number | undefined;
    attempted = true;
    if (timing) timing.requests++;
    try {
      const response = await fetch(
        "https://lindat.mff.cuni.cz/services/udpipe/api/process",
        {
          method: "POST",
          body,
          credentials: "omit",
          referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      if (!response.ok) throw new Error(`UDPipe: ${response.status}`);
      const result = await response.json();
      responseAt = performance.now();
      if (result.model !== model || typeof result.result !== "string")
        throw new Error("Invalid UDPipe response");
      const parsed = parseConllu(result.result, text, input);
      if (!parsed.some((sentence) => sentence.tokens.length))
        throw new Error("Empty UDPipe response");
      sentences = parsed;
      break;
    } catch (error) {
      warn("UDPipe attempt failed", {
        batch,
        attempt: index + 1,
        elapsedMs: Math.round(performance.now() - started),
        error: String(error),
        nextRetryInMs: delays[index + 1] ?? null,
      });
    } finally {
      if (timing)
        timing.httpWorkMs += (responseAt ?? performance.now()) - started;
    }
  }

  const offsets = [0];
  for (const record of records)
    offsets.push(offsets.at(-1)! + record.text.length + 2);
  const groups: AnalysisSentence[][] = records.map(() => []);
  let index = 0;
  for (const sentence of sentences) {
    let first = Infinity;
    let last = 0;
    for (const token of sentence.tokens) {
      if (token.start === undefined) continue;
      first = Math.min(first, token.start);
      last = Math.max(last, token.end!);
    }
    if (!Number.isFinite(first)) continue;
    while (index + 1 < records.length && first >= offsets[index + 1]!) index++;
    while (first < offsets[index]!) index--;
    const offset = offsets[index]!;
    if (last > offset + records[index]!.text.length) continue;
    groups[index]!.push({
      metadata: sentence.metadata,
      tokens: sentence.tokens.map((token) => ({
        ...token,
        start: token.start === undefined ? undefined : token.start - offset,
        end: token.end === undefined ? undefined : token.end - offset,
      })),
    });
  }

  const unresolved: AnalysisRecord[] = [];
  for (const [index, record] of records.entries()) {
    delete record.retryAt;
    const local = groups[index]!;
    if (local.length) record.analysis = { sentences: local };
    if (attempted && (bulk ? !hasFullAnalysis(record) : !record.analysis)) {
      record.retryAt = Date.now() + retryInterval;
      unresolved.push(record);
    }
  }
  return unresolved;
}

async function processBatch(
  records: AnalysisRecord[],
  request: AnalysisRequest,
) {
  async function analyze(batch: AnalysisRecord[]): Promise<void> {
    const unresolved = await requestBatch(batch, request);
    if (request.bulk && batch.length > 1 && unresolved.length) {
      // Split only missing text to isolate service failures and incomplete responses.
      const middle = Math.ceil(unresolved.length / 2);
      await analyze(unresolved.slice(0, middle));
      if (middle < unresolved.length) await analyze(unresolved.slice(middle));
    }
  }
  await analyze(records);
  const fallback = records.filter((record) => record.retryAt);
  if (fallback.length)
    request.warn(
      request.bulk ? "UDPipe local fallback" : "UDPipe local fallback cached",
      {
        batch: records[0]!.key.slice(0, 8),
        blocks: fallback.length,
        retryAt: new Date(fallback[0]!.retryAt!).toISOString(),
      },
    );
  await db.analyses.bulkPut(
    request.bulk ? records.filter(hasFullAnalysis) : records,
  );
}

export async function analyzeTexts(
  texts: string[],
  language: string,
  model: string,
  {
    mode,
    timing,
    warn = logScanWarning,
  }: {
    mode?: "bulk";
    timing?: UDPipeTiming;
    warn?: ScanWarning;
  } = {},
) {
  const bulk = mode === "bulk";
  const budget = bulk ? miningBudget : readerBudget;
  const request = { language, model, bulk, timing, warn };
  const chunks = texts.map((text) => analysisChunks(text, language, budget));
  const unique = [
    ...new Set(chunks.flatMap((parts) => parts.map((part) => part.text))),
  ];
  const records = await Promise.all(
    unique.map(async (text) => ({
      key: await cacheKey(text, language, model),
      language,
      text,
    })),
  );
  const stored = await db.analyses.bulkGet(records.map((record) => record.key));
  const results = new Map<string, Promise<AnalysisRecord>>();
  const batches: AnalysisRecord[][] = [];
  const flightKey = (record: AnalysisRecord) =>
    bulk ? `bulk:${record.key}` : record.key;
  let size = 0;
  for (const [index, record] of records.entries()) {
    const hit = stored[index];
    const reusable = bulk
      ? hit && hasFullAnalysis(hit)
      : hit?.analysis || (hit?.retryAt && hit.retryAt > Date.now());
    if (hit && reusable) {
      if (timing && hit.analysis) timing.cacheHits++;
      results.set(record.text, Promise.resolve(hit));
      continue;
    }
    const pending = inFlight.get(flightKey(record));
    if (pending) {
      if (timing) timing.sharedChunks++;
      results.set(record.text, pending);
      continue;
    }
    // Keep cached analyses available offline, and don't start a retry
    // loop or persist a failed request for text we never sent.
    if (globalThis.navigator?.onLine === false) {
      results.set(
        record.text,
        Promise.resolve({ ...record, retryAt: Date.now() + retryInterval }),
      );
      continue;
    }
    const length = encoder.encode(record.text).length + 2;
    if (!batches.length || size + length > budget) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1)!.push(record);
    size += length;
  }

  let previous = Promise.resolve();
  for (const batch of batches) {
    const run = () => processBatch(batch, request);
    const completion = bulk ? previous.then(run, run) : run();
    previous = completion;
    for (const record of batch) {
      const key = flightKey(record);
      const pending = completion
        .then(() => record)
        .finally(() => inFlight.delete(key));
      // A line on screen asks again instead of waiting for a whole file.
      if (bulk || batch.length <= sharedRecords) inFlight.set(key, pending);
      results.set(record.text, pending);
    }
  }

  const resolved = new Map(
    await Promise.all(
      [...results.values()].map(async (pending) => {
        const record = await pending;
        const surfaces = record.analysis
          ? analysisTerms(
              await correctGermanWordClasses(
                record.analysis.sentences,
                language,
              ),
              record.text,
              record.key,
              language,
            )
          : [];
        return [
          record.text,
          {
            surfaces,
            retryAt: record.retryAt,
            analyzed: bulk ? hasFullAnalysis(record) : !!record.analysis,
          },
        ] as const;
      }),
    ),
  );
  return chunks.map((parts) => {
    const surfaces: SurfaceAnalysis[] = [];
    let retryAt: number | undefined;
    let analyzed = parts.length > 0;
    for (const { text, start } of parts) {
      const part = resolved.get(text)!;
      analyzed &&= part.analyzed;
      if (part.retryAt !== undefined)
        retryAt = Math.min(retryAt ?? Infinity, part.retryAt);
      for (const surface of part.surfaces) {
        surfaces.push(
          start === 0
            ? { ...surface }
            : {
                ...surface,
                start: surface.start + start,
                end: surface.end + start,
                related: surface.related?.map((range) => ({
                  start: range.start + start,
                  end: range.end + start,
                })),
              },
        );
      }
    }
    return { surfaces, retryAt, analyzed };
  });
}

export async function compoundGrammar(occurrence: Occurrence, surface: string) {
  const record = await db.analyses.get(occurrence.key);
  if (record?.text.slice(occurrence.start, occurrence.end) !== surface) return;
  for (const original of record.analysis?.sentences ?? []) {
    const sentence = normalizeTokens(original, record.language);
    const tokenIds = sentence.tokens
      .filter(
        (token) =>
          token.start !== undefined &&
          token.end !== undefined &&
          token.start < occurrence.end &&
          token.end > occurrence.start &&
          token.upos !== "PUNCT" &&
          /\p{L}/u.test(token.form),
      )
      .map((token) => token.id);
    if (tokenIds.length) return { sentence, tokenIds };
  }
}

async function correctGermanWordClasses(
  sentences: AnalysisSentence[],
  language: string | undefined,
): Promise<AnalysisSentence[]> {
  if (language !== "de") return sentences;
  const candidates = new Map<AnalysisToken, string>();
  for (const { tokens } of sentences) {
    const first = tokens.find((t) => t.upos !== "PUNCT");
    for (const [i, token] of tokens.entries()) {
      // HDT sometimes includes the s of the second-person ending in the stem.
      if (
        token.upos === "VERB" &&
        token.form.endsWith("st") &&
        token.lemma.endsWith("sen")
      )
        candidates.set(token, "VERB");
      if (!/^\p{Lu}\p{Ll}/u.test(token.form)) continue;
      const next = tokens[i + 1];
      if (token === first && token.upos === "NOUN" && next) {
        const pos = next.feats.VerbForm ?? next.upos;
        if (/^[,.!?…]/u.test(next.form)) candidates.set(token, "PUNCT");
        else if (/^(?:Part|Inf|ADP|ADV)$/u.test(pos))
          candidates.set(token, pos);
      }
      // Keep attributive adjectives with an inflected ending ("Deutsche Autos").
      if (
        /^(?:ADJ|ADV)$/u.test(token.upos) &&
        (token.deprel !== "amod" ||
          folded(token.lemma, "de") === folded(token.form, "de"))
      )
        candidates.set(token, token.upos);
    }
  }
  const forms = [
    ...new Set([...candidates.keys()].map((t) => folded(t.form, language))),
  ];
  if (!forms.length) return sentences;
  const revisions = (await db.dictionaries.toArray())
    .filter((d) => d.enabled && d.language === language && d.count > 0)
    .map((d) => d.revisionId);
  const rows = await db.entryMatches
    .where("[revisionId+folded]")
    .anyOf(revisions.flatMap((id) => forms.map((form) => [id, form])))
    .toArray();
  const classes = new Map<string, string[]>();
  for (const { defined, key, tags } of rows) {
    if (!defined) continue;
    const values = classes.get(key) ?? [];
    values.push(...dictionaryTagValues([{ tags, dictionaryId: "" }], "UPOS"));
    classes.set(key, values);
  }
  return sentences.map((sentence) => ({
    ...sentence,
    tokens: sentence.tokens.map((token) => {
      const next = candidates.get(token);
      if (!next) return token;
      const lower = folded(token.form, language);
      if (next === "VERB") {
        const lemma = lower.slice(0, -2) + "en";
        return rows.some(
          (row) =>
            row.key === lower &&
            row.definitions.some(
              (d) => d[0] === lemma && isInflectionReference(d),
            ),
        )
          ? {
              ...token,
              lemma,
              feats: { ...token.feats, Person: "2", Number: "Sing" },
            }
          : token;
      }
      const readings = classes.get(lower) ?? [];
      if (token.upos === "NOUN") {
        const pos = germanOpeningClass(readings, [next]);
        if (!pos) return token;
        const xpos = pos === "ADJ" ? "ADJD" : pos === "ADV" ? "ADV" : "ITJ";
        return { ...token, upos: pos, xpos, lemma: lower, feats: {} };
      }
      const exact = classes.get(token.form) ?? [];
      return exact.includes("NOUN") &&
        ![...exact, ...readings].some((pos) => pos === "ADJ" || pos === "ADV")
        ? { ...token, upos: "NOUN", xpos: "NN", lemma: token.form, feats: {} }
        : token;
    }),
  }));
}

export async function occurrenceAnalysis(
  occurrence: Occurrence | undefined,
  surface: string,
) {
  if (!occurrence || occurrence.local) return;
  const record = await db.analyses.get(occurrence.key);
  if (!record) return;
  const splitAbbreviation =
    record.language === "de" &&
    record.text[occurrence.end] === "." &&
    record.text.slice(occurrence.start, occurrence.end + 1) === surface;
  if (
    !splitAbbreviation &&
    record.text.slice(occurrence.start, occurrence.end) !== surface
  )
    return;
  const parsed = record.analysis?.sentences.find((sentence) =>
    sentence.tokens.some(
      (token) =>
        token.start !== undefined &&
        token.end !== undefined &&
        token.start <= occurrence.start &&
        token.end >= occurrence.end,
    ),
  );
  if (!parsed) return;
  const [original] = await correctGermanWordClasses([parsed], record.language);
  const sentence = normalizeTokens(original!, record.language);
  const token = sentence.tokens.find(
    (token) => token.start === occurrence.start && token.end === occurrence.end,
  );
  if (!token) return;
  const analysis = analysisTerms(
    [original!],
    record.text,
    record.key,
    record.language,
  ).find(
    (item) => item.start === occurrence.start && item.end === occurrence.end,
  );
  if (!analysis) return;
  return {
    terms: splitAbbreviation
      ? [surface]
      : [...new Set([...analysis.terms, ...(occurrence.phrases || [])])],
    separableVerb: splitAbbreviation ? undefined : analysis.separableVerb,
    parserLemma: splitAbbreviation ? undefined : analysis.parserLemma,
    grammar: {
      ...occurrenceGrammar(sentence, token),
      language: record.language,
      splitAbbreviation,
    },
  };
}
