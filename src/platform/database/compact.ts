import type { Table } from "dexie";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";

// A range read gets an entire page in one request. Release the review lock
// between pages and use the last key even if compaction deletes that row.
export async function compactInBatches<T extends { id: string }>(
  table: Table<T, string>,
  size: number,
  compact: (rows: T[]) => Promise<void>,
  related: Table[] = [],
) {
  let after: string | undefined;
  do {
    after = await srsWrite(() =>
      db.transaction("rw", [table, ...related], async () => {
        const page =
          after === undefined
            ? table.toCollection()
            : table.where(":id").above(after);
        const rows = await page.limit(size).toArray();
        const next = rows.length === size ? rows.at(-1)!.id : undefined;
        if (rows.length) await compact(rows);
        return next;
      }),
    );
  } while (after !== undefined);
}
