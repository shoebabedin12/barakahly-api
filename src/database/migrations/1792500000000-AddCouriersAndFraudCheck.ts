import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Courier booking (Steadfast, Pathao) and COD fraud checks:
 * - orders gets the courier booking it was sent with and that parcel's latest status;
 * - courier_accounts holds each courier's API credentials (secret, never returned
 *   by the API) and Pathao's cached access token;
 * - phone_blocklist is the admin-curated list of numbers that may not order, or
 *   may not pay cash on delivery;
 * - courier_fraud_checks caches what the couriers report about a phone's
 *   delivery history (their lookups have small quotas).
 */
export class AddCouriersAndFraudCheck1792500000000 implements MigrationInterface {
  name = 'AddCouriersAndFraudCheck1792500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE \`orders\`
        ADD COLUMN \`courier\` varchar(20) NULL AFTER \`shipping_address\`,
        ADD COLUMN \`courier_consignment_id\` varchar(64) NULL AFTER \`courier\`,
        ADD COLUMN \`courier_tracking_code\` varchar(64) NULL AFTER \`courier_consignment_id\`,
        ADD COLUMN \`courier_status\` varchar(64) NULL AFTER \`courier_tracking_code\`,
        ADD COLUMN \`courier_cod_amount\` decimal(10,2) NULL AFTER \`courier_status\`,
        ADD COLUMN \`courier_booked_at\` timestamp NULL AFTER \`courier_cod_amount\`,
        ADD COLUMN \`courier_checked_at\` timestamp NULL AFTER \`courier_booked_at\`,
        ADD KEY \`orders_courier_index\` (\`courier\`, \`courier_status\`)
    `);
    await queryRunner.query(`
      CREATE TABLE \`courier_accounts\` (
        \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
        \`provider\` varchar(20) NOT NULL,
        \`enabled\` tinyint(1) NOT NULL DEFAULT 0,
        \`credentials\` json NULL,
        \`token\` json NULL,
        \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`courier_accounts_provider_unique\` (\`provider\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await queryRunner.query(`
      CREATE TABLE \`phone_blocklist\` (
        \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
        \`phone\` varchar(20) NOT NULL,
        \`action\` enum('block_order','no_cod') NOT NULL DEFAULT 'no_cod',
        \`reason\` varchar(255) NULL,
        \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`phone_blocklist_phone_unique\` (\`phone\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await queryRunner.query(`
      CREATE TABLE \`courier_fraud_checks\` (
        \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
        \`phone\` varchar(20) NOT NULL,
        \`provider\` varchar(20) NOT NULL,
        \`result\` json NOT NULL,
        \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`courier_fraud_checks_phone_provider_unique\` (\`phone\`, \`provider\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE `courier_fraud_checks`');
    await queryRunner.query('DROP TABLE `phone_blocklist`');
    await queryRunner.query('DROP TABLE `courier_accounts`');
    await queryRunner.query(`
      ALTER TABLE \`orders\`
        DROP KEY \`orders_courier_index\`,
        DROP COLUMN \`courier_checked_at\`,
        DROP COLUMN \`courier_booked_at\`,
        DROP COLUMN \`courier_cod_amount\`,
        DROP COLUMN \`courier_status\`,
        DROP COLUMN \`courier_tracking_code\`,
        DROP COLUMN \`courier_consignment_id\`,
        DROP COLUMN \`courier\`
    `);
  }
}
