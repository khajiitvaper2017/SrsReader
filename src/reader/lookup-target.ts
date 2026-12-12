import type { ScanSpan } from "@/reader/scan";
import type { Occurrence } from "@/languages/analysis";
import type { LookupPage } from "@/lookup/model";
import { numeralAt, parseNumeral } from "@/languages/numerals";
import { sentenceSegments } from "@/languages/sentences";
import { languageTag, knownLanguage } from "@/languages/detection";
import {
  wordSegments,
  folded,
  germanHyphenatedCompounds,
  germanInitialAbbreviations,
  hasGermanSuspensionHyphen,
  spacedGermanAbbreviation,
} from "@/languages/text";
import { blockSelector, makeRange, selectForLookup } from "@/reader/blocks";
import type {
  Block,
  Pointer,
  ReaderOptions,
  ReaderConfiguration,
} from "@/reader/types";
import type { ReadingContext } from "@/vocabulary/model";

function originalCompound(
  context: ReadingContext,
  part: ScanSpan["compoundPart"],
) {
  if (!part) return;
  const start = context.start - part.before;
  const end = context.end + part.after;
  return {
    context: {
      ...context,
      start,
      end,
      surface: context.sentence.slice(start, end),
    },
    occurrence: part.occurrence,
    term: part.headword ?? context.sentence.slice(start, end),
  };
}

export type LookupTarget = {
  term: string;
  range: Range;
  context: ReadingContext;
  pointerIndex?: number;
  controlLabel?: true;
  requirePhrase?: boolean;
  refineContext?: boolean;
  compound?: LookupPage["compound"];
  occurrence?: Occurrence;
  focusRanges?: Range[];
};

function focusRanges(block: Block, related: ScanSpan["related"], offset = 0) {
  return related?.flatMap(({ start, end }) => {
    const range = makeRange(block.parts, offset + start, offset + end);
    return range ? [range] : [];
  });
}

