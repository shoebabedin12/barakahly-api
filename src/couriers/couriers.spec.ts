import {
  isFinalCourierStatus,
  orderStatusForCourier,
  SteadfastClient,
  trackingUrl,
} from './courier-clients.js';
import { CouriersService } from './couriers.service.js';
import { FraudService } from './fraud.service.js';
import { normalizePhone, phoneVariants } from './phone.js';

describe('normalizePhone', () => {
  it.each([
    ['01712345678', '01712345678'],
    ['+8801712345678', '01712345678'],
    ['8801712345678', '01712345678'],
    ['+880 1712-345678', '01712345678'],
    ['1712345678', '01712345678'],
  ])('%s -> %s', (raw, local) => expect(normalizePhone(raw)).toBe(local));

  it.each(['', '0171234567', '01212345678', '12345', 'abc'])(
    'rejects %s',
    (raw) => expect(normalizePhone(raw)).toBeNull(),
  );

  it('lists the stored forms of a number', () => {
    expect(phoneVariants('01712345678')).toContain('+8801712345678');
  });
});

describe('courier statuses', () => {
  it('settles orders only on delivered or returned parcels', () => {
    expect(orderStatusForCourier('delivered')).toBe('delivered');
    expect(orderStatusForCourier('Delivered')).toBe('delivered');
    expect(orderStatusForCourier('cancelled')).toBe('cancelled');
    expect(orderStatusForCourier('Return')).toBe('cancelled');
    expect(orderStatusForCourier('Paid Return')).toBe('cancelled');
    expect(orderStatusForCourier('partial_delivered')).toBeNull();
    expect(orderStatusForCourier('in_review')).toBeNull();
    expect(orderStatusForCourier('Pickup_Cancelled')).toBeNull();
  });

  it('stops polling finished parcels only', () => {
    expect(isFinalCourierStatus('delivered')).toBe(true);
    expect(isFinalCourierStatus('partial_delivered')).toBe(true);
    expect(isFinalCourierStatus('Pickup_Cancelled')).toBe(true);
    expect(isFinalCourierStatus('hold')).toBe(false);
    expect(isFinalCourierStatus('cancelled_approval_pending')).toBe(false);
    expect(isFinalCourierStatus(null)).toBe(false);
  });

  it('builds tracking links', () => {
    expect(trackingUrl('steadfast', '1', 'ABC123', null)).toBe(
      'https://steadfast.com.bd/tracking?q=ABC123',
    );
    expect(trackingUrl('pathao', 'DL1', null, '01712345678')).toContain(
      'consignment_id=DL1',
    );
    expect(trackingUrl(null, null, null, null)).toBeNull();
  });
});

describe('SteadfastClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('books a parcel and reads the consignment', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 200,
            consignment: {
              consignment_id: 131822154,
              tracking_code: '7DB724A65D4',
              status: 'in_review',
            },
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await new SteadfastClient({
      apiKey: 'k',
      secretKey: 's',
    }).createOrder({
      invoice: 'ORD-1',
      name: 'Rahim',
      phone: '01712345678',
      address: 'House 1, Road 2, Mirpur, Dhaka',
      codAmount: 1200,
      note: null,
      itemDescription: 'Pillow x1',
      itemQuantity: 1,
    });
    expect(result).toEqual({
      consignmentId: '131822154',
      trackingCode: '7DB724A65D4',
      status: 'in_review',
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://portal.packzy.com/api/v1/create_order');
    expect((init.headers as Record<string, string>)['Api-Key']).toBe('k');
    expect(JSON.parse(init.body as string)).toMatchObject({
      invoice: 'ORD-1',
      cod_amount: 1200,
    });
  });

  it('explains rejected keys', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('{"message":"Unauthorized"}', { status: 401 }),
      ),
    );
    await expect(
      new SteadfastClient({ apiKey: 'k', secretKey: 's' }).balance(),
    ).rejects.toThrow(/rejected the API credentials/);
  });

  it('shows the field errors Steadfast returns', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: 'Invalid',
              errors: { invoice: ['The invoice has already been taken.'] },
            }),
            {
              status: 422,
            },
          ),
      ),
    );
    await expect(
      new SteadfastClient({ apiKey: 'k', secretKey: 's' }).status('1'),
    ).rejects.toThrow(/invoice has already been taken/);
  });
});

