---
title: "Task progress and results use one shared alert stack"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-b8f3d026
scope: repo
status: active
src: agent
touches:
  - src/shared/ui/TaskAlerts.tsx
  - src/shared/ui/UIProvider.tsx
  - src/srs/progress.ts
  - src/srs/components/SrsProgress.tsx
  - src/app/App.tsx
---

## Decided
- Show progress and results in the bottom-right stack, so the page and the card do not move. Each extension page has one stack.
- Study work, such as optimizing, rescheduling and RWKV preparation, reports to one shared store. Nested work counts as one task.
- Close a dialog before its long work starts. Alerts sit below dialogs, so an open dialog covers them.

In the code: `TaskAlerts` in `src/shared/ui/TaskAlerts.tsx`, `withSrsProgress` in `src/srs/progress.ts`, `SrsProgress` in `UIProvider`.

## Tried and ruled out
- Separate progress text on each page. It missed work started elsewhere, and hidden settings sections stop listening.

## Watch out
- Hide a page's generic "Working…" alert while study progress is showing, or one task shows two alerts.
