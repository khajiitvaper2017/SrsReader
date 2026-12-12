import {
  ipaDefinitions,
  type Dictionary,
  type Ipa,
  type LookupWord,
  type Meaning,
} from "@/dictionaries/model";
import { listDictionaries } from "@/dictionaries/storage";
import { folded, normalize } from "@/languages/text";
import { db } from "@/platform/database/db";
import { preferredIpaMeanings } from "@/dictionaries/pronunciation";

type Headword = Pick<LookupWord, "language" | "lemma" | "reading">;

async function readSource(dictionary: Dictionary, keys: string[]) {
  const rows = await Promise.all(
    keys.map((key) =>
      db.ipa
        .where("[revisionId+folded]")
        .equals([dictionary.revisionId, key])
        .toArray(),
    ),
  );
  const byKey = new Map<string, Ipa[]>();
  const tags = new Set<string>();
  for (const [index, entries] of rows.entries()) {
    byKey.set(keys[index]!, entries);
    for (const entry of entries)
      for (const { tags: labels } of entry.transcriptions)
        for (const tag of labels ?? []) tags.add(tag);
  }
  const descriptions = Object.fromEntries(
    (
      await db.tags.bulkGet(
        [...tags].map((tag) => dictionary.revisionId + ":" + tag),
      )
    ).flatMap((tag) => (tag?.description ? [[tag.name, tag.description]] : [])),
  );
  const merged = dictionary.index.downloadUrl?.includes("/dict/all/") ?? false;

  return (key: string, reading: string, lower: string) => {
    const definitions = (byKey.get(lower) ?? []).flatMap((entry) => {
      if (dictionary.language === "de" && entry.key !== key) return [];
      const written = normalize(entry.reading);
      if (entry.reading && written !== key && written !== reading) return [];
      return ipaDefinitions(entry, descriptions);
    });
    return {
      merged,
      meanings: definitions.length
        ? [
            {
              dictionaryId: dictionary.id,
              title: dictionary.index.title,
              revision: dictionary.index.revision,
              attribution:
                dictionary.index.attribution || dictionary.index.author || "",
              sourceUrl: dictionary.index.url || "",
              tags: "ipa",
              definitions,
            },
          ]
        : [],
    };
  };
}

// Share the index reads across inflections and readings in this lookup only.
// Exact spelling and reading are still checked for each individual headword.
export async function lookupIpa(words: Headword[], dictionaries: Dictionary[]) {
  const result = new Map<Headword, Meaning[]>();
  if (!words.length) return result;
  const language = words[0]!.language;
  const enabled = dictionaries.filter(
    (dictionary) =>
      dictionary.enabled &&
      dictionary.language === language &&
      (dictionary.ipaCount ?? 0) > 0,
  );
  if (!enabled.length) return result;

  const foldedWords = new Map<Headword, string>();
  for (const word of words) {
    const lower = folded(word.lemma, language);
    foldedWords.set(word, lower);
  }
  const keys = [...new Set(foldedWords.values())];
  const sources = await db.transaction("r", [db.ipa, db.tags], () =>
    Promise.all(enabled.map((dictionary) => readSource(dictionary, keys))),
  );
  for (const [word, lower] of foldedWords) {
    const key = normalize(word.lemma);
    const reading = normalize(word.reading);
    const ipa = preferredIpaMeanings(
      sources.map((source) => source(key, reading, lower)),
    );
    if (ipa.length) result.set(word, ipa);
  }
  return result;
}

export async function dictionaryIpa(word: Headword) {
  return (await lookupIpa([word], await listDictionaries())).get(word) ?? [];
}
