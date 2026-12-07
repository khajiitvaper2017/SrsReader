import { browser } from "wxt/browser";
import { notify } from "@/background/events";
import { getCardMedia, saveCardMedia } from "@/media/storage";

// asbplayer's Chromium builds carry a manifest key, so unpacked installs share the store ID.
const asbplayerIds =
  import.meta.env.BROWSER === "firefox"
    ? [
        "{e4b27483-2e73-4762-b2ec-8d988a143a40}",
        "{49de9206-c73e-4829-be4d-bda770d7f4b5}",
      ]
    : ["hkledmpjpaehamkiehglnbelcpdflcab"];
const callTimeout = 15_000;
const approvalWait = 60_000;
const audioTypes: Record<string, string> = {
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  webm: "audio/webm",
};
const imageTypes: Record<string, string> = {
  jpeg: "image/jpeg",
  webp: "image/webp",
  webm: "video/webm",
};

type Cue = { text: string; start: number; end: number; track?: number };
type Fragment = { base64: string; extension: string; error?: unknown };
type MinedCard = { subtitle: Cue; audio?: Fragment; image?: Fragment };
type Connection = ReturnType<typeof connect>;

const lineText = (text: string) =>
  text
    .replace(/<[^>]*>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .normalize();

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** JSON-RPC over asbplayer's external connection (asbplayer 1.24 or later). */
function connect(extensionId: string) {
  const port = browser.runtime.connect(extensionId, {
    name: "asbplayer-external-v1",
  });
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let closed: Error | undefined;
  port.onMessage.addListener((message: unknown) => {
    const { id, result, error } = message as {
      id?: string;
      result?: unknown;
      error?: { message?: string };
    };
    const call = id === undefined ? undefined : pending.get(id);
    if (!call) return;
    pending.delete(id!);
    if (error) call.reject(new Error(error.message || "asbplayer error"));
    else call.resolve(result);
  });
  port.onDisconnect.addListener(() => {
    // Reading lastError marks a missing asbplayer as expected.
    closed = new Error(
      browser.runtime.lastError?.message || "asbplayer disconnected",
    );
    for (const call of pending.values()) call.reject(closed);
    pending.clear();
  });
  return {
    closed: () => !!closed,
    close: () => port.disconnect(),
    call<T>(method: string, params: object = {}): Promise<T> {
      if (closed) return Promise.reject(closed);
      const id = crypto.randomUUID();
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`asbplayer ${method} timed out`));
        }, callTimeout);
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value as T);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        port.postMessage({ jsonrpc: "2.0", id, method, params });
      });
    },
  };
}

/** The consecutive lines of one track that together hold the sentence, fewest first. */
function linesHolding(subtitles: Cue[], sentence: string) {
  const tracks = new Map<number, Cue[]>();
  for (const cue of subtitles) {
    const track = tracks.get(cue.track ?? 0) ?? [];
    track.push(cue);
    tracks.set(cue.track ?? 0, track);
  }
  for (let size = 1; size <= 9; size++)
    for (const cues of tracks.values()) {
      cues.sort((a, b) => a.start - b.start);
      for (let first = 0; first + size <= cues.length; first++) {
        const run = cues.slice(first, first + size);
        if (lineText(run.map((cue) => cue.text).join(" ")).includes(sentence))
          return run;
      }
    }
}

/** Has asbplayer record one line and returns its mining-history card. */
async function mineCue(asbplayer: Connection, mediaId: string, cue: Cue) {
  // asbplayer mines the line at the playback position and seeks to its start to record it.
  await asbplayer.call("seek-timestamp", {
    mediaId,
    timestamp: (cue.start + cue.end) / 2000,
  });
  await delay(300);
  const asbplayerCardId = crypto.randomUUID();
  const { published } = await asbplayer.call<{ published: boolean }>(
    "mine-subtitle",
    {
      fields: {},
      postMineAction: 0,
      mediaId,
      asbplayerCardId,
      forceCapture: ["audio", "image"],
    },
  );
  if (!published) return;
  // Audio is recorded by replaying the line.
  const deadline = Date.now() + (cue.end - cue.start) + 20_000;
  while (Date.now() < deadline) {
    await delay(1000);
    const { cards } = await asbplayer.call<{ cards: MinedCard[] }>(
      "get-mining-history",
      { filter: { cardIds: [asbplayerCardId] }, limit: 1 },
    );
    if (cards[0]) return cards[0];
  }
}

