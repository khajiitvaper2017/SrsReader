import { normalize } from "@/languages/text";
import { db } from "@/platform/database/db";

let cached:
  | { language: string; updated: number; table: Promise<Map<string, string>> }
  | undefined;

// Resolve once per job, so a corpus is indexed against one morphology revision.
export async function wordAnalyzer(language: string) {
  const record = await db.morphology.get(language);
  if (!record) return;
  if (cached?.language !== language || cached.updated !== record.updated) {
    cached = {
      language,
      updated: record.updated,
      table: new Response(
        record.data.stream().pipeThrough(new DecompressionStream("gzip")),
      )
        .json()
        .then((rows: [string, string][]) => new Map(rows)),
    };
  }
  const current = cached;
  let table: Map<string, string>;
  try {
    table = await current.table;
  } catch (error) {
    if (cached === current) cached = undefined;
    throw error;
  }
  return (term: string) => {
    const key = normalize(term);
    const lemma = table.get(key) ?? table.get(key.toLocaleLowerCase(language));
    return lemma && lemma !== key ? lemma : undefined;
  };
}

export async function analyzeWords(terms: string[], language: string) {
  const results = new Map<string, string>();
  if (!terms.length) return results;
  const analyze = await wordAnalyzer(language);
  if (analyze)
    for (const term of terms) {
      const lemma = analyze(term);
      if (lemma) results.set(term, lemma);
    }
  return results;
}
