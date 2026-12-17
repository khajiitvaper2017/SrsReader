---
title: "asbplayer subtitles are read from its hidden copy and captured line by line"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-65044dc2
scope: repo
status: active
src: agent
touches:
  - src/reader/asbplayer.ts
  - src/reader/blocks.ts
  - src/reader/scanner.ts
  - src/reader/popup.ts
  - src/asbplayer/capture.ts
  - src/vocabulary/commands.ts
---

## Decided
- Parse the whole subtitle file once from asbplayer's hidden copy and keep it outside the normal scan cache, which is too small for a file. Send it as one request. The parser takes a whole episode in a few seconds. Never make a line on screen wait for that request: it asks for itself, or the first lines stay uncolored for about nine seconds.
- Detect the language from the subtitle track. The page language only describes the player's interface.
- Parse a line together with the neighboring lines that finish its sentence. Skip this for automatic captions without punctuation.
- Mining captures audio and a picture through asbplayer. The owner wants no extra setting, only asbplayer's own approval. Contact asbplayer only from tabs that show the mined line.
- In fullscreen, the popup must be inside the fullscreen element, or the video receives its clicks.

In the code: `isAsbplayerSource` and `asbplayerSentenceContext` in `src/reader/asbplayer.ts`, `mineSentence` in `src/asbplayer/capture.ts`.

## Watch out
- In the web app the video and the hidden copy are in a frame, and the subtitle list is outside it. Each has its own content script, so the list must read the hidden copy through the frame. Without it, short lines get the page's English language and are skipped.
- asbplayer takes a line out of the hidden copy while it shows it, and only some copies of a line end with a line break. Saved parses are found by exact text, so every copy must produce the same text or it is parsed again.
- asbplayer 1.24 records only the line at the playback position, so a longer sentence needs one capture per line. The documented `get-playback-state` request does not exist in it.
- Chromium allows recording only after asbplayer's toolbar button was clicked in that tab. Without that, asbplayer still reports success.
- Sentence audio is stored under the exact sentence text. Do not change saved sentence keys.
- To test, serve the page over https, use a blob URL for the video and keep other tabs closed.
