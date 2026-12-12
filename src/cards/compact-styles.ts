import { prepareDictionarySnapshot } from "@/cards/snapshot";
import { cardStyles, withCardStyles, withoutFieldStyles } from "@/cards/styles";
import { decodeEntities } from "@/cards/field-text";
import type { Note } from "@/cards/model";
import { db } from "@/platform/database/db";
import { compactInBatches } from "@/platform/database/compact";
import { textHash } from "@/shared/hash";

const doneId = "note-styles-compacted";
const batchSize = 200;

async function compactType(noteTypeId: string, notes: Note[]) {
  const type = await db.noteTypes.get(noteTypeId);
  const index = type?.bindings.definitions;
  if (!type || index === undefined) return;

  const existing = cardStyles(type.css);
  const used = new Set<string>();
  const snapshots = new Set<string>();
  const changed: Note[] = [];
  for (const note of notes) {
    const { field, css } = withoutFieldStyles(note.fields[index] ?? "");
    if (css === undefined) continue;
    for (const [, id] of field.matchAll(/data-dictionary="([^"]*)"/g))
      used.add(decodeEntities(id!));
    snapshots.add(css);
    note.fields[index] = field;
    note.version++;
    note.updated = Date.now();
    changed.push(note);
  }
  if (!changed.length) return;

  // Only generate sections that earlier batches haven't already saved.
  const missing = [...used].filter((id) => !existing.has(id));
  const { styles } = await prepareDictionarySnapshot(
    {
      id: noteTypeId,
      meanings: missing.map((dictionaryId) => ({
        dictionaryId,
        title: "",
        revision: "",
        attribution: "",
        sourceUrl: "",
        tags: "",
        definitions: [],
      })),
    },
    { allowMissingMedia: true },
  );
  // Keep the snapshot's original CSS if its dictionary is no longer installed.
  const legacy = new Map<string, string>();
  if (missing.some((id) => !styles.has(id)))
    for (const css of snapshots) legacy.set(`legacy:${textHash(css)}`, css);
  const css = withCardStyles(type.css, existing, legacy, styles);
  if (css !== type.css) await db.noteTypes.put({ ...type, css });
  await db.notes.bulkPut(changed);
}

/** Commit each batch with its styles so a worker restart can't lose them. */
export async function compactNoteStyles() {
  if (await db.syncMeta.get(doneId)) return;
  await compactInBatches(
    db.notes,
    batchSize,
    async (notes) => {
      const byType = Map.groupBy(
        notes.filter((note) => note.noteTypeId.startsWith("reader:")),
        (note) => note.noteTypeId,
      );
      for (const [id, group] of byType) await compactType(id, group);
    },
    [db.noteTypes, db.dictionaries, db.dictionaryMedia],
  );
  await db.syncMeta.put({ id: doneId });
}
