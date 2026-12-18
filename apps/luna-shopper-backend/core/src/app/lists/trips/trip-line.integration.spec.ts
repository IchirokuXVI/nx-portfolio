import {
  BasketKind,
  BasketStatus,
  LineChangeKind,
  MembershipStatus,
  ParticipantKind,
  SettlementOutcome,
  TripKind,
  TripRowOutcome,
  ZoneRole,
  ZoneStatus,
  type LineUnit,
  type TripLineView,
} from '@portfolio/luna-shopper/contracts';
import {
  ERROR_CODES,
  ForbiddenException,
  NotFoundException,
} from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  Basket,
  BasketParticipant,
  BasketSource,
  BasketTripRow,
  CORE_ENTITIES,
  LineSettlement,
  ListAccess,
  ListLine,
  ListLineChange,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../../entities';
import { ZoneAuthzService } from '../../zones/zone-authz.service';
import { ListAccessService } from '../list-access.service';
import { TripsService } from './trips.service';

/** The claim window the spec runs under: sixty hours, the shipped default. */
const WINDOW_MS = 60 * 60 * 60 * 1000;

/** A moment `minutes` after a fixed start, as a `Date`. */
function at(day: number, minutes: number): Date {
  return new Date(Date.UTC(2026, 2, day, 9, 0, 0) + minutes * 60 * 1000);
}

/**
 * One old buy of a line, read whole, against real Postgres (plan 0295,
 * section 1).
 *
 * Every rule here is a window over `list_line_changes` or a join over
 * `line_settlements`, and only a real database proves which rows come back.
 * The changes are written by hand with a stated `createdAt`, so each window
 * is a fact of the fixture and not a race of the clock.
 *
 * One zone for the file and a fresh list per test.
 */
