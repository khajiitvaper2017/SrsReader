import { miningPageUrl } from "@/mining/source";
import { getSettings } from "@/settings/store";
import { t } from "@/shared/i18n/i18n";
import { browser } from "wxt/browser";

const menuId = "minePageWords";

export function updateMiningMenuTitle() {
  return browser.contextMenus
    ?.update(menuId, { title: t("mining_this_page") })
    .catch(() => {});
}

export function registerMiningMenu() {
  const menus = browser.contextMenus;
  if (!menus) return;
  browser.runtime.onInstalled.addListener(() => {
    void getSettings()
      .then(async () => {
        await menus.remove(menuId).catch(() => {});
        menus.create({
          id: menuId,
          title: t("mining_this_page"),
          contexts: ["page", "selection"],
          documentUrlPatterns: ["http://*/*", "https://*/*"],
        });
      })
      .catch(console.warn);
  });
  menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === menuId && tab?.id !== undefined)
      void browser.tabs
        .create({ url: miningPageUrl(tab.id) })
        .catch(console.warn);
  });
}
