export function createScanScheduler(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;

  function cancel() {
    clearTimeout(timer);
    if (idle !== undefined) cancelIdleCallback(idle);
    timer = undefined;
    idle = undefined;
  }

  function schedule(background: boolean) {
    if (!background && idle !== undefined) {
      cancelIdleCallback(idle);
      idle = undefined;
    }
    if (timer !== undefined || idle !== undefined) return;
    if (background)
      idle = requestIdleCallback(() => {
        idle = undefined;
        run();
      });
    else
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, 0);
  }

  return { schedule, cancel };
}

// A rejected worker request has no result or retryAt. Give each failed
// block one delayed retry, batching failures behind a single timer.
export function createScanRetries(
  requeue: (blocks: ReadonlyMap<Element, string>) => void,
) {
  const pending = new Map<Element, string>();
  let attempted = new WeakMap<Element, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  return {
    retry(element: Element, text: string) {
      if (attempted.get(element) === text) return;
      pending.set(element, text);
      timer ??= setTimeout(() => {
        timer = undefined;
        for (const [element, text] of pending) attempted.set(element, text);
        requeue(pending);
        pending.clear();
      }, 1000);
    },
    forget(element: Element) {
      pending.delete(element);
      attempted.delete(element);
    },
    clear() {
      clearTimeout(timer);
      timer = undefined;
      pending.clear();
      attempted = new WeakMap();
    },
  };
}
