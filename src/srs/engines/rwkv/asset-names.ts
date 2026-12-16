import type { SchedulingPreferences } from "@/srs/preferences";

// Names only: checking whether the model is installed must not load the zip
// reader its download needs, since the database module depends on this check.
const models = {
  small: {
    folder: "rwkv-small-two-head",
    weightHash:
      "12d3c2d658738e6132a05deadb4014f482fa9d42da2c64d0f0c7112f3f7672c6",
    specHash:
      "9bd41f1189dc0113277d371223ce805612aaec07101804160fe86312eed15de3",
    scheduler: "rwkv-sm118-w8-s8",
  },
  tiny: {
    folder: "rwkv-tiny-two-head",
    weightHash:
      "cef6ac7391eb611ae36046b324b7e189693c1982b42f4cf4212569ab3f765220",
    specHash:
      "e5acb452e53788141c44d3ad9d98bcec124b9cfbecaa29718085717ee4022618",
    scheduler: "rwkv-sm130th-w8-s8",
  },
} as const;
export type RwkvSize = SchedulingPreferences["rwkvSize"];

export const modelCachePrefix = "srs-reader-rwkv-";
export const cacheName = modelCachePrefix + "2026-11-28";

export function rwkvAssets(size: RwkvSize) {
  const model = models[size];
  const release = `https://github.com/JSchoreels/anki-rwkv/releases/download/rwkv-family-2026-11-28/${model.folder}.zip`;
  return {
    ...model,
    release,
    weightsUrl: `${release}/weights.int8.bin`,
    specUrl: `${release}/architecture.json`,
  };
}
