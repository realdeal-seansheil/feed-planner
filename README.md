# Feed planner

A shared baby log for feeds, sleep, diapers, weight and notes, with next-feed predictions, a likely schedule, trends and 12-hours-by-12-weeks readiness. Installs on a phone from the browser (Add to Home Screen) and works offline.

This repository holds code only. The log lives in a separate **private** repository (for example `feed-planner-data`), one JSON file per month, written through the GitHub API with a fine-grained token kept on each phone.

## Setup

1. Hosted with GitHub Pages from the `main` branch.
2. On each phone, open the Pages address in Safari (iPhone) or Chrome (Android), go to Settings, and enter a name, the data repository (`owner/feed-planner-data`) and a fine-grained token with **Contents: Read and write** on that repository only.
3. iPhone: Share, then Add to Home Screen. Android: menu, then Install app.

## How sync works

Each entry has an id and an `updated` time. A write fetches the month file, merges by id (newest wins) and saves with the file's SHA. If another phone wrote first, GitHub rejects the stale SHA and the app refetches, merges and retries. Entries made offline wait on the phone and sync when the connection returns. The app checks for the other phone's entries every 30 seconds while open.

Predictions are patterns from the log, not medical advice.
