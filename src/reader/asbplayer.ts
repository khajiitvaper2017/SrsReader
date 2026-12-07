import { browser } from "wxt/browser";
import type { ContentScriptContext } from "wxt/utils/content-script-context";
import { detectLanguages } from "@/languages/detection";
import type { RuntimeEvent } from "@/platform/messaging/events";

const cueSelector = "[data-asb-subtitle-index][data-track]";
const sourceSelector = ".asbplayer-offscreen";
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
      [...document.querySelectorAll(cueSelector)].some((cue) =>
        text(cue.textContent ?? "").includes(wanted),
      )
    )
      sendResponse(true);
  };
  browser.runtime.onMessage.addListener(listener);
  ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(listener));
}

// The offscreen copy holds every cue but is never shown. Parse it ahead of
// playback for the player and subtitle list instead of coloring it.
export function isAsbplayerSource(element: Element) {
  return !!element.closest(sourceSelector);
}

export function asbplayerSubtitleLanguages(root: HTMLElement) {
  // asbplayer replaces this container when a new set of subtitles is loaded.
  const source = root.querySelector(sourceSelector);
  if (!source) return;
  const cached = trackLanguages.get(source);
  if (cached) return cached;

  // A cue can appear in the source, the player, and the subtitle panel.
  const samples = new Map<string, string>();
  const seen = new Set<string>();
  for (const cue of root.querySelectorAll(cueSelector)) {
    const track = cue.getAttribute("data-track")!;
    const sample = samples.get(track) ?? "";
    const key = `${track}:${cue.getAttribute("data-asb-subtitle-index")}`;
    const text = cue.textContent?.trim();
    if (!text || seen.has(key) || sample.length >= 1600) continue;
    seen.add(key);
    samples.set(track, `${sample}\n${text}`.slice(0, 1600));
  }
  const tracks = [...samples.keys()];
  const detected = detectLanguages([...samples.values()]).then(
    (languages) =>
      new Map(tracks.map((track, index) => [track, languages[index]!])),
  );
  trackLanguages.set(source, detected);
  return detected;
}
