// Names only: checking whether the model is installed must not load the zip
// reader its download needs, since the database module depends on this check.
export const release =
  "https://github.com/JSchoreels/anki-rwkv/releases/download/small-model-sm56-2026-10-24/sm56-package.zip";

export const weightHash =
  "479b3e2bc6a1c900ba8a4a45d629965c6df2a20cc8ff294583f5aeaeea3b4fdd";

export const specHash =
  "9bd41f1189dc0113277d371223ce805612aaec07101804160fe86312eed15de3";

export const cacheName = "srs-reader-rwkv-sm56";

export const assetUrl = (file: string) => `${release}/${file}`;
