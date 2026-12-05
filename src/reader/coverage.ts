import type { ReadingCoverage } from "@/reader/contracts";
import type { Block } from "@/reader/types";

export function trackReadingCoverage(
  blocks: ReadonlyMap<Element, Block>,
  report: (coverage: ReadingCoverage) => void,
) {
  const counts = new Map<Element, ReadingCoverage>();
  const changed = new Set<Element>();
  let total = 0;
  let unlearned = 0;
  let previous: ReadingCoverage | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publish() {
    timer = undefined;
    for (const element of changed) {
      const old = counts.get(element);
      if (old) {
        total -= old.total;
        unlearned -= old.unlearned;
      }
      const block = blocks.get(element);
      if (!block) {
        counts.delete(element);
        continue;
      }
      const next = { total: 0, unlearned: 0 };
      for (const span of block.spans) {
        if (
          span.state === "ignored" ||
          span.state === "unparsed" ||
          span.state === "suspended"
        )
          continue;
        next.total++;
        if (span.candidates[0]?.unlearned) next.unlearned++;
      }
      counts.set(element, next);
      total += next.total;
      unlearned += next.unlearned;
    }
    changed.clear();
    if (previous?.total === total && previous.unlearned === unlearned) return;
    previous = { total, unlearned };
    report(previous);
  }

  return {
    update(element: Element) {
      changed.add(element);
      timer ??= setTimeout(publish, 200);
    },
    clear() {
      clearTimeout(timer);
      counts.clear();
      changed.clear();
      total = 0;
      unlearned = 0;
      publish();
    },
    restore() {
      clearTimeout(timer);
      previous = undefined;
      publish();
    },
  };
}
