import { settingsSchema } from "@/settings/model";
import { saveSettings } from "@/settings/store";
import {
  dictionaryId,
  entryMatch,
  frequencyDataSchema,
  indexSchema,
  ipaDataSchema,
  termMetaSchema,
  termSchema,
  type Dictionary,
  type DictionaryMedia,
  type Entry,
  type Phrase,
  type Frequency,
  type Ipa,
} from "@/dictionaries/model";
import { readBank } from "@/dictionaries/bank-reader";
import { languageCode } from "@/languages/codes";
import { folded, normalize } from "@/languages/text";
import { db } from "@/platform/database/db";
import type { ImportProgress } from "@/shared/download";
import { t } from "@/shared/i18n/i18n";
import { httpsUrl } from "@/shared/url";
import {
  BlobReader,
  BlobWriter,
  TextWriter,
  Uint8ArrayWriter,
  ZipReader,
  type FileEntry,
} from "@zip.js/zip.js";
import { z } from "zod";
import {
  cleanupUnusedRevisions,
  removeRevision,
} from "@/dictionaries/revisions";

const tagSchema = z.tuple([
  z.string(),
  z.string(),
  z.number(),
  z.string(),
  z.number(),
]);

const singleLatinWord = /^[\p{Script=Latin}\p{M}\p{Nd}]+$/u;

function headwordKeys(term: string, language: string) {
  const key = normalize(term);
  return { key, folded: key.toLocaleLowerCase(language) };
}

async function saveMedia(
  files: FileEntry[],
  revisionId: string,
  progress: (value: ImportProgress) => void,
) {
  const media = files.filter((file) => !/\.json$|\.css$/i.test(file.filename));
  if (!media.length) return;
  const phase = t("saving_dictionary_media");
  progress({ phase, done: 0, total: media.length });
  const byteLimit = 16 * 1024 * 1024;
  let batch: DictionaryMedia[] = [];
  let bytes = 0;
  async function flush(done: number) {
    if (!batch.length) return;
    await db.dictionaryMedia.bulkPut(batch);
    batch = [];
    bytes = 0;
    progress({ phase, done, total: media.length });
  }
  for (const [i, file] of media.entries()) {
    if (file.filename.split("/").includes(".."))
      throw new Error(t("invalid_dictionary_media_path"));
    // Bound open blob files and queued bytes per commit. An oversized file
    // gets its own transaction.
    if (batch.length >= 100 || bytes + file.uncompressedSize > byteLimit)
      await flush(i);
    const blob = await file.getData(new BlobWriter());
    batch.push({
      id: revisionId + ":" + file.filename,
      revisionId,
      path: file.filename,
      blob,
    });
    bytes += blob.size;
  }
  await flush(media.length);
}

