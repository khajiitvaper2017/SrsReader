import { logScanWarning, type ScanWarning } from "@/platform/messaging/events";
import { requestSchema } from "@/background/contracts";
import { handle } from "@/background/handle";
import { t } from "@/shared/i18n/i18n";
import { browser } from "wxt/browser";
import { udpipePermission } from "@/languages/udpipe-permission";
import { getSettings, refreshUISettings, saveSettings } from "@/settings/store";
import { notify } from "@/background/events";
import { srsWrite } from "@/platform/locks";
import { connectImportHost, handleImports } from "@/imports/commands";
import { startSync, syncsAutomatically } from "@/sync/service";
import { runFrequencyUpgrade, splitSavedVerbs } from "@/srs/frequency-upgrade";
import { compactNoteStyles } from "@/cards/compact-styles";
import { compactSentences } from "@/examples/compact-sentences";
import { compactCards } from "@/srs/compact-cards";
import { registerMiningMenu } from "@/mining/context-menu";
import { setReaderBadge } from "@/background/reader-badge";

export function startBackground() {
  registerMiningMenu();
  const uiReady = refreshUISettings().catch(console.warn);
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === "loading") void setReaderBadge(tabId).catch(() => {});
  });
  const ready = runFrequencyUpgrade()
    .then(compactNoteStyles)
    .then(compactSentences)
    .then(compactCards)
    .catch(console.error);
  void ready
    .then(() => {
      startSync();
      void syncsAutomatically()
        .then((waits) => !waits && splitSavedVerbs())
        .catch(console.error);
      return handleImports("runImport");
    })
    .catch(console.error);
  browser.runtime.onConnect.addListener(connectImportHost);
  if (import.meta.env.BROWSER === "firefox") {
    browser.permissions.onRemoved.addListener(() => {
      void srsWrite(async () => {
        const settings = await getSettings();
        if (settings.udpipe && !(await udpipePermission())) {
          await saveSettings({ ...settings, udpipe: false });
          await notify(undefined, "settings");
        }
      }).catch(console.warn);
    });
  }
  const reads = new Set([
    "settings",
    "dictionaries",
    "scan",
    "detectLanguage",
    "lookup",
    "createSession",
  ]);

  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) return undefined;
    const request = parsed.data;
    if (request.action === "readerCoverage") {
      const tabId = sender.tab?.id;
      if (
        sender.id !== browser.runtime.id ||
        sender.frameId !== 0 ||
        tabId === undefined ||
        (sender.documentLifecycle && sender.documentLifecycle !== "active")
      )
        return;
      return uiReady
        .then(() => setReaderBadge(tabId, request.coverage))
        .then(
          () => ({ value: undefined }),
          (error) => ({ error: String(error) }),
        );
    }
    const fromExtensionPage =
      sender.id === browser.runtime.id &&
      !!sender.url?.startsWith(browser.runtime.getURL("/"));
    if (!fromExtensionPage && !reads.has(parsed.data.action))
      return Promise.resolve({
        error: t("this_action_is_only_available_inside_srsreader"),
      });
    if (parsed.data.action === "closeLookup" && sender.tab?.id)
      void browser.tabs.sendMessage(sender.tab.id, { event: "closeLookup" });

    let warn: ScanWarning | undefined;
    const tabId = sender.tab?.id;
    if (parsed.data.action === "scan" && tabId !== undefined) {
      const target =
        !fromExtensionPage && sender.documentId
          ? { documentId: sender.documentId }
          : { frameId: fromExtensionPage ? 0 : sender.frameId };
      warn = (message, details) => {
        void browser.tabs
          .sendMessage(
            tabId,
            {
              event: "scanWarning",
              message,
              details,
            },
            target,
          )
          .catch(() => logScanWarning(message, details));
      };
    }
    return ready
      .then(() => handle(request, warn, tabId))
      .then(
        (value) => ({ value }),
        (error) => ({
          error: error instanceof Error ? error.message : String(error),
          code:
            error instanceof Error && "code" in error ? error.code : undefined,
        }),
      );
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install")
      void browser.windows.create({
        url: browser.runtime.getURL("/app.html") + "#setup",
        type: "popup",
        width: 760,
        height: 760,
      });
  });
}
