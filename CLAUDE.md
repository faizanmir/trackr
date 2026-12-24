# CLAUDE.md — trackr

Checked against the code on 21 Dec 2026 (commit `706cbcd`). If code and this file disagree, the code wins: fix this file.

## What this is

**trackr** is a single-page web app for following training blocks day by day. Each block is a plan stored in Firestore.
For every session it shows the prescribed loads and logs what the plan asks for per set (kg / reps / RPE / done, or time
and distance), plus extra fields the plan defines, daily readiness, session notes and a weekly check-in.

It is a workout tracker: it works nothing out. Every load, label, chart, comparison and record list comes from the plan
as written. Plans are written and changed by Claude through the MCP server, or uploaded as JSON on the Block tab.
The only arithmetic the app does on a load is the plate calculator (approved by the user).

| | |
|---|---|
| App | https://trackr-lift.web.app (Firebase Hosting site `trackr-lift`) |
| Old addresses | `hlm-tracker-jmelu.web.app` 301-redirects every path to the app. The old GitHub Pages URL now 404s (accepted by the user). |
| Repo | `faizanmir/trackr` on GitHub, public. Pushing does not deploy. |
| Firebase project | `hlm-tracker-jmelu` (a project ID can't be renamed), Firestore in `asia-south1` |
| MCP connector | `https://mcp-993488959745.asia-south1.run.app/mcp` (Cloud Function `mcp`) |

The live app is in daily use with real Firestore data and real Google sign-in.

## Decisions already made by the user (do not reopen)

- **Stack:** React 19 + Vite 8 + TypeScript 7. Vitest 5 + React Testing Library (jsdom). Firebase 10.12.2 from npm.
- **Hosting:** Firebase Hosting, built with Vite. **Backend:** Firestore. **Auth:** Google sign-in, popup (not redirect).
- **Data:** locked to the signed-in user's UID by `firestore.rules`.
- **The app computes nothing.** Targets, RPE, sets, charts, compare rows and records all come from the plan.
- **No block is special.** The first block (`programs/hlm`, 11 weeks from 5 Oct 2026) is an ordinary plan.
- **Roadmap A–G (14 Dec 2026), all shipped, except E:**
  - A: rest timer. It uses vibrate where supported, plus a beep and wake lock, because the user has both iPhone and Android.
  - B: daily readiness.
  - C: records across ALL blocks, matched by track name and units. Shown on Week log, on a Records tab, and as a
    "new best" label on ticked sets.
  - D: Claude saves a plan change with a reason, and the app shows it in a banner until dismissed.
  - E: meet day was **dropped** by the user.
  - F: templates in `templates/`. Claude fills in the loads from the profile maxes.
  - G: plate calculator. The bar and plates the lifter owns are kept in the profile.

## Files

| Path | Purpose |
|---|---|
| `index.html` | All CSS, and the header shown until the first render replaces `#root`. Vite's entry: loads `src/main.js`. |
| `src/main.js` | The controller (plain JS). Firebase setup, sign-in, page state `S` (user, sync, view, rest), the actions views call, one-off writes (plan upload, JSON import), and `render()`. |
| `src/store.ts` | `createStore`: synced data (`sessions, weeks, programs, settings, profile`), one listener per collection, writes, sync status. Timers, the online flag and `warn` are injected. |
| `src/remote.ts` | The store's `Remote`, backed by Firestore. Listens with `includeMetadataChanges: true`; without it, the status can stick on "Syncing…". |
| `src/restDevice.ts` | `RestDevice` (wake lock, beep, vibrate) and `Clock`, behind interfaces. |
| `src/templates.ts` | The template list for the app, built with `import.meta.glob`. Only id, title, summary, weeks and needs are bundled. |
| `src/model/` | Pure TypeScript, no DOM or Firebase. Every input is a parameter, today's date included. See the list below. |
| `src/views/` | React views. They take data and action callbacks as props and hold no synced state. `mount.tsx` has the page root and one factory per view, since `main.js` has no JSX. |
| `program.js` | Plan model shared with the MCP server (stays JavaScript). See its exports below. |
| `program.d.ts` | Types for `program.js`. Change both together. |
| `templates/*.json` | `beginner-3day` (6 weeks), `strength-8wk` (8 weeks), `peak-test-4wk` (4 weeks). Main-lift loads are `{pct, of}` placeholders. |
| `config.js` | The real Firebase web config (not secrets). If `apiKey` starts with `REPLACE`, the app shows "Finish setup". |
| `firestore.rules` | Only `users/{uid}/**`, only by that uid. Everything else is denied, including the server's `mcp_*` collections. |
| `firebase.json` | Firestore rules; functions (predeploy copies `program.js`, `config.js` and `templates/` into `functions/`); hosting array: `trackr-lift` serves `dist/` (built first; `/` and `index.html` no-cache, `assets/**` cached a year), `hlm-tracker-jmelu` only redirects. |
| `docs/index.html` | Old GitHub Pages redirect page. |
| `functions/` | MCP server. See below. |
| `README.md` | Short human setup notes. |

**`src/model/` files** (each has a `.test.ts`):
- `block`: `planBlock`, `pickBlock`, `nextFreeMonday`.
- `dates`, `format`.
- `logs`: log IDs, merge, auto-tick.
- `stats`, `compare`, `charts`, `views`, `weeklog`.
- `train`: prescriptions, set inputs, ticks, last-week line.
- `upload`: JSON plan upload check.
- `rest`: rest timer maths.
- `records`: best sets and "new best".
- `change`: plan-change banner.
- `plates`: profile plate rows; `platesFor` is an exact search with only the pairs owned, falling back to the closest below.
- `cards`: the Train tab's card deck: the cards of a day, the card a day opens on, the move after a tick, a rest started by hand.
- `test-plan.ts` is a fixture.

**`src/views/`:**
- Layout and screens: `Shell` (header, tabs, week and day strips, footer), `Gate`, `EmptyState`, `Profile`.
- Tabs, in order: `TrainDay` (a deck: start card with readiness, the day's exercise overview and warm-up; one `ExerciseCard` per exercise; finish card), `WeekLog`, `CompareTab`, `RecordsTab`, `BlockTab`, `Rules`.
- Parts: `RestTimer`, `ChangeBanner`, `FieldForm` (check-in and readiness), `TemplatesCard`, `UploadCard`, `DataCard`,
  `BadPrograms`, `Charts`, `DraftField`.

**`program.js` exports used most:**
- Checks: `validateProgram` (calls `validatePlanV2` for version 2), `strictPlanErrors` (refused on save),
  `templateErrors`, `profileErrors`, `overlapErrors`.
- Edits: `applyPlanOps` (the named ops behind MCP `edit_program`; days by key, exercises by id, sets from 1).
- Logged ids: `loggedIdErrors(plan, logs)`, run by every MCP plan write inside its transaction.
- Upload: `parsePlanJSON`.
- Data: `PLAN_TEMPLATE` (the "Download example plan" file), `blockSpans`.
- The plan format is documented in the comment under `// ---------- Plan format, version 2 ----------`.
  The MCP `program_format` tool returns the same.

## Data model (Firestore, all under `users/{uid}/`)

```
programs/{programId}               version 2 plans; may hold lastChange {at, reason} written by MCP save_program
program_history/{programId}~{savedAt}   {programId, savedAt, program}: each replaced or deleted version
sessions/{programId}~w1-mon        { sets: {"<exerciseId>": {"<setIndex>": {w, r, rpe, time, dist, done}}},
                                     warm: {"0": true}, extra: {"<exerciseId>": {"<fieldId>": value}},
                                     ready: {"<fieldId>": value}, notes, done, updatedAt }
weeks/{programId}~w1               the plan's check-in fields by id, e.g. { bw, sleep, note }, plus updatedAt
settings/profile                   { weightClass, heightCm, birthDate, trainingYears, maxes: {squat, bench, deadlift},
                                     goals, notes, bar, plates: [{weight, pairs}] }   checked by profileErrors
settings/main                      { s, b, d }  old 1RM inputs: loaded and exported, used by nothing
```
Unprefixed IDs (`w4-mon`, `w4`) are the first block's original logs. They were copied to `hlm~` IDs, and are kept as a
backup but never read. Local storage keys: `trackr-view` (last tab), `trackr-seen-changes` (dismissed plan changes).

## How it works (enough to debug)

- **Blocks:** every view reads the selected block through `B = planBlock(...)`, built from a version 2 plan only.
  - A plan that fails `validateProgram` is skipped and listed on the Block tab. A version 1 plan is listed as needing a fix.
  - Saving refuses version 1, percent loads, `refs`, `rounding`, `rpeTable`, `estimate` and the weekMeta phase fields.
    Stored plans may still hold them; the app shows an old percent load as no load.
  - With no valid plan the app shows the empty state: templates, upload and data tools.
- **Writes:** `store.patch(col, id, fragment)` merges into the stored object in place. It debounces 500 ms per document,
  then merge-writes only the changed fields.
  - **Read prior values (e.g. `done`) before patching.**
  - Signing out sends any edit still waiting first.
- **Train deck:** every training day starts with the start card, for its overview. `S.view.card` is `{key: "<block>~<week>~<day>", i}`; on any other day the deck opens where
  `openingCard` says. Ticking the last required set of an exercise moves to the next card; typing never does.
- **Reads:** a document with an unsent edit ignores incoming snapshots.
  - A snapshot with no document changes doesn't redraw, after its collection's first.
  - The page doesn't redraw while an input has focus: `requestRender` waits for focus to leave.
- **Sync status:** "Syncing…" at start, then "Synced" on the first server snapshot. An edit shows "Saving…", then "Saved".
  Errors show "Saved offline…", "Not saved – code" or "Sync error – code".
- **Offline:** persistent local cache with the multi-tab manager.
- **Auth:** `signInWithPopup(GoogleAuthProvider)`. Redirect sign-in breaks under storage partitioning, because `*.web.app` ≠ `*.firebaseapp.com`.
  - Authorized domains include `trackr-lift.web.app` and `trackr-lift.firebaseapp.com`.
- **Backup:** Block tab → Your data → Export JSON / Import JSON (batch write; it also accepts old `hlm-tracker` exports) / Sign out.

## MCP server (`functions/`)

- **Files:**
  - `index.js`: entry point. `onRequest`, region `asia-south1`, 256 MiB, at most 2 instances, Node 22.
  - `app.js`: routing. Logs every response with status 400 or above, and every exception, with no secrets.
  - `oauth.js`: OAuth 2.1 with dynamic client registration and PKCE. Sign-in is Firebase Google sign-in, owner only.
  - `firestore.js`: data adapters. OAuth state lives in top-level `mcp_*` collections.
  - `tools.js`: the tools. `templates.js`: loads `templates/*.json` and leaves out any that fails `templateErrors`.
- **Owner:** `OWNER_UID` comes from the gitignored `functions/.env`. Never commit it.
- **Tools (13):**
  - Blocks: `list_blocks`, `get_program` (returns `revision`, the document's update time), `get_logs`, `program_format`,
    `save_program` (new blocks and whole rewrites; optional `reason` becomes `lastChange`), `edit_program` (named ops on a
    saved block, with the `revision` read; refused if the block changed since; `dry_run` shows the changes),
    `delete_program`, `list_program_versions`, `restore_program_version`.
  - Templates: `list_templates`, `get_template`.
  - Profile: `get_profile`, `save_profile`.
  - **Prompt:** `review_week`.
- **Copies:** `functions/program.js`, `config.js` and `templates/` are copies, gitignored. They are made by `npm run sync`
  (runs before the tests) and by the deploy predeploy. Never edit the copies.

## Commands

```bash
npm run dev                         # http://localhost:5173
npm test                            # app tests (Vitest)
npm run build                       # tsc --noEmit, vitest run, vite build → dist/
cd functions && npm test            # server tests (node --test; syncs the copies first)
firebase deploy --only hosting:trackr-lift          # builds, then publishes the app
firebase deploy --only functions                    # the MCP server: after changing functions/, program.js or templates/
firebase functions:log --only mcp                   # server logs
```
- **`program.js` and `templates/`:** both deploys need them, because the app and the server each use them.
- **Check the live app after a deploy:** compare the live bundle name with `ls dist/assets/*.js`. The CDN can serve a stale `index.html` for a moment:
  ```bash
  curl -s -H "Cache-Control: no-cache" "https://trackr-lift.web.app/?v=$RANDOM" | grep -o 'index-[^"]*\.js'
  ```
- **`src/main.js` isn't covered by `tsc`.** To catch wrong names in it, run:
  ```bash
  npx tsc --noEmit --ignoreConfig --allowJs --checkJs --skipLibCheck --jsx react-jsx --module esnext \
    --moduleResolution bundler --target es2022 --lib es2022,dom,dom.iterable --types vite/client src/main.js \
    | grep -E "TS1[0-9]{3}:|TS2304|TS2552|TS2305|TS2724|TS5|TS2554"
  ```
- **Last results:** 358 app tests and 90 server tests, all passing. The build warns that the bundle (~680 kB) is over 500 kB; this is known and harmless.

## Working rules for this repo

- **Commits:** one concern per commit. A refactor goes in its own commit. Messages end with the Co-Authored-By line.
- **Releases:** the user has asked for each step to be committed, pushed and deployed. Ask before anything that costs money or can't be undone.
- **Dependencies:** they are exactly those in the two `package.json` files. Ask before adding any.
- **Don't:**
  - change exercise IDs in a plan that has logs (logs are keyed by exercise ID). The MCP server refuses it; the app's
    JSON upload does not check it;
  - switch auth to redirect, loosen `firestore.rules`, or add an email allowlist to the rules (the repo is public);
  - put the user's personal data (email, UID) in commits or external requests.
    Earlier commits carry the user's git author email and the old HLM program text.

## Open question (not a blocker, not checked since it was written)

The first block has **Overhead Press** on Thursdays. The user once mentioned replacing it with a **Machine Shoulder
Press**. If they confirm, rename the `ohp` exercise in `programs/hlm` through MCP and keep the id `ohp`.
