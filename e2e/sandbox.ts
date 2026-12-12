/// <reference types="node" />
// A clean test profile that is always ready: set up once with German and
// Czech dictionaries and no Google sign-in, then copied for every run, so
// checks may write cards, settings and reviews freely.
//
//   pnpm test:sandbox            fresh copy on http://127.0.0.1:9224
//   pnpm test:sandbox --rebuild  download the dictionaries again
//
// Scripts can call launchSandbox() for their own private copy.
import { execFile } from "node:child_process";
import { access, cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { records, rpc } from "./extension.ts";

const extension = fileURLToPath(
  new URL("../.output/chrome-mv3", import.meta.url),
);
const template = fileURLToPath(
  new URL("../.test-browser/sandbox-template", import.meta.url),
);
const wty = (source: string, target: string) =>
  `https://huggingface.co/datasets/daxida/wty-release/resolve/main/latest/dict/${target === "ipa" ? `all/${source}` : `${source}/${target}`}/wty-${source}-${target}.zip?download=true`;
const leipzig = (file: string) =>
  `https://github.com/StefanVukovic99/leipzig-to-yomitan/releases/download/v2024-08-31-18-57-16-00-00/${file}`;
const dictionaries = [
  { language: "de", title: "wty-de-en", url: wty("de", "en") },
  { language: "de", title: "wty-de-de", url: wty("de", "de") },
  { language: "de", title: "wty-de-ipa", url: wty("de", "ipa") },
  {
    language: "de",
    title: "Leipzig German (Switzerland) Web-Public (Rank)",
    url: leipzig("Leipzig.German.Switzerland.Web-Public.Rank.zip"),
  },
  { language: "cs", title: "wty-cs-en", url: wty("cs", "en") },
  { language: "cs", title: "wty-cs-ipa", url: wty("cs", "ipa") },
  {
    language: "cs",
    title: "Leipzig Czech Web (Rank)",
    url: leipzig("Leipzig.Czech.Web.Rank.zip"),
  },
];

const noModifiers = { ctrl: false, alt: false, shift: false, meta: false };

export type Sandbox = {
  context: BrowserContext;
  /** The extension's origin, such as chrome-extension://…, for page URLs. */
  base: string;
  /** An extension page for rpc() and records(). */
  page: Page;
  profile: string;
  close(): Promise<void>;
};

async function launch(profile: string, port?: number) {
  await access(`${extension}/manifest.json`).catch(() => {
    throw new Error("Run pnpm build before starting the sandbox.");
  });
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: "chromium",
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--no-sandbox",
      "--autoplay-policy=no-user-gesture-required",
      ...(port
        ? [
            "--remote-debugging-address=127.0.0.1",
            `--remote-debugging-port=${port}`,
          ]
        : []),
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 30000 }));
  const url = new URL(worker.url());
  const base = `${url.protocol}//${url.host}`;
  const page = await context.newPage();
  await page.goto(`${base}/manifest.json`);
  return { context, base, page };
}

async function build() {
  // An interrupted build resumes with the dictionaries it is missing.
  const building = `${template}.building`;
  const { context, page } = await launch(building);
  try {
    // The first run opens the setup page; the settings below replace it.
    for (const other of context.pages())
      if (other !== page) await other.close();
    const settings = await rpc(page, { action: "settings" });
    await rpc(page, {
      action: "setSettings",
      value: {
        ...settings,
        setupComplete: true,
        studyLanguages: ["de", "cs"],
        nativeLanguages: ["en"],
        interfaceLanguage: "en",
        enabledHosts: ["127.0.0.1"],
        // Middle click and Shift + hover, the setup page's first presets.
        lookupBindings: [
          { type: "mouse", button: 1, ...noModifiers },
          { type: "hover", code: "", ...noModifiers, shift: true },
        ],
      },
    } as never);
    const imported = new Set(
      (await records<{ index: { title: string } }>(page, "dictionaries")).map(
        (dictionary) => dictionary.index.title,
      ),
    );
    for (const dictionary of dictionaries) {
      if (imported.has(dictionary.title)) continue;
      console.log(`Importing ${dictionary.title}…`);
      const runId = crypto.randomUUID();
      await page.evaluate(
        async ({ dictionary, runId }) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("srs-reader");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(
              ["importTasks", "importFiles"],
              "readwrite",
            );
            tx.objectStore("importFiles").delete("current");
            tx.objectStore("importTasks").put({
              id: "current",
              runId,
              status: "running",
              type: "dictionary",
              locale: "en",
              ...dictionary,
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
          db.close();
        },
        { dictionary, runId },
      );
      await rpc(page, { action: "runImport" } as never);
      for (;;) {
        const [task] = await records<{
          runId: string;
          status: string;
          error?: string;
        }>(page, "importTasks");
        if (task?.runId === runId && task.status === "complete") break;
        if (task?.runId === runId && task.status === "error")
          throw new Error(`${dictionary.title}: ${task.error}`);
        await page.waitForTimeout(2000);
      }
    }
  } finally {
    await context.close();
  }
  await rm(template, { recursive: true, force: true });
  await promisify(execFile)("mv", [building, template]);
}

async function copyTemplate() {
  const profile = await mkdtemp(join(tmpdir(), "srs-reader-sandbox-"));
  // Copy-on-write where the file system allows it, so a copy is instant.
  await promisify(execFile)("cp", [
    "-a",
    "--reflink=auto",
    `${template}/.`,
    profile,
  ]).catch(() => cp(template, profile, { recursive: true }));
  return profile;
}

/** A private copy of the ready profile, deleted again by close(). */
export async function launchSandbox(port?: number): Promise<Sandbox> {
  await access(template).catch(build);
  const profile = await copyTemplate();
  const { context, base, page } = await launch(profile, port);
  return {
    context,
    base,
    page,
    profile,
    async close() {
      await context.close().catch(() => {});
      await rm(profile, { recursive: true, force: true });
    },
  };
}

if (import.meta.main) {
  if (process.argv.includes("--rebuild")) await build();
  const sandbox = await launchSandbox(9224);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => void sandbox.close().then(() => process.exit()));
  await sandbox.page.goto(`${sandbox.base}/app.html`);
  console.log("Sandbox ready: http://127.0.0.1:9224");
  console.log(`App: ${sandbox.base}/app.html`);
  console.log("Ctrl+C stops it and deletes this copy; the template stays.");
  await sandbox.context.waitForEvent("close", { timeout: 0 });
  await rm(sandbox.profile, { recursive: true, force: true });
}
