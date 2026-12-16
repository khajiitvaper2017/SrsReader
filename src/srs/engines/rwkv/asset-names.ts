// Names only: checking whether the model is installed must not load the zip
// reader its download needs, since the database module depends on this check.
export const release =
  "https://github.com/JSchoreels/anki-rwkv/releases/download/rwkv-family-2026-11-28/rwkv-small-two-head.zip";

export const weightHash =
  "12d3c2d658738e6132a05deadb4014f482fa9d42da2c64d0f0c7112f3f7672c6";

export const specHash =
  "9bd41f1189dc0113277d371223ce805612aaec07101804160fe86312eed15de3";

export const cacheName = "srs-reader-rwkv-sm118";

export const assetUrl = (file: string) => `${release}/${file}`;
