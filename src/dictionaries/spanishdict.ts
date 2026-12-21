import type {
  Definition,
  LookupResult,
  LookupWord,
} from "@/dictionaries/model";
import { folded } from "@/languages/text";
import { t } from "@/shared/i18n/i18n";
import { wordId } from "@/vocabulary/model";
import { z } from "zod";

export const spanishDictUrl = "https://www.spanishdict.com/translate/";
export const spanishDictCacheKey = (term: string) => folded(term.trim(), "es");

const labelsSchema = z.array(z.object({ nameEn: z.string() }));
const senseSchema = z.object({
  subheadword: z.string().min(1),
  contextEn: z.string(),
  gender: z.string().nullable(),
  partOfSpeech: z.object({ nameEn: z.string() }),
  regions: labelsSchema,
  registerLabels: labelsSchema,
  translations: z.array(
    z.object({
      translation: z.string(),
      contextEn: z.string(),
      regions: labelsSchema,
      registerLabels: labelsSchema,
      examples: z.array(z.object({ textEs: z.string(), textEn: z.string() })),
    }),
  ),
});
const pageSchema = z.object({
  searchBoxProps: z.object({ isMTPage: z.boolean() }),
  sdDictionaryResultsProps: z.unknown().optional(),
});
const entrySchema = z.object({
  entryLang: z.enum(["es", "en"]),
  entry: z.object({
    neodict: z.array(
      z.object({
        posGroups: z.array(z.object({ senses: z.array(senseSchema) })),
      }),
    ),
  }),
});

export function parseSpanishDict(html: string): LookupResult {
  let entry: z.infer<typeof entrySchema>;
  try {
    const json = html.match(
      /window\.SD_COMPONENT_DATA\s*=\s*(\{[^\n]+\});/u,
    )?.[1];
    const page = pageSchema.parse(JSON.parse(json || ""));
    if (page.searchBoxProps.isMTPage) return { words: [], unresolved: [] };
    entry = entrySchema.parse(page.sdDictionaryResultsProps);
  } catch (error) {
    throw new Error(t("spanishdict_response_unrecognized"), { cause: error });
  }
  if (entry.entryLang !== "es") return { words: [], unresolved: [] };
  const words = new Map<string, LookupWord>();
  for (const dictionary of entry.entry.neodict) {
    for (const group of dictionary.posGroups) {
      for (const sense of group.senses) {
        const lemma = sense.subheadword;
        const id = wordId("es", lemma, "");
        let word = words.get(id);
        if (!word) {
          word = {
            id,
            lemma,
            language: "es",
            reading: "",
            forms: [],
            meanings: [],
          };
          words.set(id, word);
        }
        const gender =
          sense.gender === "M"
            ? "masculine"
            : sense.gender === "F"
              ? "feminine"
              : "";
        const tags = [sense.partOfSpeech.nameEn, gender]
          .filter(Boolean)
          .join(" ");
        let meaning = word.meanings.find((meaning) => meaning.tags === tags);
        if (!meaning) {
          meaning = {
            dictionaryId: "spanishdict",
            title: "SpanishDict",
            revision: "",
            attribution: "SpanishDictionary.com · Dictionary Media Group, Inc.",
            sourceUrl: spanishDictUrl + encodeURIComponent(lemma),
            tags,
            definitions: [],
          };
          word.meanings.push(meaning);
        }
        for (const translation of sense.translations) {
          const notes = [
            ...new Set(
              [
                sense.contextEn,
                translation.contextEn,
                ...sense.regions.map((label) => label.nameEn),
                ...translation.regions.map((label) => label.nameEn),
                ...sense.registerLabels.map((label) => label.nameEn),
                ...translation.registerLabels.map((label) => label.nameEn),
              ].filter(Boolean),
            ),
          ];
          const definition: Definition = {
            type: "structured-content",
            content: [
              {
                tag: "div",
                lang: "en",
                content: [
                  ...(notes.length ? [`(${notes.join("; ")}) `] : []),
                  translation.translation,
                ],
              },
              ...(translation.examples.length
                ? [
                    {
                      tag: "details",
                      content: [
                        { tag: "summary", content: t("examples") },
                        {
                          tag: "ul",
                          content: translation.examples.map((example) => ({
                            tag: "li",
                            content: [
                              {
                                tag: "div",
                                lang: "es",
                                content: example.textEs,
                              },
                              {
                                tag: "div",
                                lang: "en",
                                content: example.textEn,
                              },
                            ],
                          })),
                        },
                      ],
                    },
                  ]
                : []),
            ],
          };
          meaning.definitions.push(definition);
        }
      }
    }
  }
  return {
    words: [...words.values()].filter((word) =>
      word.meanings.some((meaning) => meaning.definitions.length),
    ),
    unresolved: [],
  };
}