describe('FraudService.assess', () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
  const customer = (phone: string) => ({ phone, name: 'X' });

  function make(
    targets: object[],
    related: object[],
    blocks: object[] = [],
    checks: object[] = [],
  ) {
    const qb = {
      innerJoinAndSelect: () => qb,
      where: () => qb,
      getMany: async () => related,
    };
    return new FraudService(
      { find: async () => targets, createQueryBuilder: () => qb } as never,
      { findBy: async () => blocks } as never,
      { findBy: async () => checks } as never,
      {} as never,
      {} as never,
    );
  }

  it('marks a first order as new', async () => {
    const order = {
      id: 1,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      customer: customer('01712345678'),
    };
    const risk = (await make([order], [order]).assess([1]))[1];
    expect(risk.level).toBe('new');
    expect(risk.history.orders).toBe(0);
  });

  it('flags returns, cancellations and same-day repeats, ignoring the order itself', async () => {
    const phone = customer('+8801712345678');
    const order = {
      id: 9,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      customer: customer('01712345678'),
    };
    const related = [
      order,
      {
        id: 1,
        createdAt: hoursAgo(500),
        orderStatus: 'cancelled',
        courier: 'steadfast',
        customer: phone,
      },
      {
        id: 2,
        createdAt: hoursAgo(400),
        orderStatus: 'cancelled',
        courier: null,
        customer: phone,
      },
      {
        id: 3,
        createdAt: hoursAgo(300),
        orderStatus: 'delivered',
        courier: 'steadfast',
        customer: phone,
      },
      {
        id: 4,
        createdAt: hoursAgo(2),
        orderStatus: 'pending',
        courier: null,
        customer: phone,
      },
    ];
    const risk = (await make([order], related).assess([9]))[9];
    expect(risk.level).toBe('risky');
    expect(risk.history).toEqual({
      orders: 4,
      delivered: 1,
      cancelled: 1,
      returned: 1,
      open: 1,
      recent: 1,
    });
    expect(risk.reasons.map((r) => r.text)).toEqual(
      expect.arrayContaining([
        '1 earlier parcel returned',
        '1 earlier order cancelled',
        '1 other order from this phone within 24 hours',
        '1 earlier order delivered',
      ]),
    );
  });

  it('trusts a customer whose parcels were all delivered', async () => {
    const order = {
      id: 5,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      customer: customer('01712345678'),
    };
    const related = [
      order,
      {
        id: 1,
        createdAt: hoursAgo(900),
        orderStatus: 'delivered',
        courier: null,
        customer: customer('01712345678'),
      },
    ];
    expect((await make([order], related).assess([5]))[5].level).toBe('safe');
  });

  it('reports blocklisted numbers and courier history', async () => {
    const order = {
      id: 7,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      customer: customer('01712345678'),
    };
    const risk = (
      await make(
        [order],
        [order],
        [
          {
            id: 3,
            phone: '01712345678',
            action: 'no_cod',
            reason: 'Fake order',
          },
        ],
        [
          {
            phone: '01712345678',
            provider: 'steadfast',
            result: {
              total: 10,
              delivered: 4,
              cancelled: 6,
              successRate: 40,
              note: null,
            },
            updatedAt: now,
          },
        ],
      ).assess([7])
    )[7];
    expect(risk.level).toBe('risky');
    expect(risk.block).toEqual({
      id: 3,
      action: 'no_cod',
      reason: 'Fake order',
    });
    expect(risk.courier.steadfast?.successRate).toBe(40);
  });

  it("still counts the account's history when an order gives another phone", async () => {
    const order = {
      id: 9,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      shippingPhone: '01811111111',
      customer: customer('01712345678'),
    };
    const returned = {
      id: 1,
      createdAt: hoursAgo(500),
      orderStatus: 'cancelled',
      courier: 'steadfast',
      customer: customer('01712345678'),
    };
    const blocks = [{ phone: '01712345678', action: 'no_cod' }];
    const risk = (
      await make([order], [order, returned], blocks).assess([9])
    )[9];
    expect(risk.level).toBe('risky');
    expect(risk.history.returned).toBe(1);
    expect(risk.reasons.map((r) => r.text)).toContain(
      'Phone is on the blocklist (no cash on delivery)',
    );
  });

  it('keeps the riskier courier record of the two phones, in either order', async () => {
    const order = {
      id: 1,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      shippingPhone: '01812345678',
      customer: customer('01712345678'),
    };
    const check = (phone: string, delivered: number, total: number) => ({
      phone,
      provider: 'steadfast',
      updatedAt: now,
      result: {
        total,
        delivered,
        cancelled: total - delivered,
        successRate: total ? (delivered / total) * 100 : 0,
      },
    });
    const risky = check('01712345678', 10, 20);
    // A lower rate on one parcel, or on none, must not hide 10 of 20.
    for (const weak of [
      check('01812345678', 0, 1),
      check('01812345678', 0, 0),
    ]) {
      for (const checks of [
        [weak, risky],
        [risky, weak],
      ]) {
        const risk = (await make([order], [order], [], checks).assess([1]))[1];
        expect(risk.level).toBe('risky');
        expect(risk.courier.steadfast?.total).toBe(20);
      }
    }
  });

  it('treats an invalid phone as risky', async () => {
    const order = {
      id: 8,
      createdAt: now,
      orderStatus: 'pending',
      courier: null,
      customer: customer('12345'),
    };
    expect((await make([order], []).assess([8]))[8].level).toBe('risky');
  });
});

