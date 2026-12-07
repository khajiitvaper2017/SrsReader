---
title: "Reading must not trigger a Drive sync, and a download rewrites only changed rows"
author: Khajiitvaper2017
date: 2026-12-06
branch: main
cost: { minutes: 113, tokens: 1426143 }
id: l-79e24275
scope: repo
status: active
src: agent
touches:
  - src/cards/encounter-key.ts
  - src/examples/sentences.ts
  - src/sync/collection.ts
  - CHANGELOG.md
  - e2e/extension.ts
  - e2e/fsrs.spec.ts
  - e2e/misparses.spec.ts
  - package.json
  - src/app/pages/StudyPage.tsx
  - src/dictionaries/resolve.ts
---

## Decided
- Sentences cached from page scans are written without sync tracking and skipped when unchanged. They still travel inside the next full collection upload, but they never start one. Explicit actions (grading, mining, defining) still track their sentence writes.
- Applying a downloaded collection compares each row with the local one (keys sorted, so parsed rows match locally written rows) and only deletes and rewrites rows that differ. Changed rows are deleted before being rewritten so the unique review sequence cannot collide.
- RWKV state is invalidated after a download only when cards, reviews or Anki reviews changed.
- Mining a word from an asbplayer subtitle line has asbplayer capture that line's audio and a screenshot through its external API (asbplayer 1.24+). There is no SrsReader setting: the owner wanted no extra UI, only asbplayer's own one-time approval.
- Only tabs where asbplayer shows a line containing the mined sentence connect to asbplayer, so other pages never trigger an approval request.
- SrsReader waits up to 60 s for approval, then mines. If approval comes later, the next mined word captures.
- To make one device match the Drive copy, add an always-available "replace this device with the Google Drive copy" action. Do not tell users to reset. Pending: build it after the apply failure on the phone is understood.
- Inside the sync apply transaction, only await Dexie calls directly. Skip empty bulk deletes and write batches inline instead of awaiting a helper that may return without touching the database.
- A subtitle line is parsed together with the neighboring lines that complete its sentences (up to 4 each way, same track), read from asbplayer's offscreen copy. Only the line's own text maps to the page, so words in the neighbors are not painted in it.
- Tracks where fewer than a fifth of lines end with sentence punctuation (auto-generated captions) are not merged.
- Mining from a merged sentence records every line it spans and joins the audio when all recordings are MP3; otherwise the first line's audio is kept. The picture comes from the first line.
- Mining a word with a sentence makes that sentence the card's sentence; the previous sentence's recorded audio moves to the Examples field and the mined sentence's comes back from it.

## Tried and ruled out
- Treating the slow "Replacing the local collection" phase as a hang: it finished, it was just rewriting about 267 MB of JSON rows (notes ~120 MB, sentences ~98 MB) every time.
- A record-level, Anki-style delta protocol was not done as a hotfix: it needs a Drive fake in e2e to test safely.
- `get-playback-state` is documented upstream but answers "Method not found" in released asbplayer 1.24. Seek to the line midpoint instead; asbplayer's `mine-subtitle` mines the line at the playback position.
- Answering the background's line check from the reader controller's onMessage (returning a Promise) got no reply. A dedicated listener using `sendResponse` works. Frames without the line stay silent.
- The cause was not the settings wait, the media list or saving the base. Marking each step showed the transaction was already gone right after the first table's row diff.
- asbplayer's external API (1.24) cannot record a time range: mine-subtitle records only the line at the playback position, so a multi-line sentence needs one seek and capture per line.

## Watch out
- Every scan used to put() sentences into a synced table, so plain reading bumped the collection generation, the device uploaded the whole collection (~17 MB gzip), and the other device downloaded and replaced everything: syncs that never seemed to stop.
- Writes skipped by withoutSyncTracking can be lost when another device's collection is applied (rows absent from the download are deleted). That is acceptable for the scan cache only.

In the code: src/examples/sentences.ts (storeSentences, cacheScannedTexts), src/sync/collection.ts (applyRows, canonicalJson, applyCollection).
- In Chromium, asbplayer can record a tab only after its toolbar button was clicked on that tab (activeTab). Without that, `mine-subtitle` still answers `published: true`, but no card reaches mining history, and asbplayer shows its own "Enable audio recording" notice in the page. Opening asbplayer's popup to approve SrsReader also grants this for the tab.
- Headless test traps: asbplayer's content script needs a secure page (crypto.randomUUID), so serve test video over https. A Playwright-routed video is not seekable; use a blob URL. asbplayer loads subtitles into the active tab, so close other tabs. CDP `Extensions.triggerAction` needs a "tab" target (Target.getTargets with filter type tab) and `--enable-unsafe-extension-debugging`.

In the code: src/asbplayer/capture.ts, src/reader/asbplayer.ts (listenForAsbplayerLines), src/vocabulary/commands.ts (handleVocabulary).
- "Reset reviews" and "Clear learning data" are tracked edits. The next sync uploads the emptied collection, and other devices download it.
- "Reset extension" deletes every SrsReader file in Drive app data when an account is bound. Disconnecting keeps the bound account, so reset asks to reconnect first and still wipes Drive.
- "Download from Google Drive" appears only in the conflict dialog, when both the device and Drive changed. Without a conflict, a passed decision is ignored.
- The "upload" phase reports only 0/1 then 1/1, with no byte progress, so a slow whole-collection upload (about 17 MB for the owner) looks frozen. Publishing deletes the parent Drive copies, so a device that uploads a bad collection removes the good Drive copy.
- On 0.3.14, the owner's phone failed during "Replacing the local collection" with a transaction-ended-early error. The exact message and stack are not known yet; get them from the phone (ADB) before changing the apply code.

In the code: src/sync/service.ts (synchronize, resetExtension, disconnectSync, publishCollection), src/backups/reset.ts (clearExtensionData), src/sync/collection.ts (applyCollection, applyRows).
- An await that settles without a Dexie request (an async helper whose loop runs zero times) loses Dexie's transaction zone. Later writes go to separate implicit transactions, the main one commits with nothing pending, and the scope fails with "Transaction committed too early" (PrematureCommitError). Rows written before that point stay committed.
- This was the phone's 0.3.14 Drive failure while replacing the local collection, and it hit the server sync apply too.
- To find such a break, record `Dexie.currentTransaction?.active` after each step; Dexie errors here carry no useful stack.

In the code: src/sync/collection.ts (applyRows), src/sync/metadata.ts (putSyncBatches, safe outside transactions only when rows are non-empty).
- Sentence audio was captured but looked missing: the editor showed the card's older sentence, and audio is stored per sentence.
- Inside the mine transaction, do not call getSettings(): it also awaits the interface language switch, which can end the transaction early. Read the settings row directly.

In the code: src/reader/asbplayer.ts asbplayerSentenceContext, src/reader/blocks.ts readBlock, src/asbplayer/capture.ts mineSentence, src/vocabulary/storage.ts useMinedSentence.
