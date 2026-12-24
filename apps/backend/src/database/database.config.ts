import { extname, join } from "node:path";
import type { DataSourceOptions } from "typeorm";
import { Alert } from "../entities/alert.entity";
import { AlertNotification } from "../entities/alert-notification.entity";
import { Caller } from "../entities/caller.entity";
import { ClassifierShadowDaily } from "../entities/classifier-shadow-daily.entity";
import { GuardianLink } from "../entities/guardian-link.entity";
import { GuardianRelation } from "../entities/guardian-relation.entity";
import { Report } from "../entities/report.entity";
import { TranscriptionJob } from "../entities/transcription-job.entity";
import { TranscriptionSession } from "../entities/transcription-session.entity";
import { User } from "../entities/user.entity";

export const ENTITIES = [
  Alert,
  AlertNotification,
  Caller,
  ClassifierShadowDaily,
  GuardianLink,
  GuardianRelation,
  Report,
  TranscriptionJob,
  TranscriptionSession,
  User,
];

type EnvGetter = (key: string, fallback: string) => string;

/**
 * Single source of the TypeORM connection options, used by both the Nest app
 * (app.module.ts) and the migration CLI (data-source.ts).
 *
 * The schema is managed only by migrations: `synchronize` is always off, and pending
 * migrations run automatically on startup, so a deploy (watchtower pull + restart)
 * applies them with no manual step.
 */
export function buildDataSourceOptions(env: EnvGetter): DataSourceOptions {
  return {
    type: "postgres",
    host: env("DB_HOST", "localhost"),
    port: Number(env("DB_PORT", "5432")),
    username: env("DB_USER", "escronet"),
    password: env("DB_PASSWORD", "escronet"),
    database: env("DB_NAME", "escronet"),
    entities: ENTITIES,
    synchronize: false,
    // Match this file's own extension: *.js in dist/, *.ts under ts-node — never *.d.ts.
    migrations: [join(__dirname, "migrations", `*${extname(__filename)}`)],
    migrationsTableName: "migrations",
    migrationsRun: true,
    // Each migration runs in its own transaction; a failing one rolls back alone.
    migrationsTransactionMode: "each",
  };
}
