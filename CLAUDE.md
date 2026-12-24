# Escronet — Claude Development Guide

Escronet is an on-device scam call prevention platform. It detects calls from unsaved contacts, transcribes in-call audio via on-device Whisper (whisper.cpp, in Kotlin), flags scam phrases in transcripts with a keyword analyzer, and fires a local notification if the call looks like a scam. Alerts can also be forwarded to designated contacts via the backend.

## Monorepo layout

| Workspace    | Path               | Stack                                   |
| ------------ | ------------------ | --------------------------------------- |
| Mobile app   | `apps/mobile/`     | React Native 0.76, Kotlin, whisper.cpp  |
| Backend API  | `apps/backend/`    | NestJS, TypeORM, PostgreSQL, tRPC       |
| Shared types | `packages/shared/` | tRPC router, Zod contracts              |
| Transcriber  | `apps/transcriber/`| Python, faster-whisper, Postgres queue (opt-in server transcription; not a pnpm package) |

Package manager: **pnpm 9** with workspaces. Never use `npm` or `yarn`.

## Commands

```bash
# Development
pnpm dev:backend                                   # NestJS with hot reload
pnpm dev:android                                   # Build APK, install, start Metro

# Per-workspace
pnpm --filter @escronet/mobile start               # Metro bundler only
pnpm --filter @escronet/backend build              # Compile NestJS

# Type checking and lint (all workspaces)
pnpm typecheck
pnpm lint

# Database migrations (apps/backend) — schema changes only via migrations, synchronize is off
pnpm --filter @escronet/backend migration:generate src/database/migrations/<Name>
pnpm --filter @escronet/backend migration:run      # also runs automatically on backend start

# Kotlin compile check — always use this to verify native Android changes
cd apps/mobile/android && ./gradlew app:compileDebugKotlin
```

**Call detection is native-only**: All call detection logic lives in Kotlin (`CallDetectionForegroundService`, `CallStateBroadcastReceiver`). There is no JS/TS call detection layer. Do not re-introduce `callDetectionService.ts` or use `asForegroundService: true` in notifee. See [docs/android.md](docs/android.md).

**pnpm only**: This is a pnpm workspace. Running `npm install` will corrupt the lockfile.

## Code conventions

- file naming: ex: `{keyword}.{type}.ts` - `base.entity.ts`, `user.service.ts`, `auth.controller.ts`

## Entities

All entities should extend from `BaseEntity` in `apps/backend/src/entities/base.entity.ts` to ensure consistent ID and timestamp fields.
All entities should have a corresponding repository in `apps/backend/src/repositories/` that extends `BaseRepository` for common DB operations.
All entities must have a corresponding service in `apps/backend/src/modules/` that implements business logic and is injected into controllers for API handling.
All entities must be registered in `ENTITIES` in `apps/backend/src/database/database.config.ts` to be recognized by TypeORM, and every schema change needs a migration in `apps/backend/src/database/migrations/` (see [docs/backend.md](docs/backend.md#migrations)).
All entities must have a corresponding zod schema in `packages/shared/src/schemas/` for validation and type inference across the codebase and these schemas should be used in the tRPC router for input validation and output typing to ensure consistency and type safety across the application.
All entities must have a implementing interface that will be used for type safety across the codebase. For example, `User` entity should have a corresponding `IUser` interface in `packages/shared/src/interfaces/`, all these interfaces should be inferred from the zod schema to ensure consistency.

## tRPC

All API routes must be defined in `apps/backend/src/trpc/routers/` and mounted in `apps/backend/src/trpc/mount-trpc.ts`.
All API routes must have input validation and output typing using zod schemas defined in `packages/shared/src/schemas/` to ensure consistency and type safety across the application.
All API routes must be implemented in the corresponding service in `apps/backend/src/modules/` to separate business logic from API handling
All tRPC handlers must implement entry point functions with only 1 paramater (input) due to limitations in the tRPC router.

## Reference docs

- [Architecture & data flow](docs/architecture.md) — system design, call detection pipeline, current build state
- [Actors](docs/actors.md) — human roles (USER, GUARDIAN, MODERATOR, ADMIN) and system roles (CALL_ANALYZER, MOBILE_SUPPORT, REMOTE_SUPPORT)
- [Risk levels](docs/risk-levels.md) — how a call's scam risk is classified (NONE → HIGHEST) and what triggers each level
- [Android native layer](docs/android.md) — Kotlin service, broadcast receiver, audio pipeline (recording → Whisper → keyword analysis), call_ended delivery, whisper.cpp build, debug commands
- [Mobile app](docs/mobile.md) — component contracts, native module interfaces, platform conventions
- [Call Processor](docs/call-processor.md) — background service risk-level handling and backend events
- [Analyzer](docs/analyzer.md) — audio chunk pipeline, language support, scam categories, Guardian service emission
- [Guardian Service](docs/guardian.md) — event processor for blocking calls, local alerts, and GUARDIAN notifications
- [Alerts](docs/alerts.md) — alert lifecycle, entity schema, duration tracking, guardian push retry, risk escalation, WebSocket real-time updates, AlertsScreen behaviour
- [Backend](docs/backend.md) — NestJS modules, REST API surface, WebSocket gateway, database, FCM
- [Push Notifications](docs/push-notifications.md) — FCM v22 modular API, Android channel requirements, notification tap navigation, foreground refresh, iOS APNs migration path
- [Authentication](docs/auth.md) — EC P-256 device identity, Firebase Custom Auth flow, `waitForInitialAuthState` pattern, iOS migration notes, setup checklist
- [SMS OTP Banner](docs/sms-otp-banner.md) — OTP detection heuristic, Android overlay implementation, permissions, iOS limitations and alternatives
- [CI/CD and versioning](docs/ci-cd.md) — workflows, API levels and the update policy, expand → mobile release → contract for breaking changes, store gate, blue/green deploy without staging (agreed design, not implemented yet)
- [Server transcription](docs/server-transcription.md) — opt-in cloud transcription for slow phones: device performance tiers, consent, Postgres job queue, GPU worker, privacy and legal copy changes (draft)

#UI

Apps (frontend and mobile) should be localized in 3 languages: English, Romanian and Russian. All user-facing strings must be extracted into i18n JSON files in `apps/mobile/src/i18n/` and accessed via the `t` function from `react-i18next`. See [docs/mobile.md](docs/mobile.md) for React Native i18n conventions.
