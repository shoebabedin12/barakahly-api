import {
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Not, Repository } from 'typeorm';
import { ActivityLogService } from '../activity-log/activity-log.service.js';
import {
  Order,
  recipientName,
  recipientPhone,
} from '../orders/order.entity.js';
import { OrdersService } from '../orders/orders.service.js';
import { CourierAccountsService } from './courier-accounts.service.js';
import {
  type BookingInput,
  CourierApiError,
  isFinalCourierStatus,
  orderStatusForCourier,
  trackingUrl,
} from './courier-clients.js';
import { type CourierProvider, isCourierProvider } from './courier.entities.js';
import { FraudService } from './fraud.service.js';
import { normalizePhone } from './phone.js';

const SYNC_EVERY_MS = 30 * 60 * 1000;
/** Parcels older than this are no longer polled. */
const SYNC_WINDOW_MS = 45 * 24 * 60 * 60 * 1000;
const NAMES: Record<CourierProvider, string> = {
  steadfast: 'Steadfast',
  pathao: 'Pathao',
};

const unprocessable = (message: string) =>
  new UnprocessableEntityException({ message });

/** Order address as saved, minus the "Note: ..." an admin-created order appends. */
function splitAddress(shippingAddress: string) {
  const [address, ...rest] = shippingAddress.split(/\n\nNote: /);
  return {
    address: address.replace(/\s*\n\s*/g, ', ').trim(),
    note: rest.join(' ').trim() || null,
  };
}

/**
 * Books orders with Steadfast or Pathao and keeps their parcel status in
 * step: every 30 minutes (in the API process, like the abandoned-cart
 * reminder) it asks the courier about parcels still on the way, and moves
 * the order to delivered, or to cancelled when the parcel came back.
 */
