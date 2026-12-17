import type { Part, ReaderConfiguration as Settings } from "@/reader/types";
import { languageTag } from "@/languages/detection";
import {
  asbplayerSentenceContext,
  isAsbplayerSource,
} from "@/reader/asbplayer";

export const blockSelector =
  "p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,pre,figcaption,div,section,article,main,body";
export const excludedSelector =
  'script,style,noscript,textarea,input,select,button,nav,[role="menu"],[role="menubar"],[role="toolbar"],[role="navigation"],[role="button"],[role="slider"],[role="progressbar"],[role="scrollbar"],[role="alert"],code,[contenteditable]:not([contenteditable="false"]),[aria-hidden="true"],[data-srs-reader],sup[rel~="dc:references"],sup[id^="cite_ref-"]';

export function selectForLookup(target: EventTarget | null, excluded: string) {
  const select = target instanceof Element && target.closest("select");
  if (
    select &&
    !select.closest('[data-srs-reader],[aria-hidden="true"]') &&
    !select.parentElement?.closest(excluded)
  )
    return select;
}
function partAt(parts: Part[], offset: number) {
  let low = 0;
  let high = parts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (parts[middle]!.end <= offset) low = middle + 1;
    else high = middle;
  }
  const part = parts[low];
  return part && part.start <= offset ? part : undefined;
}

export function makeRange(parts: Part[], start: number, end: number) {
  const first = partAt(parts, start);
  const last = partAt(parts, end - 1);
  if (!first || !last || !first.node.isConnected || !last.node.isConnected)
    return;
  const range = new Range();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}
export function createBlockReader(
  root: HTMLElement,
  excluded: string,
  getSettings: () => Settings,
) {
  function matchesLanguage(element: Element) {
    const marked = element.closest("[lang],[data-reading-language]");
    if (!marked || !root.contains(marked)) return true;
    const language = languageTag(marked);
    return !language || getSettings().studyLanguages.includes(language);
  }
  function readBlock(
    element: Element,
    includeOtherLanguages = false,
  ): { text: string; parts: Part[] } {
    if (!element.matches(blockSelector)) return { text: "", parts: [] };
    const walker = document.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    );
    // The hidden subtitle source is read ahead of playback.
    const source = isAsbplayerSource(element);
    let text = "";
    const parts: Part[] = [];
    const layoutContainers = new WeakMap<Element, Element>();
    const textContainers = new WeakMap<Element, Element | null>();
    function layoutContainer(parent: Element): Element {
      const cached = layoutContainers.get(parent);
      if (cached) return cached;
      const container =
        parent === element ||
        !["inline", "contents"].includes(getComputedStyle(parent).display)
          ? parent
          : layoutContainer(parent.parentElement!);
      layoutContainers.set(parent, container);
      return container;
    }
    function afterBlock() {
      while (walker.currentNode !== element) {
        const sibling = walker.nextSibling();
        if (sibling) return sibling;
        walker.parentNode();
      }
      return null;
    }
    let previousContainer: Element | undefined;
    for (let node = walker.nextNode(); node;) {
      const nestedBlock =
        node instanceof Element && node.matches(blockSelector);
      const next = nestedBlock ? afterBlock() : walker.nextNode();
      if (node instanceof Element) {
        if (node.tagName === "BR") text += "\n";
        else if (nestedBlock && text && !text.endsWith("\u2029"))
          text += "\u2029";
        node = next;
        continue;
      }
      const parent = node.parentElement;
      const textNode = node as Text;
      node = next;
      if (!parent) continue;
      let container = textContainers.get(parent);
      if (container === undefined) {
        container =
          parent.closest(excluded) ||
          (!includeOtherLanguages && !matchesLanguage(parent)) ||
          parent.matches("details:not([open])") ||
          (!source && !parent.checkVisibility({ checkVisibilityCSS: true }))
            ? null
            : layoutContainer(parent);
        textContainers.set(parent, container);
      }
      if (!container) continue;
      if (
        previousContainer &&
        container !== previousContainer &&
        text &&
        !text.endsWith("\u2029")
      )
        text += "\u2029";
      previousContainer = container;
      parts.push({
        node: textNode,
        start: text.length,
        end: text.length + textNode.length,
      });
      text += textNode.data;
    }
    // A subtitle line is read with the lines that complete its sentences; only
    // its own text is mapped to the page.
    const merged = text.trim() ? asbplayerSentenceContext(element) : undefined;
    if (merged) {
      // Only some copies of a line end with a line break. Every copy needs the
      // same text to share one parse.
      text = text.trimEnd();
      for (const part of parts) {
        part.start = merged.before.length + Math.min(part.start, text.length);
        part.end = merged.before.length + Math.min(part.end, text.length);
      }
      text = merged.before + text + merged.after;
    }
    return { text, parts };
  }
  return { matchesLanguage, readBlock };
}
