---
title: "All Chromium builds share one extension ID, and changelog links must match the request"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-eb5dd3bf
scope: repo
status: active
src: agent
touches:
  - wxt.config.ts
  - wxt.store.config.ts
  - knip.jsonc
  - CHANGELOG.md
---

## Decided
- Unpacked and Store builds use the same extension ID, so they share data and one sign-in. Browser data is tied to the ID and cannot be moved by renaming folders.
- Link an issue in the changelog only if the release does what the issue asked for. A fix in a related area gets no link. The owner objected to a misleading one.

## Watch out
- The two builds cannot be installed side by side in one browser.
- The Store build must remove the manifest key.
- The unused-code check cannot find the validation wrapper, the Store config or the website prerender file by itself. They are listed as entry points on purpose.

In the code: `chromiumKey` in `wxt.config.ts`, `wxt.store.config.ts`, `knip.jsonc`.
