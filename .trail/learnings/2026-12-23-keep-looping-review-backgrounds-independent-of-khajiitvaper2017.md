---
title: Keep looping review backgrounds independent of card audio and text height
author: Khajiitvaper2017
date: 2026-12-23
branch: main
id: l-62de96f2
scope: repo
status: active
src: agent
touches:
  - src/app/pages/ReviewPage.tsx
  - src/cards/sandbox/media.css
  - src/cards/sandbox/runtime.ts
---

## Decided
In src/app/pages/ReviewPage.tsx, measure the toolbar and reserve its height inside the reader card. In src/cards/sandbox/runtime.ts, measure the background separately because a short question can be much smaller than the video. The audio stop message must skip muted looping backgrounds.

## Tried and ruled out
Assigning a short answer rerenders the frame and can hide a pause caused by the initial audio handoff. Verify playback before editing the answer and after stopping the audio.

## Watch out
Stored notes can still carry the original gradient and inset in their CSS. Preserve the answer separator for short-answer insertion even when hiding its border in src/cards/sandbox/media.css.