export function createLookupTargets(
  root: HTMLElement,
  excluded: string,
  options: ReaderOptions,
  getSettings: () => ReaderConfiguration,
  isActive: () => boolean,
  lookupBlock: (element: Element, start: Node, end?: Node) => Block | undefined,
  readingLanguage: (
    language: string | null | undefined,
  ) => string | null | undefined,
) {
  function termContext(
    term: string,
    language: string | undefined,
  ): ReadingContext {
    return {
      language,
      sentence: term,
      surface: term,
      start: 0,
      end: term.length,
      url: options.source?.url || location.href,
      title: options.source?.title || document.title,
      mined: Date.now(),
    };
  }
  function contextFor(
    block: Block,
    span: Pick<ScanSpan, "start" | "end">,
  ): ReadingContext {
    const source = block.parts[0]?.node.parentElement?.closest<HTMLElement>(
      "[data-reading-source-url]",
    );
    const containing = sentenceSegments(block.text, block.language).containing(
      span.start,
    );
    const segment =
      containing && span.end <= containing.index + containing.segment.length
        ? containing
        : undefined;
    const start = segment?.index || 0;
    const sentence = segment?.segment || block.text;
    return {
      language: block.language,
      sentence,
      surface: block.text.slice(span.start, span.end),
      start: span.start - start,
      end: span.end - start,
      url:
        source?.dataset.readingSourceUrl ||
        options.source?.url ||
        location.href,
      title:
        source?.dataset.readingSourceTitle ||
        options.source?.title ||
        document.title,
      mined: Date.now(),
    };
  }
  function wordAtPointer(
    pointer: Pointer | undefined,
  ): LookupTarget | undefined {
    if (!isActive() || !pointer || !(pointer.target instanceof Element)) return;
    const target = pointer.target;
    if (!root.contains(target)) return;
    const select = selectForLookup(target, excluded);
    if (select) {
      const pointedOption = target.closest("option");
      const option =
        pointedOption ??
        (select.multiple || select.size > 1
          ? undefined
          : select.selectedOptions[0]);
      const term = option?.label.trim();
      if (term && /\p{L}/u.test(term)) {
        const range = new Range();
        range.selectNode(pointedOption ?? select);
        return {
          term,
          range,
          controlLabel: true,
          context: termContext(
            term,
            readingLanguage(
              languageTag(option ?? select) ||
                options.language ||
                knownLanguage(term) ||
                getSettings().studyLanguages[0],
            ) ?? undefined,
          ),
        };
      }
      return;
    }
    if (target.closest(excluded)) return;
    const caret = document.caretPositionFromPoint(
      pointer.clientX,
      pointer.clientY,
    );
    const node = caret?.offsetNode;
    const textNode = node?.nodeType === Node.TEXT_NODE ? node : undefined;
    if (textNode?.parentElement?.closest(excluded)) return;
    const element = (textNode?.parentElement || target).closest(blockSelector);
    const block =
      element &&
      lookupBlock(root.contains(element) ? element : root, textNode ?? target);
    if (!block) return;
    const part = block.parts.find((part) => part.node === textNode);
    const containsPointer = (range: Range | undefined) =>
      range &&
      [...range.getClientRects()].some(
        (rect) =>
          // Mouse coordinates can be rounded down while text rectangles are fractional.
          pointer.clientX >= Math.floor(rect.left) &&
          pointer.clientX <= rect.right &&
          pointer.clientY >= Math.floor(rect.top) &&
          pointer.clientY <= rect.bottom,
      );
    let offset = part && caret ? part.start + caret.offset : undefined;
    // A caret can snap past the character the pointer is still over.
    if (
      offset !== undefined &&
      offset > 0 &&
      containsPointer(makeRange(block.parts, offset - 1, offset))
    )
      offset--;
    let span:
      | Pick<
          ScanSpan,
          "start" | "end" | "term" | "occurrence" | "related" | "compoundPart"
        >
      | undefined;
    let hitRange: Range | undefined;
    if (offset !== undefined) {
      const position = offset;
      span = block.spans.find(
        (span) => position >= span.start && position < span.end,
      );
      if (span) {
        const range = makeRange(block.parts, span.start, span.end);
        if (containsPointer(range)) hitRange = range;
        else span = undefined;
      }
      const numeric = numeralAt(block.text, position, block.language);
      if (
        numeric &&
        !(
          span &&
          span.start <= numeric.start &&
          span.end >= numeric.end &&
          (span.start < numeric.start || span.end > numeric.end)
        )
      ) {
        const range = makeRange(block.parts, numeric.start, numeric.end);
        if (containsPointer(range)) {
          const term = block.text.slice(numeric.start, numeric.end);
          const exact =
            span?.start === numeric.start &&
            span.end === numeric.end &&
            span.term === term;
          span = {
            ...numeric,
            term,
            occurrence: exact ? span?.occurrence : undefined,
          };
          hitRange = range;
        }
      }
    }
    // The caret can land outside a phrase or marked compound at its edge.
    span ??= block.spans.find(
      (span) =>
        (/\s/u.test(span.term) ||
          (block.language === "de" && /[-‐‑]/u.test(span.term))) &&
        containsPointer(makeRange(block.parts, span.start, span.end)),
    );
    if (!span && block.language === "de") {
      for (const { 0: written, index: start } of germanInitialAbbreviations(
        block.text,
      )) {
        const end = start + written.length;
        if (containsPointer(makeRange(block.parts, start, end))) {
          span = { start, end, term: spacedGermanAbbreviation(written) };
          break;
        }
      }
    }
    if (!span && block.language === "de" && /[-‐‑]/u.test(block.text)) {
      for (const { 0: term, index: start } of germanHyphenatedCompounds(
        block.text,
      )) {
        if (
          hasGermanSuspensionHyphen(term) &&
          !getSettings().splitGermanCompounds
        )
          continue;
        const end = start + term.length;
        if (containsPointer(makeRange(block.parts, start, end))) {
          span = { start, end, term };
          break;
        }
      }
    }
    let requirePhrase = false;
    if (!span) {
      const segments = wordSegments(block.text, block.language);
      const segment =
        offset === undefined ? undefined : segments.containing(offset);
      if (
        segment?.isWordLike &&
        containsPointer(
          makeRange(
            block.parts,
            segment.index,
            segment.index + segment.segment.length,
          ),
        )
      )
        span = {
          start: segment.index,
          end: segment.index + segment.segment.length,
          term: segment.segment,
        };
      if (!span && getSettings().wordLoading[block.language] === "onLookup") {
        for (const gap of block.text.matchAll(/[^\S\r\n]+/gu)) {
          const start = gap.index;
          const end = start + gap[0].length;
          if (!containsPointer(makeRange(block.parts, start, end))) continue;
          if (
            segments.containing(start - 1)?.isWordLike &&
            segments.containing(end)?.isWordLike
          ) {
            span = { start, end, term: "" };
            requirePhrase = true;
          }
          break;
        }
      }
    }
    if (!span) return;
    if (block.language === "cs" && !span.occurrence && !requirePhrase) {
      const segments = [...wordSegments(block.text, block.language)].filter(
        (segment) => segment.isWordLike,
      );
      const current = segments.find(
        (segment) =>
          segment.index === span!.start &&
          segment.index + segment.segment.length === span!.end,
      );
      const index = current ? segments.indexOf(current) : -1;
      const next = index >= 0 ? segments[index + 1] : undefined;
      const adjacent =
        current &&
        folded(current.segment, "cs") !== "se" &&
        next &&
        folded(next.segment, "cs") === "se" &&
        !block.text
          .slice(current.index + current.segment.length, next.index)
          .trim()
          ? next
          : undefined;
      if (current && adjacent) {
        const start = Math.min(current.index, adjacent.index);
        const end = Math.max(
          current.index + current.segment.length,
          adjacent.index + adjacent.segment.length,
        );
        span = { start, end, term: block.text.slice(start, end) };
        hitRange = undefined;
      }
    }
    const range = hitRange ?? makeRange(block.parts, span.start, span.end);
    if (!range || (!hitRange && !containsPointer(range))) return;
    const context = contextFor(block, span);
    return {
      term: span.term,
      range,
      context,
      pointerIndex: offset === undefined ? undefined : offset - span.start,
      requirePhrase,
      compound: originalCompound(context, span.compoundPart),
      occurrence: span.occurrence,
      focusRanges: focusRanges(block, span.related),
    };
  }
  function selectedWord(): LookupTarget | undefined {
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const selected = selection.toString();
    const term = selected.trim();
    if (!term || selected.length > 1000) return;
    const range = selection.getRangeAt(0).cloneRange();
    if (
      !root.contains(range.startContainer) ||
      !root.contains(range.endContainer) ||
      range.startContainer.parentElement?.closest(excluded) ||
      range.endContainer.parentElement?.closest(excluded)
    )
      return;
    const element = range.startContainer.parentElement?.closest(blockSelector);
    const block =
      element &&
      lookupBlock(
        root.contains(element) ? element : root,
        range.startContainer,
        range.endContainer,
      );
    const first = block?.parts.find(
      (part) => part.node === range.startContainer,
    );
    const last = block?.parts.find((part) => part.node === range.endContainer);
    const context =
      block && first && last
        ? contextFor(block, {
            start: first.start + range.startOffset,
            end: last.start + range.endOffset,
          })
        : termContext(
            term,
            block?.language ||
              options.language ||
              knownLanguage(term) ||
              languageTag(range.startContainer.parentElement!) ||
              getSettings().studyLanguages[0],
          );
    const span =
      block && first && last
        ? block.spans.find(
            (span) =>
              span.start === first.start + range.startOffset &&
              span.end === last.start + range.endOffset,
          )
        : undefined;
    return {
      term: span?.term ?? term,
      range,
      context,
      compound: originalCompound(context, span?.compoundPart),
      occurrence: span?.occurrence,
      focusRanges: block ? focusRanges(block, span?.related) : undefined,
    };
  }

  return { wordAtPointer, selectedWord };
}

