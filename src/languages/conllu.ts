import type { AnalysisSentence, AnalysisToken } from "@/languages/analysis";
import { separateGermanPeriods } from "@/languages/text";

// A CoNLL-U range header (such as 3-4 for "im") precedes its components.
// Decimal IDs denote empty nodes, never components of a contraction.
export function multiwordRange(id: string) {
  const [first, last] = id.split("-").map(Number);
  return (part: string) =>
    !part.includes(".") && +part >= first! && +part <= last!;
}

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

// HDT keeps these marks on a word and then guesses its lemma: "…Häusern"
// becomes "…aäus". Marks inside a word ("Lehrer*innen") belong to it. Dots
// after a word are trimmed later: a space before them changes the parse, and
// only conjunctions need it ("Weil…" becomes a verb).
const germanMarks =
  /(?<![\p{L}\p{M}\p{N}])(?:[*_•→´¿¡]+|#(?=\p{L}))|[*_•→´¿¡]+(?![\p{L}\p{M}\p{N}])/gu;
// "sie's" is "sie es", but "Anna's" is a name, so only words that cannot be
// names are split from their "'s". After "Gefällt's" a lowercase word follows.
const germanGlued =
  /(?<=…|\.{2})(?=\p{L})|(?<=(?<![\p{L}\p{M}])(?:\p{Ll}+|Ich|Du|Er|Sie|Wir|Ihr|Wenn|Ob|Dass|Weil|Bis|Wie|Wer|Was|Wo|Hab))(?=['’]s(?![\p{L}\p{M}]))|(?<=(?<![\p{L}\p{M}])\p{Lu}\p{Ll}+t)(?=['’]s\s+(?:\p{Ll}|Ihnen|Sie))|(?<=(?<![\p{L}\p{M}])(?:[Ww]eil|[Dd]ass|[Ww]enn|[Oo]b))(?=…|\.{2})/gu;

export function udpipeInput(text: string, language: string) {
  // HDT can attach German quotation marks and adjacent punctuation to a word.
  const insertions: number[] = [];
  let input = text;
  let separatedMarks = false;
  if (language === "de") {
    const unmarked = text
      .replace(germanMarks, (marks) => " ".repeat(marks.length))
      // HDT reads words in capitals as a list of names.
      .replace(
        /(?<![\p{L}\p{M}])\p{Lu}{2,}(?:[\s,]+\p{Lu}{2,}){2,}(?![\p{L}\p{M}])/gu,
        (words) => {
          const lower = words.toLocaleLowerCase("de");
          return lower.length === words.length ? lower : words;
        },
      );
    input = separateGermanPeriods(
      unmarked.replace(/[„“”‟«»]/gu, '"'),
      ". ",
      (offset) => insertions.push(offset),
    )
      .replace(germanGlued, " ")
      .replace(/(?<= )’(?=s(?![\p{L}\p{M}]))/gu, "'");
    const glued = [...unmarked.matchAll(germanGlued)];
    for (const { index } of glued) insertions.push(index);
    separatedMarks = unmarked !== text || glued.length > 0;
  }
  for (const separator of text.matchAll(/\u2029/gu))
    insertions.push(separator.index);
  return {
    text: input.replaceAll("\u2029", "\n\n"),
    insertions: insertions.sort((a, b) => a - b),
    separatedMarks,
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
      let inMultiword: ReturnType<typeof multiwordRange> | undefined;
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
        } else if (!id.includes(".") && !inMultiword?.(id))
          throw new Error("Missing UDPipe token range");
        if (id.includes("-")) inMultiword = multiwordRange(id);
        tokens.push(token);
      }
      return { metadata, tokens };
    });
}
