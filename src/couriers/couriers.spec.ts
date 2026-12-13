import {
  isFinalCourierStatus,
  orderStatusForCourier,
  SteadfastClient,
  trackingUrl,
} from './courier-clients.js';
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
      'https://steadfast.com.bd/t/ABC123',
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
