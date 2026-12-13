import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const COURIER_PROVIDERS = ['steadfast', 'pathao'] as const;
export type CourierProvider = (typeof COURIER_PROVIDERS)[number];

export function isCourierProvider(value: unknown): value is CourierProvider {
  return COURIER_PROVIDERS.includes(value as CourierProvider);
}

/**
 * One row per courier. `credentials` holds API keys and passwords: never
 * return it from the API (couriers.service.ts masks it). `token` caches
 * Pathao's access token between requests.
 */
@Entity('courier_accounts')
export class CourierAccount {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar' })
  provider: CourierProvider;

  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  @Column({ type: 'json', nullable: true })
  credentials: Record<string, string> | null;

  @Column({ type: 'json', nullable: true })
  token: { accessToken: string; expiresAt: number } | null;

  @Column({ name: 'created_at', type: 'timestamp', nullable: true })
  createdAt: Date | null;

  @Column({ name: 'updated_at', type: 'timestamp', nullable: true })
  updatedAt: Date | null;
}

export const BLOCK_ACTIONS = ['block_order', 'no_cod'] as const;
export type BlockAction = (typeof BLOCK_ACTIONS)[number];

/** A phone number the shop won't take orders from, or won't take COD from. */
@Entity('phone_blocklist')
export class PhoneBlock {
  @PrimaryGeneratedColumn()
  id: number;

  /** Always the 11-digit local form, 01XXXXXXXXX (see normalizePhone). */
  @Column({ type: 'varchar' })
  phone: string;

  @Column({ type: 'enum', enum: BLOCK_ACTIONS })
  action: BlockAction;

  @Column({ type: 'varchar', nullable: true })
  reason: string | null;

  @Column({ name: 'created_at', type: 'timestamp', nullable: true })
  createdAt: Date | null;

  @Column({ name: 'updated_at', type: 'timestamp', nullable: true })
  updatedAt: Date | null;
}

/** A courier's report on a phone's delivery history, cached to save lookup quota. */
@Entity('courier_fraud_checks')
export class CourierFraudCheck {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar' })
  phone: string;

  @Column({ type: 'varchar' })
  provider: CourierProvider;

  @Column({ type: 'json' })
  result: CourierHistory;

  @Column({ name: 'created_at', type: 'timestamp', nullable: true })
  createdAt: Date | null;

  @Column({ name: 'updated_at', type: 'timestamp', nullable: true })
  updatedAt: Date | null;
}

/** What one courier says about a phone: parcels sent to it and how they ended. */
export interface CourierHistory {
  total: number | null;
  delivered: number | null;
  cancelled: number | null;
  /** Percent of parcels delivered, 0-100, when the courier reports it. */
  successRate: number | null;
  /** The courier's own verdict, when it gives one (Steadfast's level / reasons). */
  note: string | null;
}
