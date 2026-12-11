import { decodeHTML } from "entities";

/**
 * Text of HTML with its character references decoded. A plain decoder, not a
 * DOM: pages that only read card text then skip the DOM library card
 * rendering needs in the service worker.
 */
export function decodeEntities(text: string) {
  return text.includes("&") ? decodeHTML(text).replaceAll(" ", " ") : text;
}

// Plain text of an HTML note field: furigana annotations and scripts are dropped.
export function fieldText(value: string, trim = true): string {
  const text = decodeEntities(
    value
      .replace(
        /<!--[\s\S]*?-->|<(script|style|rt|rp)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
        "",
      )
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  );
  return trim ? text.trim() : text;
}
