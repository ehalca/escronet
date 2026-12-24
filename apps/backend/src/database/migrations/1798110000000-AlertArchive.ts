import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Archived alerts. Each side archives on its own: the protected user archives the alert
 * (alerts.archived_at), each guardian archives their notification of it
 * (alert_notifications.archived_at). unarchived_at restarts the auto-archive clock, so a
 * restored alert isn't archived again by the next run. users.alert_auto_archive is the
 * age after which the hourly job archives ended alerts: 1d, 1w (default) or 1m.
 */
export class AlertArchive1798110000000 implements MigrationInterface {
    name = 'AlertArchive1798110000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "alerts" ADD "archived_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "alerts" ADD "unarchived_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "alert_notifications" ADD "archived_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "alert_notifications" ADD "unarchived_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "users" ADD "alert_auto_archive" character varying(4) NOT NULL DEFAULT '1w'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "alert_auto_archive"`);
        await queryRunner.query(`ALTER TABLE "alert_notifications" DROP COLUMN "unarchived_at"`);
        await queryRunner.query(`ALTER TABLE "alert_notifications" DROP COLUMN "archived_at"`);
        await queryRunner.query(`ALTER TABLE "alerts" DROP COLUMN "unarchived_at"`);
        await queryRunner.query(`ALTER TABLE "alerts" DROP COLUMN "archived_at"`);
    }

}
