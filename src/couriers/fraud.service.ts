import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Like, Repository } from 'typeorm';
import { ActivityLogService } from '../activity-log/activity-log.service.js';
import { LaravelValidationException } from '../common/laravel-validation.js';
import { Order, recipientPhone } from '../orders/order.entity.js';
import { adminPage, orNotFound } from '../store-admin/admin-page.js';
import { CourierAccountsService } from './courier-accounts.service.js';
import {
  BLOCK_ACTIONS,
  type BlockAction,
  CourierFraudCheck,
  type CourierHistory,
  type CourierProvider,
  isCourierProvider,
  PhoneBlock,
} from './courier.entities.js';
import { normalizePhone, phoneVariants } from './phone.js';

export type RiskLevel = 'safe' | 'new' | 'warning' | 'risky';

export interface OrderRisk {
  level: RiskLevel;
  phone: string | null;
  reasons: { level: RiskLevel; text: string }[];
  history: {
    orders: number;
    delivered: number;
    cancelled: number;
    returned: number;
    open: number;
    recent: number;
  };
  block: { id: number; action: BlockAction; reason: string | null } | null;
  courier: Partial<
    Record<CourierProvider, CourierHistory & { checkedAt: Date | null }>
  >;
}

/** Courier lookups have small quotas: reuse a result for this long. */
const COURIER_CHECK_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RANK: Record<RiskLevel, number> = {
  safe: 0,
  new: 1,
  warning: 2,
  risky: 3,
};

/** The block that applies to a phone, if any. Used by checkout, so kept repository-only. */
export async function findPhoneBlock(
  blocks: Repository<PhoneBlock>,
  rawPhone: string | null | undefined,
): Promise<PhoneBlock | null> {
  const phone = normalizePhone(rawPhone);
  return phone ? blocks.findOneBy({ phone }) : null;
}

/** The number given for the order and the account's own, when they differ. */
const orderPhones = (order: Order): string[] => [
  ...new Set(
    [recipientPhone(order), order.customer?.phone]
      .map(normalizePhone)
      .filter((phone): phone is string => !!phone),
  ),
];

/** What a courier's record says about a phone; null when it has no usable data. */
function courierLevel(history: CourierHistory): RiskLevel | null {
  if (history.successRate === null || !history.total) return null;
  if (history.total >= 3 && history.successRate < 60) return 'risky';
  return history.successRate < 80 ? 'warning' : 'safe';
}

/** Orders courier records by severity, then by the lower success rate. */
function isWorse(a: CourierHistory, b: CourierHistory): boolean {
  const [levelA, levelB] = [courierLevel(a), courierLevel(b)];
  if (levelA === null || levelB === null) return levelA !== null;
  if (levelA !== levelB) return RANK[levelA] > RANK[levelB];
  return (a.successRate ?? 100) < (b.successRate ?? 100);
}

/**
 * COD fraud signals for orders: the shop's own history with the phone
 * (delivered, cancelled, returned parcels, other orders in the last 24 hours),
 * the admin's blocklist, and - when looked up - what Steadfast and Pathao say
 * about the phone across all their merchants.
 */