describeIntegration('one old buy of a line, read whole (real Postgres)', () => {
  let dataSource: DataSource;
  let trips: TripsService;

  const ids = {
    zone: '',
    shopper: randomUUID(),
    ana: randomUUID(),
    luis: randomUUID(),
    leaver: randomUUID(),
    stranger: randomUUID(),
  };
  let position = 0;

  async function list(name: string): Promise<string> {
    const repo = dataSource.getRepository(ShoppingList);
    const saved = await repo.save(
      repo.create({ zoneId: ids.zone, name, createdByUserId: ids.shopper })
    );
    return saved.id;
  }

  async function line(
    listId: string,
    content: string,
    quantity = 0,
    unit: LineUnit = 'UNIT'
  ): Promise<string> {
    const repo = dataSource.getRepository(ListLine);
    position += 1;
    const saved = await repo.save(
      repo.create({
        listId,
        content,
        quantity,
        unit,
        position,
        createdByUserId: ids.shopper,
      })
    );
    return saved.id;
  }

  /** A finished basket that asked `asked` of the line, frozen as a finish does. */
  async function finishedBasket(
    listId: string,
    lineId: string,
    asked: number,
    generatedAt = at(1, 0)
  ): Promise<string> {
    const baskets = dataSource.getRepository(Basket);
    const basket = await baskets.save(
      baskets.create({
        ownerUserId: ids.shopper,
        name: 'Saturday',
        status: BasketStatus.FINISHED,
        generatedAt,
        kind: BasketKind.GENERATED,
        idempotencyKey: null,
      })
    );
    await dataSource
      .getRepository(BasketSource)
      .save({ basketId: basket.id, zoneId: ids.zone, listId });
    await dataSource
      .getRepository(BasketTripRow)
      .insert({ basketId: basket.id, listId, lineId, asked });
    return basket.id;
  }

  async function participant(
    basketId: string,
    userId: string | null
  ): Promise<string> {
    const repo = dataSource.getRepository(BasketParticipant);
    const saved = await repo.save(
      repo.create({
        basketId,
        shareLinkId: null,
        kind: userId ? ParticipantKind.REGISTERED : ParticipantKind.GUEST,
        userId,
        displayName: userId ? null : 'Guest',
        username: userId ? 'Someone' : null,
        guestNumber: userId ? null : 1,
        sessionSecretHash: null,
        userAgent: null,
        joinedAt: at(1, 0),
        lastSeenAt: at(1, 0),
        revokedAt: null,
        endedReason: null,
        invitedAt: null,
        invitedByUserId: null,
        expiresAt: at(30, 0),
      })
    );
    return saved.id;
  }

  interface BuyOptions {
    outcome?: SettlementOutcome;
    quantity?: number;
    applied?: number;
    unit?: LineUnit;
    basketId?: string;
    participantId?: string;
    userId?: string;
    reverted?: boolean;
    replaces?: string;
    itemId?: string;
    priceCents?: number;
    shopId?: string;
    estimated?: boolean;
    /**
     * The settlement's `createdAt`, the start of its transaction, which the
     * change the buy wrote shares. Left out, the database writes now.
     */
    writtenAt?: Date;
  }

  async function bought(
    listId: string,
    lineId: string,
    when: Date,
    options: BuyOptions = {}
  ): Promise<string> {
    const repo = dataSource.getRepository(LineSettlement);
    const outcome = options.outcome ?? SettlementOutcome.BOUGHT;
    const isBuy = outcome === SettlementOutcome.BOUGHT;
    const byBasket = options.basketId !== undefined;
    const quantity = isBuy ? (options.quantity ?? 1) : 0;
    const priced = isBuy && options.priceCents !== undefined;
    const saved = await repo.save(
      repo.create({
        lineId,
        listId,
        itemId: options.itemId ?? null,
        itemSnapshot: options.itemId
          ? {
              name: { es: 'Leche entera' },
              brand: 'Hacendado',
              unitSize: null,
              packCount: null,
              defaultUnit: null,
            }
          : null,
        outcome,
        quantity,
        applied: isBuy ? (options.applied ?? quantity) : 0,
        unit: options.unit ?? 'UNIT',
        estimated: options.estimated ?? false,
        settledByUserId: byBasket ? null : (options.userId ?? ids.shopper),
        settledByParticipantId: byBasket
          ? (options.participantId ?? randomUUID())
          : null,
        settledAt: when,
        revertedAt: options.reverted ? new Date() : null,
        revertedByParticipantId: options.reverted ? randomUUID() : null,
        basketId: options.basketId ?? null,
        pricePaidCents: priced ? (options.priceCents ?? null) : null,
        pricePaidCurrency: priced ? 'EUR' : null,
        paidFor: 1,
        priceScopeId: options.shopId ? randomUUID() : null,
        supermarketLocationId: options.shopId ?? null,
        replacesSettlementId: options.replaces ?? null,
      })
    );
    if (options.writtenAt) {
      await repo.update({ id: saved.id }, { createdAt: options.writtenAt });
    }
    return saved.id;
  }

  interface ChangeOptions {
    kind?: LineChangeKind;
    by?: string | null;
    participantId?: string;
    unit?: LineUnit;
    /** The unit `before` counts in, when the change moved it. */
    unitBefore?: LineUnit;
    mergedInto?: string;
  }

  /** One change of the line's amount, written at a stated moment. */
  async function changed(
    listId: string,
    lineId: string,
    when: Date,
    before: number | null,
    after: number,
    options: ChangeOptions = {}
  ): Promise<void> {
    const kind =
      options.kind ??
      (before === null
        ? LineChangeKind.ADDED
        : LineChangeKind.QUANTITY_CHANGED);
    const unit = options.unit ?? 'UNIT';
    const viaBasket = options.participantId !== undefined;
    await dataSource.getRepository(ListLineChange).insert({
      createdAt: when,
      zoneId: ids.zone,
      listId,
      lineId,
      kind,
      contentBefore: kind === LineChangeKind.MERGED ? 'Old' : null,
      contentAfter: kind === LineChangeKind.MERGED ? 'Milk' : null,
      quantityBefore: before,
      quantityAfter: after,
      unitBefore: before === null ? null : (options.unitBefore ?? unit),
      unitAfter: unit,
      approvalBefore: null,
      approvalAfter: null,
      mergedIntoLineId: options.mergedInto ?? null,
      actorUserId: options.by === undefined ? ids.shopper : options.by,
      actorParticipantId: options.participantId ?? null,
      basketId: viaBasket ? randomUUID() : null,
    });
  }

  function read(
    listId: string,
    kind: TripKind,
    tripId: string,
    lineId: string,
    userId = ids.shopper
  ): Promise<TripLineView> {
    return trips.line({ userId, listId, kind, tripId, lineId });
  }

  /** The row the rows read gives for the same line. */
  async function rowOf(
    listId: string,
    kind: TripKind,
    tripId: string,
    lineId: string
  ) {
    const page = await trips.rows({
      userId: ids.shopper,
      listId,
      kind,
      tripId,
    });
    return page.items.find((row) => row.lineId === lineId);
  }

  function amounts(view: TripLineView) {
    return view.askChanges.map((change) => ({
      by: change.byUserId,
      before: change.before,
      after: change.after,
      ...(change.merged ? { merged: true } : {}),
      ...(change.absorbed ? { absorbed: true } : {}),
    }));
  }

  /** A not found with its code, never any error (a SQL error included). */
  async function expectNotFound(read: Promise<unknown>): Promise<void> {
    const error = await read.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(NotFoundException);
    expect(error).toMatchObject({ code: ERROR_CODES.NOT_FOUND });
  }

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: requiredEnv('CORE_DB_URL'),
      entities: CORE_ENTITIES,
      synchronize: false,
    });
    await dataSource.initialize();

    const listAccess = new ListAccessService(
      dataSource.getRepository(ShoppingList),
      dataSource.getRepository(ListAccess),
      dataSource.getRepository(ListLine),
      new ZoneAuthzService(dataSource.getRepository(ZoneMembership))
    );
    trips = new TripsService(dataSource, listAccess, {
      since: () => new Date(Date.now() - WINDOW_MS),
    } as never);

    const zones = dataSource.getRepository(Zone);
    const zone = await zones.save(
      zones.create({
        name: 'Old buys',
        status: ZoneStatus.ACTIVE,
        ownerUserId: ids.shopper,
        config: {},
      })
    );
    ids.zone = zone.id;

    const memberships = dataSource.getRepository(ZoneMembership);
    const member = (userId: string, status: MembershipStatus) =>
      memberships.create({
        zoneId: zone.id,
        userId,
        username: userId.slice(0, 8),
        role: userId === ids.shopper ? ZoneRole.OWNER : ZoneRole.MEMBER,
        status,
      });
    await memberships.save([
      member(ids.shopper, MembershipStatus.APPROVED),
      member(ids.ana, MembershipStatus.APPROVED),
      member(ids.luis, MembershipStatus.APPROVED),
      member(ids.leaver, MembershipStatus.KICKED),
    ]);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource
        .getRepository(Basket)
        .delete({ ownerUserId: ids.shopper });
      if (ids.zone) {
        await dataSource.getRepository(Zone).delete({ id: ids.zone });
      }
      await dataSource.destroy();
    }
  });

  describe('the buys (targets 1 to 6)', () => {
    it('answers one buy in full, and the row the rows read gives (1)', async () => {
      const flat = await list('One buy');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(1, -60), null, 2, { by: ids.ana });
      const basket = await finishedBasket(flat, milk, 2);
      const anaOnBasket = await participant(basket, ids.ana);
      const item = randomUUID();
      const shop = randomUUID();
      const buy = await bought(flat, milk, at(1, 30), {
        basketId: basket,
        participantId: anaOnBasket,
        quantity: 2,
        itemId: item,
        priceCents: 95,
        shopId: shop,
        estimated: true,
      });
      await changed(flat, milk, at(1, 30), 2, 0, {
        kind: LineChangeKind.BOUGHT,
        by: ids.ana,
      });

      const view = await read(flat, TripKind.BASKET, basket, milk);

      expect(view).toMatchObject({
        tripId: basket,
        kind: TripKind.BASKET,
        startedAt: at(1, 0).toISOString(),
        live: false,
        unit: 'UNIT',
        askChangesTruncated: false,
      });
      expect(view.row).toEqual(
        await rowOf(flat, TripKind.BASKET, basket, milk)
      );
      expect(view.row).toMatchObject({
        asked: 2,
        bought: 2,
        left: 0,
        outcome: TripRowOutcome.BOUGHT,
      });
      expect(view.buys).toEqual([
        {
          id: buy,
          outcome: SettlementOutcome.BOUGHT,
          quantity: 2,
          unit: 'UNIT',
          settledAt: at(1, 30).toISOString(),
          buyerUserId: ids.ana,
          itemId: item,
          itemSnapshot: expect.objectContaining({ brand: 'Hacendado' }),
          imageUrl: null,
          pricePaidCents: 95,
          paidFor: 1,
          pricePaidCurrency: 'EUR',
          priceScopeId: expect.any(String),
          estimated: true,
          shop: {
            id: shop,
            name: null,
            address: null,
            supermarketName: null,
            supermarketLogoUrl: null,
          },
        },
      ]);
      expect(amounts(view)).toEqual([{ by: ids.ana, before: null, after: 2 }]);
    });

    it('answers two people at two shops with two products, summing to bought (2)', async () => {
      const flat = await list('Two buyers');
      const milk = await line(flat, 'Milk');
      const basket = await finishedBasket(flat, milk, 4);
      const ana = await participant(basket, ids.ana);
      const luis = await participant(basket, ids.luis);
      await bought(flat, milk, at(1, 10), {
        basketId: basket,
        participantId: ana,
        quantity: 1,
        itemId: randomUUID(),
        shopId: randomUUID(),
      });
      await bought(flat, milk, at(1, 20), {
        basketId: basket,
        participantId: luis,
        quantity: 2,
        itemId: randomUUID(),
        shopId: randomUUID(),
      });

      const view = await read(flat, TripKind.BASKET, basket, milk);

      expect(view.buys.map((buy) => buy.buyerUserId)).toEqual([
        ids.luis,
        ids.ana,
      ]);
      expect(new Set(view.buys.map((buy) => buy.shop?.id)).size).toBe(2);
      expect(new Set(view.buys.map((buy) => buy.itemId)).size).toBe(2);
      expect(view.buys.reduce((sum, buy) => sum + buy.quantity, 0)).toBe(
        view.row.bought
      );
      expect(view.row).toMatchObject({ asked: 4, bought: 3, left: 1 });
    });

    it('serves only what stands: no taken back buy, the corrected product alone (3)', async () => {
      const flat = await list('Standing');
      const milk = await line(flat, 'Milk');
      const basket = await finishedBasket(flat, milk, 3);
      await bought(flat, milk, at(1, 5), {
        basketId: basket,
        quantity: 1,
        reverted: true,
      });
      const before = await bought(flat, milk, at(1, 10), {
        basketId: basket,
        quantity: 2,
        itemId: randomUUID(),
        reverted: true,
      });
      const corrected = await bought(flat, milk, at(1, 10), {
        basketId: basket,
        quantity: 2,
        itemId: randomUUID(),
        replaces: before,
      });

      const view = await read(flat, TripKind.BASKET, basket, milk);

      expect(view.buys.map((buy) => buy.id)).toEqual([corrected]);
      expect(view.row.bought).toBe(2);
    });

    it('answers a NOT_AVAILABLE alone, with no amount, and who asked (4)', async () => {
      const flat = await list('None there');
      const milk = await line(flat, 'Milk', 2);
      await changed(flat, milk, at(2, 0), null, 2, { by: ids.luis });
      const buy = await bought(flat, milk, at(2, 60), {
        outcome: SettlementOutcome.NOT_AVAILABLE,
      });

      const view = await read(flat, TripKind.SESSION, buy, milk);

      expect(view.buys).toEqual([
        expect.objectContaining({
          outcome: SettlementOutcome.NOT_AVAILABLE,
          quantity: 0,
          pricePaidCents: null,
          shop: null,
        }),
      ]);
      expect(amounts(view)).toEqual([{ by: ids.luis, before: null, after: 2 }]);
      expect(view.row).toMatchObject({
        asked: 2,
        bought: 0,
        left: 2,
        outcome: TripRowOutcome.NOT_AVAILABLE,
      });
    });
  });

  describe('what a session asked (targets 13 to 17)', () => {
    /**
     * A line with `asked` set by one person, then each buy of `buys` with its
     * own change as the settle writes it: the line drops by what met the ask,
     * and a buy that moved nothing writes none.
     */
    async function session(
      asked: number,
      buys: number[],
      options: { raiseTo?: number; skewMs?: number } = {}
    ) {
      const flat = await list('Session');
      const milk = await line(flat, 'Milk', asked);
      await changed(flat, milk, at(3, 0), null, asked, { by: ids.ana });
      let left = asked;
      let first: string | null = null;
      let minute = 60;
      for (const [index, quantity] of buys.entries()) {
        if (index > 0 && options.raiseTo !== undefined && left === 0) {
          await changed(flat, milk, at(3, minute), 0, options.raiseTo, {
            by: ids.luis,
          });
          left = options.raiseTo;
          minute += 5;
        }
        const applied = Math.min(quantity, left);
        const when = at(3, minute);
        const id = await bought(flat, milk, when, { quantity, applied });
        first ??= id;
        if (applied > 0) {
          await changed(
            flat,
            milk,
            new Date(when.getTime() + (options.skewMs ?? 0)),
            left,
            left - applied,
            { kind: LineChangeKind.BOUGHT }
          );
        }
        left -= applied;
        minute += 5;
      }
      return { flat, milk, trip: first as string };
    }

    it.each([
      ['asked 3, bought 3', 3, [3], 3, 0, TripRowOutcome.BOUGHT],
      ['asked 3, bought 1', 3, [1], 3, 2, TripRowOutcome.PARTLY],
      ['asked 3, bought 5', 3, [5], 3, 0, TripRowOutcome.BOUGHT],
      ['asked 0, bought 3', 0, [3], 0, 0, TripRowOutcome.BOUGHT],
      ['asked 3, bought 1 then 2', 3, [1, 2], 3, 0, TripRowOutcome.BOUGHT],
    ])('%s (5)', async (_name, asked, buys, wantAsked, wantLeft, outcome) => {
      const { flat, milk, trip } = await session(asked, buys);

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(view.row).toMatchObject({
        asked: wantAsked,
        left: wantLeft,
        outcome,
      });
      expect(await rowOf(flat, TripKind.SESSION, trip, milk)).toEqual(view.row);
      // A line added at 0 was at 0, so its window starts after that.
      expect(amounts(view)).toEqual(
        asked === 0 ? [] : [{ by: ids.ana, before: null, after: asked }]
      );
    });

    it('asked 3, bought 3, raised to 2 and bought again: 5 (5)', async () => {
      const { flat, milk, trip } = await session(3, [3, 2], { raiseTo: 2 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(view.row).toMatchObject({ asked: 5, bought: 5, left: 0 });
    });

    it('the shop had none, with 2 asked: 2, 2 and NOT_AVAILABLE (5)', async () => {
      const flat = await list('Had none');
      const milk = await line(flat, 'Milk', 2);
      await changed(flat, milk, at(4, 0), null, 2, { by: ids.ana });
      const trip = await bought(flat, milk, at(4, 30), {
        outcome: SettlementOutcome.NOT_AVAILABLE,
      });

      const row = await rowOf(flat, TripKind.SESSION, trip, milk);

      expect(row).toMatchObject({
        asked: 2,
        bought: 0,
        left: 2,
        outcome: TripRowOutcome.NOT_AVAILABLE,
      });
    });

    it('reads the same when the change lands 200 ms after the buy (5)', async () => {
      const { flat, milk, trip } = await session(3, [1], { skewMs: 200 });

      const row = await rowOf(flat, TripKind.SESSION, trip, milk);

      expect(row).toMatchObject({ asked: 3, left: 2 });
    });

    it('is null for both with no change kept (5)', async () => {
      const flat = await list('Swept');
      const milk = await line(flat, 'Milk');
      const trip = await bought(flat, milk, at(5, 0), { quantity: 2 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(view.row).toMatchObject({
        asked: null,
        bought: 2,
        left: null,
        outcome: TripRowOutcome.BOUGHT,
      });
    });

    it('is null for both when the change counts in another unit (5)', async () => {
      const flat = await list('Grams now');
      const flour = await line(flat, 'Flour', 0, 'GRAM');
      await changed(flat, flour, at(5, 0), null, 2, { unit: 'UNIT' });
      const trip = await bought(flat, flour, at(5, 30), {
        quantity: 500,
        unit: 'GRAM',
      });

      const row = await rowOf(flat, TripKind.SESSION, trip, flour);

      expect(row).toMatchObject({ asked: null, left: null });
    });

    it('is null for both when the line absorbed another one since (5)', async () => {
      const { flat, milk, trip } = await session(3, [3]);
      const other = await line(flat, 'Old milk');
      await changed(flat, other, at(6, 0), 1, 1, {
        kind: LineChangeKind.MERGED,
        mergedInto: milk,
      });

      const row = await rowOf(flat, TripKind.SESSION, trip, milk);

      expect(row).toMatchObject({ asked: null, left: null, bought: 3 });
    });

    it('keeps the ask when the line absorbed another one before the session (5)', async () => {
      const flat = await list('Merged first');
      const milk = await line(flat, 'Milk', 3);
      const other = await line(flat, 'Old milk');
      await changed(flat, milk, at(6, 0), null, 2, { by: ids.ana });
      await changed(flat, other, at(6, 10), 1, 3, {
        kind: LineChangeKind.MERGED,
        mergedInto: milk,
      });
      const when = at(6, 60);
      const trip = await bought(flat, milk, when, { quantity: 3 });
      await changed(flat, milk, when, 3, 0, { kind: LineChangeKind.BOUGHT });

      const row = await rowOf(flat, TripKind.SESSION, trip, milk);

      expect(row).toMatchObject({
        asked: 3,
        left: 0,
        bought: 3,
        outcome: TripRowOutcome.BOUGHT,
      });
    });
  });

  describe('who asked (targets 7 to 12)', () => {
    it('names both changes of the first trip and the new ask of the next (6)', async () => {
      const flat = await list('Two trips');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(7, 0), null, 4, { by: ids.ana });
      await changed(flat, milk, at(7, 30), 4, 3, { by: ids.luis });
      const first = await bought(flat, milk, at(7, 60), { quantity: 3 });
      await changed(flat, milk, at(7, 60), 3, 0, {
        kind: LineChangeKind.BOUGHT,
      });
      await changed(flat, milk, at(8, 0), 0, 2, { by: ids.ana });
      const second = await bought(flat, milk, at(8, 60), { quantity: 2 });
      await changed(flat, milk, at(8, 60), 2, 0, {
        kind: LineChangeKind.BOUGHT,
      });

      const one = await read(flat, TripKind.SESSION, first, milk);
      const two = await read(flat, TripKind.SESSION, second, milk);

      expect(amounts(one)).toEqual([
        { by: ids.ana, before: null, after: 4 },
        { by: ids.luis, before: 4, after: 3 },
      ]);
      expect(amounts(two)).toEqual([{ by: ids.ana, before: 0, after: 2 }]);
    });

    it('names who asked for the 6 on both trips that bought them (7)', async () => {
      const flat = await list('Six');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(9, 0), null, 6, { by: ids.ana });
      const first = await bought(flat, milk, at(9, 60), { quantity: 4 });
      await changed(flat, milk, at(9, 60), 6, 2, {
        kind: LineChangeKind.BOUGHT,
      });
      const second = await bought(flat, milk, at(10, 60), { quantity: 2 });
      await changed(flat, milk, at(10, 60), 2, 0, {
        kind: LineChangeKind.BOUGHT,
      });

      for (const trip of [first, second]) {
        const view = await read(flat, TripKind.SESSION, trip, milk);
        expect(amounts(view)).toEqual([
          { by: ids.ana, before: null, after: 6 },
        ]);
      }
    });

    it('starts after the last 0 before the buy (8)', async () => {
      const flat = await list('Zero');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(11, 0), null, 2, { by: ids.ana });
      await changed(flat, milk, at(11, 15), 2, 0, { by: ids.luis });
      await changed(flat, milk, at(11, 30), 0, 3, { by: ids.ana });
      const trip = await bought(flat, milk, at(11, 60), { quantity: 3 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(amounts(view)).toEqual([{ by: ids.ana, before: 0, after: 3 }]);
    });

    it('never starts at the 0 the first buy wrote, 3 s before it settled (8)', async () => {
      // Two people settle one line: the first buy's transaction starts, waits
      // on the line's lock, and settles 3 s later. Its change and its
      // settlement share the transaction's start.
      const flat = await list('Lock wait');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(21, 0), null, 2, { by: ids.ana });
      const settled = at(21, 60);
      const started = new Date(settled.getTime() - 3000);
      const trip = await bought(flat, milk, settled, {
        quantity: 2,
        writtenAt: started,
      });
      await changed(flat, milk, started, 2, 0, {
        kind: LineChangeKind.BOUGHT,
      });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(amounts(view)).toEqual([{ by: ids.ana, before: null, after: 2 }]);
    });

    it('starts at a 0 under a second before the buy, whose own change lands a few ms after it (8)', async () => {
      // Luis's basket takes the line to 0, Ana raises it to 3 at once, and
      // the session buys it 800 ms after Luis. The session's own change lands
      // 5 ms after its settledAt, as two clocks can write it.
      const flat = await list('Back to back');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(22, 0), null, 2, { by: ids.ana });
      const settled = at(22, 60);
      const luisAt = new Date(settled.getTime() - 800);
      const basket = await finishedBasket(flat, milk, 2, at(22, 30));
      const luis = await participant(basket, ids.luis);
      await bought(flat, milk, luisAt, {
        basketId: basket,
        participantId: luis,
        quantity: 2,
        writtenAt: luisAt,
      });
      await changed(flat, milk, luisAt, 2, 0, {
        kind: LineChangeKind.BOUGHT,
        by: ids.luis,
      });
      await changed(flat, milk, new Date(settled.getTime() - 400), 0, 3, {
        by: ids.ana,
      });
      const ownAt = new Date(settled.getTime() + 5);
      const trip = await bought(flat, milk, settled, {
        quantity: 3,
        writtenAt: ownAt,
      });
      await changed(flat, milk, ownAt, 3, 0, { kind: LineChangeKind.BOUGHT });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(amounts(view)).toEqual([{ by: ids.ana, before: 0, after: 3 }]);
    });

    it('ends a basket with no buy when its finish froze the row (8)', async () => {
      const flat = await list('Frozen');
      const milk = await line(flat, 'Milk', 5);
      await changed(flat, milk, at(20, 10), null, 2, { by: ids.ana });
      const basket = await finishedBasket(flat, milk, 2, at(20, 0));
      await dataSource
        .getRepository(BasketTripRow)
        .update({ basketId: basket, lineId: milk }, { createdAt: at(20, 60) });
      // After the freeze, and before the basket's `updatedAt` (now).
      await changed(flat, milk, at(20, 90), 2, 5, { by: ids.luis });

      const view = await read(flat, TripKind.BASKET, basket, milk);

      expect(view.buys).toEqual([]);
      expect(amounts(view)).toEqual([{ by: ids.ana, before: null, after: 2 }]);
    });

    it('ends a live basket with no buy now (8)', async () => {
      const flat = await list('Live');
      const milk = await line(flat, 'Milk', 3);
      const now = Date.now();
      await changed(flat, milk, new Date(now - 60 * 60 * 1000), null, 2, {
        by: ids.ana,
      });
      await changed(flat, milk, new Date(now - 60 * 1000), 2, 3, {
        by: ids.luis,
      });
      // Not yet: a change the clock has not reached is past the window.
      await changed(flat, milk, new Date(now + 60 * 60 * 1000), 3, 7, {
        by: ids.ana,
      });
      const baskets = dataSource.getRepository(Basket);
      const basket = await baskets.save(
        baskets.create({
          ownerUserId: ids.shopper,
          name: 'Today',
          status: BasketStatus.OPEN,
          generatedAt: new Date(now - 2 * 60 * 60 * 1000),
          kind: BasketKind.GENERATED,
          idempotencyKey: null,
        })
      );
      await dataSource
        .getRepository(BasketSource)
        .save({ basketId: basket.id, zoneId: ids.zone, listId: flat });

      const view = await read(flat, TripKind.BASKET, basket.id, milk);

      expect(view.live).toBe(true);
      expect(view.buys).toEqual([]);
      expect(amounts(view)).toEqual([
        { by: ids.ana, before: null, after: 2 },
        { by: ids.luis, before: 2, after: 3 },
      ]);
    });

    it('answers a merge and the absorbed line’s own changes (9)', async () => {
      const flat = await list('Merge');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(12, 0), null, 2, { by: ids.ana });
      const old = await line(flat, 'Old milk');
      await changed(flat, old, at(12, 10), null, 1, { by: ids.luis });
      await changed(flat, old, at(12, 20), 1, 3, {
        kind: LineChangeKind.MERGED,
        mergedInto: milk,
        by: ids.shopper,
      });
      const trip = await bought(flat, milk, at(12, 60), { quantity: 3 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(amounts(view)).toEqual([
        { by: ids.ana, before: null, after: 2 },
        { by: ids.luis, before: null, after: 1, absorbed: true },
        { by: ids.shopper, before: 2, after: 3, merged: true },
      ]);
    });

    it('tells a change of the absorbed line from one of this line (9)', async () => {
      // Ana sets the survivor to 4, Luis raises the other line from 1 to 2,
      // Ana merges. "Luis raised it to 2" is about the other line, and only
      // `absorbed` says so.
      const flat = await list('Absorbed');
      const milk = await line(flat, 'Milk');
      const old = await line(flat, 'Old milk');
      await changed(flat, old, at(12, 0), null, 1, { by: ids.shopper });
      await changed(flat, milk, at(12, 5), null, 4, { by: ids.ana });
      await changed(flat, old, at(12, 10), 1, 2, { by: ids.luis });
      await changed(flat, old, at(12, 20), 2, 6, {
        kind: LineChangeKind.MERGED,
        mergedInto: milk,
        by: ids.ana,
      });
      const trip = await bought(flat, milk, at(12, 60), { quantity: 6 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(amounts(view)).toEqual([
        { by: ids.shopper, before: null, after: 1, absorbed: true },
        { by: ids.ana, before: null, after: 4 },
        { by: ids.luis, before: 1, after: 2, absorbed: true },
        { by: ids.ana, before: 4, after: 6, merged: true },
      ]);
      expect(view.askChanges.map((change) => change.absorbed)).toEqual([
        true,
        false,
        true,
        false,
      ]);
    });

    it('names nobody for a guest and for a person who left (9)', async () => {
      const flat = await list('Guests');
      const milk = await line(flat, 'Milk');
      const basket = await finishedBasket(flat, milk, 3, at(13, 0));
      const guest = await participant(basket, null);
      const leaverOnBasket = await participant(basket, ids.leaver);
      await changed(flat, milk, at(12, 60), null, 1, { by: ids.leaver });
      await changed(flat, milk, at(12, 90), 1, 3, {
        by: null,
        participantId: guest,
      });
      await bought(flat, milk, at(13, 10), {
        basketId: basket,
        participantId: guest,
      });
      await bought(flat, milk, at(13, 20), {
        basketId: basket,
        participantId: leaverOnBasket,
      });

      const view = await read(flat, TripKind.BASKET, basket, milk);

      expect(view.buys.map((buy) => buy.buyerUserId)).toEqual([null, null]);
      expect(amounts(view)).toEqual([
        { by: null, before: null, after: 1 },
        { by: null, before: 1, after: 3 },
      ]);
    });

    it('counts an amount in grams (9)', async () => {
      const flat = await list('Grams');
      const flour = await line(flat, 'Flour', 500, 'GRAM');
      await changed(flat, flour, at(14, 0), null, 500, {
        by: ids.ana,
        unit: 'GRAM',
      });
      const trip = await bought(flat, flour, at(14, 60), {
        quantity: 500,
        unit: 'GRAM',
      });
      await changed(flat, flour, at(14, 60), 500, 0, {
        kind: LineChangeKind.BOUGHT,
        unit: 'GRAM',
      });

      const view = await read(flat, TripKind.SESSION, trip, flour);

      expect(view.unit).toBe('GRAM');
      expect(view.row).toMatchObject({ asked: 500, bought: 500, left: 0 });
      expect(view.askChanges).toEqual([
        expect.objectContaining({ after: 500, unit: 'GRAM' }),
      ]);
    });

    it('says the unit each amount counts in when a change moved it (7)', async () => {
      const flat = await list('Units to grams');
      const flour = await line(flat, 'Flour', 500, 'GRAM');
      await changed(flat, flour, at(14, 0), null, 2, { by: ids.ana });
      await changed(flat, flour, at(14, 30), 2, 500, {
        by: ids.luis,
        unitBefore: 'UNIT',
        unit: 'GRAM',
      });
      const trip = await bought(flat, flour, at(14, 60), {
        quantity: 500,
        unit: 'GRAM',
      });
      await changed(flat, flour, at(14, 60), 500, 0, {
        kind: LineChangeKind.BOUGHT,
        unit: 'GRAM',
      });

      const view = await read(flat, TripKind.SESSION, trip, flour);

      expect(view.askChanges).toEqual([
        expect.objectContaining({
          before: null,
          unitBefore: null,
          after: 2,
          unit: 'UNIT',
        }),
        expect.objectContaining({
          before: 2,
          unitBefore: 'UNIT',
          after: 500,
          unit: 'GRAM',
        }),
      ]);
    });

    it('folds three presses in a minute into one change (9)', async () => {
      const flat = await list('Presses');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(15, 0), null, 1, { by: ids.ana });
      await changed(flat, milk, at(15, 0.3), 1, 2, { by: ids.ana });
      await changed(flat, milk, at(15, 0.6), 2, 3, { by: ids.ana });
      // A run that ends where it started is left out.
      await changed(flat, milk, at(15, 30), 3, 4, { by: ids.luis });
      await changed(flat, milk, at(15, 31), 4, 3, { by: ids.luis });
      const trip = await bought(flat, milk, at(15, 60), { quantity: 3 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(amounts(view)).toEqual([{ by: ids.ana, before: null, after: 3 }]);
    });

    it('keeps the newest 20 changes and says so (12)', async () => {
      const flat = await list('Many');
      const milk = await line(flat, 'Milk');
      await changed(flat, milk, at(16, 0), null, 1, { by: ids.ana });
      for (let i = 1; i <= 24; i += 1) {
        // Two people in turn, so no two changes fold.
        await changed(flat, milk, at(16, i), i, i + 1, {
          by: i % 2 ? ids.luis : ids.ana,
        });
      }
      const trip = await bought(flat, milk, at(16, 60), { quantity: 25 });

      const view = await read(flat, TripKind.SESSION, trip, milk);

      expect(view.askChanges).toHaveLength(20);
      expect(view.askChangesTruncated).toBe(true);
      expect(view.askChanges[19]).toMatchObject({ before: 24, after: 25 });
    });
  });

  describe('not found and refused (10)', () => {
    it('refuses a reader with no access to the list, as the rows read does', async () => {
      const flat = await list('Private');
      const milk = await line(flat, 'Milk');
      const trip = await bought(flat, milk, at(17, 0));

      // Somebody with no membership is told the zone is not there, by both.
      for (const refused of [
        () => read(flat, TripKind.SESSION, trip, milk, ids.stranger),
        () =>
          trips.rows({
            userId: ids.stranger,
            listId: flat,
            kind: TripKind.SESSION,
            tripId: trip,
          }),
      ]) {
        const error = await refused().then(
          () => null,
          (thrown: unknown) => thrown
        );
        expect(error).toBeInstanceOf(NotFoundException);
        expect(error).toMatchObject({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Zone not found',
        });
      }
    });

    it('refuses a member who left the zone, as the rows read does', async () => {
      const flat = await list('Left');
      const milk = await line(flat, 'Milk');
      const trip = await bought(flat, milk, at(17, 0));

      for (const refused of [
        () => read(flat, TripKind.SESSION, trip, milk, ids.leaver),
        () =>
          trips.rows({
            userId: ids.leaver,
            listId: flat,
            kind: TripKind.SESSION,
            tripId: trip,
          }),
      ]) {
        const error = await refused().then(
          () => null,
          (thrown: unknown) => thrown
        );
        expect(error).toBeInstanceOf(ForbiddenException);
        expect(error).toMatchObject({ code: ERROR_CODES.FORBIDDEN });
      }
    });

    it('answers not found for a trip of another list, with either line', async () => {
      const flat = await list('Mine');
      const elsewhere = await list('Theirs');
      const milk = await line(flat, 'Milk');
      const theirs = await line(elsewhere, 'Milk');
      await bought(flat, milk, at(19, 0));
      const theirSession = await bought(elsewhere, theirs, at(19, 0));
      const theirBasket = await finishedBasket(elsewhere, theirs, 2);
      await bought(elsewhere, theirs, at(19, 10), { basketId: theirBasket });

      await expectNotFound(read(flat, TripKind.SESSION, theirSession, milk));
      await expectNotFound(read(flat, TripKind.SESSION, theirSession, theirs));
      await expectNotFound(read(flat, TripKind.BASKET, theirBasket, milk));
      await expectNotFound(read(flat, TripKind.BASKET, theirBasket, theirs));
    });

    it('answers not found for a line of another list, and a pair the rows do not show', async () => {
      const flat = await list('Here');
      const elsewhere = await list('There');
      const milk = await line(flat, 'Milk');
      const bread = await line(flat, 'Bread');
      const theirs = await line(elsewhere, 'Milk');
      const trip = await bought(flat, milk, at(18, 0));

      await expect(
        read(flat, TripKind.SESSION, trip, theirs)
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        read(flat, TripKind.SESSION, trip, bread)
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        read(flat, TripKind.BASKET, trip, milk)
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        read(flat, TripKind.SESSION, 'not-a-uuid', milk)
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
