import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { Customer } from '../customers/customer.entity.js';
import { PaymentMethod } from '../payment-methods/payment-method.entity.js';
import { ShippingZone } from '../shipping-zones/shipping-zone.entity.js';
import { OrderItem } from './order-item.entity.js';
import { OrderStatusHistory } from './order-status-history.entity.js';

@Entity('orders')
export class Order {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'order_number', type: 'varchar' })
  orderNumber: string;

  @Column({ name: 'customer_id', type: 'int', nullable: true })
  customerId: number | null;

  @ManyToOne(() => Customer, { nullable: true })
  @JoinColumn({ name: 'customer_id' })
  customer: Customer | null;

  @Column({ name: 'shipping_zone_id', type: 'int', nullable: true })
  shippingZoneId: number | null;

  @ManyToOne(() => ShippingZone, { nullable: true })
  @JoinColumn({ name: 'shipping_zone_id' })
  shippingZone: ShippingZone | null;

  @Column({ name: 'payment_method_id', type: 'int', nullable: true })
  paymentMethodId: number | null;

  @ManyToOne(() => PaymentMethod, { nullable: true })
  @JoinColumn({ name: 'payment_method_id' })
  paymentMethodRef: PaymentMethod | null;

  @Column({ name: 'payment_method', type: 'varchar', nullable: true })
  paymentMethod: string | null;

  @Column({ name: 'payment_gateway', type: 'varchar', nullable: true })
  paymentGateway: string | null;

  @Column({ name: 'transaction_id', type: 'varchar', nullable: true })
  transactionId: string | null;

  @Column({ name: 'gateway_val_id', type: 'varchar', nullable: true })
  gatewayValId: string | null;

  @Column({ name: 'gateway_response', type: 'json', nullable: true })
  gatewayResponse: Record<string, unknown> | null;

  @Column({ name: 'payment_date', type: 'date', nullable: true })
  paymentDate: string | null;

  @Column({ name: 'coupon_id', type: 'int', nullable: true })
  couponId: number | null;

  @Column({ name: 'coupon_code', type: 'varchar', nullable: true })
  couponCode: string | null;

  @Column({ name: 'discount_amount', type: 'decimal', precision: 10, scale: 2 })
  discountAmount: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  subtotal: string;

  @Column({ name: 'shipping_charge', type: 'decimal', precision: 10, scale: 2 })
  shippingCharge: string;

  @Column({ name: 'total_amount', type: 'decimal', precision: 10, scale: 2 })
  totalAmount: string;

  @Column({
    name: 'payment_status',
    type: 'enum',
    enum: ['pending', 'paid', 'failed', 'refunded'],
  })
  paymentStatus: 'pending' | 'paid' | 'failed' | 'refunded';

  @Column({
    name: 'order_status',
    type: 'enum',
    enum: ['pending', 'processing', 'shipped', 'delivered', 'cancelled'],
  })
  orderStatus: 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled';

  /** Who this order is for, as typed when it was placed. */
  @Column({ name: 'shipping_name', type: 'varchar', nullable: true })
  shippingName: string | null;

  /** The number to call about this order; may differ from the account's. */
  @Column({ name: 'shipping_phone', type: 'varchar', nullable: true })
  shippingPhone: string | null;

  @Column({ name: 'shipping_address', type: 'text' })
  shippingAddress: string;

  /** 'steadfast' | 'pathao' once the parcel is booked (see src/couriers). */
  @Column({ type: 'varchar', nullable: true })
  courier: string | null;

  @Column({ name: 'courier_consignment_id', type: 'varchar', nullable: true })
  courierConsignmentId: string | null;

  @Column({ name: 'courier_tracking_code', type: 'varchar', nullable: true })
  courierTrackingCode: string | null;

  /** The courier's own latest status for the parcel, e.g. in_review, delivered. */
  @Column({ name: 'courier_status', type: 'varchar', nullable: true })
  courierStatus: string | null;

  @Column({
    name: 'courier_cod_amount',
    type: 'decimal',
    precision: 10,
    scale: 2,
    nullable: true,
  })
  courierCodAmount: string | null;

  @Column({ name: 'courier_booked_at', type: 'timestamp', nullable: true })
  courierBookedAt: Date | null;

  @Column({ name: 'courier_checked_at', type: 'timestamp', nullable: true })
  courierCheckedAt: Date | null;

  @Column({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;

  @OneToMany(() => OrderItem, (item) => item.order)
  items: Relation<OrderItem>[];

  @OneToMany(() => OrderStatusHistory, (history) => history.order)
  statusHistories: Relation<OrderStatusHistory>[];
}

/** The name on the order itself; the customer record's name can change later. */
export const recipientName = (
  order: Pick<Order, 'shippingName' | 'customer'>,
): string | null => order.shippingName || order.customer?.name || null;

/** The phone on the order itself, else the customer record's. */
export const recipientPhone = (
  order: Pick<Order, 'shippingPhone' | 'customer'>,
): string | null => order.shippingPhone || order.customer?.phone || null;
