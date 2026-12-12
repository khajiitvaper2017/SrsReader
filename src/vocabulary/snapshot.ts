import type { LookupWord } from "@/dictionaries/model";
import { db } from "@/platform/database/db";

export async function dictionaryRevisions() {
  return new Map(
    (await db.dictionaries.toArray()).map(({ id, revisionId }) => [
      id,
      revisionId,
    ]),
  );
}

export async function snapshot(
  word: LookupWord,
  revisions?: ReadonlyMap<string, string>,
) {
  return snapshotInPlace(structuredClone(word), revisions);
}

// This mutates the definitions to embed media. Only pass a private result
// from an uncached headword lookup, or a copy made by snapshot().
export async function snapshotInPlace(
  copy: LookupWord,
  revisions?: ReadonlyMap<string, string>,
) {
  revisions ??= await dictionaryRevisions();
  // Most definitions contain only text. Walk them synchronously, awaiting
  // storage only for image nodes that actually need a media lookup.
  const images: {
    node: Record<string, unknown>;
    path: string;
    revisionId: string;
  }[] = [];
  function collect(value: unknown, revisionId: string) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item, revisionId);
      return;
    }
    const node = value as Record<string, unknown>;
    if (
      (node.type === "image" || node.tag === "img") &&
      typeof node.path === "string"
    )
      images.push({ node, path: node.path, revisionId });
    for (const child of Object.values(node))
      if (typeof child === "object") collect(child, revisionId);
  }
  for (const meaning of copy.meanings) {
    delete meaning.customDefinitions;
    const revision = revisions.get(meaning.dictionaryId);
    if (revision !== undefined) collect(meaning.definitions, revision);
  }
  for (const { node, path, revisionId } of images) {
    const media = await db.dictionaryMedia.get(`${revisionId}:${path}`);
    if (media) {
      const bytes = new Uint8Array(await media.blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const extension = path.split(".").pop()?.toLowerCase();
      const mime = (
        {
          png: "image/png",
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          gif: "image/gif",
          webp: "image/webp",
          svg: "image/svg+xml",
          avif: "image/avif",
        } as Record<string, string>
      )[extension || ""];
      if (mime) node.path = `data:${mime};base64,${btoa(binary)}`;
    }
  }
  return copy;
}
