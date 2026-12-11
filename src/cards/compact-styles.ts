import { prepareDictionarySnapshot } from "@/cards/snapshot";
import { cardStyles, withCardStyles, withoutFieldStyles } from "@/cards/styles";
import { decodeEntities } from "@/cards/field-text";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { textHash } from "@/shared/hash";

const doneId = "note-styles-compacted";
const batchSize = 200;

/**
 * Older card snapshots copied the whole dictionary stylesheet into every
 * note (~30 KB each). Moves it to the note types once: each note keeps only
 * its definitions, and each note type gets the styles of the dictionaries its
 * notes use, regenerated from the installed dictionaries.
 */
export async function compactNoteStyles() {
  if (await db.syncMeta.get(doneId)) return;
  const keys = await db.notes.toCollection().primaryKeys();
  const dictionaries = new Map<string, Set<string>>();
  const legacy = new Map<string, Map<string, string>>();
  for (let start = 0; start < keys.length; start += batchSize)
    await srsWrite(() =>
      db.transaction("rw", db.notes, async () => {
        const notes = (
          await db.notes.bulkGet(keys.slice(start, start + batchSize))
        ).filter((note) => !!note);
        const changed = [];
        for (const note of notes) {
          let css: string | undefined;
          const fields = note.fields.map((value) => {
            const stripped = withoutFieldStyles(value);
            css ??= stripped.css;
            return stripped.field;
          });
          if (css === undefined) continue;
          const used = dictionaries.get(note.noteTypeId) ?? new Set();
          for (const [, id] of fields
            .join("")
            .matchAll(/data-dictionary="([^"]*)"/g))
            used.add(decodeEntities(id!));
          dictionaries.set(note.noteTypeId, used);
          const kept = legacy.get(note.noteTypeId) ?? new Map();
          kept.set(`legacy:${textHash(css)}`, css);
          legacy.set(note.noteTypeId, kept);
          changed.push({
            ...note,
            fields,
            version: note.version + 1,
            updated: Date.now(),
          });
        }
        if (changed.length) await db.notes.bulkPut(changed);
      }),
    );
  await srsWrite(async () => {
    for (const [noteTypeId, used] of dictionaries) {
      const installed = new Set(
        (await db.dictionaries.bulkGet([...used]))
          .filter((dictionary) => dictionary?.styles)
          .map((dictionary) => dictionary!.id),
      );
      // The snapshot builder makes the same styles new cards get.
      const { styles } = await prepareDictionarySnapshot(
        {
          id: noteTypeId,
          meanings: [...installed].map((dictionaryId) => ({
            dictionaryId,
            title: "",
            revision: "",
            attribution: "",
            sourceUrl: "",
            tags: "",
            definitions: [],
          })),
        },
        // Saved notes name CSS images like new snapshots do; their files are
        // already in each note's media, so the returned assets are not kept.
        { namespace: noteTypeId, allowMissingMedia: true },
      );
      // A dictionary that is gone keeps its old styles so its cards stay styled.
      const missing = [...used].some((id) => !installed.has(id));
      await db.transaction("rw", db.noteTypes, async () => {
        const type = await db.noteTypes.get(noteTypeId);
        if (!type) return;
        const css = withCardStyles(
          type.css,
          cardStyles(type.css),
          missing ? (legacy.get(noteTypeId) ?? new Map()) : new Map(),
          styles,
        );
        if (css !== type.css) await db.noteTypes.put({ ...type, css });
      });
    }
    await db.syncMeta.put({ id: doneId });
  });
}
