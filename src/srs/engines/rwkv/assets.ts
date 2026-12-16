import { t } from "@/shared/i18n/i18n";
import {
  readWeights,
  RwkvModel,
  type ModelSpec,
} from "@/srs/engines/rwkv/model";
import { BlobReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import {
  cacheName,
  modelCachePrefix,
  rwkvAssets,
  type RwkvSize,
} from "@/srs/engines/rwkv/asset-names";

let loaded: { size: RwkvSize; model: Promise<RwkvModel> } | undefined;

const digest = async (data: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");

export async function downloadModel(size: RwkvSize) {
  const { folder, release, weightHash, specHash, weightsUrl, specUrl } =
    rwkvAssets(size);
  const cache = await caches.open(cacheName);
  if ((await cache.match(weightsUrl)) && (await cache.match(specUrl))) return;
  const response = await fetch(release);
  if (!response.ok) throw new Error(t("rwkv_download_failed"));
  // The release zip can be rebuilt with extra files. The model files used
  // here are verified individually.
  const data = await response.arrayBuffer();
  const zip = new ZipReader(new BlobReader(new Blob([data])), {
    useWebWorkers: false,
  });
  try {
    const entries = await zip.getEntries();
    const assets: [string, ArrayBuffer][] = [];
    for (const [file, url, expected] of [
      ["weights.int8.bin", weightsUrl, weightHash],
      ["architecture.json", specUrl, specHash],
    ] as const) {
      const entry = entries.find(
        (entry) => entry.filename === `${folder}/${file}`,
      );
      if (!entry || entry.directory || !entry.getData)
        throw new Error(t("rwkv_invalid_package"));
      const bytes = await entry.getData(new Uint8ArrayWriter());
      const buffer = new Uint8Array(bytes).buffer;
      if ((await digest(buffer)) !== expected)
        throw new Error(t("rwkv_invalid_package"));
      assets.push([url, buffer]);
    }
    for (const [url, buffer] of assets)
      await cache.put(url, new Response(buffer));
    for (const name of await caches.keys())
      if (name.startsWith(modelCachePrefix) && name !== cacheName)
        await caches.delete(name);
  } finally {
    await zip.close();
  }
}

export async function loadModel(size: RwkvSize) {
  if (loaded?.size === size) return loaded.model;
  const { weightsUrl, specUrl } = rwkvAssets(size);
  const model = (async () => {
    const cache = await caches.open(cacheName);
    const [weights, architecture] = await Promise.all([
      cache.match(weightsUrl),
      cache.match(specUrl),
    ]);
    if (!weights || !architecture)
      throw Object.assign(new Error(t("rwkv_not_ready")), {
        code: "RWKV_NOT_READY",
      });
    return new RwkvModel(
      readWeights(await weights.arrayBuffer()),
      (await architecture.json()) as ModelSpec,
    );
  })().catch((error) => {
    loaded = undefined;
    throw error;
  });
  loaded = { size, model };
  return model;
}
