---
title: Drive sync clients must use the same Google Cloud project
author: Khajiitvaper2017
date: 2026-12-06
branch: main
id: l-c90d36d6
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
Use OAuth clients from one Google Cloud project for every build that should see the same Drive collection. The build in wxt.config.ts warns when the configured client IDs have different project prefixes. The local Drive change cursor in src/sync/drive-index.ts is scoped to the project as well as the Google account.

## Tried and ruled out
The unpacked and Store clients configured locally have different project prefixes. Changing the conflict handler cannot make one project see the other project's hidden Drive files.

## Watch out
In src/sync/service.ts, keep the chosen collection and its publication name across transient sync failures. Revalidate the choice when the local generation or Drive copies change. Separate project data needs to be seeded into the shared project from a device that already has the desired collection.
