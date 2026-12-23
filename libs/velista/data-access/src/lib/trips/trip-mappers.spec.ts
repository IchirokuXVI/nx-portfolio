import { toTrip, toTripLine, toTripPage, toTripRow } from './trip-mappers';

const TRIP = {
  id: 'b-1',
  kind: 'BASKET',
  name: 'Thursday shop',
  live: true,
  startedAt: '2026-09-17T10:00:00.000Z',
  lineCount: 5,
  fullyBoughtLineCount: 1,
};

const ROW = {
  lineId: 'l-1',
  asked: 6,
  bought: 3,
  left: 3,
  outcome: 'PARTLY',
  settledByUserId: null,
};

describe('trip mappers (velista 0088, test 1)', () => {
  it('maps a trip head', () => {
    expect(toTrip(TRIP)).toEqual({
      id: 'b-1',
      kind: 'BASKET',
      name: 'Thursday shop',
      live: true,
      startedAt: new Date('2026-09-17T10:00:00.000Z'),
      lineCount: 5,
      boughtLineCount: 1,
    });
  });

  // Backend 0159 renamed the count. The old name rides beside the new one for
  // one release, and this client reads only the new one.
  it('reads the bought count from fullyBoughtLineCount and never the old name', () => {
    expect(toTrip({ ...TRIP, boughtLineCount: 4 })?.boughtLineCount).toBe(1);
    expect(
      toTrip({ ...TRIP, fullyBoughtLineCount: undefined, boughtLineCount: 4 })
        ?.boughtLineCount
    ).toBe(0);
  });

  it('refuses a trip with no id or no readable date', () => {
    expect(toTrip({ ...TRIP, id: undefined })).toBeNull();
    expect(toTrip({ ...TRIP, id: '' })).toBeNull();
    expect(toTrip({ ...TRIP, startedAt: 'yesterday' })).toBeNull();
    expect(toTrip('b-1')).toBeNull();
    expect(toTrip(null)).toBeNull();
  });

  it('reads an unknown kind as a session, and absent counts as zero', () => {
    const trip = toTrip({
      ...TRIP,
      kind: 'SUBSCRIPTION',
      lineCount: undefined,
      fullyBoughtLineCount: 'many',
      live: 'yes',
    });

    expect(trip?.kind).toBe('SESSION');
    expect(trip?.lineCount).toBe(0);
    expect(trip?.boughtLineCount).toBe(0);
    expect(trip?.live).toBe(false);
  });

  it('maps the wire session and the older LOOSE to SESSION (velista 0095, test 6)', () => {
    expect(toTrip({ ...TRIP, kind: 'SESSION' })?.kind).toBe('SESSION');
    expect(toTrip({ ...TRIP, kind: 'LOOSE' })?.kind).toBe('SESSION');
  });

  it('drops a malformed trip from a page and keeps the rest', () => {
    const page = toTripPage({
      live: [TRIP, { kind: 'BASKET' }],
      items: [{ ...TRIP, id: 'b-2', live: false }],
      nextCursor: 'c-1',
    });

    expect(page.live.map((trip) => trip.id)).toEqual(['b-1']);
    expect(page.items.map((trip) => trip.id)).toEqual(['b-2']);
    expect(page.nextCursor).toBe('c-1');
    expect(toTripPage('nope')).toEqual({
      live: [],
      items: [],
      nextCursor: null,
    });
  });

  it("maps a row, keeping a session row's nulls as nulls", () => {
    expect(toTripRow(ROW)).toEqual(ROW);
    expect(
      toTripRow({
        lineId: 'l-2',
        asked: null,
        bought: 2,
        left: null,
        outcome: 'BOUGHT',
        settledByUserId: 'u-1',
      })
    ).toEqual({
      lineId: 'l-2',
      asked: null,
      bought: 2,
      left: null,
      outcome: 'BOUGHT',
      settledByUserId: 'u-1',
    });
  });

  it('refuses a row with no line id', () => {
    expect(toTripRow({ ...ROW, lineId: undefined })).toBeNull();
    expect(toTripRow({ ...ROW, lineId: '' })).toBeNull();
    expect(toTripRow([ROW])).toBeNull();
  });

  it('reads an unknown outcome as not bought, the quiet one', () => {
    expect(toTripRow({ ...ROW, outcome: 'STOLEN' })?.outcome).toBe(
      'NOT_BOUGHT'
    );
    expect(toTripRow({ ...ROW, outcome: undefined })?.outcome).toBe(
      'NOT_BOUGHT'
    );
  });
});

