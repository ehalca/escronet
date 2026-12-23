import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Shadow scam classifier (laya) in the transcription worker: its per-chunk verdict on the
 * job, the per-call summary on the session (plus the chunk the regex escalated on, to
 * compare who fired first), and anonymous daily counts that outlive the 24 h session
 * retention. See docs/server-transcription.md#scam-classifier-shadow-mode.
 */
export class ScamClassifierShadow1797778338243 implements MigrationInterface {
    name = 'ScamClassifierShadow1797778338243'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "classifier_shadow_daily" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "day" date NOT NULL, "model" character varying(32) NOT NULL, "threshold" real NOT NULL, "sessions" integer NOT NULL DEFAULT '0', "both_hits" integer NOT NULL DEFAULT '0', "regex_only" integer NOT NULL DEFAULT '0', "classifier_only" integer NOT NULL DEFAULT '0', "classifier_earlier" integer NOT NULL DEFAULT '0', "chunks" integer NOT NULL DEFAULT '0', CONSTRAINT "UQ_classifier_shadow_daily_day_model" UNIQUE ("day", "model"), CONSTRAINT "PK_bc982f1aa78566907da9d70f245" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD "escalated_chunk" integer`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD "classifier_score" real`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD "classifier_category" character varying(32)`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD "classifier_model" character varying(32)`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD "classifier_hit_chunk" integer`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" ADD "classifier_chunks" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" ADD "classifier_score" real`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" ADD "classifier_category" character varying(32)`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" ADD "classifier_model" character varying(32)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "transcription_jobs" DROP COLUMN "classifier_model"`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" DROP COLUMN "classifier_category"`);
        await queryRunner.query(`ALTER TABLE "transcription_jobs" DROP COLUMN "classifier_score"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP COLUMN "classifier_chunks"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP COLUMN "classifier_hit_chunk"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP COLUMN "classifier_model"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP COLUMN "classifier_category"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP COLUMN "classifier_score"`);
        await queryRunner.query(`ALTER TABLE "transcription_sessions" DROP COLUMN "escalated_chunk"`);
        await queryRunner.query(`DROP TABLE "classifier_shadow_daily"`);
    }

}
