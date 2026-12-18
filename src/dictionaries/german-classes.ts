import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import type { EntryMatch } from "@/dictionaries/model";
import type { AnalysisSentence, AnalysisToken } from "@/languages/analysis";
import { folded } from "@/languages/text";

// Both parsers need a dictionary reading and evidence from the next token.
export function germanOpeningClass(
  classes: string[],
  following: "participle" | "punctuation" | "modifier",
) {
  if (following === "punctuation")
    return classes.includes("INTJ") ? "INTJ" : undefined;
  if (following === "modifier" && !classes.includes("INTJ")) return;
  if (classes.includes("ADJ")) return "ADJ";
  if (classes.includes("ADV")) return "ADV";
}

function openingContext(next: AnalysisToken) {
  if (next.feats.VerbForm === "Part") return "participle";
  if (/^[,.!…]/u.test(next.form)) return "punctuation";
  if (
    next.feats.VerbForm === "Inf" ||
    next.upos === "ADV" ||
    next.upos === "ADP"
  )
    return "modifier";
}

// Check both directions: a vocative ("Papa,") can be tagged as an adjective,
// and an opening modifier ("Leicht gesagt!") can be tagged as a noun.
export function germanWordClasses(sentences: AnalysisSentence[]) {
  const candidates = new Map<
    AnalysisToken,
    ReturnType<typeof openingContext>
  >();
  for (const { tokens } of sentences) {
    const first = tokens.findIndex((token) => token.upos !== "PUNCT");
    for (const [index, token] of tokens.entries()) {
      if (!/^\p{Lu}\p{Ll}/u.test(token.form)) continue;
      if (index === first && token.upos === "NOUN" && tokens[index + 1]) {
        const context = openingContext(tokens[index + 1]!);
        if (context) candidates.set(token, context);
      }
      // "Deutsche Autos" starts with deutsch, not with a German woman.
      if (
        (token.upos === "ADJ" || token.upos === "ADV") &&
        (token.deprel !== "amod" ||
          folded(token.lemma, "de") === folded(token.form, "de"))
      )
        candidates.set(token, undefined);
    }
  }
  const forms = [
    ...new Set([...candidates.keys()].map((token) => folded(token.form, "de"))),
  ];
  function resolve(rows: Pick<EntryMatch, "key" | "tags" | "defined">[]) {
    const classes = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.defined) continue;
      const tags = classes.get(row.key) ?? [];
      tags.push(
        ...dictionaryTagValues([{ dictionaryId: "", tags: row.tags }], "UPOS"),
      );
      classes.set(row.key, tags);
    }
    return sentences.map((sentence) => ({
      ...sentence,
      tokens: sentence.tokens.map((token) => {
        if (!candidates.has(token)) return token;
        const context = candidates.get(token);
        const lower = folded(token.form, "de");
        const readings = classes.get(lower) ?? [];
        if (context) {
          const pos = germanOpeningClass(readings, context);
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
  return { forms, resolve };
}
