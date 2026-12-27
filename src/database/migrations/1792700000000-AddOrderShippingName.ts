import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The name typed for each order, kept beside its address. Existing orders get
 * the name their customer has today, so later changes don't reach them.
 */
export class AddOrderShippingName1792700000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `orders` ADD COLUMN `shipping_name` varchar(255) NULL AFTER `shipping_charge`',
    );
    await queryRunner.query(
      'UPDATE `orders` o JOIN `customers` c ON c.id = o.customer_id SET o.shipping_name = c.name, o.updated_at = o.updated_at',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE `orders` DROP COLUMN `shipping_name`');
  }
}