@Injectable()
export class CouriersService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(CouriersService.name);
  private timer?: NodeJS.Timeout;
  private syncing = false;

  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    private readonly ordersService: OrdersService,
    private readonly accounts: CourierAccountsService,
    private readonly fraud: FraudService,
    private readonly activity: ActivityLogService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.syncAll(), SYNC_EVERY_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async load(id: number) {
    const order = await this.orders.findOne({
      where: { id },
      relations: { customer: true, items: true },
    });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  /** Everything the order page's courier panel shows. */
  async panel(id: number) {
    const order = await this.load(id);
    const phone = normalizePhone(recipientPhone(order));
    const { address, note } = splitAddress(order.shippingAddress ?? '');
    const [risk, providers] = await Promise.all([
      this.fraud.assess([order.id]),
      this.accounts.enabledProviders(),
    ]);
    return {
      booking: order.courier
        ? {
            courier: order.courier,
            consignmentId: order.courierConsignmentId,
            trackingCode: order.courierTrackingCode,
            status: order.courierStatus,
            codAmount:
              order.courierCodAmount === null
                ? null
                : Number(order.courierCodAmount),
            bookedAt: order.courierBookedAt,
            checkedAt: order.courierCheckedAt,
            trackingUrl: trackingUrl(
              order.courier,
              order.courierConsignmentId,
              order.courierTrackingCode,
              phone,
            ),
          }
        : null,
      defaults: {
        name: recipientName(order) ?? '',
        phone: phone ?? recipientPhone(order) ?? '',
        address,
        note,
        codAmount:
          order.paymentStatus === 'paid' ? 0 : Number(order.totalAmount),
        itemQuantity: (order.items ?? []).reduce(
          (sum, item) => sum + item.quantity,
          0,
        ),
      },
      providers,
      risk: risk[order.id] ?? null,
    };
  }

  /** Sends one order to a courier. `body` may override the defaults the panel showed. */
  async book(id: number, body: Record<string, unknown>) {
    const provider = body.provider;
    if (!isCourierProvider(provider))
      throw unprocessable('Choose Steadfast or Pathao.');
    const order = await this.load(id);
    await this.bookOrder(order, provider, body);
    return this.panel(id);
  }

  private async bookOrder(
    order: Order,
    provider: CourierProvider,
    body: Record<string, unknown> = {},
  ) {
    if (order.courier) {
      throw unprocessable(
        `Already booked with ${NAMES[order.courier as CourierProvider] ?? order.courier} (consignment ${order.courierConsignmentId}).`,
      );
    }
    if (
      order.orderStatus === 'cancelled' ||
      order.orderStatus === 'delivered'
    ) {
      throw unprocessable(
        `A ${order.orderStatus} order can't be sent to a courier.`,
      );
    }

    const saved = splitAddress(order.shippingAddress ?? '');
    const text = (key: string, fallback: string | null) =>
      typeof body[key] === 'string' && (body[key] as string).trim()
        ? (body[key] as string).trim()
        : fallback;

    const phone = normalizePhone(text('phone', recipientPhone(order)));
    if (!phone)
      throw unprocessable(
        'The customer phone is not a valid Bangladeshi mobile number. Fix it before booking.',
      );
    const name = text('name', recipientName(order));
    if (!name) throw unprocessable('The customer name is missing.');
    const address = text('address', saved.address);
    if (!address || address.length < 10)
      throw unprocessable('The delivery address is too short for the courier.');

    const codRaw =
      body.codAmount ??
      (order.paymentStatus === 'paid' ? 0 : Number(order.totalAmount));
    const codAmount = Number(codRaw);
    if (!Number.isFinite(codAmount) || codAmount < 0 || codAmount > 500_000)
      throw unprocessable('Enter a valid cash-to-collect amount.');

    const items = order.items ?? [];
    const input: BookingInput = {
      invoice: order.orderNumber,
      name,
      phone,
      address,
      codAmount: Math.round(codAmount),
      note: text('note', saved.note),
      itemDescription:
        items
          .map(
            (i) =>
              `${i.productName}${[i.variantColor, i.variantSize].filter(Boolean).length ? ` (${[i.variantColor, i.variantSize].filter(Boolean).join(', ')})` : ''} x${i.quantity}`,
          )
          .join(', ') || order.orderNumber,
      itemQuantity: items.reduce((sum, item) => sum + item.quantity, 0) || 1,
    };

    if (provider === 'pathao') {
      const p = (body.pathao ?? {}) as Record<string, unknown>;
      const cityId = Number(p.cityId);
      const zoneId = Number(p.zoneId);
      const areaId = p.areaId ? Number(p.areaId) : null;
      const weight =
        p.weight === undefined || p.weight === '' ? 0.5 : Number(p.weight);
      if (
        !Number.isInteger(cityId) ||
        cityId <= 0 ||
        !Number.isInteger(zoneId) ||
        zoneId <= 0
      )
        throw unprocessable(
          'Choose the Pathao city and zone for this address.',
        );
      if (areaId !== null && (!Number.isInteger(areaId) || areaId <= 0))
        throw unprocessable('Choose a valid Pathao area.');
      if (!Number.isFinite(weight) || weight < 0.5 || weight > 10)
        throw unprocessable('Parcel weight must be between 0.5 and 10 kg.');
      input.pathao = { cityId, zoneId, areaId, weight };
    }

    let result;
    try {
      result =
        provider === 'steadfast'
          ? await (await this.accounts.steadfast()).createOrder(input)
          : await (await this.accounts.pathao()).createOrder(input);
    } catch (error) {
      if (error instanceof CourierApiError) throw unprocessable(error.message);
      throw error;
    }

    const now = new Date();
    await this.orders.update(order.id, {
      courier: provider,
      courierConsignmentId: result.consignmentId,
      courierTrackingCode: result.trackingCode,
      courierStatus: result.status,
      courierCodAmount: input.codAmount.toFixed(2),
      courierBookedAt: now,
      courierCheckedAt: now,
    });
    await this.activity.record(
      'courier_booked',
      { model: 'Order', id: order.id, label: order.orderNumber },
      `Booked order ${order.orderNumber} with ${NAMES[provider]} (consignment ${result.consignmentId}, collect ৳${input.codAmount})`,
    );
    if (order.orderStatus === 'pending' || order.orderStatus === 'processing') {
      await this.ordersService.updateStatus(order.id, 'shipped');
    }
    return result;
  }

  /** Books several orders with Steadfast (Pathao needs a city/zone per order). */
  async bulkBook(body: Record<string, unknown>) {
    const ids = Array.isArray(body.ids)
      ? body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    if (!ids.length) throw unprocessable('Select at least one order.');
    if (ids.length > 100)
      throw unprocessable('Book at most 100 orders at a time.');
    if (body.provider !== 'steadfast')
      throw unprocessable(
        'Bulk booking works with Steadfast. Book Pathao parcels one at a time.',
      );
    await this.accounts.steadfast(); // fail once, early, if it isn't set up

    const orders = await this.orders.find({
      where: { id: In(ids) },
      relations: { customer: true, items: true },
    });
    const results: {
      id: number;
      orderNumber: string;
      ok: boolean;
      message: string;
    }[] = [];
    for (const order of orders) {
      try {
        const booked = await this.bookOrder(order, 'steadfast');
        results.push({
          id: order.id,
          orderNumber: order.orderNumber,
          ok: true,
          message: `Consignment ${booked.consignmentId}`,
        });
      } catch (error) {
        const message =
          error instanceof UnprocessableEntityException
            ? String(
                (error.getResponse() as { message?: string }).message ??
                  error.message,
              )
            : error instanceof Error
              ? error.message
              : 'Failed';
        results.push({
          id: order.id,
          orderNumber: order.orderNumber,
          ok: false,
          message,
        });
      }
    }
    return {
      booked: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  /** Forgets the booking on our side (after it was cancelled in the courier's panel). */
  async unlink(id: number) {
    const order = await this.load(id);
    if (!order.courier)
      throw unprocessable('This order is not booked with a courier.');
    await this.orders.update(order.id, {
      courier: null,
      courierConsignmentId: null,
      courierTrackingCode: null,
      courierStatus: null,
      courierCodAmount: null,
      courierBookedAt: null,
      courierCheckedAt: null,
    });
    await this.activity.record(
      'courier_unlinked',
      { model: 'Order', id: order.id, label: order.orderNumber },
      `Removed the ${NAMES[order.courier as CourierProvider] ?? order.courier} booking (consignment ${order.courierConsignmentId}) from order ${order.orderNumber}`,
    );
    return this.panel(id);
  }

  async refresh(id: number) {
    const order = await this.load(id);
    if (!order.courier)
      throw unprocessable('This order is not booked with a courier.');
    try {
      await this.syncOrder(order);
    } catch (error) {
      if (error instanceof CourierApiError) throw unprocessable(error.message);
      throw error;
    }
    return this.panel(id);
  }

  /** Reads the parcel's status and settles the order when the parcel has. */
  private async syncOrder(order: Order) {
    if (!order.courier || !order.courierConsignmentId) return;
    const status =
      order.courier === 'steadfast'
        ? await (
            await this.accounts.steadfast(false)
          ).status(order.courierConsignmentId)
        : await (
            await this.accounts.pathao(false)
          ).status(order.courierConsignmentId);

    await this.orders.update(order.id, {
      courierStatus: status,
      courierCheckedAt: new Date(),
    });

    const next = orderStatusForCourier(status);
    // Only move orders still in flight; a person's later decision wins.
    if (
      next &&
      next !== order.orderStatus &&
      ['pending', 'processing', 'shipped'].includes(order.orderStatus)
    ) {
      await this.ordersService.updateStatus(order.id, next);
      await this.activity.record(
        'courier_status',
        { model: 'Order', id: order.id, label: order.orderNumber },
        `${NAMES[order.courier as CourierProvider] ?? order.courier} reported "${status}" for order ${order.orderNumber}: marked ${next}`,
      );
    }
  }

  /** The 30-minute sweep over parcels still on the way. */
  async syncAll() {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const open = await this.orders.find({
        where: {
          courier: Not(IsNull()),
          courierBookedAt: MoreThan(new Date(Date.now() - SYNC_WINDOW_MS)),
        },
        order: { courierCheckedAt: 'ASC' },
        take: 200,
      });
      for (const order of open.filter(
        (o) => !isFinalCourierStatus(o.courierStatus),
      )) {
        try {
          await this.syncOrder(order);
        } catch (error) {
          this.logger.warn(
            `Courier status for ${order.orderNumber} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      this.syncing = false;
    }
  }

  // ------------------------------------------------- Pathao location lists

  private readonly locationCache = new Map<
    string,
    { at: number; data: unknown }
  >();

  /** City/zone/area lists hardly ever change: cache them for a day. */
  async pathaoLocations(
    kind: 'stores' | 'cities' | 'zones' | 'areas',
    parentId?: number,
  ) {
    const key = `${kind}:${parentId ?? ''}`;
    const hit = this.locationCache.get(key);
    if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000 && kind !== 'stores')
      return hit.data;
    if (
      (kind === 'zones' || kind === 'areas') &&
      !(Number.isInteger(parentId) && (parentId as number) > 0)
    )
      throw unprocessable('Choose a city or zone first.');
    try {
      const client = await this.accounts.pathao(false);
      const data =
        kind === 'stores'
          ? await client.stores()
          : kind === 'cities'
            ? await client.cities()
            : kind === 'zones'
              ? await client.zones(parentId as number)
              : await client.areas(parentId as number);
      this.locationCache.set(key, { at: Date.now(), data });
      return data;
    } catch (error) {
      if (error instanceof CourierApiError) throw unprocessable(error.message);
      throw error;
    }
  }
}
