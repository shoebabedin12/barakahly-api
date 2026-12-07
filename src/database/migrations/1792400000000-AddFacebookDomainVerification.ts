import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Meta Business Manager domain verification code, rendered by the storefront as a meta tag. */
export class AddFacebookDomainVerification1792400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `settings` ADD COLUMN `facebook_domain_verification` varchar(255) NULL AFTER `facebook_pixel_id`',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `settings` DROP COLUMN `facebook_domain_verification`',
    );
  }
}
