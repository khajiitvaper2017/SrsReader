import type { Occurrence } from "@/languages/analysis";
import { wordSegments } from "@/languages/text";
import { makeRange } from "@/reader/blocks";
import type { ReadingCoverage, ScanResult } from "@/reader/contracts";
import { trackReadingCoverage } from "@/reader/coverage";
import type { ReaderHighlights } from "@/reader/highlights";
import type { ScanSpan } from "@/reader/scan";
import type { createScanCache } from "@/reader/scan-cache";
import type { Block, ReaderConfiguration } from "@/reader/types";
import { stateForEncounter, type WordStateUpdate } from "@/vocabulary/state";

function reusableRanges(previous: Block, parts: Block["parts"]) {
  const partsByNode = new Map(parts.map((part) => [part.node, part]));
  const states = new Map(
    previous.spans.map((span) => [span.range, span.state]),
  );
  const reusable = new Map<string, Range>();
  for (const range of previous.ranges) {
    const first = partsByNode.get(range.startContainer as Text);
    const last = partsByNode.get(range.endContainer as Text);
    if (first && last)
      reusable.set(
        JSON.stringify([
          first.start + range.startOffset,
          last.start + range.endOffset,
          states.get(range) || "unparsed",
        ]),
        range,
      );
  }
  return reusable;
}
export function createScanRenderer(
  getSettings: () => ReaderConfiguration,
  highlights: ReaderHighlights,
  parsed: ReturnType<typeof createScanCache>,
  reportCoverage?: (coverage: ReadingCoverage) => void,
) {
  const blocks = new Map<Element, Block>();
  const coverage =
    reportCoverage && trackReadingCoverage(blocks, reportCoverage);
  const wordStates = new Map<string, WordStateUpdate>();
  function deleteBlock(element: Element) {
    const old = blocks.get(element);
    if (!old) return;
    for (const range of old.ranges)
      for (const highlight of highlights.values()) highlight.delete(range);
    blocks.delete(element);
    coverage?.update(element);
  }
  function updateSpanState(span: ScanSpan) {
    const settings = getSettings();
    for (const candidate of span.candidates) {
      const snapshot = wordStates.get(candidate.id);
      if (snapshot)
        Object.assign(
          candidate,
          stateForEncounter(
            snapshot,
            span.encounterKey,
            settings.matureIntervalDays,
            settings.rolloverHour,
          ),
        );
    }
    const candidate = span.candidates[0];
    const state = candidate?.state ?? "unparsed";
    span.state =
      settings.ignoreProperNames &&
      span.properName &&
      (state === "unknown" || state === "unparsed")
        ? "ignored"
        : candidate?.tags.some((tag) => settings.ignoredTags.includes(tag))
          ? "ignored"
          : state;
  }
  function applyParsedTerm(
    term: string,
    candidates: ScanSpan["candidates"],
    language: string,
    encounterKey: string,
  ) {
    const lookupTerm = term.trim();
    const spaces = lookupTerm.match(/\s+/gu) ?? [];
    const escaped = lookupTerm
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/gu, "\\s+");
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{M}\\p{N}_])${escaped}(?![\\p{L}\\p{M}\\p{N}_])`,
      "giu",
    );
    for (const [element, block] of blocks)
      if (block.language === language)
        for (const match of block.text.matchAll(pattern)) {
          const start = match.index;
          const end = start + match[0].length;
          if (
            block.spans.some(
              (span) =>
                span.start < end &&
                span.end > start &&
                (span.occurrence || span.start !== start || span.end !== end),
            )
          )
            continue;
          const index = block.spans.findIndex((span) => span.start >= start);
          const next = block.spans[index];
          const previous = next?.start === start ? next : undefined;
          let gap = 0;
          // Keep the page's capitalization and the dictionary's spacing.
          const matchedTerm = match[0].replace(/\s+/gu, () => spaces[gap++]!);
          if (
            previous?.term === matchedTerm &&
            previous.encounterKey === encounterKey &&
            JSON.stringify(previous.candidates) === JSON.stringify(candidates)
          )
            continue;
          const range = makeRange(block.parts, start, end);
          if (!range) continue;
          block.ranges = block.ranges.filter((old) => {
            if (
              old.compareBoundaryPoints(Range.START_TO_START, range) >= 0 &&
              old.compareBoundaryPoints(Range.END_TO_END, range) <= 0
            ) {
              for (const highlight of highlights.values())
                highlight.delete(old);
              return false;
            }
            return true;
          });
          const span = {
            ...previous,
            start,
            end,
            term: matchedTerm,
            encounterKey,
            ids: candidates.map((candidate) => candidate.id),
            candidates,
            state: candidates[0]!.state,
            range,
          };
          updateSpanState(span);
          if (index < 0) block.spans.push(span);
          else block.spans.splice(index, previous ? 1 : 0, span);
          block.ranges.push(range);
          highlights.get(span.state)!.add(range);
          coverage?.update(element);
        }
  }
  function applyParsedOccurrence(
    occurrence: Occurrence,
    candidates: ScanSpan["candidates"],
    encounterKey: string,
  ) {
    const matches = (span: ScanSpan) =>
      span.occurrence?.key === occurrence.key &&
      span.occurrence.start === occurrence.start &&
      span.occurrence.end === occurrence.end;
    const update = (span: ScanSpan) => {
      span.encounterKey = encounterKey;
      span.candidates = candidates;
      span.ids = candidates.map((candidate) => candidate.id);
      updateSpanState(span);
    };
    for (const result of parsed.values())
      for (const span of result.spans) if (matches(span)) update(span);
    updateHighlights(matches, update);
  }
  function render(
    element: Element,
    text: string,
    parts: Block["parts"],
    result: ScanResult,
  ) {
    const previous = blocks.get(element);
    const reusable = previous?.ranges.length
      ? reusableRanges(previous, parts)
      : undefined;
    const rangeFor = (start: number, end: number, state: ScanSpan["state"]) =>
      reusable?.get(JSON.stringify([start, end, state])) ||
      makeRange(parts, start, end);
    const block: Block = {
      language: result.language,
      text,
      parts,
      spans: [],
      ranges: [],
    };
    blocks.set(element, block);
    for (const value of result.spans) {
      const span = { ...value };
      updateSpanState(span);
      const range = rangeFor(span.start, span.end, span.state);
      if (!range) continue;
      block.spans.push({ ...span, range });
      block.ranges.push(range);
      const highlight = highlights.get(span.state);
      if (!highlight.has(range)) highlight.add(range);
    }
    if (getSettings().wordLoading[block.language] !== "onLookup") {
      let matched = 0;
      for (const segment of wordSegments(text, block.language)) {
        if (!segment.isWordLike) continue;
        while (
          block.spans[matched] &&
          block.spans[matched]!.end <= segment.index
        )
          matched++;
        if (
          block.spans[matched] &&
          block.spans[matched]!.start <= segment.index
        )
          continue;
        const range = rangeFor(
          segment.index,
          segment.index + segment.segment.length,
          "unparsed",
        );
        if (range) {
          block.ranges.push(range);
          const highlight = highlights.get("unparsed");
          if (!highlight.has(range)) highlight.add(range);
        }
      }
    }
    if (previous?.ranges.length) {
      const retained = new Set(block.ranges);
      for (const range of previous.ranges)
        if (!retained.has(range))
          for (const highlight of highlights.values()) highlight.delete(range);
    }
    coverage?.update(element);
  }
  function updateHighlights(
    matches: (span: ScanSpan) => boolean,
    update = updateSpanState,
  ) {
    for (const [element, block] of blocks) {
      let changed = false;
      for (const span of block.spans) {
        if (!matches(span)) continue;
        changed = true;
        const previous = span.state;
        update(span);
        if (span.state === previous) continue;
        highlights.get(previous).delete(span.range);
        highlights.get(span.state).add(span.range);
      }
      if (changed) coverage?.update(element);
    }
  }
  function refreshTags() {
    updateHighlights(() => true);
  }
  function updateWord(id: string, snapshot: WordStateUpdate) {
    wordStates.set(id, snapshot);
    const matches = (span: ScanSpan) => span.ids.includes(id);
    for (const result of parsed.values())
      for (const span of result.spans) if (matches(span)) updateSpanState(span);
    updateHighlights(matches);
  }
  function clear() {
    wordStates.clear();
    for (const element of blocks.keys()) deleteBlock(element);
    coverage?.clear();
  }
  return {
    blocks,
    render,
    deleteBlock,
    clear,
    refreshTags,
    updateWord,
    applyParsedTerm,
    applyParsedOccurrence,
    restoreCoverage: () => coverage?.restore(),
  };
}
