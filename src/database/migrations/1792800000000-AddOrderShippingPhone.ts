import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The phone typed for each order, which may differ from the account's own number. */
export class AddOrderShippingPhone1792800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `orders` ADD COLUMN `shipping_phone` varchar(20) NULL AFTER `shipping_name`',
    );
    // Numbers too long for the column (not real ones) stay on the customer only.
    await queryRunner.query(
      'UPDATE `orders` o JOIN `customers` c ON c.id = o.customer_id SET o.shipping_phone = c.phone, o.updated_at = o.updated_at WHERE CHAR_LENGTH(c.phone) <= 20',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `orders` DROP COLUMN `shipping_phone`',
    );
  }
}
