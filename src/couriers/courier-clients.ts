import type { CourierHistory } from './courier.entities.js';

/**
 * Thin HTTP clients for the two couriers' merchant APIs.
 *
 * Steadfast: https://portal.packzy.com/api/v1, Api-Key + Secret-Key headers
 * (per Steadfast's own Laravel package, steadfast-it/SteadFast-Laravel-Package).
 *
 * Pathao ("Aladdin" merchant API): https://api-hermes.pathao.com, a password
 * grant token (client id/secret + merchant login) sent as a Bearer token.
 * Pathao's response bodies are only loosely documented, so the parsing below
 * accepts both `data.data[]` and `data[]` list shapes and reads status from
 * `order_status_slug` or `order_status`.
 */

export class CourierApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

export interface BookingInput {
  invoice: string;
  name: string;
  phone: string;
  address: string;
  codAmount: number;
  note: string | null;
  itemDescription: string;
  itemQuantity: number;
  /** Pathao only: where the parcel goes, from its own city/zone/area lists. */
  pathao?: {
    cityId: number;
    zoneId: number;
    areaId: number | null;
    weight: number;
  };
}

export interface BookingResult {
  consignmentId: string;
  trackingCode: string | null;
  status: string | null;
}

const TIMEOUT_MS = 20_000;

/** Turns a courier's error body ({message, errors: {field: [..]}}) into one readable line. */
function errorText(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback;
  const record = body as Record<string, unknown>;
  const parts: string[] = [];
  if (record.errors && typeof record.errors === 'object') {
    for (const value of Object.values(
      record.errors as Record<string, unknown>,
    )) {
      if (Array.isArray(value)) parts.push(...value.map(String));
      else if (value) parts.push(String(value));
    }
  }
  const message = typeof record.message === 'string' ? record.message : '';
  return [message, ...parts].filter(Boolean).join(' ') || fallback;
}

async function call(
  url: string,
  init: RequestInit,
  courier: string,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new CourierApiError(
      `${courier} is not responding (${error instanceof Error ? error.message : 'network error'}). Try again in a minute.`,
    );
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (response.status === 401 || response.status === 403) {
    throw new CourierApiError(
      `${courier} rejected the API credentials. Check them in Settings > Courier.`,
      response.status,
    );
  }
  if (response.status === 429) {
    throw new CourierApiError(
      `${courier} says too many requests. Try again later.`,
      429,
    );
  }
  if (!response.ok) {
    throw new CourierApiError(
      `${courier}: ${errorText(body, `request failed (HTTP ${response.status})`)}`,
      response.status,
    );
  }
  if (!body || typeof body !== 'object') {
    throw new CourierApiError(
      `${courier} sent an unreadable response.`,
      response.status,
    );
  }
  return body as Record<string, unknown>;
}

const num = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------- Steadfast

export class SteadfastClient {
  private readonly base = 'https://portal.packzy.com/api/v1';

  constructor(
    private readonly credentials: { apiKey: string; secretKey: string },
  ) {}

