---
title: Send review changes to each tab once
author: Khajiitvaper2017
date: 2026-12-21
branch: main
id: l-e6e6c4d2
scope: repo
status: active
src: agent
touches:
  - src/background/events.ts
  - src/srs/commands.ts
  - src/srs/hooks/useReviewSession.ts
---

## Decided
Use runtime messaging for extension pages and target only website tabs with tabs.sendMessage. Finish dispatching review changes inside the background save, before the session refreshes its queue.

## Tried and ruled out
Sending both messages to every tab delivered the same event twice to the review page in Chromium. Letting grade notifications run after the save also caused another refresh. Together these rebuilt the queue three times after one grade.

## Watch out
Building a queue can add several German compound parts. Coalesce pending reads while keeping a follow-up for changes that arrived during the first read.
