---
title: asbplayer cues need subtitle-track language and fullscreen popup placement
author: Khajiitvaper2017
date: 2026-12-06
branch: main
id: l-3290b82d
scope: repo
status: active
src: agent
touches:
  - src/app/App.tsx
  - src/app/pages/SettingsPage.tsx
  - src/reader/controller.ts
  - src/reader/popup.ts
  - src/reader/scanner.ts
  - src/shared/i18n/locales/en.json
  - src/shared/i18n/locales/uk.json
  - src/sync/auth.ts
  - src/sync/collection.ts
  - src/sync/drive-index.ts
---

## Decided
Use a sample of deduplicated asbplayer cues grouped by data-track as a fallback for automatic language detection. Bind the cached result to the offscreen subtitle source, which asbplayer replaces on file changes. Put the lookup iframe inside the current fullscreen element and recreate it at fullscreen transitions.

## Tried and ruled out
The saved SingleFile DOM contains the SrsReader stylesheet even when scanning is inactive. With German enabled and a test dictionary, the saved long cue scanned correctly. A short German cue on the live player had no word colors until the scanner used the subtitle track as a fallback. In fullscreen the iframe could load its definition but the video received hit tests over its bounds.

## Watch out
The player and subtitle list can each show the same cue, and the offscreen source may also contain a copy. The HTML language belongs to the application interface. Verify fullscreen with an actual pointer hit test on the iframe, since a browser can find the frame and read its body while the fullscreen layer obscures it.
