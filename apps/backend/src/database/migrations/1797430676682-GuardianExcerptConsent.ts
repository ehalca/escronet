import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Separate consent for showing alert excerpts to guardians (docs/guardian.md). Off for
 * everyone, existing users included: guardians keep seeing risk level and category, and
 * see excerpts again only after the protected user turns sharing on.
 *
 * Also masks digits in excerpts already stored: the phone used to send the first 200
 * characters unmasked, and the privacy policy promises digits are hidden.
 */
export class GuardianExcerptConsent1797430676682 implements MigrationInterface {
    name = 'GuardianExcerptConsent1797430676682'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" ADD "guardian_excerpts_enabled" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "users" ADD "guardian_excerpts_consent_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`UPDATE "alerts" SET "transcript_snippet" = regexp_replace("transcript_snippet", '[0-9]', '•', 'g') WHERE "transcript_snippet" ~ '[0-9]'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "guardian_excerpts_consent_at"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "guardian_excerpts_enabled"`);
    }

}
