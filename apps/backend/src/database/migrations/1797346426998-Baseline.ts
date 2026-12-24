import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Baseline: the schema as it existed when `synchronize` was switched off (2026-12-15),
 * generated from the entities against an empty database.
 *
 * Databases created earlier by `synchronize` (production, existing dev setups) already
 * have this schema; on those the migration only gets recorded as applied. Verified
 * that the production schema matched the entities exactly before switching.
 */
export class Baseline1797346426998 implements MigrationInterface {
    name = 'Baseline1797346426998'

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("users")) return; // pre-existing schema from synchronize

        await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
        await queryRunner.query(`CREATE TABLE "guardian_relations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "guardian_user_id" uuid NOT NULL, "user_label" character varying(100), "guardian_label" character varying(100), CONSTRAINT "UQ_4cdc92b28b95aa80e27c35d5b3b" UNIQUE ("user_id", "guardian_user_id"), CONSTRAINT "PK_e87c5d244859594612f7a4ec263" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "guardian_links" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "code" character varying(8) NOT NULL, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "used_at" TIMESTAMP WITH TIME ZONE, "user_id" uuid NOT NULL, "relation_id" uuid, CONSTRAINT "UQ_197a86aa475ec896d26c488753e" UNIQUE ("code"), CONSTRAINT "PK_a5ef0b9de24a0d6e502b752df40" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "firebase_uid" character varying(144), "device_id" character varying(128), "fcm_token" text, CONSTRAINT "UQ_0fd54ced5cc75f7cb92925dd803" UNIQUE ("firebase_uid"), CONSTRAINT "UQ_69c064f0f99e36e4e44c702d673" UNIQUE ("device_id"), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "alert_notifications" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "alert_id" uuid NOT NULL, "guardian_user_id" uuid NOT NULL, "fcm_token_snapshot" text, "delivered" boolean NOT NULL DEFAULT false, "delivered_at" TIMESTAMP WITH TIME ZONE, "seen" boolean NOT NULL DEFAULT false, "seen_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_4e0b86df24774d1111c4a02b9c9" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TYPE "public"."reports_type_enum" AS ENUM('delivery', 'police_ticket', 'credit', 'stolen_identity', 'tech_support', 'investment', 'romance_lottery', 'bank_impersonation', 'others')`);
        await queryRunner.query(`CREATE TABLE "reports" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "alert_id" uuid NOT NULL, "reporter_id" uuid NOT NULL, "type" "public"."reports_type_enum" NOT NULL, CONSTRAINT "UQ_e99fc8f4ef8ff0dd63a7231f82d" UNIQUE ("alert_id", "reporter_id"), CONSTRAINT "PK_d9013193989303580053c0b5ef6" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "alerts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "caller_hash" character varying(128) NOT NULL, "risk_level" character varying(20) NOT NULL, "score" double precision, "transcript_snippet" text, "category" character varying(64), "call_duration" integer, "call_started_at" TIMESTAMP WITH TIME ZONE, "detected_at" TIMESTAMP WITH TIME ZONE NOT NULL, "status" character varying(16) NOT NULL DEFAULT 'active', "hung_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_60f895662df096bfcdfab7f4b96" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TYPE "public"."callers_risk_level_enum" AS ENUM('lowest', 'low', 'medium', 'high', 'highest')`);
        await queryRunner.query(`CREATE TABLE "callers" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "phone_number" character varying NOT NULL, "risk_level" "public"."callers_risk_level_enum" NOT NULL, "deleteAt" TIMESTAMP, CONSTRAINT "UQ_9af5ce396b8610ff1ff16d50046" UNIQUE ("phone_number"), CONSTRAINT "PK_ac1c230e18ea6690e90b3faa11a" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "guardian_relations" ADD CONSTRAINT "FK_0d4b04f416eebb66ffd910c0a7f" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "guardian_relations" ADD CONSTRAINT "FK_e6cb6f8a0e03e5c039a55f6905a" FOREIGN KEY ("guardian_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "guardian_links" ADD CONSTRAINT "FK_d6486ae33b8148b26e1bfec6cdc" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "guardian_links" ADD CONSTRAINT "FK_392bf04e86bd5ea089fe680c656" FOREIGN KEY ("relation_id") REFERENCES "guardian_relations"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "alert_notifications" ADD CONSTRAINT "FK_4efd9357c55ffe0a97ecfacd020" FOREIGN KEY ("alert_id") REFERENCES "alerts"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "alert_notifications" ADD CONSTRAINT "FK_3e5cbddac2c03aeac736cdcef48" FOREIGN KEY ("guardian_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "reports" ADD CONSTRAINT "FK_dbc03925a5fd2c40a77dee0cb97" FOREIGN KEY ("alert_id") REFERENCES "alerts"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "reports" ADD CONSTRAINT "FK_9459b9bf907a3807ef7143d2ead" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "alerts" ADD CONSTRAINT "FK_f1eba840c1761991f142affee66" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    }

    public async down(): Promise<void> {
        // Reverting the baseline would drop every table. Restore from a backup instead.
        throw new Error("The baseline migration cannot be reverted");
    }

}