/**
 * Has asbplayer capture the lines holding the sentence: the first line's
 * picture and every line's audio, joined when the recordings are MP3.
 */
async function mineSentence(asbplayer: Connection, sentence: string) {
  const { media } = await asbplayer.call<{
    media: { id: string; active: boolean; loadedSubtitles: unknown[] }[];
  }>("get-bound-media");
  for (const item of media.sort((a, b) => +b.active - +a.active)) {
    if (!item.loadedSubtitles.length) continue;
    const mediaId = item.id;
    const { subtitles } = await asbplayer.call<{ subtitles: Cue[] }>(
      "get-subtitles",
      { mediaId },
    );
    const run = linesHolding(subtitles, sentence);
    if (!run) continue;
    const cards: MinedCard[] = [];
    for (const cue of run) {
      const card = await mineCue(asbplayer, mediaId, cue);
      if (!card || lineText(card.subtitle.text) !== lineText(cue.text)) return;
      cards.push(card);
    }
    const image = fragmentFile(cards[0]?.image, imageTypes);
    const audio = cards.map((card) => card.audio);
    // MP3 frames can be appended; other recordings keep the first line only.
    const joinable =
      audio.length > 1 &&
      audio.every(
        (fragment) =>
          fragment && !fragment.error && fragment.extension === "mp3",
      );
    return {
      image,
      audio: joinable
        ? new File(
            audio.map((fragment) => fragmentBytes(fragment!)),
            `asbplayer-${Date.now()}.mp3`,
            { type: audioTypes.mp3 },
          )
        : fragmentFile(audio[0], audioTypes),
    };
  }
}

function fragmentBytes(fragment: Fragment) {
  return Uint8Array.from(atob(fragment.base64), (char) => char.charCodeAt(0));
}

function fragmentFile(
  fragment: Fragment | undefined,
  types: typeof audioTypes,
) {
  const type = fragment && !fragment.error && types[fragment.extension];
  if (!type || !fragment.base64) return;
  return new File(
    [fragmentBytes(fragment)],
    `asbplayer-${Date.now()}.${fragment.extension}`,
    {
      type,
    },
  );
}

async function capture(tabId: number, wordId: string, text: string) {
  const sentence = lineText(text);
  if (!sentence) return;
  // Only lines asbplayer shows connect, so other pages never ask for approval.
  const shown: unknown = await browser.tabs
    .sendMessage(tabId, { event: "asbplayerSubtitle", sentence })
    .catch(() => false);
  if (shown !== true) return;
  const [audio, image] = await Promise.all([
    getCardMedia(wordId, "audio", text),
    getCardMedia(wordId, "background"),
  ]);
  if (audio && image) return;
  for (const extensionId of asbplayerIds) {
    const asbplayer = connect(extensionId);
    try {
      let { state } = await asbplayer.call<{ state: string }>("initialize", {
        name: "SrsReader",
        version: browser.runtime.getManifest().version,
      });
      // The first request asks for approval in asbplayer's popup. Opening it
      // from the toolbar also lets asbplayer record this tab.
      const deadline = Date.now() + approvalWait;
      while (state === "pending" && Date.now() < deadline) {
        await delay(1000);
        ({ state } = await asbplayer.call<{ state: string }>("approval-state"));
      }
      if (state !== "approved") return;
      const mined = await mineSentence(asbplayer, sentence);
      const audioFile = !audio && mined?.audio;
      const imageFile = !image && mined?.image;
      if (audioFile) await saveCardMedia(wordId, "audio", text, audioFile);
      if (imageFile) await saveCardMedia(wordId, "background", "", imageFile);
      if (audioFile || imageFile) await notify(wordId);
      return;
    } catch (error) {
      // Another browser's asbplayer ID, or asbplayer is not installed.
      if (asbplayer.closed()) continue;
      throw error;
    } finally {
      asbplayer.close();
    }
  }
}

/** Adds the line's audio and a screenshot from asbplayer to a card mined from its subtitles. */
export function captureSubtitleMedia(
  tabId: number,
  wordId: string,
  sentence: string,
) {
  void capture(tabId, wordId, sentence).catch((error: unknown) =>
    console.warn("[SrsReader] asbplayer capture failed", error),
  );
}
