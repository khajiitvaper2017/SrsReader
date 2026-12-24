---
title: Measure scanner hover delay while the pointer moves within one word
author: Khajiitvaper2017
date: 2026-12-24
branch: main
id: l-d0395fe3
scope: repo
status: active
src: agent
touches:
  - src/reader/input.ts
  - src/reader/popup.ts
  - src/reader/controller.ts
---

## Decided
Keep the dwell deadline for the same text range in src/reader/input.ts because a moving pointer can cross several letters without leaving a word. Refresh the target so the latest compound offset is used.
## Tried and ruled out
A stationary hover missed the delay. Moving across Wörterbuch about every 45 ms reproduced the timer restarting on every move, even with the dictionary warmed up.
## Watch out
Measure first gesture to frame visibility and first gesture to readable definition separately. A cold frame may appear before the dictionary finishes rendering. Check that changing words resets dwell and releasing the activation key cancels it.
