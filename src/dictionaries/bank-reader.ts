import { Uint8ArrayWriter, type FileEntry } from "@zip.js/zip.js";
import { t } from "@/shared/i18n/i18n";

const batchSize = 10_000;
const smallBank = 4 * 1024 * 1024;

// TextWriter stages a second, uncompressed Blob, which can fail for large banks.
export async function readBank(
  file: FileEntry,
  save: (rows: unknown[], offset: number, fraction: number) => Promise<void>,
) {
  const decoder = new TextDecoder();
  let offset = 0;

  async function parse(text: string, fraction: number) {
    const rows: unknown = JSON.parse(text);
    // An empty final batch after a separator means the input had a trailing comma.
    if (!Array.isArray(rows) || (offset > 0 && !rows.length))
      throw new Error(
        t(
          file.filename.startsWith("term_meta_")
            ? "invalid_term_metadata_bank"
            : "invalid_term_bank",
          { filename: file.filename },
        ),
      );
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch =
        rows.length <= batchSize ? rows : rows.slice(i, i + batchSize);
      await save(batch, offset, fraction * ((i + batch.length) / rows.length));
      offset += batch.length;
    }
  }

  if (file.uncompressedSize <= smallBank) {
    const bytes = await file.getData(new Uint8ArrayWriter());
    return parse(decoder.decode(bytes), 1);
  }

  // Split only at commas between top-level rows. JSON.parse still validates
  // each batch, including nested definitions and escaped string contents.
  let pending = "";
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let rows = 0;
  let bytes = 0;
  await file.getData(
    new WritableStream<Uint8Array>({
      async write(chunk) {
        const text = decoder.decode(chunk, { stream: true });
        let start = 0;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (quoted) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') quoted = false;
          } else if (ch === '"') quoted = true;
          else if (ch === "[" || ch === "{") depth++;
          else if (ch === "]" || ch === "}") depth--;
          else if (
            ch === "," &&
            depth === 1 &&
            (++rows >= batchSize || pending.length + i - start >= smallBank)
          ) {
            const fraction =
              (bytes + chunk.byteLength * (i / text.length)) /
              file.uncompressedSize;
            await parse(pending + text.slice(start, i) + "]", fraction);
            pending = "[";
            start = i + 1;
            rows = 0;
          }
        }
        pending += text.slice(start);
        bytes += chunk.byteLength;
      },
    }),
    { useWebWorkers: false },
  );
  await parse(pending + decoder.decode(), 1);
}
