import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "wxt";
import en from "./src/shared/i18n/locales/en.json";
import uk from "./src/shared/i18n/locales/uk.json";

// Public key only: gives every Chromium build the Chrome Web Store ID, so
// unpacked and Store installs share data and the Drive OAuth client.
// No signing key or OAuth client secret is bundled.
const chromiumKey =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3vgjQhccQe8aWQPT2iPShmkMKJpfFPn2t1iKWsoG6snXKJtVTBIV6B0bKCTTGFO0pNgbx3fPCLeaLYPaS8zGnbC8fAKZ6NFiJb9dZIYO2pvQ5nWrnERKYu66Sr6fadQqYhxjVt/fs6fQCFNsWchHe1C6dZA5NjvD5eSloGaGyifLI1xV5NWAgMvaZ6Xibotlis+MLCsye596xSZxpgOtVpg/T6s5oltZVcO6HvYgTpKpRh/0YBKwJIy90RJy7FKNfhTn+YaE8gzA7BcHpufI4cUv2hndfBoGNvDbMkvuCafS52Ib1eQM7a11m46FNf1YEG4VBrmdF/YgIqBu9U/nAQIDAQAB";

function chromiumOAuth() {
  const clientId = process.env.WXT_GOOGLE_CHROMIUM_CLIENT_ID?.trim();
  if (!clientId) return {};
  return {
    oauth2: {
      client_id: clientId,
      scopes: [
        "openid",
        "email",
        "https://www.googleapis.com/auth/drive.appdata",
      ],
    },
  };
}

export default defineConfig({
  srcDir: "src",
  entrypointsDir: "../entrypoints",
  modules: ["@wxt-dev/module-react"],
  zip: {
    excludeSources: ["dicts/**", "server/dicts/**", "graft/**", "site/**"],
  },
  vite: () => ({
    resolve: {
      alias: [
        {
          find: /^zod$/,
          replacement: resolve("src/platform/validation.ts"),
        },
      ],
    },
    plugins: [
      {
        name: "block-page-paint-until-settings",
        transformIndexHtml: {
          order: "post",
          handler: (html, { bundle }) => {
            html = html.replaceAll(
              '<script type="module"',
              '<script type="module" blocking="render"',
            );
            // Inline CSS to avoid another Android file-picker read.
            return html.replace(
              /<link rel="stylesheet"[^>]* href="([^"]+)"[^>]*>/g,
              (link, href: string) => {
                const asset = bundle?.[href.slice(1)];
                return asset?.type === "asset" &&
                  typeof asset.source === "string"
                  ? `<style>${asset.source.replace(/<\/style/gi, "<\\/style")}</style>`
                  : link;
              },
            );
          },
        },
      },
    ],
  }),
  hooks: {
    "build:before"({ logger }) {
      const projects = new Set(
        [
          process.env.WXT_GOOGLE_CHROMIUM_CLIENT_ID,
          process.env.WXT_GOOGLE_FIREFOX_CLIENT_ID,
        ].flatMap((client) => client?.trim().match(/^(\d+)-/)?.[1] ?? []),
      );
      if (projects.size > 1)
        logger.warn(
          "Google Drive sync clients are configured in different Google Cloud projects. Builds can share a collection only when their clients belong to the same project.",
        );
    },
    "entrypoints:grouped"(_wxt, groups) {
      // Shared chunks make every page wait on many slow Android file-picker reads.
      for (let index = groups.length - 1; index >= 0; index--) {
        const group = groups[index];
        if (Array.isArray(group))
          groups.splice(index, 1, ...group.map((entry) => [entry]));
      }
    },
    async "build:publicAssets"(_wxt, files) {
      for (const [locale, messages] of Object.entries({ en, uk })) {
        const folder = resolve(".wxt/locales", locale);
        await mkdir(folder, { recursive: true });
        const path = resolve(folder, "messages.json");
        await writeFile(
          path,
          JSON.stringify({
            extensionDescription: { message: messages.extension_description },
          }),
        );
        files.push({
          absoluteSrc: path,
          relativeDest: `_locales/${locale}/messages.json`,
        });
      }
      for (const file of [
        "translator.js",
        "worker/translator-worker.js",
        "worker/bergamot-translator-worker.js",
        "worker/bergamot-translator-worker.wasm",
      ])
        files.push({
          absoluteSrc: resolve(
            "node_modules/@browsermt/bergamot-translator",
            file,
          ),
          relativeDest: `bergamot/${file}`,
        });
      files.push({
        absoluteSrc: resolve(
          "node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm",
        ),
        relativeDest: "anki/sqlite3.wasm",
      });
      files.push({
        absoluteSrc: resolve(
          "node_modules/@open-spaced-repetition/binding-wasm32-wasip1/LICENSE",
        ),
        relativeDest: "licenses/fsrs-optimizer.txt",
      });
    },
  },
  manifest: ({ browser }) => ({
    name: "SrsReader",
    ...(browser === "chrome"
      ? {
          minimum_chrome_version: "125",
          key: chromiumKey,
          ...chromiumOAuth(),
        }
      : {}),
    default_locale: "en",
    description: "__MSG_extensionDescription__",
    permissions: [
      "storage",
      "unlimitedStorage",
      "alarms",
      "contextMenus",
      ...(browser === "chrome"
        ? ["identity" as const, "offscreen" as const]
        : []),
    ],
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      sandbox:
        "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline' blob: https:; img-src blob: data:; media-src blob: data:; font-src blob: data: https:; connect-src blob:; child-src 'self' blob:; form-action 'none'",
    },
    sandbox: { pages: ["card-viewer.html"] },
    host_permissions: ["http://*/*", "https://*/*"],
    action: { default_title: "SrsReader" },
    icons: { 16: "icons/16.png", 48: "icons/48.png", 128: "icons/128.png" },
    options_ui: { page: "app.html#settings", open_in_tab: true },
    web_accessible_resources: [
      { resources: ["lookup.html"], matches: ["http://*/*", "https://*/*"] },
    ],
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "srs-reader@local.extension",
              strict_min_version: "154.0",
              data_collection_permissions: {
                required: ["none"],
                optional: [
                  "websiteContent",
                  "authenticationInfo",
                  "personallyIdentifyingInfo",
                ],
              },
            },
            gecko_android: { strict_min_version: "154.0" },
          },
        }
      : {}),
  }),
});
