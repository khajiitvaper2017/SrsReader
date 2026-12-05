import { t } from "@/shared/i18n/i18n";
import { browser } from "wxt/browser";
import type { ContentScriptContext } from "wxt/utils/content-script-context";

export const miningTextLimit = 5_000_000;

export type MiningSource = {
  text: string;
  title: string;
  url: string;
};

const readPageAction = "readPageForMining";

export function miningPageUrl(tabId?: number) {
  const query = tabId === undefined ? "" : `?tab=${tabId}`;
  return `${browser.runtime.getURL("/app.html")}#mine${query}`;
}

export function listenForMiningCapture(ctx: ContentScriptContext) {
  if (window !== window.top) return;
  const listener: Parameters<
    typeof browser.runtime.onMessage.addListener
  >[0] = (message, sender, sendResponse) => {
    if (
      message?.action !== readPageAction ||
      sender.id !== browser.runtime.id ||
      !sender.url?.startsWith(browser.runtime.getURL("/"))
    )
      return;
    const text = document.body.innerText;
    sendResponse({
      text: text.slice(0, miningTextLimit + 1),
      title: document.title.trim() || location.hostname,
      url: location.href,
    } satisfies MiningSource);
  };
  browser.runtime.onMessage.addListener(listener);
  ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(listener));
}

export async function captureMiningPage(tabId: number): Promise<MiningSource> {
  try {
    const source = await browser.tabs.sendMessage(
      tabId,
      { action: readPageAction },
      { frameId: 0 },
    );
    if (source) return source;
  } catch {
    // The tab can close or navigate before the extension reads it.
  }
  throw new Error(t("mining_page_unavailable"));
}