async function saveBanks(
  files: FileEntry[],
  revisionId: string,
  language: string,
  progress: (value: ImportProgress) => void,
) {
  const banks = files.filter((f) => /^term_bank_\d+\.json$/.test(f.filename));
  const metaBanks = files.filter((f) =>
    /^term_meta_bank_\d+\.json$/.test(f.filename),
  );
  const totalBanks = banks.length + metaBanks.length;
  let count = 0;
  let frequencyCount = 0;
  let ipaCount = 0;
  let maxFrequency = 0;
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });

  async function saveTerms(filename: string, rows: unknown[], offset: number) {
    const batch: Entry[] = [];
    const phrases = new Map<string, Phrase>();
    for (const [i, row] of rows.entries()) {
      const parsed = termSchema.safeParse(row);
      if (!parsed.success)
        throw new Error(
          t("invalid_entry_in_choose_a_valid_yomitan_format", {
            value1: offset + i + 1,
            filename,
          }),
        );
      const [lemma, reading, tags, , , definitions, sequence, termTags] =
        parsed.data;
      const entry: Entry = {
        id: `${revisionId}:${count++}`,
        revisionId,
        ...headwordKeys(lemma, language),
        reading: normalize(reading),
        tags: [tags, termTags].filter(Boolean).join(" "),
        definitions,
        sequence,
      };
      batch.push(entry);
      if (singleLatinWord.test(entry.folded) || phrases.has(entry.folded))
        continue;
      let first: string | undefined;
      for (const segment of segmenter.segment(entry.folded)) {
        if (!segment.isWordLike) continue;
        if (first !== undefined) {
          phrases.set(entry.folded, {
            id: revisionId + ":" + entry.folded,
            revisionId,
            first,
            text: entry.folded,
          });
          break;
        }
        first = segment.segment;
      }
    }
    const matches = batch.map(entryMatch);
    await db.transaction(
      "rw",
      [db.entries, db.entryMatches, db.phrases],
      async () => {
        await Promise.all([
          db.entries.bulkAdd(batch),
          db.entryMatches.bulkAdd(matches),
          phrases.size && db.phrases.bulkPut([...phrases.values()]),
        ]);
      },
    );
  }

  async function saveMetadata(
    filename: string,
    rows: unknown[],
    offset: number,
  ) {
    const pronunciations: Ipa[] = [];
    const frequencies: Frequency[] = [];
    for (const [i, row] of rows.entries()) {
      const parsed = termMetaSchema.safeParse(row);
      if (!parsed.success)
        throw new Error(
          t("invalid_metadata_entry_in", {
            value1: offset + i + 1,
            filename,
          }),
        );
      const [term, mode, data] = parsed.data;
      if (mode === "ipa") {
        const pronunciation = ipaDataSchema.safeParse(data);
        if (!pronunciation.success)
          throw new Error(
            t("invalid_ipa_entry_in", {
              value1: offset + i + 1,
              filename,
            }),
          );
        pronunciations.push({
          ...pronunciation.data,
          id: `${revisionId}:${ipaCount++}`,
          revisionId,
          ...headwordKeys(term, language),
        });
        continue;
      }
      if (mode !== "freq") continue;
      const frequency = frequencyDataSchema.safeParse(data);
      if (!frequency.success)
        throw new Error(
          t("invalid_frequency_entry_in", {
            value1: offset + i + 1,
            filename,
          }),
        );
      const payload = frequency.data;
      const hasReading = typeof payload === "object" && "reading" in payload;
      const value = hasReading ? payload.frequency : payload;
      const rank =
        typeof value === "object"
          ? value.value
          : typeof value === "string"
            ? Number(value.trim().replaceAll(",", "") || NaN)
            : value;
      if (!Number.isFinite(rank) || rank < 0) continue;
      maxFrequency = Math.max(maxFrequency, rank);
      frequencies.push({
        id: `${revisionId}:${frequencyCount++}`,
        revisionId,
        ...headwordKeys(term, language),
        reading: hasReading ? normalize(payload.reading) : null,
        rank,
      });
    }
    if (frequencies.length) await db.frequencies.bulkAdd(frequencies);
    if (pronunciations.length) await db.ipa.bulkAdd(pronunciations);
  }

  for (const [bankNumber, file] of [...banks, ...metaBanks].entries()) {
    const phase = t("reading", { filename: file.filename });
    const save = bankNumber < banks.length ? saveTerms : saveMetadata;
    progress({ phase, done: bankNumber, total: totalBanks });
    await readBank(file, async (rows, offset, fraction) => {
      await save(file.filename, rows, offset);
      progress({ phase, done: bankNumber + fraction, total: totalBanks });
    });
  }
  return { count, frequencyCount, ipaCount, maxFrequency };
}

