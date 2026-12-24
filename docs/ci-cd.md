# CI/CD, versioning and breaking changes

> **Status: agreed design, being implemented.** Step 1 of section 8 (`ci.yml`) is done, and the server side of step 2; the rest is not built yet. The workflows that run today are listed under [Current state](#current-state).

## Goals and constraints

- **Deliver as continuously as possible.** Every merge to `main` reaches prod (server) or internal testers (mobile) without manual steps.
- **No staging environment.** Safety comes from checks in CI, a blue/green deploy with automatic rollback on the prod host, and dark launches for internal accounts.
- **Old apps keep working.** The backend serves every app build at or above `minSupportedBuild`. Breaking changes reach prod only after the new apps are available in the stores.
- **Forced updates never switch off protection.** Below the minimum build, only server features are blocked. On-device call detection, Whisper, the analyzer and the warning screen keep running.
- **iOS is not in the App Store yet.** Until it is, the store gate checks Android only (`platforms: ["android"]` in the policy file).
- **Over-the-air (JS) updates are postponed.** See [Later: OTA updates](#later-ota-updates).

## 1. Versioning

| What | Scheme | Source of truth |
|---|---|---|
| Mobile marketing version | SemVer `MAJOR.MINOR.PATCH` | `apps/mobile/package.json` (not the root `package.json`) |
| Mobile build number | `git rev-list --count HEAD` on `main`, plus 100 (codes up to 48 were taken by hand-uploaded and failed builds; Play never reuses a version code). The **same number** is used for Android `versionCode` and iOS `CFBundleVersion`. | Computed in CI |
| API level | Integer `API_LEVEL`, raised when a procedure gets a new breaking version | `packages/shared` |
| Backend, frontend, transcriber | SemVer per component | Each `package.json` / release-please manifest |
| Docker images | Fixed tags `backend:1.8.0` and `backend:sha-<short>`, never overwritten. Prod pins an exact tag. | Docker Hub |
| Scam classifier model | Versioned file with a hash, pinned by env var in the transcriber | Model artifact |

Version bumps and changelogs come from **release-please** (manifest mode, one component each for mobile, backend, frontend and transcriber):
- PR titles follow Conventional Commits, and a CI check enforces it. Squash merges use the PR title.
- release-please keeps one release PR open per component. Merging it creates the tag (`mobile-v1.5.0`, `backend-v1.8.0`) and the changelog. The changelog also feeds Play's "What's new" text.

## 2. API versioning and update policy

### Requests

Every tRPC request and socket connection from the app sends these headers:

| Header | Example |
|---|---|
| `x-app-platform` | `android` / `ios` |
| `x-app-build` | `412` |
| `x-api-level` | `5` |

When a procedure changes in a breaking way, it gets a new version (`alertsListV5`, or a `v5` sub-router) instead of an in-place edit. Socket events are versioned the same way. The backend keeps serving every API level used by any build at or above `minSupportedBuild`.

### Version policy

`config/version-policy.json` lives in the repo, so every change goes through a PR:

```json
{
  "platforms": ["android"],
  "android": { "minSupportedBuild": 380, "recommendedBuild": 412, "storeUrl": "https://play.google.com/store/apps/details?id=com.escronet" },
  "ios":     { "minSupportedBuild": 0,   "recommendedBuild": 0,   "storeUrl": "" },
  "message": { "en": "…", "ro": "…", "ru": "…" }
}
```

- The backend loads the file and serves it from the public `app.versionPolicy` procedure.
- nginx also serves it as a static file, so the app can still read it when the API is down.
- An env var override exists for emergencies only.
- `platforms` lists the platforms the store gate checks. Add `"ios"` once the app is published in the App Store.

### App behaviour

The app checks the policy on start, on return to the foreground, and whenever a request returns `UPGRADE_REQUIRED`. All texts exist in en/ro/ru.

| Situation | Android | iOS |
|---|---|---|
| Build ≥ `recommendedBuild` | Nothing | Nothing |
| Build < `recommendedBuild` | Dismissible popup, Play In-App Updates *flexible* flow | Dismissible popup with App Store link |
| Build < `minSupportedBuild` | Blocking screen, Play In-App Updates *immediate* flow | Blocking screen with App Store link |

- Below the minimum, the backend answers with the typed `UPGRADE_REQUIRED` error (HTTP 426).
- The blocking screen covers only server features: guardian link, alerts, cloud transcription. **On-device detection keeps running.**
- A persistent notification tells the user to update to keep guardian alerts working.

## 3. Breaking changes: expand, release, contract

The backend never deploys a change that breaks builds still in use. A breaking change ships in three steps:

| Step | What ships | Gate |
|---|---|---|
| **A. Expand** (backend) | New API level added **next to** the old one. Database migrations only add things (new tables, nullable or defaulted columns, writes to both old and new). | None. CI proves the change is additive, and it **auto-deploys**. |
| **B. Mobile release** | Apps switch to the new API level. Internal track and TestFlight testers use the **prod** backend, which is safe because step A is live. | Normal store release |
| **C. Contract** (backend and policy) | Raise `minSupportedBuild` to the step B build. Remove the old API level. Destructive migrations (drop, rename, `NOT NULL` without a default). | **Store gate** (section 4): merges and deploys only when the step B builds are available in the stores. |

A **native core change** is a fix every user must get even though it doesn't touch the API, such as a detection bug or a fix to the lock-screen warning. It skips step A: after the store release, a PR raises `minSupportedBuild`, behind the same gate.

Why not a single PR that changes the backend after the apps ship? The new apps would go live calling procedures that don't exist yet, and they would fail until the gate passed. Expanding first means the backend is always ahead of the apps.

### How CI tells the steps apart

| Check | Passes when | Fails when |
|---|---|---|
| **Contract diff** (tRPC router zod schemas exported to JSON Schema, compared with the last `backend-v*` tag) | Additions only | Removals or changes, unless the PR is a step C PR |
| **Migration lint** | New migrations are additive | Destructive SQL appears outside a step C PR |
| **Mobile release check** (`android.yml` / `ios.yml`) | Prod backend `/version` reports an `API_LEVEL` at least as high as the app needs | The backend is behind the app |

A step C PR either raises `minSupportedBuild` in `config/version-policy.json` or carries the `breaking` label.

## 4. Store gate

`store-gate` is a required check on step C PRs.

1. **Find the required builds.** The check reads them from the PR's `config/version-policy.json` diff (the new `minSupportedBuild` for each platform in `platforms`).
2. **Android, using the Play Developer API.** The production track must contain the build at **100% rollout**. During a staged rollout most users cannot install the update yet, so forcing it would lock them out of guardian features.
3. **iOS, using the App Store Connect API**, once iOS is in `platforms`:
   - The version must be `READY_FOR_SALE`. Phased release only throttles *automatic* updates; anyone can update by hand.
   - The public iTunes lookup for the Moldova (`md`) storefront must also return the version, which confirms it has reached the store.
4. **Re-check and merge.** `store-gate.yml` re-runs the check every 30 minutes. With auto-merge on, the PR merges as soon as the check passes, and the merge triggers the normal server deploy. `main` therefore always matches prod.

## 5. Testing without staging

### PR CI with a throwaway stack

The stack runs inside the GitHub runner with docker compose and is deleted after the job. It is not a staging server.

- **Upgrade path.** Check out the last backend release tag and run its migrations, then run the new ones. This tests the path prod will take. It uses synthetic data only; prod data is never copied.
- **Backward compatibility.** For every mobile release tag still at or above `minSupportedBuild`, take `packages/shared` from that tag. Call the new backend and validate its responses with the **old** zod schemas.
- **Contract diff and migration lint**, as described in section 3.
- **Always run:** install, build shared types, `typecheck` in every package, lint (the frontend ESLint setup must be fixed first), PR title lint.
- **Run when the relevant paths change:**
  - Shared: `check-scam-patterns.mjs` and the i18n key match across en/ro/ru.
  - Backend: unit tests.
  - Android: `compileDebugKotlin`, `assembleDebug`, and the analyzer self-test as a JVM unit test.
  - iOS: simulator build.
  - Transcriber: ruff and an import smoke test.
  - Docker: build the changed images without pushing them.

### Testing in prod

- Accounts flagged `isInternal` mark test devices.
- New features stay behind server flags that are on only for internal accounts (dark launch).
- Alerts and statistics from internal accounts are kept separate from real users' data.

## 6. Prod deploy (blue/green on the prod host)

The deploy runs on the self-hosted runner on the server. It replaces Watchtower and the mutable image tags.

1. Take an encrypted `pg_dump` backup.
2. Run migrations as a one-shot step instead of on backend start. Outside step C they only add things, so the running (old) code keeps working.
3. Start the new backend container (green) next to the running one (blue).
4. Smoke-test green directly: health check, tRPC ping, and a guardian-alert round trip using internal test accounts.
5. Switch the nginx upstream to green. Socket clients reconnect on their own.
6. Watch for 10 minutes: health checks and the nginx 5xx rate.
   - If they get worse, switch back to blue automatically.
   - If they hold, stop blue.
7. **Transcriber:** start the new worker. Let the old one finish its current job before stopping it. Queue job payloads carry a version number.
8. **Frontend:** the same container swap and rollback.

After a step C deploy, switching back to blue doesn't undo the database changes; the backup is the fallback. That is one reason step C stays small and gated.

## 7. Workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | PR, push | Section 5 checks. These are required for merging to `main`. |
| `release-please.yml` | Push to `main` | Release PRs, tags and changelogs per component |
| `server.yml` | Push to `main` | Build images with fixed tags, then the section 6 deploy. Steps A and C use the same pipeline; only the merge gate differs. |
| `store-gate.yml` | Step C PRs, and every 30 min | Section 4 check, then auto-merge |
| `android.yml` | Main push, `mobile-v*` tag | **Main push:** signed AAB to the internal track. **Tag:** promote **the same AAB** to production with a staged rollout, after the API level check. |
| `android-rollout.yml` | Daily schedule, manual halt | Steps the production rollout 10% → 25% → 50% → 100%. Reaching 100% is what lets the store gate pass. |
| `ios.yml` | PR, main push, `mobile-v*` tag | **PR:** simulator build. **Main:** TestFlight build for internal testers. **Tag:** submit for review with Apple's 7-day phased release, then release automatically after approval. Signing uses fastlane match only, and the Xcode project is committed. |

Required secrets:
- Play service account
- App Store Connect API key
- match repo and password
- Docker Hub token
- Encryption key for the backup

## 8. Implementation order

1. ~~`ci.yml` with required checks, the frontend ESLint fix, and PR title lint.~~ Done, see [ci.yml today](#ciyml-today).
2. Server: fixed image tags, explicit migration step, blue/green deploy with backup and rollback, then remove Watchtower. **Server side done 2026-12-24** (`deploy/blue-green.sh`, compose colours, Watchtower removed; see [deployment.md](deployment.md#subsequent-deploys-bluegreen)). [server.yml](../.github/workflows/server.yml) builds the `sha-` tags and runs the script after CI passes on `main`. Not built yet: the guardian-alert round trip in the smoke test (needs internal test accounts) and the nginx 5xx-rate check during the watch.
3. Version headers, `config/version-policy.json`, `app.versionPolicy`, the 426 middleware, and the update popup and blocking screen in the app.
4. release-please, the shared build number, the merged `ios.yml`, Android promotion and rollout.
5. Contract diff, migration lint, the backward-compatibility suite, and `store-gate.yml`.
6. Later: OTA updates.

## Current state

What runs today, and what this design replaces:

| Workflow | Today | Known issues |
|---|---|---|
| [android-release.yml](../.github/workflows/android-release.yml) | Every push to `main` sends a signed AAB to the Play internal track. A source hash skips unchanged builds. | The hash only covers `.ts/.tsx/.kt/.java/.json` files, so a change to the manifest, `res/`, assets or the Gradle settings alone skips the release. `versionName` is the root `package.json` version for every build. |
| [ios.yml](../.github/workflows/ios.yml), [testflight.yml](../.github/workflows/testflight.yml) | Both can upload to TestFlight. | Two different signing setups (match vs p12 secrets). The Xcode project is generated during CI by `ios-scaffold.sh`. The build number is `run_number`, which differs from Android's. |
| [server.yml](../.github/workflows/server.yml) | After CI passes on `main` (or by hand): builds `backend-sha-<short>`, `frontend-…`, `transcriber-…` on the self-hosted runner, then runs `deploy/blue-green.sh`. Replaced `deploy.yml` and Watchtower on 2026-12-24. | Needs the `BACKUP_KEY` secret. A failed deploy leaves the previous colour serving; migrations stay applied. |
| [ci.yml](../.github/workflows/ci.yml) | PR and `main` checks, described below. | No backend unit tests yet. Not yet a required check: set **CI passed** as required in the `main` branch protection. |

### ci.yml today

Runs on every PR and every push to `main`. Branch protection should require only **CI passed**, which fails if any other job failed and passes when a path-filtered job was skipped.

| Job | Runs | Checks |
|---|---|---|
| PR title | PRs | Conventional Commits types: feat, fix, perf, refactor, docs, test, build, ci, chore, revert |
| Typecheck, lint, shared checks | Always | Shared types build; `typecheck` and `lint` in every workspace; `check:patterns` (JS analyzer against `scam-patterns.fixtures.json`); `check:locales` (same keys, plural forms and `{{placeholders}}` in en/ro/ru) |
| Android Kotlin compile | `apps/mobile`, `packages` or the lockfile changed | `app:compileDebugKotlin`, with a placeholder `google-services.json` (the real one is gitignored) and the Whisper model cached |
| Transcriber lint | `apps/transcriber` changed | `ruff check` with the rules pinned in `apps/transcriber/ruff.toml`, and a byte-compile |
| Docker build | Backend, frontend, transcriber or `packages` changed | Builds the three images without pushing, with a GitHub Actions layer cache |

Notes:
- **ESLint** uses flat configs in all three apps (`eslint.config.mjs`). The frontend failure came from the out-of-tree pnpm virtual store (`virtual-store-dir=C:\escrvs` in `.npmrc`): `eslint-config-next` couldn't resolve `next`. A `pnpm.packageExtensions` entry in the root `package.json` now declares `next` as its peer. CI deletes the `virtual-store-dir` line before installing, as the Dockerfiles do.
- The root `typecheck` and `lint` scripts use `--filter !escronet`, so `pnpm -r` doesn't run the root package's own script again.
- **Not yet:** the analyzer self-test as a JVM unit test (`TranscriptAnalyzer` uses `android.icu` regexes, so it needs Robolectric or an instrumented test; the app still runs it in debug builds), `assembleDebug`, the iOS simulator build (still in `ios.yml`, which runs on PRs), backend unit tests, and the upgrade-path and backward-compatibility suites (step 5).

## Later: OTA updates

OTA updates would push JS and translation changes without a store review, using a self-hosted updater or `expo-updates` in the bare RN app. CodePush is not an option, since App Center was retired in 2025. They would only cover JS and assets: Kotlin, whisper.cpp and permission changes still need a store build. Each bundle must be tied to a native fingerprint and, because this is a security app, **code-signed**.
