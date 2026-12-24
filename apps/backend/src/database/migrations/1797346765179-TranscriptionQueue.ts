import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Server-side transcription queue (docs/server-transcription.md).
 *
 * Generated from the entities, then edited by hand:
 * - `transcription_jobs` is UNLOGGED: audio never reaches the WAL, replicas or WAL-based
 *   backups. A Postgres crash empties the table, which is acceptable for a live queue
 *   (phones fall back to on-device transcription). An unlogged table may reference a
 *   logged one (jobs → sessions), not the other way round.
 * - Aggressive autovacuum on the jobs table and its TOAST table: setting audio to NULL
 *   leaves the old row version (with the audio) on disk until VACUUM reclaims it.
 * - Triggers NOTIFY workers (`transcription_jobs`) when a row becomes `queued` and the
 *   backend (`transcription_done`) when it becomes `transcribed`, so producers can't
 *   forget to notify. The payload is the job id.
 */
export class TranscriptionQueue1797346765179 implements MigrationInterface {
    name = 'TranscriptionQueue1797346765179'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "transcription_sessions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "caller_hash" character varying(128) NOT NULL, "call_started_at" TIMESTAMP WITH TIME ZONE NOT NULL, "language" character varying(8) NOT NULL DEFAULT 'auto', "status" character varying(16) NOT NULL DEFAULT 'active', "escalated_at" TIMESTAMP WITH TIME ZONE, "category" character varying(64), "score" double precision, "transcript_snippet" text, "chunks_received" integer NOT NULL DEFAULT '0', "chunks_done" integer NOT NULL DEFAULT '0', "ended_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_80b891365fd0c40d5d33f273530" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_transcription_sessions_user_status" ON "transcription_sessions" ("user_id", "status") `);
        await queryRunner.query(`CREATE UNLOGGED TABLE "transcription_jobs" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "session_id" uuid NOT NULL, "chunk_index" integer NOT NULL, "audio" bytea, "audio_format" character varying(16) NOT NULL DEFAULT 'm4a-aac', "language" character varying(8) NOT NULL DEFAULT 'auto', "status" character varying(16) NOT NULL DEFAULT 'queued', "priority" smallint NOT NULL DEFAULT '0', "attempts" smallint NOT NULL DEFAULT '0', "locked_by" character varying(64), "lease_expires_at" TIMESTAMP WITH TIME ZONE, "deadline_at" TIMESTAMP WITH TIME ZONE NOT NULL, "transcript" text, "result_language" character varying(8), "enqueued_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "started_at" TIMESTAMP WITH TIME ZONE, "finished_at" TIMESTAMP WITH TIME ZONE, "error" text, CONSTRAINT "UQ_transcription_jobs_session_chunk" UNIQUE ("session_id", "chunk_index"), CONSTRAINT "PK_9fa2f74330aeb693b0c49d7f58c" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_transcription_jobs_enqueued_at" ON "transcription_jobs" ("enqueued_at") `);
        await queryRunner.query(`CREATE INDEX "IDX_transcription_jobs_transcribed" ON "transcription_jobs" ("finished_at") WHERE "status" = 'transcribed'`);
        await queryRunner.query(`CREATE INDEX "IDX_transcription_jobs_processing" ON "transcription_jobs" ("lease_expires_at") WHERE "status" = 'processing'`);
        await queryRunner.query(`CREATE INDEX "IDX_transcription_jobs_queued" ON "transcription_jobs" ("priority", "enqueued_at") WHERE "status" = 'queued'`);
        await queryRunner.query(`ALTER TABLE "users" ADD "server_transcription_enabled" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "users" ADD "server_transcription_consent_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "users" ADD "server_transcription_consent_version" character varying(16)`);
        await queryRunner.query(`ALTER TABLE "users" ADD "device_tier" character varying(8)`);
        await queryRunner.query(`ALTER TABLE "users" ADD "device_rtf" real`);
        await queryRunner.query(`ALTER TABLE "alerts" ADD "call_session_id" uuid`);
        await queryRunner.query(`ALTER TABLE "alerts" ADD CONSTRAINT "UQ_0ac0b5d2f4cb730d1f550d1eebd" UNIQUE ("call_session_id")`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD CONSTRAINT "FK_4f66d51ce3e6788b7f24a8cc44e" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" ADD CONSTRAINT "FK_85ae065378921a4400e39e6b36f" FOREIGN KEY ("session_id") REFERENCES "transcription_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);

        await queryRunner.query(`
            ALTER TABLE "transcription_jobs" SET (
                autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 50,
                toast.autovacuum_vacuum_scale_factor = 0, toast.autovacuum_vacuum_threshold = 50
            )`);
        await queryRunner.query(`
            CREATE FUNCTION transcription_jobs_notify() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.status = 'queued' THEN
                    PERFORM pg_notify('transcription_jobs', NEW.id::text);
                ELSIF NEW.status = 'transcribed' THEN
                    PERFORM pg_notify('transcription_done', NEW.id::text);
                END IF;
                RETURN NULL;
            END $$`);
        await queryRunner.query(`
            CREATE TRIGGER transcription_jobs_notify
            AFTER INSERT OR UPDATE OF status ON "transcription_jobs"
            FOR EACH ROW EXECUTE FUNCTION transcription_jobs_notify()`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TRIGGER IF EXISTS transcription_jobs_notify ON "transcription_jobs"`);
        await queryRunner.query(`DROP FUNCTION IF EXISTS transcription_jobs_notify()`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" DROP CONSTRAINT "FK_85ae065378921a4400e39e6b36f"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP CONSTRAINT "FK_4f66d51ce3e6788b7f24a8cc44e"`);
        await queryRunner.query(`ALTER TABLE "alerts" DROP CONSTRAINT "UQ_0ac0b5d2f4cb730d1f550d1eebd"`);
        await queryRunner.query(`ALTER TABLE "alerts" DROP COLUMN "call_session_id"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "device_rtf"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "device_tier"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "server_transcription_consent_version"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "server_transcription_consent_at"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "server_transcription_enabled"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_transcription_jobs_queued"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_transcription_jobs_processing"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_transcription_jobs_transcribed"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_transcription_jobs_enqueued_at"`);
        await queryRunner.query(`DROP TABLE "transcription_jobs"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_transcription_sessions_user_status"`);
        await queryRunner.query(`DROP TABLE "transcription_sessions"`);
    }

}
