import { db } from "@/platform/database/db";
import { compactInBatches } from "@/platform/database/compact";
import { fsrsModelKeySchema } from "@/srs/fsrs-config";

const doneId = "cards-compacted";
const batchSize = 500;

type Row = Record<string, unknown>;

/** A schedule with its model as a key instead of a copy of the weights. */
function keyedSchedule(schedule: unknown) {
  if (!schedule || typeof schedule !== "object") return schedule;
  const { fsrs } = schedule as { fsrs?: unknown };
  if (!fsrs || typeof fsrs !== "object" || !("weights" in fsrs))
    return schedule;
  const key = fsrsModelKeySchema.safeParse(fsrs);
  return key.success ? { ...schedule, fsrs: key.data } : schedule;
}

async function compactTable(
  table: "cards" | "reviews" | "notes",
  compact: (row: Row) => Row | undefined,
) {
  const store = db.table<Row & { id: string }, string>(table);
  await compactInBatches(store, batchSize, async (rows) => {
    const changed = rows.flatMap((row) => compact(row) ?? []);
    if (changed.length) await db.table(table).bulkPut(changed);
  });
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
    if (!source || !("importedCards" in source))
      return schedule === card.schedule ? undefined : { ...card, schedule };
    const { importedCards: _unread, ...kept } = source;
    const { source: _source, ...rest } = card;
    return {
      ...rest,
      schedule,
      ...(Object.keys(kept).length && { source: kept }),
    };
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
