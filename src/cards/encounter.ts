import type { CardEncounter } from "@/cards/model";
import type { Occurrence } from "@/languages/analysis";
import { grammarFeatures } from "@/cards/encounter-key";
import { occurrenceAnalysis } from "@/languages/udpipe";
import { db } from "@/platform/database/db";
import { contextSchema, type ReadingContext } from "@/vocabulary/model";

export async function resolveCardEncounter(
  context?: ReadingContext,
  occurrence?: Occurrence,
): Promise<CardEncounter | undefined> {
  const parsed = contextSchema.safeParse(context);
  if (!parsed.success || !parsed.data.surface.trim()) return;
  const encounter: CardEncounter = {
    context: parsed.data,
    pos: "",
    feats: {},
  };
  if (!occurrence || occurrence.local) return encounter;
  const record = await db.analyses.get(occurrence.key);
  const offset = occurrence.start - encounter.context.start;
  if (
    !record ||
    offset < 0 ||
    record.text.slice(offset, offset + encounter.context.sentence.length) !==
      encounter.context.sentence ||
    (record.language &&
      encounter.context.language &&
      record.language !== encounter.context.language)
  )
    return encounter;
  const analysis = await occurrenceAnalysis(
    occurrence,
    encounter.context.surface,
  );
  if (!analysis) return encounter;
  Object.assign(encounter, grammarFeatures(analysis.grammar));
  return encounter;
}