const BUY = {
  id: 'settle-1',
  outcome: 'BOUGHT',
  quantity: 3,
  unit: 'UNIT',
  settledAt: '2026-12-10T17:42:00.000Z',
  buyerUserId: 'user-ana',
  itemId: 'item-milk',
  itemSnapshot: {
    name: { es: 'Leche entera', en: 'Whole milk' },
    brand: 'Hacendado',
    unitSize: 1,
    packCount: null,
    defaultUnit: 'LITER',
    approxWeight: null,
  },
  imageUrl: 'https://img.example/milk.jpg',
  pricePaidCents: 95,
  paidFor: 1,
  pricePaidCurrency: 'EUR',
  priceScopeId: 'scope-1',
  estimated: false,
  shop: {
    id: 'shop-1',
    name: { es: 'Calle Real', en: 'Calle Real' },
    address: 'Calle Real 12',
    supermarketName: { es: 'Mercadona', en: 'Mercadona' },
    supermarketLogoUrl: 'https://img.example/merc.svg',
  },
};

const LINE_VIEW = {
  tripId: 'set-1',
  kind: 'SESSION',
  startedAt: '2026-12-10T17:00:00.000Z',
  live: false,
  row: { ...ROW, asked: 3, bought: 3, left: 0, outcome: 'BOUGHT' },
  unit: 'UNIT',
  buys: [BUY],
  askChanges: [
    {
      at: '2026-12-08T09:00:00.000Z',
      byUserId: 'user-luis',
      before: null,
      after: 3,
      unit: 'UNIT',
      merged: false,
      absorbed: false,
    },
  ],
  askChangesTruncated: false,
};

