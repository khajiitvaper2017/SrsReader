import { dictionariesClient } from "@/dictionaries/client";
import { sentenceSegments } from "@/languages/sentences";
import {
  detectLanguages,
  languageSample,
  languageTag,
  knownLanguage,
} from "@/languages/detection";
import type { ReadingCoverage, ScanResult } from "@/reader/contracts";
import {
  createLookupTargets,
  resolveLookupTarget,
  type LookupTarget,
} from "@/reader/lookup-target";
import { createScanRenderer } from "@/reader/scan-renderer";
import {
  asbplayerSubtitleLanguages,
  asbplayerSubtitleTrack,
  isAsbplayerSource,
} from "@/reader/asbplayer";
import { createScanCache } from "@/reader/scan-cache";
import { blockSelector, createBlockReader } from "@/reader/blocks";
import { readerClient } from "@/reader/client";
import type { ReaderHighlights } from "@/reader/highlights";
import {
  createScanRetries,
  createScanScheduler,
} from "@/reader/scan-scheduler";
import type {
  Block,
  ReaderOptions,
  ReaderConfiguration as Settings,
} from "@/reader/types";
export function createScanner(
  root: HTMLElement,
  excluded: string,
  options: ReaderOptions,
  getSettings: () => Settings,
  isActive: () => boolean,
  highlights: ReaderHighlights,
  reportCoverage?: (coverage: ReadingCoverage) => void,
) {
  const queued = new Set<Element>();
  const website = !options.onLookup && options.scope !== "extensionPages";
  const visible = new Set<Element>();
  const observed = new Set<Element>();
  const textVisibility = new Map<
    Element,
    { block: Element; visible: boolean }
  >();
  const encoder = new TextEncoder();
  let viewport: IntersectionObserver | undefined;
  let starting = website;
  let firstVisibleBatch = true;
  let firstVisible = true;
  const { matchesLanguage, readBlock } = createBlockReader(
    root,
    excluded,
    getSettings,
  );
  let scanning = false;
  let generation = 0;
  let session = crypto.randomUUID();
  // Live highlights can contain just one lookup. Cache only scan results.
  const parsed = createScanCache();
  const renderer = createScanRenderer(
    getSettings,
    highlights,
    parsed,
    reportCoverage,
  );
  const { blocks, render } = renderer;
  const targets = createLookupTargets(
    root,
    excluded,
    options,
    getSettings,
    isActive,
    lookupBlock,
    readingLanguage,
  );
  const scanScheduler = createScanScheduler(() => void drain());
  const failedScans = createScanRetries((pending) => {
    if (!isActive()) return;
    for (const [element, text] of pending)
      if (
        element.isConnected &&
        !queued.has(element) &&
        readBlock(element).text === text
      )
        queued.add(element);
    schedule();
  });
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;
  let queuedAt: number | undefined;
  function newProfile() {
    return {
      started: queuedAt ?? performance.now(),
      batches: 0,
      blocks: 0,
      bytes: 0,
      readerCacheHits: 0,
      failedGroups: 0,
      queueMs: 0,
      readBlocksMs: 0,
      detectionMs: 0,
      requestWallMs: 0,
      highlightMs: 0,
      firstVisibleSinceNavigationMs: undefined as number | undefined,
      worker: new Map<string, number>(),
    };
  }
  let profile: ReturnType<typeof newProfile> | undefined;
  let pageLanguage: string | null | undefined;

  function declaredLanguage(node: Node) {
    const marked = (
      node instanceof Element ? node : node.parentElement
    )?.closest("[lang],[data-reading-language]");
    return marked &&
      root.contains(marked) &&
      (marked !== root || marked.hasAttribute("data-reading-language"))
      ? languageTag(marked)
      : null;
  }
  function readingLanguage(language: string | null | undefined) {
    const studied = getSettings().studyLanguages;
    if (language === "no" && !studied.includes("no") && studied.includes("nb"))
      return "nb";
    if (language === "nb" && !studied.includes("nb") && studied.includes("no"))
      return "no";
    return language;
  }

  // Lookup must also work before scanning finishes, on unknown pages, and when
  // automatic popup scanning is off. These snapshots do not create highlights.
  function lookupBlock(
    element: Element,
    start: Node,
    end = start,
  ): Block | undefined {
    if (!root.contains(element)) return;
    const declared = declaredLanguage(start);
    const previous = blocks.get(element);
    if (
      previous &&
      !queued.has(element) &&
      (!declared || declared === previous.language) &&
      [start, end].every((node) =>
        previous.parts.some((part) => part.node === node),
      )
    )
      return previous;
    const { text, parts } = readBlock(element, true);
    if (!text.trim() || !parts.length) return;
    if (
      previous?.text === text &&
      (!declared || declared === previous.language)
    )
      return { ...previous, parts };
    const guessed = knownLanguage(text);
    if (
      !declared &&
      !guessed &&
      !options.language &&
      !website &&
      pageLanguage === undefined
    )
      pageLanguage = knownLanguage(root.innerText);
    const language = readingLanguage(
      declared ||
        guessed ||
        options.language ||
        pageLanguage ||
        languageTag(element) ||
        getSettings().studyLanguages[0],
    );
    if (!language) return;
    return { language, text, parts, spans: [], ranges: [] };
  }
  function deleteBlock(element: Element) {
    failedScans.forget(element);
    renderer.deleteBlock(element);
  }
  function queueBlock(element: Element, rebuildRanges = false) {
    if (element.closest(excluded)) return false;
    const previous = blocks.get(element);
    if (previous) {
      const { text, parts } = readBlock(element);
      if (text === previous.text) {
        if (
          rebuildRanges ||
          parts.length !== previous.parts.length ||
          parts.some((part, index) => {
            const old = previous.parts[index]!;
            return (
              part.node !== old.node ||
              part.start !== old.start ||
              part.end !== old.end
            );
          })
        )
          render(element, text, parts, previous);
        return false;
      }
      let prefix = 0;
      while (
        prefix < text.length &&
        prefix < previous.text.length &&
        text[prefix] === previous.text[prefix]
      )
        prefix++;
      let suffix = 0;
      while (
        suffix < text.length - prefix &&
        suffix < previous.text.length - prefix &&
        text[text.length - suffix - 1] ===
          previous.text[previous.text.length - suffix - 1]
      )
        suffix++;
      const shift = text.length - previous.text.length;
      const spans = previous.spans.flatMap((span) => {
        const start = span.start - (span.compoundPart?.before ?? 0);
        const end = span.end + (span.compoundPart?.after ?? 0);
        const offset =
          end <= prefix
            ? 0
            : start >= previous.text.length - suffix
              ? shift
              : undefined;
        return offset === undefined
          ? []
          : [
              {
                ...span,
                start: span.start + offset,
                end: span.end + offset,
                occurrence: undefined,
                related: undefined,
                compoundPart: span.compoundPart && {
                  ...span.compoundPart,
                  occurrence: undefined,
                },
              },
            ];
      });
      render(element, text, parts, { language: previous.language, spans });
    }
    failedScans.forget(element);
    queued.add(element);
    if (viewport && !observed.has(element) && !isAsbplayerSource(element)) {
      observed.add(element);
      viewport.observe(element);
    }
    return true;
  }
  function trackVisibility(parent: Element, block: Element) {
    if (textVisibility.get(parent)?.block !== block)
      textVisibility.set(parent, {
        block,
        visible:
          !parent.matches("details:not([open])") &&
          parent.checkVisibility({ checkVisibilityCSS: true }),
      });
  }
  function collectBlocks(element: Element, candidates: Set<Element>) {
    if (
      !isActive() ||
      (options.onLookup && !getSettings().scanPopups) ||
      element.closest(excluded)
    )
      return;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (
        !parent ||
        !node.textContent?.trim() ||
        parent.closest(excluded) ||
        !matchesLanguage(parent)
      )
        continue;
      const block = parent.closest(blockSelector);
      if (block) {
        trackVisibility(parent, block);
        candidates.add(block);
      }
    }
  }
  function collect(element: Element) {
    const candidates = new Set<Element>();
    collectBlocks(element, candidates);
    let changed = false;
    for (const block of candidates) changed = queueBlock(block) || changed;
    if (changed) schedule();
  }
  function schedule() {
    if (scanning || !queued.size || (starting && website)) return;
    let background = website;
    for (const element of visible)
      if (queued.has(element)) {
        background = false;
        break;
      }
    queuedAt ??= performance.now();
    scanScheduler.schedule(background);
  }
  function applyScanResult(
    id: string,
    text: string,
    result: ScanResult,
    target?: Element,
  ) {
    if (id !== session || !isActive()) return;
    const key = scanKey(result.language, text);
    if (!target && JSON.stringify(parsed.get(key)) === JSON.stringify(result))
      return;
    parsed.set(key, result);
    if (result.retryAt) scheduleRetry();
    const targets = target ? [[target, blocks.get(target)] as const] : blocks;
    for (const [element, block] of targets) {
      if (
        !block ||
        block.language !== result.language ||
        !block.text.includes(text)
      )
        continue;
      const current = readBlock(element);
      if (!element.isConnected || current.text !== block.text) continue;
      if (block.text === text) {
        render(element, text, current.parts, result);
        continue;
      }
      const sentences = [
        ...sentenceSegments(block.text, block.language),
      ].filter((sentence) => sentence.segment === text);
      if (!sentences.length) continue;
      const spans = block.spans
        .filter((span) =>
          sentences.every(
            ({ index }) =>
              span.end <= index || span.start >= index + text.length,
          ),
        )
        .map(({ range: _range, ...span }) => span);
      for (const { index } of sentences)
        spans.push(
          ...result.spans.map((span) => ({
            ...span,
            start: span.start + index,
            end: span.end + index,
            related: span.related?.map(({ start, end }) => ({
              start: start + index,
              end: end + index,
            })),
          })),
        );
      spans.sort((a, b) => a.start - b.start);
      render(element, block.text, current.parts, {
        language: block.language,
        spans,
      });
    }
  }
  function scanKey(language: string, text: string) {
    return JSON.stringify([language, text]);
  }
  function scheduleRetry() {
    clearTimeout(retryTimer);
    if (!parsed.retries.size) return;
    let next = Infinity;
    for (const time of parsed.retries.values()) next = Math.min(next, time);
    retryTimer = setTimeout(
      () => {
        const now = Date.now();
        const expired = new Set<string>();
        for (const [key, time] of parsed.retries) {
          if (time > now) continue;
          expired.add(key);
          parsed.delete(key);
        }
        for (const [element, block] of blocks)
          if (expired.has(scanKey(block.language, block.text)))
            queued.add(element);
        scheduleRetry();
        schedule();
      },
      Math.max(0, next - Date.now()),
    );
  }
  async function drain() {
    if (scanning || !isActive() || !queued.size) return;
    scanning = true;
    const version = generation;
    const started = performance.now();
    profile ??= newProfile();
    const stats = profile;
    stats.batches++;
    stats.queueMs += queuedAt === undefined ? 0 : started - queuedAt;
    queuedAt = undefined;
    const current = () => generation === version && isActive();
    const snapshots: {
      element: Element;
      text: string;
      declared: string | null;
      subtitleTrack: string | null | undefined;
    }[] = [];
    try {
      const inView = [...queued].filter((element) => visible.has(element));
      const prioritize = inView.length > 0;
      // Parse a subtitle file in one go, so its lines are ready before they show.
      const subtitles =
        website && !prioritize ? [...queued].filter(isAsbplayerSource) : [];
      const candidates = prioritize
        ? inView
        : subtitles.length
          ? subtitles
          : queued;
      const blockLimit = subtitles.length
        ? Infinity
        : website && prioritize && firstVisibleBatch
          ? 1
          : 8;
      const byteLimit = (subtitles.length ? 64 : 8) * 1024;
      let bytes = 0;
      for (const element of candidates) {
        if (!element.isConnected) {
          queued.delete(element);
          deleteBlock(element);
          continue;
        }
        const { text, parts } = readBlock(element);
        if (!text.trim()) {
          queued.delete(element);
          deleteBlock(element);
          continue;
        }
        const size = encoder.encode(text).length;
        if (snapshots.length && bytes + size > byteLimit) break;
        queued.delete(element);
        bytes += size;
        const declared = declaredLanguage(element);
        const subtitleTrack = website
          ? asbplayerSubtitleTrack(
              parts.find(({ node }) => node.data.trim())?.node.parentElement,
            )
          : undefined;
        snapshots.push({ element, text, declared, subtitleTrack });
        if (snapshots.length >= blockLimit) break;
      }

      const detectionStarted = performance.now();
      stats.readBlocksMs += detectionStarted - started;
      stats.blocks += snapshots.length;
      stats.bytes += bytes;
      const unmarked = snapshots.filter((snapshot) => !snapshot.declared);
      const fallback = options.language || languageTag(root);
      const detectPage =
        !fallback && pageLanguage === undefined && unmarked.length > 0;
      const detected = await detectLanguages([
        ...(detectPage
          ? [
              languageSample(
                unmarked.map(({ text }) => languageSample(text)).join("\n"),
              ),
            ]
          : []),
        ...unmarked.map(({ text }) => text),
      ]);
      if (!current()) return;
      if (detectPage) pageLanguage = detected.shift() ?? null;
      const subtitleLanguages = unmarked.some(
        ({ subtitleTrack }, index) => subtitleTrack != null && !detected[index],
      )
        ? await asbplayerSubtitleLanguages()
        : undefined;
      if (!current()) return;
      stats.detectionMs += performance.now() - detectionStarted;

      const preferences = getSettings();
      const groups = new Map<string, Map<string, Element[]>>();
      const subtitleKeys = new Set<string>();
      function paint(element: Element, text: string, result: ScanResult) {
        if (
          !element.isConnected ||
          queued.has(element) ||
          isAsbplayerSource(element)
        )
          return;
        const snapshot = readBlock(element);
        if (snapshot.text !== text) {
          queueBlock(element);
          return;
        }
        const paintStarted = performance.now();
        render(element, text, snapshot.parts, result);
        stats.highlightMs += performance.now() - paintStarted;
        if (
          firstVisible &&
          visible.has(element) &&
          result.spans.length &&
          getSettings().wordColorsEnabled
        ) {
          firstVisible = false;
          stats.firstVisibleSinceNavigationMs = Math.round(performance.now());
        }
      }
      for (const { element, text, declared, subtitleTrack } of snapshots) {
        const language = readingLanguage(
          declared ||
            detected.shift() ||
            (subtitleTrack != null
              ? subtitleLanguages?.get(subtitleTrack)
              : undefined) ||
            fallback ||
            pageLanguage,
        );
        if (!element.isConnected || queued.has(element)) continue;
        if (!language || !preferences.studyLanguages.includes(language)) {
          deleteBlock(element);
          continue;
        }
        if (prioritize) firstVisibleBatch = false;
        const key = scanKey(language, text);
        if (subtitleTrack != null) subtitleKeys.add(key);
        const hit = parsed.get(key);
        if (hit && (!hit.retryAt || hit.retryAt > Date.now())) {
          stats.readerCacheHits++;
          paint(element, text, hit);
          continue;
        }
        if (
          blocks.get(element)?.text !== text ||
          blocks.get(element)?.language !== language
        )
          paint(element, text, { language, spans: [] });
        if (
          queued.has(element) ||
          preferences.wordLoading[language] === "onLookup"
        )
          continue;
        parsed.delete(key);
        const texts = groups.get(language) ?? new Map<string, Element[]>();
        const elements = texts.get(text) ?? [];
        elements.push(element);
        texts.set(text, elements);
        groups.set(language, texts);
      }

      const dispatchStarted = performance.now();
      const highlightsBeforeDispatch = stats.highlightMs;
      const requests = Promise.all(
        [...groups].map(async ([language, texts]) => {
          try {
            const missing = [...texts.keys()];
            const { results, timing } = await readerClient({
              action: "scan",
              lookup: false,
              session,
              language,
              texts: missing,
            });
            if (!current()) return;
            if (timing)
              for (const [metric, value] of Object.entries(timing))
                stats.worker.set(
                  metric,
                  (stats.worker.get(metric) ?? 0) + value,
                );
            for (const [index, text] of missing.entries()) {
              const key = scanKey(language, text);
              const result = parsed.get(key) ?? results[index]!;
              parsed.set(key, result, subtitleKeys.has(key));
              for (const element of texts.get(text)!)
                paint(element, text, result);
            }
          } catch (error) {
            if (!current()) return;
            for (const [text, elements] of texts)
              for (const element of elements) failedScans.retry(element, text);
            stats.failedGroups++;
            console.warn("SrsReader: scan request failed", { language, error });
          }
        }),
      );
      // Lines on screen must not wait until the whole file is parsed.
      if (subtitles.length)
        void requests.then(() => {
          if (current()) scheduleRetry();
        });
      else await requests;
      if (groups.size)
        stats.requestWallMs +=
          performance.now() -
          dispatchStarted -
          (stats.highlightMs - highlightsBeforeDispatch);
      if (current()) scheduleRetry();
    } catch (error) {
      if (current())
        for (const { element, text } of snapshots)
          failedScans.retry(element, text);
      stats.failedGroups++;
      console.warn("SrsReader: scan failed", error);
    } finally {
      if (current() && !queued.size) {
        const { started, worker, ...measurements } = stats;
        console.log("[SrsReader] Scan summary", {
          context: website ? "website" : "popup",
          wallMs: Math.round(performance.now() - started),
          ...Object.fromEntries(
            Object.entries(measurements).map(([name, value]) => [
              name,
              value === undefined ? null : Math.round(value),
            ]),
          ),
          workerTotals: Object.fromEntries(
            [...worker].map(([name, value]) => [name, Math.round(value)]),
          ),
        });
        profile = undefined;
      }
      scanning = false;
      schedule();
    }
  }
  async function prepareLookup(
    word: LookupTarget,
  ): Promise<LookupTarget | undefined> {
    const { context, range } = word;
    const fallback = word.requirePhrase ? undefined : word;
    if (word.controlLabel && context.language) return fallback;
    // A German word inside an English definition is still a German word.
    const languages = [
      ...new Set([options.language, ...getSettings().studyLanguages]),
    ].filter((language) => language !== undefined);
    if (!context.language || !languages.includes(context.language)) {
      if (word.requirePhrase) return;
      // With one study language there is nothing to disambiguate. The
      // popup will perform the actual dictionary lookup.
      const matches =
        languages.length === 1
          ? []
          : await Promise.all(
              languages.map((language) =>
                dictionariesClient({
                  action: "lookup",
                  language,
                  term: word.term,
                  localOnly: true,
                }),
              ),
            );
      const index = matches.findIndex((result) => result.words.length > 0);
      const language = languages[index < 0 ? 0 : index]!;
      return {
        ...word,
        context: {
          ...context,
          language,
        },
        occurrence: undefined,
        refineContext:
          !word.compound && getSettings().wordLoading[language] !== "onLookup",
      };
    }
    if (!context.language || word.occurrence || word.compound) return fallback;
    const parent = range.startContainer.parentElement?.closest(blockSelector);
    const element = parent && root.contains(parent) ? parent : root;
    const key = scanKey(context.language, context.sentence);
    let ready = parsed.get(key);
    if (
      getSettings().wordLoading[context.language] !== "onLookup" &&
      !(context.language === "de" && getSettings().splitGermanCompounds)
    ) {
      const block = blocks.get(element);
      const scanned =
        ready ??
        (block && !queued.has(element)
          ? parsed.get(scanKey(context.language, block.text))
          : undefined);
      return fallback && { ...fallback, refineContext: !scanned };
    }
    const block = lookupBlock(
      element,
      range.startContainer,
      range.endContainer,
    );
    const first = block?.parts.find(
      (part) => part.node === range.startContainer,
    );
    if (!block || !first) return fallback;
    const offset = first.start + range.startOffset - context.start;
    if (!ready && !queued.has(element)) {
      const scanned = parsed.get(scanKey(context.language, block.text));
      if (scanned)
        ready = {
          ...scanned,
          spans: scanned.spans
            .filter(
              (span) =>
                span.start >= offset &&
                span.end <= offset + context.sentence.length,
            )
            .map((span) => ({
              ...span,
              start: span.start - offset,
              end: span.end - offset,
              related: span.related?.map(({ start, end }) => ({
                start: start - offset,
                end: end - offset,
              })),
            })),
        };
    }
    if (blocks.get(element) !== block)
      render(element, block.text, block.parts, block);
    const id = session;
    if (ready?.retryAt && ready.retryAt <= Date.now()) {
      parsed.delete(key);
      ready = undefined;
    }
    if (ready) applyScanResult(id, context.sentence, ready, element);
    else {
      const {
        results: [result],
      } = await readerClient({
        action: "scan",
        lookup: true,
        session: id,
        language: context.language,
        texts: [context.sentence],
      });
      if (session !== id || readBlock(element).text !== block.text)
        return fallback;
      ready = parsed.get(key) ?? result!;
      applyScanResult(id, context.sentence, ready);
    }
    return resolveLookupTarget(word, block, offset, ready.spans);
  }
  function clear() {
    generation++;
    pageLanguage = undefined;
    session = crypto.randomUUID();
    observer?.disconnect();
    scanScheduler.cancel();
    failedScans.clear();
    clearTimeout(retryTimer);
    queuedAt = undefined;
    profile = undefined;
    parsed.clear();
    viewport?.disconnect();
    viewport = undefined;
    observed.clear();
    visible.clear();
    textVisibility.clear();
    starting = website;
    firstVisibleBatch = true;
    firstVisible = true;
    queued.clear();
    renderer.clear();
  }
  function reset() {
    clear();
    if (!isActive() || (options.onLookup && !getSettings().scanPopups)) return;
    if (website) {
      const version = generation;
      viewport = new IntersectionObserver((entries) => {
        if (version !== generation) return;
        let scanVisible = false;
        for (const entry of entries)
          if (entry.isIntersecting) {
            visible.add(entry.target);
            if (!blocks.has(entry.target)) queueBlock(entry.target);
            scanVisible ||= queued.has(entry.target);
          } else visible.delete(entry.target);
        if (starting || scanVisible) {
          starting = false;
          schedule();
        }
      });
    }
    observer = new MutationObserver((records) => {
      const candidates = new Set<Element>();
      const subtrees = new Set<Element>();
      const visibilitySubtrees = new Set<Element>();
      const rebuildRanges = new Set<Element>();
      let removed = false;
      for (const record of records) {
        const element =
          record.target instanceof Element
            ? record.target
            : record.target.parentElement;
        if (element?.closest("[data-srs-reader]")) continue;
        if (element && record.type === "attributes") {
          if (
            record.attributeName === "class" ||
            record.attributeName === "style" ||
            record.attributeName === "open"
          ) {
            visibilitySubtrees.add(element);
            continue;
          }
          for (const block of blocks.keys())
            if (element === block || element.contains(block)) {
              if (
                record.attributeName === "lang" ||
                record.attributeName === "data-reading-language"
              )
                queued.add(block);
              else candidates.add(block);
            }
          subtrees.add(element);
          continue;
        }
        if (element) {
          const block = element.closest(blockSelector);
          if (block && (blocks.has(block) || record.type === "characterData")) {
            if (record.type === "characterData")
              trackVisibility(element, block);
            candidates.add(block);
            if (record.type === "characterData") rebuildRanges.add(block);
          }
        }
        for (const added of record.addedNodes)
          if (added instanceof Element) subtrees.add(added);
          else {
            const parent = added.parentElement;
            const block = parent?.closest(blockSelector);
            if (parent && block) {
              trackVisibility(parent, block);
              candidates.add(block);
            }
          }
        removed ||= record.removedNodes.length > 0;
      }
      for (const element of subtrees) collectBlocks(element, candidates);
      for (const element of visibilitySubtrees) {
        let ancestor = element.parentElement;
        while (ancestor && !visibilitySubtrees.has(ancestor))
          ancestor = ancestor.parentElement;
        if (ancestor) continue;
        const walker = document.createTreeWalker(
          element,
          NodeFilter.SHOW_ELEMENT,
          {
            acceptNode: (node) =>
              (node as Element).hasAttribute("data-srs-reader")
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT,
          },
        );
        let parent: Element | null = element;
        do {
          const previous = textVisibility.get(parent);
          if (!previous) continue;
          const visible =
            !parent.matches("details:not([open])") &&
            parent.checkVisibility({ checkVisibilityCSS: true });
          if (visible === previous.visible) continue;
          previous.visible = visible;
          candidates.add(previous.block);
        } while ((parent = walker.nextNode() as Element | null));
      }
      for (const block of candidates)
        if (root.contains(block)) queueBlock(block, rebuildRanges.has(block));
      if (queued.size) schedule();
      if (removed) {
        for (const element of textVisibility.keys())
          if (!root.contains(element)) textVisibility.delete(element);
        for (const element of blocks.keys())
          if (!element.isConnected) deleteBlock(element);
        for (const element of observed)
          if (!element.isConnected) {
            viewport?.unobserve(element);
            observed.delete(element);
            visible.delete(element);
            queued.delete(element);
          }
      }
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "lang",
        "data-reading-language",
        "hidden",
        "aria-hidden",
        "class",
        "style",
        "open",
      ],
    });
    if (root === document.body)
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["lang", "class", "style", "hidden", "aria-hidden"],
      });
    collect(root);
    if (!queued.size) starting = false;
  }
  return {
    collect,
    ...targets,
    prepareLookup,
    reset,
    refreshTags: renderer.refreshTags,
    restoreCoverage: renderer.restoreCoverage,
    updateWord: renderer.updateWord,
    applyParsedTerm: renderer.applyParsedTerm,
    applyParsedOccurrence: renderer.applyParsedOccurrence,
    applyScanResult,
    dispose: clear,
  };
}
export type ReaderScanner = ReturnType<typeof createScanner>;
