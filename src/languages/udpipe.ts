import { logScanWarning, type ScanWarning } from "@/platform/messaging/events";
import {
  analysisTerms,
  normalizeTokens,
  occurrenceGrammar,
  type AnalysisRecord,
  type AnalysisSentence,
  type Occurrence,
  type TextAnalysis,
} from "@/languages/analysis";
import { parseConllu, udpipeInput } from "@/languages/conllu";
import { udpipeModel } from "@/languages/codes";
import { udpipePermission } from "@/languages/udpipe-permission";
import { db } from "@/platform/database/db";
import { getSettings } from "@/settings/store";

const budget = 512 * 1024;
const timeoutMs = 30_000;
const encoder = new TextEncoder();
const inFlight = new Map<string, Promise<AnalysisRecord>>();

function analysisChunks(text: string, language: string) {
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
        ...(input.insertions.length
          ? ["separated-periods"]
          : input.text === text
            ? []
            : ["normalized-quotes"]),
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

async function processBatch(
  records: AnalysisRecord[],
  language: string,
  model: string,
  timing: UDPipeTiming | undefined,
  warn: ScanWarning,
) {
  const batch = records[0]!.key.slice(0, 8);
  const text = records.map((record) => record.text).join("\n\n");
  const input = udpipeInput(text, language);
  let sentences: AnalysisSentence[] | undefined;
  let attempted = false;
  let attempt = 0;
  for (const delay of [0, 500, 1000]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const settings = await getSettings();
    if (
      !settings.udpipe ||
      udpipeModel(language, settings.udpipeModels[language]) !== model ||
      !(await udpipePermission())
    ) {
      break;
    }
    const requestStarted = performance.now();
    attempt++;
    if (timing) timing.requests++;
    let responseReceived = false;
    try {
      attempted = true;
      const body = new FormData();
      for (const [name, value] of Object.entries({
        model,
        tokenizer: "ranges",
        tagger: "",
        parser: "",
        output: "conllu",
      }))
        body.set(name, value);
      // Multipart string fields change LF to CRLF, which breaks token offsets.
      body.set(
        "data",
        new Blob([input.text.replaceAll("\u00ad", "")], {
          type: "text/plain;charset=utf-8",
        }),
        "text.txt",
      );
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
      responseReceived = true;
      if (timing) timing.httpWorkMs += performance.now() - requestStarted;
      if (result.model !== model || typeof result.result !== "string")
        throw new Error("Invalid UDPipe response");
      sentences = parseConllu(result.result, text, input);
      if (!sentences.some((sentence) => sentence.tokens.length))
        throw new Error("Empty UDPipe response");
      break;
    } catch (error) {
      if (timing && !responseReceived)
        timing.httpWorkMs += performance.now() - requestStarted;
      warn("UDPipe attempt failed", {
        batch,
        attempt,
        elapsedMs: Math.round(performance.now() - requestStarted),
        error:
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : String(error),
        nextRetryInMs: attempt === 1 ? 500 : attempt === 2 ? 1000 : null,
      });
    }
  }
  let offset = 0;
  for (const record of records) {
    if (sentences) {
      const local: AnalysisSentence[] = [];
      for (const sentence of sentences) {
        const ranged = sentence.tokens.filter(
          (token) => token.start !== undefined,
        );
        if (
          !ranged.some(
            (token) =>
              token.start! >= offset &&
              token.start! < offset + record.text.length,
          )
        )
          continue;
        if (
          ranged.some(
            (token) =>
              token.start! < offset || token.end! > offset + record.text.length,
          )
        )
          continue;
        local.push({
          metadata: sentence.metadata,
          tokens: sentence.tokens.map((token) => ({
            ...token,
            start: token.start === undefined ? undefined : token.start - offset,
            end: token.end === undefined ? undefined : token.end - offset,
          })),
        });
      }
      if (local.length)
        record.analysis = {
          sentences: local,
          surfaces: analysisTerms(local, record.text, record.key, language),
        };
    }
    if (!record.analysis && attempted)
      record.retryAt = Date.now() + 10 * 60 * 1000;
    offset += record.text.length + 2;
  }
  const fallback = records.filter((record) => record.retryAt);
  if (fallback.length)
    warn("UDPipe local fallback cached", {
      batch,
      blocks: fallback.length,
      retryAt: new Date(fallback[0]!.retryAt!).toISOString(),
    });
  await db.analyses.bulkPut(records);
  return records;
}

export async function analyzeTexts(
  texts: string[],
  language: string,
  selectedModel?: string,
  timing?: UDPipeTiming,
  warn: ScanWarning = logScanWarning,
) {
  const model = udpipeModel(language, selectedModel);
  if (!model) return [];
  const chunks = texts.map((text) => analysisChunks(text, language));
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
  const missing: AnalysisRecord[] = [];
  const complete = new Map<string, (record: AnalysisRecord) => void>();
  const reject = new Map<string, (error: unknown) => void>();
  for (const [index, record] of records.entries()) {
    const hit = stored[index];
    if (hit?.analysis || (hit?.retryAt && hit.retryAt > Date.now())) {
      if (hit.analysis) {
        if (timing) timing.cacheHits++;
        hit.analysis.surfaces = analysisTerms(
          hit.analysis.sentences,
          hit.text,
          hit.key,
          language,
        );
      }
      results.set(record.text, Promise.resolve(hit));
    } else if (inFlight.has(record.key)) {
      if (timing) timing.sharedChunks++;
      results.set(record.text, inFlight.get(record.key)!);
    } else {
      const pending = new Promise<AnalysisRecord>((resolve, fail) => {
        complete.set(record.key, resolve);
        reject.set(record.key, fail);
      });
      results.set(record.text, pending);
      inFlight.set(record.key, pending);
      missing.push(record);
    }
  }
  const batches: AnalysisRecord[][] = [];
  let size = 0;
  for (const record of missing) {
    const length = encoder.encode(record.text).length;
    if (!batches.length || size + length + 2 > budget) {
      batches.push([]);
      size = 0;
    }
    batches[batches.length - 1]!.push(record);
    size += length + 2;
  }
  for (const batch of batches) {
    void processBatch(batch, language, model, timing, warn)
      .then(
        (values) => {
          for (const value of values) complete.get(value.key)!(value);
        },
        (error) => {
          for (const record of batch) reject.get(record.key)!(error);
        },
      )
      .finally(() => {
        for (const record of batch) inFlight.delete(record.key);
      });
  }
  const resolved = new Map(
    await Promise.all(
      [...results].map(async ([text, result]) => [text, await result] as const),
    ),
  );
  return chunks.map((parts) => {
    const surfaces: TextAnalysis["surfaces"] = [];
    let retryAt: number | undefined;
    for (const part of parts) {
      const record = resolved.get(part.text)!;
      if (record.retryAt)
        retryAt = Math.min(retryAt ?? Infinity, record.retryAt);
      surfaces.push(
        ...(record.analysis?.surfaces || []).map((surface) => ({
          ...surface,
          start: surface.start + part.start,
          end: surface.end + part.start,
          related: surface.related?.map((range) => ({
            start: range.start + part.start,
            end: range.end + part.start,
          })),
        })),
      );
    }
    return { surfaces, retryAt };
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

export async function occurrenceAnalysis(
  occurrence: Occurrence | undefined,
  surface: string,
) {
  if (!occurrence) return;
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
  const original = record.analysis?.sentences.find((sentence) =>
    sentence.tokens.some(
      (token) =>
        token.start !== undefined &&
        token.end !== undefined &&
        token.start <= occurrence.start &&
        token.end >= occurrence.end,
    ),
  );
  if (!original) return;
  const sentence = normalizeTokens(original, record.language);
  const token = sentence.tokens.find(
    (token) => token.start === occurrence.start && token.end === occurrence.end,
  );
  if (!token) return;
  const analysis = analysisTerms(
    [original],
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
    grammar: { ...occurrenceGrammar(sentence, token), splitAbbreviation },
  };
}
