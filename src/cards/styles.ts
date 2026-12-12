import type { NoteType } from "@/cards/model";
import { db } from "@/platform/database/db";

/**
 * Dictionary styles shared by all cards of a note type. They live once in the
 * note type's CSS (where Anki keeps card styling too), as sections keyed by
 * dictionary, instead of a copy in every note's definitions field.
 */
export type CardStyles = ReadonlyMap<string, string>;

const section = /\/\* srs-style (\S+) \*\/([\s\S]*?)\/\* srs-style-end \*\//g;

/** The keyed style sections stored in a note type's CSS. */
export function cardStyles(css: string): Map<string, string> {
  return new Map(
    [...css.matchAll(section)].map(([, key, value]) => [
      decodeURIComponent(key!),
      value!,
    ]),
  );
}

/**
 * A note type's own CSS followed by the given style sections. Later maps win
 * for the same key, so a new dictionary revision replaces its old section.
 */
export function withCardStyles(css: string, ...styles: CardStyles[]) {
  const merged = new Map<string, string>();
  for (const map of styles)
    for (const [key, value] of map) merged.set(key, value);
  if (!merged.size) return css;
  const own = css.replace(section, "").trimEnd();
  return [
    own,
    ...[...merged].map(
      ([key, value]) =>
        `/* srs-style ${encodeURIComponent(key)} */${value}/* srs-style-end */`,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Adds dictionary styles to a stored note type, writing only on change. */
export async function saveCardStyles(noteType: NoteType, styles: CardStyles) {
  const stored = await db.noteTypes.get(noteType.id);
  const css = withCardStyles(
    noteType.css,
    cardStyles(stored?.css ?? ""),
    cardStyles(noteType.css),
    styles,
  );
  const next = { ...noteType, css };
  if (!stored || JSON.stringify(stored) !== JSON.stringify(next))
    await db.noteTypes.put(next);
  return next;
}

/** A field without the stylesheet older snapshots put in front of it. */
export function withoutFieldStyles(field: string) {
  // A leading style tag alone can be user-authored Anki content.
  if (
    !field.startsWith(
      "<style>.srs-meaning{margin-block:var(--mantine-spacing-sm)}",
    )
  )
    return { field, css: undefined };
  const match = /^<style>([\s\S]*?)<\/style>/.exec(field);
  return match
    ? { field: field.slice(match[0].length), css: match[1]! }
    : { field, css: undefined };
}