@Injectable()
export class FraudService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(PhoneBlock)
    private readonly blocks: Repository<PhoneBlock>,
    @InjectRepository(CourierFraudCheck)
    private readonly checks: Repository<CourierFraudCheck>,
    private readonly accounts: CourierAccountsService,
    private readonly activity: ActivityLogService,
  ) {}

  /** Risk for each order id; orders without a customer phone get level "warning". */
  async assess(orderIds: number[]): Promise<Record<number, OrderRisk>> {
    const ids = [
      ...new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0)),
    ].slice(0, 100);
    if (!ids.length) return {};
    const targets = await this.orders.find({
      where: { id: In(ids) },
      relations: { customer: true },
    });

    const phones = [...new Set(targets.flatMap(orderPhones))];

    // Every order ever placed from these phones, matched on any stored form.
    const related = phones.length
      ? await this.orders
          .createQueryBuilder('o')
          .innerJoinAndSelect('o.customer', 'customer')
          .where(
            '(o.shippingPhone IN (:...variants) OR customer.phone IN (:...variants))',
            {
              variants: phones.flatMap(phoneVariants),
            },
          )
          .getMany()
      : [];
    const byPhone = new Map<string, Order[]>();
    for (const order of related) {
      for (const phone of orderPhones(order))
        byPhone.set(phone, [...(byPhone.get(phone) ?? []), order]);
    }

    const blocks = phones.length
      ? await this.blocks.findBy({ phone: In(phones) })
      : [];
    const checks = phones.length
      ? await this.checks.findBy({ phone: In(phones) })
      : [];

    const result: Record<number, OrderRisk> = {};
    for (const order of targets) {
      const phone = normalizePhone(recipientPhone(order));
      const known = orderPhones(order);
      const others = [
        ...new Map(
          known
            .flatMap((p) => byPhone.get(p) ?? [])
            .filter((o) => o.id !== order.id)
            .map((o) => [o.id, o]),
        ).values(),
      ];
      // The strictest answer about either number counts.
      const matching = blocks.filter((b) => known.includes(b.phone));
      const block =
        matching.find((b) => b.action === 'block_order') ?? matching[0] ?? null;
      const courier: OrderRisk['courier'] = {};
      for (const check of checks.filter((c) => known.includes(c.phone))) {
        const seen = courier[check.provider];
        if (seen && !isWorse(check.result, seen)) continue;
        courier[check.provider] = {
          ...check.result,
          checkedAt: check.updatedAt,
        };
      }
      result[order.id] = this.score(order, phone, others, block, courier);
    }
    return result;
  }

  private score(
    order: Order,
    phone: string | null,
    others: Order[],
    block: PhoneBlock | null,
    courier: OrderRisk['courier'],
  ): OrderRisk {
    // A cancelled order that had been handed to a courier came back: a return.
    const returned = others.filter(
      (o) => o.orderStatus === 'cancelled' && o.courier,
    ).length;
    const cancelled =
      others.filter((o) => o.orderStatus === 'cancelled').length - returned;
    const delivered = others.filter(
      (o) => o.orderStatus === 'delivered',
    ).length;
    const open = others.filter(
      (o) => !['cancelled', 'delivered'].includes(o.orderStatus),
    ).length;
    const placed = new Date(order.createdAt).getTime();
    const recent = others.filter(
      (o) =>
        o.orderStatus !== 'cancelled' &&
        Math.abs(new Date(o.createdAt).getTime() - placed) < DAY_MS,
    ).length;

    const reasons: OrderRisk['reasons'] = [];
    const add = (level: RiskLevel, text: string) =>
      reasons.push({ level, text });

    if (block) {
      add(
        'risky',
        block.action === 'block_order'
          ? 'Phone is on the blocklist (orders blocked)'
          : 'Phone is on the blocklist (no cash on delivery)',
      );
    }
    if (!phone) add('risky', 'Not a valid Bangladeshi mobile number');
    if (returned)
      add(
        'risky',
        `${returned} earlier parcel${returned > 1 ? 's' : ''} returned`,
      );
    if (cancelled >= 2) add('warning', `${cancelled} earlier orders cancelled`);
    else if (cancelled === 1) add('warning', '1 earlier order cancelled');
    if (recent)
      add(
        'warning',
        `${recent} other order${recent > 1 ? 's' : ''} from this phone within 24 hours`,
      );

    for (const [provider, history] of Object.entries(courier)) {
      const level = history && courierLevel(history);
      if (!level) continue;
      const name = provider === 'steadfast' ? 'Steadfast' : 'Pathao';
      const text = `${name}: ${history.successRate}% delivered (${history.delivered ?? '?'}/${history.total})`;
      add(level, text);
    }

    if (delivered)
      add(
        'safe',
        `${delivered} earlier order${delivered > 1 ? 's' : ''} delivered`,
      );
    if (!others.length && phone) add('new', 'First order from this phone');

    const level = reasons.reduce<RiskLevel>(
      (worst, reason) =>
        RANK[reason.level] > RANK[worst] ? reason.level : worst,
      'safe',
    );
    return {
      level,
      phone,
      reasons,
      history: {
        orders: others.length,
        delivered,
        cancelled,
        returned,
        open,
        recent,
      },
      block: block
        ? { id: block.id, action: block.action, reason: block.reason }
        : null,
      courier,
    };
  }

  /** Asks a courier about a phone (cached for 3 days unless `force`). */
  async courierCheck(rawPhone: unknown, rawProvider: unknown, force = false) {
    const phone = normalizePhone(
      typeof rawPhone === 'string' ? rawPhone : null,
    );
    if (!phone)
      throw LaravelValidationException.field(
        'phone',
        'Enter a valid Bangladeshi mobile number.',
      );
    if (!isCourierProvider(rawProvider))
      throw LaravelValidationException.field(
        'provider',
        'Choose Steadfast or Pathao.',
      );

    const cached = await this.checks.findOneBy({
      phone,
      provider: rawProvider,
    });
    if (
      cached &&
      !force &&
      cached.updatedAt &&
      Date.now() - new Date(cached.updatedAt).getTime() < COURIER_CHECK_TTL_MS
    ) {
      return { ...cached.result, checkedAt: cached.updatedAt, cached: true };
    }

    const history =
      rawProvider === 'steadfast'
        ? await (await this.accounts.steadfast()).fraudCheck(phone)
        : await (await this.accounts.pathao()).customerSuccess(phone);

    const row = cached ?? this.checks.create({ phone, provider: rawProvider });
    row.result = history;
    row.updatedAt = new Date();
    await this.checks.save(row);
    return { ...history, checkedAt: row.updatedAt, cached: false };
  }

  // ----------------------------------------------------------- blocklist

  async listBlocks(page: number, search?: string) {
    const perPage = 20;
    const digits = search?.replace(/\D/g, '');
    const [rows, total] = await this.blocks.findAndCount({
      where: digits ? { phone: Like(`%${digits.slice(-10)}%`) } : {},
      order: { id: 'DESC' },
      skip: (page - 1) * perPage,
      take: perPage,
    });
    return adminPage(rows, total, page, perPage);
  }

  private parseBlock(body: Record<string, unknown>) {
    const errors: Record<string, string[]> = {};
    const phone = normalizePhone(
      typeof body.phone === 'string' ? body.phone : null,
    );
    if (!phone)
      errors.phone = ['Enter a valid Bangladeshi mobile number (01XXXXXXXXX).'];
    const action = body.action as BlockAction;
    if (!BLOCK_ACTIONS.includes(action))
      errors.action = ['Choose "Block all orders" or "No cash on delivery".'];
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim()
        : null;
    if (reason && reason.length > 255)
      errors.reason = ['Keep the reason under 255 characters.'];
    if (Object.keys(errors).length)
      throw new LaravelValidationException(errors);
    return { phone: phone as string, action, reason };
  }

  /** Adds a number, or updates it if it is already listed. */
  async saveBlock(body: Record<string, unknown>) {
    const values = this.parseBlock(body);
    const row =
      (await this.blocks.findOneBy({ phone: values.phone })) ??
      this.blocks.create();
    const isNew = !row.id;
    Object.assign(row, values);
    await this.blocks.save(row);
    await this.activity.record(
      isNew ? 'created' : 'updated',
      { model: 'PhoneBlock', id: row.id, label: row.phone },
      `${isNew ? 'Blocklisted' : 'Updated blocklist entry for'} ${row.phone} (${
        row.action === 'block_order'
          ? 'all orders blocked'
          : 'no cash on delivery'
      })`,
    );
    return row;
  }

  async updateBlock(id: number, body: Record<string, unknown>) {
    const row = orNotFound(
      await this.blocks.findOneBy({ id }),
      'Blocklist entry',
    );
    const values = this.parseBlock({ phone: row.phone, ...body });
    if (
      values.phone !== row.phone &&
      (await this.blocks.existsBy({ phone: values.phone }))
    )
      throw LaravelValidationException.field(
        'phone',
        'This number is already on the blocklist.',
      );
    Object.assign(row, values);
    await this.blocks.save(row);
    await this.activity.record(
      'updated',
      { model: 'PhoneBlock', id: row.id, label: row.phone },
      `Updated blocklist entry for ${row.phone}`,
    );
    return row;
  }

  async removeBlock(id: number) {
    const row = orNotFound(
      await this.blocks.findOneBy({ id }),
      'Blocklist entry',
    );
    await this.blocks.delete(row.id);
    await this.activity.record(
      'deleted',
      { model: 'PhoneBlock', id: row.id, label: row.phone },
      `Removed ${row.phone} from the blocklist`,
    );
  }
}
