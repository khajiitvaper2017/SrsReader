---
title: "Reviewing never waits for saving or loses what the user is doing"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-bffc23f2
scope: repo
status: active
src: agent
touches:
  - src/srs/hooks/useReviewSession.ts
  - src/app/pages/ReviewPage.tsx
  - src/cards/components/CardViewer.tsx
  - src/cards/sandbox/input.ts
  - src/cards/sandbox/runtime.ts
  - src/srs/queue.ts
---

## Decided
- Grading shows the next card at once and saves in order behind it. Undo and queue reloads wait for that work.
- A background refresh keeps the shown card, the selected text and open edits. Do not rebuild the card frame when the new settings are equal.
- Gestures work on the card and on the blank space around it, with one shared recognizer.

In the code: `leaveCard` and `inBackground` in `src/srs/hooks/useReviewSession.ts`, `src/cards/sandbox/input.ts`.

## Watch out
- Only the shown, unanswered card may be passed as the current card, or an answered one appears again.
- Cards run in an isolated frame. Text selection has to be forwarded out of it, and blob URLs must be created inside it.
