import type { ReadingCoverage } from "@/reader/contracts";
import { i18n, t } from "@/shared/i18n/i18n";
import { browser } from "wxt/browser";

export async function setReaderBadge(
  tabId: number,
  coverage?: ReadingCoverage,
) {
  if (!browser.action?.setBadgeText) return;
  const percent = coverage?.total
    ? Math.round((coverage.unlearned * 100) / coverage.total)
    : null;
  const format = new Intl.NumberFormat(i18n.resolvedLanguage);
  await Promise.all([
    browser.action.setBadgeText({
      tabId,
      text: percent === null ? "" : `${percent}%`,
    }),
    browser.action.setTitle({
      tabId,
      title: coverage?.total
        ? t("reader_badge_unlearned", {
            percent,
            unlearned: format.format(coverage.unlearned),
            total: format.format(coverage.total),
          })
        : "SrsReader",
    }),
  ]);
}