export async function importDictionary(
  blob: Blob,
  language: string,
  progress: (value: ImportProgress) => void,
  expectedId?: string,
) {
  return navigator.locks.request("srs-reader-dictionary-write", async () => {
    progress({ phase: t("cleanup_running"), done: 0, total: 0 });
    await cleanupUnusedRevisions();
    return importRevision(blob, language, progress, expectedId);
  });
}
async function importRevision(
  blob: Blob,
  language: string,
  progress: (value: ImportProgress) => void,
  expectedId?: string,
) {
  const zip = new ZipReader(new BlobReader(blob));
  const revisionId = crypto.randomUUID();
  let activated = false;
  try {
    const files = (await zip.getEntries()).filter((f) => !f.directory);
    const indexFile = files.find((f) => f.filename === "index.json");
    if (!indexFile?.getData)
      throw new Error(t("this_zip_has_no_index_json_choose_a"));
    const index = indexSchema.parse(
      JSON.parse(await indexFile.getData(new TextWriter())),
    );
    language = languageCode(index.sourceLanguage || language);
    const target = index.targetLanguage
      ? languageCode(index.targetLanguage)
      : "";
    // Validate the locale before deriving search keys from imported headwords.
    folded("A", language);
    const id = dictionaryId(index.title, language, target);
    if (expectedId && id !== expectedId)
      throw new Error(
        t("the_downloaded_dictionary_does_not_match_the_installed"),
      );
    const existing = await db.dictionaries.get(id);
    const preferences =
      (await db.settings.get("main"))?.value.dictionaryPreferences || {};
    const preference = preferences[id];
    const { count, frequencyCount, ipaCount, maxFrequency } = await saveBanks(
      files,
      revisionId,
      language,
      progress,
    );
    if (!count && !frequencyCount && !ipaCount)
      throw new Error(t("this_zip_contains_no_terms_or_numeric_frequencies"));
    for (const file of files.filter((f) =>
      /^tag_bank_\d+\.json$/.test(f.filename),
    )) {
      const data = await file.getData(new Uint8ArrayWriter());
      const rows = z
        .array(tagSchema)
        .parse(JSON.parse(new TextDecoder().decode(data)));
      await db.tags.bulkPut(
        rows.map(([name, category, , description]) => ({
          id: `${revisionId}:${name}`,
          revisionId,
          name,
          category,
          description,
        })),
      );
    }
    const stylesFile = files.find((f) => f.filename === "styles.css");
    const styles = stylesFile?.getData
      ? await stylesFile.getData(new TextWriter())
      : "";
    await saveMedia(files, revisionId, progress);
    const dictionary: Dictionary = {
      id,
      revisionId,
      index,
      language,
      target,
      enabled: existing?.enabled ?? preference?.enabled ?? true,
      order:
        existing?.order ??
        preference?.order ??
        Math.max(
          (await db.dictionaries.orderBy("order").last())?.order ?? -1,
          ...Object.values(preferences).map((preference) => preference.order),
        ) + 1,
      count,
      frequencyCount,
      ipaCount,
      maxFrequency,
      imported: Date.now(),
      styles,
    };
    progress({
      phase: t("activating_dictionary"),
      done: 0,
      total: 0,
    });
    await db.transaction(
      "rw",
      [db.dictionaries, db.archives, db.settings],
      async () => {
        await db.archives.put({ id: revisionId, blob });
        await db.dictionaries.put(dictionary);
        if (frequencyCount > 0) {
          const settings = settingsSchema.parse(
            (await db.settings.get("main"))?.value || {},
          );
          settings.frequencyPreferences[id] ??= {
            enabled: true,
            order: dictionary.order,
          };
          await saveSettings(settings);
        }
      },
    );
    activated = true;
    if (existing)
      await removeRevision(existing.revisionId).catch(console.error);
    return dictionary;
  } finally {
    try {
      await zip.close();
    } finally {
      if (!activated) await removeRevision(revisionId);
    }
  }
}
export async function checkUpdate(dictionary: Dictionary) {
  if (!dictionary.index.isUpdatable || !dictionary.index.indexUrl)
    throw new Error(t("this_dictionary_has_no_update_source"));
  const response = await fetch(httpsUrl(dictionary.index.indexUrl), {
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(t("update_check_failed", { status: response.status }));
  const index = indexSchema.parse(await response.json());
  if (
    dictionaryId(
      index.title,
      languageCode(index.sourceLanguage || dictionary.language),
      index.targetLanguage ? languageCode(index.targetLanguage) : "",
    ) !== dictionary.id
  )
    throw new Error(t("the_update_index_identifies_a_different_dictionary"));
  return new Intl.Collator("en", { numeric: true }).compare(
    index.revision,
    dictionary.index.revision,
  ) > 0
    ? {
        revision: index.revision,
        url: httpsUrl(index.downloadUrl || dictionary.index.downloadUrl || ""),
      }
    : null;
}
