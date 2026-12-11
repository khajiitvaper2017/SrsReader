/** A short FNV-1a hash of text, for change stamps and content keys. */
export function textHash(text: string) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++)
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return value.toString(36);
}
