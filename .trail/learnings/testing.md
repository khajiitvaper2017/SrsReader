---
title: "Checks that look right but test the wrong thing"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-b5c1a7e2
scope: repo
status: active
src: agent
touches:
  - e2e/misparses.spec.ts
  - e2e/sandbox.ts
  - e2e/extension.ts
  - e2e/actions.bench.ts
---

## Watch out
- A copied profile or sandbox keeps running the old background script after a rebuild, so a correct fix looks useless. Delete its `Default/Service Worker` folder before starting the browser.
- The parsing tests cover only the offline path. Check parser changes with UDPipe too. Analyses cached by UDPipe still work offline, so turn UDPipe off to test the offline path.
- The parsing tests cannot import modules that load the translation files. Keep the tested logic in modules without them.
- To compare the word color with the popup without saving anything, send `scan`, then `lookup` with each result, from an extension page.
- The reader's "Scan summary" console message feeds the benchmark. Do not remove it.

In the code: `e2e/misparses.spec.ts`, `launchSandbox` in `e2e/sandbox.ts`, `e2e/actions.bench.ts`.
