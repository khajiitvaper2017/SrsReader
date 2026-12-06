---
title: "asbplayer cues are parsed once from the hidden source, and body overflow does not clip the lookup popup"
author: Khajiitvaper2017
date: 2026-12-06
branch: main
cost: { minutes: 19, tokens: 224680 }
id: l-65044dc2
scope: repo
status: active
src: agent
touches:
  - src/reader/popup.ts
  - src/reader/asbplayer.ts
  - src/reader/blocks.ts
  - src/reader/scanner.ts
  - wxt.config.ts
---

## Decided
Read asbplayer's offscreen subtitle source even though it has content-visibility: hidden, parse it in the background, and never paint it. Keep results for subtitle cues (pinned, up to 4096) outside the 256-entry scan cache so the player and the subtitle list reuse them instead of parsing each cue as it appears. This mirrors JitenReader, which parses only `.asbplayer-offscreen > div`.
When computing the popup's visible area, ignore ancestors whose overflow does not clip: inline and display: contents elements, and body when its overflow propagates to the viewport.
Unpacked and Store Chromium builds share the Web Store ID oephpfiglpdbghjnodbidmhikgdeoepl by putting the Store's public key in the manifest. They share browser data and one Chrome Extension OAuth client (WXT_GOOGLE_CHROMIUM_CLIENT_ID). The user chose one ID for the simplest code and setup.

## Tried and ruled out
The 256-entry LRU alone could not hold a subtitle file (about 1,150 cues), so prefetched results were evicted before playback reached them. On YouTube, body has overflow: scroll and a zero-height box, which collapsed the visible area and left the popup at visibility: hidden while the word still showed its focus highlight.
A separate unpacked ID (nlmfch…) meant separate IndexedDB origins. Chromium stores the origin inside IndexedDB keys, so renaming the data folder does not move data, and copying the user's data needed a slow full backup and restore.

## Watch out
SingleFile saves keep a stale `[data-srs-reader-popup]` container; check the last one when testing saved pages. The saved test profile in .test-browser had lost its settings and dictionaries on 2026-12-06.

In the code: src/reader/asbplayer.ts isAsbplayerSource, src/reader/blocks.ts readBlock, src/reader/scanner.ts remember/paint, src/reader/popup.ts show clipping loop.
Unpacked and Store copies cannot be installed side by side in one browser. Existing installs under the old unpacked ID (the phone) start empty after the switch and need one full backup and restore. To refresh the test profile, copy the Thorium IndexedDB folders chrome-extension_oephp…_0.indexeddb.* while the test browser is stopped.

In the code: wxt.config.ts chromiumKey and chromiumOAuth.
