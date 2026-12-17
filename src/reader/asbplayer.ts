import { browser } from "wxt/browser";
import type { ContentScriptContext } from "wxt/utils/content-script-context";
import { detectLanguages } from "@/languages/detection";
import type { RuntimeEvent } from "@/platform/messaging/events";

const cueSelector = "[data-asb-subtitle-index][data-track]";
const sourceSelector = ".asbplayer-offscreen";

// asbplayer's web app shows the video in a frame and the subtitle list outside
// it. Only the video's frame holds the hidden copy of all lines.
function subtitleSource() {
  const own = document.querySelector(sourceSelector);
  if (own) return own;
  for (const frame of document.querySelectorAll("iframe")) {
    const source = frame.contentDocument?.querySelector(sourceSelector);
    if (source) return source;
  }
  return null;
}

const trackLanguages = new WeakMap<
  Element,
  Promise<Map<string, string | null>>
>();

export function asbplayerSubtitleTrack(element: Element | null | undefined) {
  return element?.closest(cueSelector)?.getAttribute("data-track");
}

/**
 * Answers the background when asbplayer has loaded a subtitle line containing
 * the sentence. Frames without it stay silent so the frame that has it answers.
 */
export function listenForAsbplayerLines(ctx: ContentScriptContext) {
  const text = (value: string) =>
    value.replace(/\s+/gu, " ").trim().normalize();
  const listener: Parameters<
    typeof browser.runtime.onMessage.addListener
  >[0] = (message, sender, sendResponse) => {
    const event = message as Partial<
      Extract<RuntimeEvent, { event: "asbplayerSubtitle" }>
    >;
    if (
      event?.event !== "asbplayerSubtitle" ||
      typeof event.sentence !== "string" ||
      sender.id !== browser.runtime.id
    )
      return;
    const wanted = text(event.sentence);
    if (
      wanted &&
      [...document.querySelectorAll(cueSelector)].some((cue) => {
        const merged = asbplayerSentenceContext(cue);
        return text(
          `${merged?.before ?? ""}${cueText(cue)}${merged?.after ?? ""}`,
        ).includes(wanted);
      })
    )
      sendResponse(true);
  };
  browser.runtime.onMessage.addListener(listener);
  ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(listener));
}

const sentenceEnd = /[.!?…。！？]["'»”’)\]]*$/u;
const mergeLimit = 4;
type TrackCues = { lines: Map<number, string>; punctuated: boolean };
let cueIndex:
  | { source: Element; count: number; tracks: Map<string, TrackCues> }
  | undefined;

/** A line's text with its line breaks as spaces. */
function cueText(cue: Element) {
  let text = "";
  const walker = document.createTreeWalker(
    cue,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    text +=
      // Nodes of another frame are not instances of this frame's classes.
      node.nodeType === Node.ELEMENT_NODE
        ? node.nodeName === "BR"
          ? " "
          : ""
        : (node as Text).data;
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * Every loaded line by track and index. asbplayer takes a line out of the
 * offscreen copy while it shows it, so fewer lines never rebuild the index.
 */
function trackCues(source: Element) {
  if (cueIndex?.source === source && cueIndex.count >= source.childElementCount)
    return cueIndex.tracks;
  const tracks = new Map<string, TrackCues>();
  for (const cue of source.ownerDocument.querySelectorAll(cueSelector)) {
    const track = cue.getAttribute("data-track")!;
    const index = Number(cue.getAttribute("data-asb-subtitle-index"));
    const text = cueText(cue);
    if (!text || !Number.isInteger(index)) continue;
    let entry = tracks.get(track);
    if (!entry)
      tracks.set(track, (entry = { lines: new Map(), punctuated: false }));
    // A line can render as several elements; repeats of one are skipped.
    const known = entry.lines.get(index);
    entry.lines.set(
      index,
      !known || known.includes(text) ? (known ?? text) : `${known} ${text}`,
    );
  }
  // Without sentence punctuation (auto-generated captions), lines stay separate.
  for (const entry of tracks.values()) {
    const ends = [...entry.lines.values()].filter((line) =>
      sentenceEnd.test(line),
    ).length;
    entry.punctuated = ends >= entry.lines.size / 5;
  }
  cueIndex = { source, count: source.childElementCount, tracks };
  return tracks;
}

/**
 * The neighboring lines that complete the sentences of a subtitle line, so a
 * sentence split across lines is parsed and mined whole. Both are empty for a
 * line that is complete by itself. Undefined for other elements.
 */
export function asbplayerSentenceContext(element: Element) {
  const cues = element.matches(cueSelector)
    ? [element]
    : element.closest(cueSelector)
      ? [element.closest(cueSelector)!]
      : [...element.querySelectorAll(cueSelector)];
  const keys = new Set(
    cues.map(
      (cue) =>
        `${cue.getAttribute("data-track")}\u0000${cue.getAttribute("data-asb-subtitle-index")}`,
    ),
  );
  if (keys.size !== 1) return;
  const alone = { before: "", after: "" };
  const source = subtitleSource();
  if (!source) return alone;
  const [track, indexText] = [...keys][0]!.split("\u0000");
  const entry = trackCues(source).get(track!);
  const index = Number(indexText);
  const own = entry?.lines.get(index);
  if (!entry?.punctuated || !own) return alone;
  const before: string[] = [];
  for (let n = index - 1; n >= index - mergeLimit; n--) {
    const line = entry.lines.get(n);
    if (!line || sentenceEnd.test(line)) break;
    before.unshift(line);
  }
  const after: string[] = [];
  for (let n = index, line = own; !sentenceEnd.test(line);) {
    if (++n > index + mergeLimit) break;
    const next = entry.lines.get(n);
    if (!next) break;
    after.push((line = next));
  }
  return {
    before: before.length ? `${before.join(" ")} ` : "",
    after: after.length ? ` ${after.join(" ")}` : "",
  };
}

// The offscreen copy holds every cue but is never shown. Parse it ahead of
// playback for the player and subtitle list instead of coloring it.
export function isAsbplayerSource(element: Element) {
  return !!element.closest(sourceSelector);
}

export function asbplayerSubtitleLanguages() {
  // asbplayer replaces this container when a new set of subtitles is loaded.
  const source = subtitleSource();
  if (!source) return;
  const cached = trackLanguages.get(source);
  if (cached) return cached;

  // A cue can appear in the source, the player, and the subtitle panel.
  const samples = new Map<string, string>();
  const seen = new Set<string>();
  for (const cue of source.ownerDocument.querySelectorAll(cueSelector)) {
    const track = cue.getAttribute("data-track")!;
    const sample = samples.get(track) ?? "";
    const key = `${track}:${cue.getAttribute("data-asb-subtitle-index")}`;
    const text = cue.textContent?.trim();
    if (!text || seen.has(key) || sample.length >= 1600) continue;
    seen.add(key);
    samples.set(track, `${sample}\n${text}`.slice(0, 1600));
  }
  if (!samples.size) return;
  const tracks = [...samples.keys()];
  const detected = detectLanguages([...samples.values()]).then(
    (languages) =>
      new Map(tracks.map((track, index) => [track, languages[index]!])),
  );
  trackLanguages.set(source, detected);
  return detected;
}