  private request(method: 'GET' | 'POST', path: string, body?: unknown) {
    return call(
      `${this.base}${path}`,
      {
        method,
        headers: {
          'Api-Key': this.credentials.apiKey,
          'Secret-Key': this.credentials.secretKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      'Steadfast',
    );
  }

  /** Cheap authenticated call, used to test the keys. */
  async balance(): Promise<number | null> {
    const body = await this.request('GET', '/get_balance');
    return num(body.current_balance);
  }

  async createOrder(input: BookingInput): Promise<BookingResult> {
    const body = await this.request('POST', '/create_order', {
      invoice: input.invoice.slice(0, 100),
      recipient_name: input.name.slice(0, 100),
      recipient_phone: input.phone,
      recipient_address: input.address.slice(0, 250),
      cod_amount: input.codAmount,
      note: input.note ? input.note.slice(0, 480) : undefined,
      item_description: input.itemDescription.slice(0, 250),
    });
    const consignment = body.consignment as Record<string, unknown> | undefined;
    if (num(body.status) !== 200 || !consignment?.consignment_id) {
      throw new CourierApiError(
        `Steadfast: ${errorText(body, 'the parcel was not created.')}`,
      );
    }
    return {
      consignmentId: String(consignment.consignment_id),
      trackingCode: consignment.tracking_code
        ? String(consignment.tracking_code)
        : null,
      status: consignment.status ? String(consignment.status) : null,
    };
  }

  async status(consignmentId: string): Promise<string> {
    const body = await this.request(
      'GET',
      `/status_by_cid/${encodeURIComponent(consignmentId)}`,
    );
    if (typeof body.delivery_status !== 'string') {
      throw new CourierApiError(
        `Steadfast: ${errorText(body, 'no status for this parcel.')}`,
      );
    }
    return body.delivery_status;
  }

  /** Steadfast's delivery history across all its merchants for one phone. Small quota. */
  async fraudCheck(phone: string): Promise<CourierHistory> {
    const body = await this.request(
      'GET',
      `/fraud_check/score/${encodeURIComponent(phone)}`,
    );
    const delivered = num(body.delivered_count);
    const cancelled = num(body.cancelled_count);
    const ratio = num(body.delivery_ratio);
    const reasons = Array.isArray(body.reasons) ? body.reasons.map(String) : [];
    const level = typeof body.level === 'string' ? body.level : null;
    return {
      total:
        delivered !== null && cancelled !== null ? delivered + cancelled : null,
      delivered,
      cancelled,
      successRate:
        ratio === null
          ? null
          : Math.round((ratio <= 1 ? ratio * 100 : ratio) * 10) / 10,
      note: [level, ...reasons].filter(Boolean).join(' - ') || null,
    };
  }
}

// ------------------------------------------------------------------- Pathao

export interface PathaoCredentials {
  clientId: string;
  clientSecret: string;
  username: string;
  password: string;
  storeId?: string;
}

export interface PathaoToken {
  accessToken: string;
  expiresAt: number;
}

function pathaoList(body: Record<string, unknown>): Record<string, unknown>[] {
  const data = body.data as unknown;
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  const inner = (data as Record<string, unknown> | undefined)?.data;
  return Array.isArray(inner) ? (inner as Record<string, unknown>[]) : [];
}

export class PathaoClient {
  private readonly base = 'https://api-hermes.pathao.com/aladdin/api/v1';

  /**
   * @param token cached token from the database (may be null or expired)
   * @param saveToken stores a freshly issued token so the next request reuses it
   */
  constructor(
    private readonly credentials: PathaoCredentials,
    private token: PathaoToken | null,
    private readonly saveToken: (token: PathaoToken) => Promise<void>,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) {
      return this.token.accessToken;
    }
    const body = await call(
      `${this.base}/issue-token`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_id: this.credentials.clientId,
          client_secret: this.credentials.clientSecret,
          username: this.credentials.username,
          password: this.credentials.password,
          grant_type: 'password',
        }),
      },
      'Pathao',
    );
    if (typeof body.access_token !== 'string') {
      throw new CourierApiError(
        `Pathao: ${errorText(body, 'could not sign in with these credentials.')}`,
      );
    }
    const expiresIn = num(body.expires_in) ?? 3600;
    this.token = {
      accessToken: body.access_token,
      expiresAt: Date.now() + expiresIn * 1000,
    };
    await this.saveToken(this.token);
    return this.token.accessToken;
  }

  private async request(method: 'GET' | 'POST', path: string, body?: unknown) {
    const send = async () =>
      call(
        `${this.base}${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${await this.accessToken()}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        'Pathao',
      );
    try {
      return await send();
    } catch (error) {
      // A cached token Pathao has since revoked: sign in again once.
      if (
        error instanceof CourierApiError &&
        error.httpStatus === 401 &&
        this.token
      ) {
        this.token = null;
        return send();
      }
      throw error;
    }
  }

  async stores(): Promise<
    { id: number; name: string; address: string | null }[]
  > {
    const body = await this.request('GET', '/stores');
    return pathaoList(body).map((store) => ({
      id: Number(store.store_id),
      name: String(store.store_name ?? `Store ${String(store.store_id)}`),
      address: store.store_address ? String(store.store_address) : null,
    }));
  }

  async cities() {
    const body = await this.request('GET', '/countries/1/city-list');
    return pathaoList(body).map((c) => ({
      id: Number(c.city_id),
      name: String(c.city_name),
    }));
  }

  async zones(cityId: number) {
    const body = await this.request('GET', `/cities/${cityId}/zone-list`);
    return pathaoList(body).map((z) => ({
      id: Number(z.zone_id),
      name: String(z.zone_name),
    }));
  }

  async areas(zoneId: number) {
    const body = await this.request('GET', `/zones/${zoneId}/area-list`);
    return pathaoList(body).map((a) => ({
      id: Number(a.area_id),
      name: String(a.area_name),
      homeDelivery: a.home_delivery_available !== false,
    }));
  }

  async createOrder(input: BookingInput): Promise<BookingResult> {
    if (!this.credentials.storeId) {
      throw new CourierApiError(
        'Pathao: choose your pickup store in Settings > Courier first.',
      );
    }
    if (!input.pathao) {
      throw new CourierApiError(
        'Pathao: choose the city and zone for this delivery.',
      );
    }
    const body = await this.request('POST', '/orders', {
      store_id: Number(this.credentials.storeId),
      merchant_order_id: input.invoice,
      recipient_name: input.name.slice(0, 100),
      recipient_phone: input.phone,
      recipient_address: input.address.slice(0, 220),
      recipient_city: input.pathao.cityId,
      recipient_zone: input.pathao.zoneId,
      ...(input.pathao.areaId ? { recipient_area: input.pathao.areaId } : {}),
      delivery_type: 48,
      item_type: 2,
      special_instruction: input.note ? input.note.slice(0, 250) : undefined,
      item_quantity: Math.max(1, input.itemQuantity),
      item_weight: input.pathao.weight,
      item_description: input.itemDescription.slice(0, 250),
      amount_to_collect: Math.round(input.codAmount),
    });
    const data = body.data as Record<string, unknown> | undefined;
    if (!data?.consignment_id) {
      throw new CourierApiError(
        `Pathao: ${errorText(body, 'the parcel was not created.')}`,
      );
    }
    return {
      consignmentId: String(data.consignment_id),
      trackingCode: null,
      status: data.order_status ? String(data.order_status) : 'Pending',
    };
  }

  async status(consignmentId: string): Promise<string> {
    const body = await this.request(
      'GET',
      `/orders/${encodeURIComponent(consignmentId)}/info`,
    );
    const data = body.data as Record<string, unknown> | undefined;
    const status = data?.order_status_slug ?? data?.order_status;
    if (!status)
      throw new CourierApiError(
        `Pathao: ${errorText(body, 'no status for this parcel.')}`,
      );
    return String(status);
  }

  /** Pathao's delivery record for one phone across its merchants. */
  async customerSuccess(phone: string): Promise<CourierHistory> {
    const body = await this.request('POST', '/user/success', { phone });
    const data = (body.data ?? {}) as Record<string, unknown>;
    const stats = (data.customer ?? data) as Record<string, unknown>;
    const total = num(
      stats.total_delivery ?? stats.total_parcel ?? stats.total,
    );
    const delivered = num(
      stats.successful_delivery ?? stats.success ?? stats.delivered,
    );
    const rate = num(data.success_rate ?? stats.success_rate);
    return {
      total,
      delivered,
      cancelled:
        total !== null && delivered !== null
          ? Math.max(0, total - delivered)
          : null,
      successRate:
        rate ??
        (total && delivered !== null
          ? Math.round((delivered / total) * 1000) / 10
          : null),
      note:
        total === null && delivered === null
          ? `Pathao answered without delivery counts: ${JSON.stringify(data).slice(0, 200)}`
          : null,
    };
  }
}

// ----------------------------------------------------------- status meaning

const norm = (status: string) =>
  status
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

/**
 * Courier statuses after which the parcel will not move again: stop polling.
 * Steadfast's are documented; Pathao's are its order_status_slug values.
 */
export function isFinalCourierStatus(status: string | null): boolean {
  if (!status) return false;
  return [
    'delivered',
    'partial_delivered',
    'partial_delivery',
    'cancelled',
    'return',
    'returned',
    'paid_return',
    'pickup_cancelled',
  ].includes(norm(status));
}

/**
 * What a courier status means for our order, when it settles it:
 * delivered -> delivered; returned to us -> cancelled (which puts the stock back).
 * Partial deliveries and the rest are left for a person to decide.
 */
export function orderStatusForCourier(
  status: string | null,
): 'delivered' | 'cancelled' | null {
  if (!status) return null;
  const s = norm(status);
  if (s === 'delivered') return 'delivered';
  if (['cancelled', 'return', 'returned', 'paid_return'].includes(s))
    return 'cancelled';
  return null;
}

/** The page a customer can open to follow the parcel. */
export function trackingUrl(
  courier: string | null,
  consignmentId: string | null,
  trackingCode: string | null,
  phone: string | null,
): string | null {
  if (courier === 'steadfast' && trackingCode) {
    return `https://steadfast.com.bd/tracking?q=${encodeURIComponent(trackingCode)}`;
  }
  if (courier === 'pathao' && consignmentId) {
    return `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(consignmentId)}${
      phone ? `&phone=${encodeURIComponent(phone)}` : ''
    }`;
  }
  return null;
}
