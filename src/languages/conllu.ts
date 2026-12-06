import type { AnalysisSentence, AnalysisToken } from "@/languages/analysis";
import { separateGermanPeriods } from "@/languages/text";

function attributes(value: string) {
  return Object.fromEntries(
    value === "_"
      ? []
      : value.split("|").map((part) => {
          const separator = part.indexOf("=");
          return [part.slice(0, separator), part.slice(separator + 1)];
        }),
  );
}

export function udpipeInput(text: string, language: string) {
  // HDT can attach German quotation marks and adjacent punctuation to a word.
  const insertions: number[] = [];
  const input =
    language === "de"
      ? separateGermanPeriods(text.replace(/[„“”‟«»]/gu, '"'), ". ", (offset) =>
          insertions.push(offset),
        )
      : text;
  for (const separator of text.matchAll(/\u2029/gu))
    insertions.push(separator.index);
  return {
    text: input.replaceAll("\u2029", "\n\n"),
    insertions: insertions.sort((a, b) => a - b),
  };
}

export function parseConllu(
  result: string,
  text: string,
  input = { text, insertions: [] as number[] },
): AnalysisSentence[] {
  const offsets = [0];
  const inputCharacters = [...input.text.replaceAll("\u00ad", "")];
  let inserted = 0;
  for (const character of text) {
    const start = offsets[offsets.length - 1]!;
    if (start === input.insertions[inserted]) {
      offsets.push(start);
      inserted++;
    }
    const offset = start + character.length;
    if (character === "\u00ad") offsets[offsets.length - 1] = offset;
    else offsets.push(offset);
  }
  return result
    .trim()
    .split(/\r?\n\s*\r?\n/u)
    .filter(Boolean)
    .map((sentence) => {
      const metadata: Record<string, string> = {};
      const tokens: AnalysisToken[] = [];
      for (const line of sentence.split(/\r?\n/u)) {
        if (line.startsWith("#")) {
          const match = /^#\s*([^=]+?)(?:\s*=\s*(.*))?$/u.exec(line);
          if (match) metadata[match[1]!.trim()] = match[2] ?? "";
          continue;
        }
        const columns = line.split("\t");
        if (columns.length !== 10 || !/^\d+(?:[-.]\d+)?$/u.test(columns[0]!))
          throw new Error("Invalid UDPipe token");
        const [id, form, lemma, upos, xpos, feats, head, deprel, deps, misc] =
          columns as [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
          ];
        const token: AnalysisToken = {
          id,
          form,
          lemma,
          upos,
          xpos,
          feats: attributes(feats),
          head,
          deprel,
          deps,
          misc: attributes(misc),
        };
        if (token.misc.TokenRange) {
          const range = /^(\d+):(\d+)$/u.exec(token.misc.TokenRange);
          const from = Number(range?.[1]);
          const to = Number(range?.[2]);
          const start = offsets[from];
          const end = offsets[to];
          if (
            typeof start !== "number" ||
            typeof end !== "number" ||
            end <= start ||
            inputCharacters.slice(from, to).join("") !== form
          )
            throw new Error("UDPipe token does not match original text");
          token.start = start;
          token.end = end;
          token.form = text.slice(start, end);
        } else if (
          !id.includes(".") &&
          !tokens.some((parent) => {
            if (!parent.id.includes("-")) return false;
            const [first, last] = parent.id.split("-").map(Number);
            return +id >= first! && +id <= last!;
          })
        )
          throw new Error("Missing UDPipe token range");
        tokens.push(token);
      }
      return { metadata, tokens };
    });
}