describe('CouriersService', () => {
  function order(overrides: object = {}) {
    return {
      id: 20,
      orderNumber: 'ORD-20',
      orderStatus: 'pending',
      paymentStatus: 'pending',
      totalAmount: '1310.00',
      shippingAddress: 'House 1, Road 2, Mirpur, Dhaka\n\nNote: Call first',
      courier: null,
      courierConsignmentId: null,
      courierStatus: null,
      shippingName: null,
      customer: { name: 'Rahim', phone: '+8801712345678' },
      items: [
        {
          productName: 'Pillow',
          variantColor: 'Blue',
          variantSize: null,
          quantity: 2,
        },
      ],
      ...overrides,
    };
  }

  function make(current: object, client: object) {
    const update = vi.fn(async () => {});
    const updateStatus = vi.fn(async () => {});
    const record = vi.fn(async () => {});
    const service = new CouriersService(
      { findOne: async () => current, update } as never,
      { updateStatus } as never,
      {
        steadfast: async () => client,
        pathao: async () => client,
        enabledProviders: async () => ['steadfast'],
      } as never,
      { assess: async () => ({}) } as never,
      { record } as never,
    );
    return { service, update, updateStatus, record };
  }

  it('books with the order details and marks the order shipped', async () => {
    const createOrder = vi.fn(async () => ({
      consignmentId: '99',
      trackingCode: 'TRK',
      status: 'in_review',
    }));
    const { service, update, updateStatus } = make(order(), { createOrder });
    await service.book(20, { provider: 'steadfast' });
    expect(createOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice: 'ORD-20',
        name: 'Rahim',
        phone: '01712345678',
        address: 'House 1, Road 2, Mirpur, Dhaka',
        note: 'Call first',
        codAmount: 1310,
        itemDescription: 'Pillow (Blue) x2',
        itemQuantity: 2,
      }),
    );
    expect(update).toHaveBeenCalledWith(
      20,
      expect.objectContaining({
        courier: 'steadfast',
        courierConsignmentId: '99',
        courierTrackingCode: 'TRK',
      }),
    );
    expect(updateStatus).toHaveBeenCalledWith(20, 'shipped');
  });

  it("uses the name and phone on the order, not the customer record's", async () => {
    const createOrder = vi.fn(async () => ({
      consignmentId: '1',
      trackingCode: null,
      status: null,
    }));
    const { service } = make(
      order({ shippingName: 'Karim', shippingPhone: '01811111111' }),
      { createOrder },
    );
    await service.book(20, { provider: 'steadfast' });
    expect(createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Karim', phone: '01811111111' }),
    );
  });

  it('collects nothing on paid orders', async () => {
    const createOrder = vi.fn(async () => ({
      consignmentId: '1',
      trackingCode: null,
      status: null,
    }));
    const { service } = make(order({ paymentStatus: 'paid' }), { createOrder });
    await service.book(20, { provider: 'steadfast' });
    expect(createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ codAmount: 0 }),
    );
  });

  it('refuses cancelled or already booked orders', async () => {
    const createOrder = vi.fn();
    await expect(
      make(order({ orderStatus: 'cancelled' }), { createOrder }).service.book(
        20,
        { provider: 'steadfast' },
      ),
    ).rejects.toThrow(/cancelled order/);
    await expect(
      make(order({ courier: 'steadfast', courierConsignmentId: '5' }), {
        createOrder,
      }).service.book(20, {
        provider: 'steadfast',
      }),
    ).rejects.toThrow(/Already booked/);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it.each([
    ['delivered', 'shipped', 'delivered'],
    ['cancelled', 'shipped', 'cancelled'],
    ['in_review', 'shipped', null],
    ['delivered', 'cancelled', null],
  ])('courier "%s" on a %s order -> %s', async (status, current, expected) => {
    const { service, update, updateStatus } = make(
      order({
        orderStatus: current,
        courier: 'steadfast',
        courierConsignmentId: '99',
      }),
      { status: async () => status },
    );
    await service.refresh(20);
    expect(update).toHaveBeenCalledWith(
      20,
      expect.objectContaining({ courierStatus: status }),
    );
    if (expected) expect(updateStatus).toHaveBeenCalledWith(20, expected);
    else expect(updateStatus).not.toHaveBeenCalled();
  });
});