export function resolveLookupTarget(
  word: LookupTarget,
  block: Block,
  offset: number,
  spans: ScanSpan[],
) {
  const { context, range } = word;
  const fallback = word.requirePhrase ? undefined : word;
  const pointerIndex = word.pointerIndex;
  if (context.language && parseNumeral(word.term, context.language)) {
    const exact = spans.find(
      (span) =>
        span.start === context.start &&
        span.end === context.end &&
        span.term === word.term &&
        context.surface === word.term,
    );
    return fallback && { ...fallback, occurrence: exact?.occurrence };
  }
  const span =
    (pointerIndex === undefined
      ? undefined
      : spans.find(
          (span) =>
            span.compoundPart &&
            span.start >= context.start &&
            span.end <= context.end &&
            span.start <= context.start + pointerIndex &&
            span.end > context.start + pointerIndex,
        )) ||
    spans.find(
      (span) =>
        span.start <= context.start &&
        span.end >= context.end &&
        (!word.requirePhrase ||
          (span.ids.length > 0 &&
            span.start < context.start &&
            span.end > context.end)),
    ) ||
    spans.find(
      (span) =>
        span.start === context.start &&
        span.related?.some(({ end }) => end === context.end),
    );
  if (!span) return fallback;
  const nextContext = {
    ...context,
    surface: context.sentence.slice(span.start, span.end),
    start: span.start,
    end: span.end,
  };
  return {
    term: span.term,
    range:
      makeRange(block.parts, offset + span.start, offset + span.end) || range,
    context: nextContext,
    compound: originalCompound(nextContext, span.compoundPart),
    occurrence: span.occurrence,
    focusRanges: focusRanges(block, span.related, offset),
  };
}
