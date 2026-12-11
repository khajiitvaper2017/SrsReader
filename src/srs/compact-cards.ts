import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { scheduleModelKey } from "@/srs/fsrs-config";

const doneId = "cards-compacted";
const batchSize = 500;

type Row = Record<string, unknown>;

/** A schedule with its model as a key instead of a copy of the weights. */
function keyedSchedule(schedule: unknown) {
  if (!schedule || typeof schedule !== "object") return schedule;
  const { fsrs } = schedule as { fsrs?: unknown };
  return fsrs && typeof fsrs === "object"
    ? { ...(schedule as Row), fsrs: scheduleModelKey(fsrs) }
    : schedule;
}

async function compactTable(
  table: "cards" | "reviews" | "notes",
  compact: (row: Row) => Row | undefined,
) {
  const keys = await db.table(table).toCollection().primaryKeys();
  for (let start = 0; start < keys.length; start += batchSize)
    await srsWrite(() =>
      db.transaction("rw", db.table(table), async () => {
        const rows = (
          await db.table(table).bulkGet(keys.slice(start, start + batchSize))
        ).filter((row): row is Row => !!row);
        const changed = rows.flatMap((row) => compact(row) ?? []);
        if (changed.length) await db.table(table).bulkPut(changed);
      }),
    );
}

/**
 * Older cards and reviews copied the FSRS weights into every schedule, and
 * converted Anki cards and notes kept their original Anki rows, which nothing
 * reads. Rewrites them to model keys and drops the unread Anki copies.
 */
export async function compactCards() {
  if (await db.syncMeta.get(doneId)) return;
  await compactTable("cards", (card) => {
    const schedule = keyedSchedule(card.schedule);
    const source = card.source as Row | undefined;
    const unread = !!source && "importedCards" in source;
    if (schedule === card.schedule && !unread) return;
    const { source: _source, ...rest } = card;
    return { ...(unread ? rest : card), schedule };
  });
  await compactTable("reviews", (review) => {
    const before = review.before as Row | undefined;
    const beforeSchedule = keyedSchedule(before?.schedule);
    const after = keyedSchedule(review.after);
    if (beforeSchedule === before?.schedule && after === review.after) return;
    return {
      ...review,
      ...(before ? { before: { ...before, schedule: beforeSchedule } } : {}),
      after,
    };
  });
  await compactTable("notes", (note) => {
    const source = note.source as Row | undefined;
    if (!source || !("importedNoteData" in source)) return;
    const { importedNoteData: _unread, ...rest } = source;
    return { ...note, source: rest };
  });
  await db.syncMeta.put({ id: doneId });
}