describe('toTripLine (velista 0222, test 12)', () => {
  it('maps a whole line of a trip', () => {
    expect(toTripLine(LINE_VIEW)).toEqual({
      tripId: 'set-1',
      kind: 'SESSION',
      startedAt: new Date('2026-12-10T17:00:00.000Z'),
      live: false,
      row: {
        lineId: 'l-1',
        asked: 3,
        bought: 3,
        left: 0,
        outcome: 'BOUGHT',
        settledByUserId: null,
      },
      unit: 'UNIT',
      buys: [
        {
          id: 'settle-1',
          outcome: 'BOUGHT',
          quantity: 3,
          unit: 'UNIT',
          settledAt: new Date('2026-12-10T17:42:00.000Z'),
          buyerUserId: 'user-ana',
          itemId: 'item-milk',
          item: {
            name: { es: 'Leche entera', en: 'Whole milk' },
            brand: 'Hacendado',
            size: 1,
            unit: 'LITER',
            packCount: null,
            approxWeight: null,
          },
          imageUrl: 'https://img.example/milk.jpg',
          unitPriceCents: 95,
          currency: 'EUR',
          paidFor: 1,
          estimated: false,
          shop: {
            id: 'shop-1',
            name: { es: 'Calle Real', en: 'Calle Real' },
            address: 'Calle Real 12',
            chainName: { es: 'Mercadona', en: 'Mercadona' },
            logoUrl: 'https://img.example/merc.svg',
          },
        },
      ],
      askChanges: [
        {
          at: new Date('2026-12-08T09:00:00.000Z'),
          byUserId: 'user-luis',
          before: null,
          unitBefore: null,
          after: 3,
          unit: 'UNIT',
          merged: false,
          absorbed: false,
        },
      ],
      askChangesTruncated: false,
    });
  });

  it('reads the unit before counts in, and null when absent, null or unknown', () => {
    const unitBeforeOf = (raw: Record<string, unknown>) =>
      toTripLine({
        ...LINE_VIEW,
        askChanges: [
          {
            at: '2026-12-08T09:00:00.000Z',
            byUserId: 'user-ana',
            before: 2,
            after: 500,
            unit: 'GRAM',
            ...raw,
          },
        ],
      })?.askChanges[0]?.unitBefore;

    // Backend 0295 D7: 2 units raised to 500 g.
    expect(unitBeforeOf({ unitBefore: 'UNIT' })).toBe('UNIT');
    // A server one release older does not send it.
    expect(unitBeforeOf({})).toBeNull();
    expect(unitBeforeOf({ unitBefore: null })).toBeNull();
    expect(unitBeforeOf({ unitBefore: 'PINCH' })).toBeNull();
  });

  it('refuses a body with no trip id, no date or no row', () => {
    expect(toTripLine({ ...LINE_VIEW, tripId: undefined })).toBeNull();
    expect(toTripLine({ ...LINE_VIEW, startedAt: 'never' })).toBeNull();
    expect(toTripLine({ ...LINE_VIEW, row: null })).toBeNull();
    expect(toTripLine('a body')).toBeNull();
  });

  it('reads a body with fields missing as the least it can claim', () => {
    const line = toTripLine({
      tripId: 'set-1',
      startedAt: '2026-12-10T17:00:00.000Z',
      row: { lineId: 'l-1', bought: 1 },
      buys: [
        {
          id: 'settle-1',
          outcome: 'NOT_AVAILABLE',
          settledAt: '2026-12-10T17:42:00.000Z',
        },
        { id: 'no-outcome', settledAt: '2026-12-10T17:43:00.000Z' },
        { id: 'no-date', outcome: 'BOUGHT' },
        'not a buy',
      ],
      askChanges: [{ at: '2026-12-08T09:00:00.000Z' }],
    });

    expect(line).toMatchObject({
      kind: 'SESSION',
      live: false,
      unit: 'UNIT',
      askChanges: [],
      askChangesTruncated: false,
      row: { asked: null, left: null, outcome: 'NOT_BOUGHT' },
    });
    expect(line?.buys).toEqual([
      {
        id: 'settle-1',
        outcome: 'NOT_AVAILABLE',
        quantity: 0,
        unit: 'UNIT',
        settledAt: new Date('2026-12-10T17:42:00.000Z'),
        buyerUserId: null,
        itemId: null,
        item: null,
        imageUrl: null,
        unitPriceCents: null,
        currency: null,
        paidFor: 1,
        estimated: false,
        shop: null,
      },
    ]);
  });

  it('drops a buy whose outcome this build does not know, and keeps the rest', () => {
    const value = toTripLine({
      ...LINE_VIEW,
      buys: [
        { ...BUY, id: 'buy-returned', outcome: 'RETURNED' },
        { ...BUY, id: 'buy-blank', outcome: undefined },
        { ...BUY, id: 'buy-kept' },
      ],
    });

    expect(value?.buys.map((buy) => buy.id)).toEqual(['buy-kept']);
  });

  it('keeps a price only with its currency, and a shop with no names', () => {
    const buy = toTripLine({
      ...LINE_VIEW,
      buys: [
        {
          ...BUY,
          pricePaidCurrency: null,
          shop: { id: 'shop-1', name: null, supermarketName: null },
        },
      ],
    })?.buys[0];

    expect(buy?.unitPriceCents).toBeNull();
    expect(buy?.currency).toBeNull();
    expect(buy?.shop).toEqual({
      id: 'shop-1',
      name: null,
      address: null,
      chainName: null,
      logoUrl: null,
    });
  });

  it('keeps the merge and the absorbed flags of a change', () => {
    const changes = toTripLine({
      ...LINE_VIEW,
      askChanges: [
        { ...LINE_VIEW.askChanges[0], absorbed: true },
        { ...LINE_VIEW.askChanges[0], before: 3, after: 5, merged: true },
      ],
    })?.askChanges;

    expect(changes?.map((change) => [change.merged, change.absorbed])).toEqual([
      [false, true],
      [true, false],
    ]);
  });
});
