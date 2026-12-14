import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Optional show window for banners: hidden before starts_at and after ends_at (both UTC, NULL = no limit). */
export class AddBannerSchedule1792600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `banners` ADD COLUMN `starts_at` timestamp NULL DEFAULT NULL AFTER `status`, ADD COLUMN `ends_at` timestamp NULL DEFAULT NULL AFTER `starts_at`',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `banners` DROP COLUMN `starts_at`, DROP COLUMN `ends_at`',
    );
  }
}
