import {
  BasketKind,
  BasketStatus,
  LineApprovalStatus,
  LineChangeKind,
  ListPermission,
  MembershipStatus,
  ParticipantKind,
  SettlementOutcome,
  ZoneRole,
  ZoneStatus,
  type BuyForListBasketRequest,
  type ItemSnapshot,
  type LineUnit,
  type SettlementPaid,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketLineAlreadyInRowException,
  BasketProductHasNoNameException,
  CatalogUnavailableException,
  ConflictException,
  NotFoundException,
} from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import {
  Basket,
  BasketParticipant,
  BasketSource,
  CORE_ENTITIES,
  LineSettlement,
  ListAccess,
  ListLine,
  ListLineChange,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import { LineChangeRecorder } from '../lists/changes/line-change.recorder';
import { itemSetHash } from '../lists/item-set-hash';
import { LineMergeService } from '../lists/line-merge.service';
import { LineService } from '../lists/line.service';
import { ListAccessService } from '../lists/list-access.service';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { fakeBasketAnnouncer } from './basket-announcer.fake';
import { BasketBuyForListService } from './basket-buy-for-list.service';
import { fakeCoreConfig } from './basket-config.fake';
import { BasketCoverageService } from './basket-coverage.service';
import { BasketProductService } from './basket-product.service';
import { BasketReadService } from './basket-read.service';
import { BasketRevertService } from './basket-revert.service';
import { BasketRowResolver } from './basket-row-resolver';
import { BasketSettleService } from './basket-settle.service';
import {
  WRITABLE_AMONG_SQL,
  type WritableAmongRow,
} from './basket-sharing.sql';
import { BasketWriteContext } from './basket-write.context';
import { BasketMarksReader } from './changes/basket-marks.reader';

/**
 * A buy for a list that did not ask makes its line in the same write (plan
 * 0273, section 1).
 *
 * Against Postgres, because the rule under test is a transaction: a line and a
 * settlement written together or not at all, under the list lock, and a line
 * the read then draws. A fake manager can only agree with itself about that.
 *
 * One zone with two lists, a basket that covers both, and milk asked for on
 * the first. The buys are for the second.
 */
describeIntegration('a buy for a list that did not ask (real Postgres)', () => {
  let dataSource: DataSource;
  let service: BasketBuyForListService;
  let settleService: BasketSettleService;
  let revertService: BasketRevertService;
  let readService: BasketReadService;
  let productService: BasketProductService;

  const announcer = fakeBasketAnnouncer();
  const emitted: string[] = [];
  /** The version each event carried, by event, in emission order. */
  const versions: { event: string; version: number | undefined }[] = [];
  const zoneIds: string[] = [];
  let position = 0;

  const MILK = randomUUID();
  const SCOPE = randomUUID();
  const SHOP = randomUUID();
  const CHAIN = randomUUID();
  const MILK_NAME: ItemSnapshot = {
    name: { en: 'Whole milk', es: 'Leche entera' },
    brand: 'Hacendado',
    unitSize: 1,
    packCount: null,
    defaultUnit: 'LITER' as ItemSnapshot['defaultUnit'],
    approxWeight: null,
  };
  const AT_SHOP: SettlementPaid = {
    priceScopeId: SCOPE,
    supermarketLocationId: SHOP,
    supermarketId: CHAIN,
    pricePaidCents: 95,
    paidFor: 1,
    pricePaidCurrency: 'EUR',
  };

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: requiredEnv('CORE_DB_URL'),
      entities: CORE_ENTITIES,
      synchronize: false,
    });
    await dataSource.initialize();

    const baskets = dataSource.getRepository(Basket);
    const coverage = new BasketCoverageService(baskets);
    const resolver = new BasketRowResolver(baskets, fakeCoreConfig());
    const sharing = {
      // The statement the sharing service asks, so a grant of READ alone is
      // what refuses spec 5, as in the service.
      writableAmong: async (userId: string, listIds: readonly string[]) =>
        new Set(
          (
            await dataSource.query<WritableAmongRow[]>(WRITABLE_AMONG_SQL, [
              userId,
              [...listIds],
            ])
          ).map((row) => row.listId)
        ),
      liveParticipantById: async (participantId: string) =>
        dataSource
          .getRepository(BasketParticipant)
          .findOne({ where: { id: participantId } }),
      listParticipants: async ({ basketId }: { basketId: string }) => ({
        participants: (
          await dataSource
            .getRepository(BasketParticipant)
            .find({ where: { basketId, revokedAt: IsNull() } })
        ).map((row) => ({
          id: row.id,
          kind: row.kind,
          displayName: row.displayName,
          username: row.username,
          guestNumber: row.guestNumber,
          userId: row.userId,
          shareLinkId: row.shareLinkId,
        })),
      }),
    } as never;
    const listAccess = new ListAccessService(
      dataSource.getRepository(ShoppingList),
      dataSource.getRepository(ListAccess),
      dataSource.getRepository(ListLine),
      new ZoneAuthzService(dataSource.getRepository(ZoneMembership))
    );
    const read = new BasketReadService(
      baskets,
      coverage,
      sharing,
      listAccess,
      { order: async <T>(_userId: string, rows: T[]) => rows } as never,
      new BasketMarksReader(
        dataSource.getRepository(ListLineChange),
        fakeCoreConfig()
      ),
      fakeCoreConfig()
    );
    readService = read;
    const context = new BasketWriteContext(
      baskets,
      coverage,
      sharing,
      resolver,
      read,
      announcer
    );
    const claims = {
      claimsOf: async () => new Map(),
      claimOf: async () => ({ claimed: false, claimedByUserId: null }),
      announceReleased: async () => undefined,
    } as never;
    const events = {
      emit: (
        event: string,
        _zoneId: string,
        payload: { version?: number; line?: { version?: number } }
      ) => {
        emitted.push(event);
        versions.push({
          event,
          version: payload?.line?.version ?? payload?.version,
        });
      },
      emitTo: () => undefined,
    } as never;
    const lines = new LineService(
      dataSource,
      dataSource.getRepository(ListLine),
      dataSource.getRepository(ListLineItem),
      dataSource.getRepository(ListLineGroupRemoval),
      dataSource.getRepository(LineSettlement),
      listAccess,
      claims,
      events,
      new CoreAuditService(dataSource),
      new LineMergeService(new LineChangeRecorder()),
      new LineChangeRecorder(),
      announcer
    );
    service = new BasketBuyForListService(
      dataSource,
      baskets,
      context,
      lines,
      claims,
      events,
      new LineChangeRecorder()
    );
    productService = new BasketProductService(
      baskets,
      context,
      read,
      {} as never,
      lines
    );
    settleService = new BasketSettleService(
      dataSource,
      baskets,
      context,
      claims,
      events,
      new LineChangeRecorder()
    );
    revertService = new BasketRevertService(
      dataSource,
      context,
      claims,
      events,
      new LineChangeRecorder()
    );
  });

  afterAll(async () => {
    const zones = dataSource.getRepository(Zone);
    for (const zoneId of zoneIds) {
      await zones.delete({ id: zoneId });
    }
    await dataSource?.destroy();
  });

  beforeEach(() => {
    announcer.reset();
    emitted.length = 0;
    versions.length = 0;
    jest.restoreAllMocks();
  });

  // --- fixtures ----------------------------------------------------------

  interface World {
    userId: string;
    asking: string;
    other: string;
    basket: Basket;
    participantId: string;
    milk: ListLine;
  }

  async function line(
    listId: string,
    createdByUserId: string,
    quantity: number,
    itemIds: readonly string[] = [MILK],
    content = 'Whole milk',
    named = false
  ): Promise<ListLine> {
    const repo = dataSource.getRepository(ListLine);
    position += 1;
    const saved = await repo.save(
      repo.create({
        listId,
        content,
        named,
        quantity,
        position,
        createdByUserId,
        approvalStatus: LineApprovalStatus.APPROVED,
        itemSetHash: itemSetHash([...itemIds]),
      })
    );
    const items = dataSource.getRepository(ListLineItem);
    for (const [index, itemId] of itemIds.entries()) {
      await items.save(
        items.create({ lineId: saved.id, itemId, position: index })
      );
    }
    return saved;
  }

  async function participant(
    basket: Basket,
    kind: ParticipantKind,
    userId: string | null
  ): Promise<string> {
    const participants = dataSource.getRepository(BasketParticipant);
    const guest = kind === ParticipantKind.GUEST;
    const saved = await participants.save(
      participants.create({
        basketId: basket.id,
        shareLinkId: null,
        kind,
        userId,
        displayName: guest ? 'Marta' : null,
        username: guest ? null : 'Shopper',
        guestNumber: guest ? 1 : null,
        sessionSecretHash: guest ? randomUUID() : null,
        userAgent: null,
        joinedAt: new Date(),
        lastSeenAt: new Date(),
        revokedAt: null,
        expiresAt:
          kind === ParticipantKind.OWNER
            ? null
            : new Date(Date.now() + 12 * 60 * 60 * 1000),
      })
    );
    return saved.id;
  }

  /** Two lists of one zone, one asking for milk, and a basket over both. */
  async function world(): Promise<World> {
    const userId = randomUUID();
    const zones = dataSource.getRepository(Zone);
    const zone = await zones.save(
      zones.create({
        name: 'Buy for a list',
        status: ZoneStatus.ACTIVE,
        ownerUserId: userId,
        config: {},
      })
    );
    zoneIds.push(zone.id);
    await dataSource.getRepository(ZoneMembership).save({
      zoneId: zone.id,
      userId,
      username: 'Ana',
      role: ZoneRole.OWNER,
      status: MembershipStatus.APPROVED,
    });
    const lists = dataSource.getRepository(ShoppingList);
    const asking = await lists.save(
      lists.create({ zoneId: zone.id, name: 'Home', createdByUserId: userId })
    );
    const other = await lists.save(
      lists.create({
        zoneId: zone.id,
        name: 'Grandma',
        createdByUserId: userId,
      })
    );
    const repo = dataSource.getRepository(Basket);
    const basket = await repo.save(
      repo.create({
        ownerUserId: userId,
        kind: BasketKind.GENERATED,
        name: 'Saturday',
        status: BasketStatus.OPEN,
        generatedAt: new Date(),
        idempotencyKey: null,
      })
    );
    const sources = dataSource.getRepository(BasketSource);
    for (const listId of [asking.id, other.id]) {
      await sources.save(
        sources.create({ basketId: basket.id, zoneId: zone.id, listId })
      );
    }
    return {
      userId,
      asking: asking.id,
      other: other.id,
      basket,
      participantId: await participant(basket, ParticipantKind.OWNER, userId),
      // Typed by the household of the first list, so a line made on the
      // second must never carry it (plan 0273, amended on 2026-11-22).
      milk: await line(asking.id, userId, 2, [MILK], 'Our usual milk', true),
    };
  }

  const buy = (
    w: World,
    extra: Partial<BuyForListBasketRequest> = {}
  ): ReturnType<BasketBuyForListService['buyForList']> =>
    service.buyForList({
      basketId: w.basket.id,
      participantId: w.participantId,
      userId: w.userId,
      rowKey: w.milk.id,
      targetListId: w.other,
      expectedItemId: MILK,
      quantity: 2,
      unit: 'UNIT',
      content: 'Whole milk',
      paid: AT_SHOP,
      itemSnapshot: MILK_NAME,
      ...extra,
    });

  const linesOf = (listId: string) =>
    dataSource.getRepository(ListLine).find({ where: { listId } });
  const standingOf = (lineId: string) =>
    dataSource
      .getRepository(LineSettlement)
      .find({ where: { lineId, revertedAt: IsNull() } });
  const settlementsOnList = (listId: string) =>
    dataSource.getRepository(LineSettlement).count({ where: { listId } });

  // --- the specs ---------------------------------------------------------

  it('makes one line at 0 and one BOUGHT settlement in this basket (spec 1)', async () => {
    const w = await world();

    const result = await buy(w);

    const made = await linesOf(w.other);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      quantity: 0,
      unit: 'UNIT',
      named: false,
      content: 'Whole milk',
      itemSetHash: itemSetHash([MILK]),
    });
    const items = await dataSource
      .getRepository(ListLineItem)
      .find({ where: { lineId: made[0].id } });
    expect(items.map((item) => item.itemId)).toEqual([MILK]);

    const bought = await standingOf(made[0].id);
    expect(bought).toHaveLength(1);
    expect(bought[0]).toMatchObject({
      outcome: SettlementOutcome.BOUGHT,
      quantity: 2,
      unit: 'UNIT',
      itemId: MILK,
      basketId: w.basket.id,
      listId: w.other,
      settledByParticipantId: w.participantId,
      priceScopeId: SCOPE,
      supermarketLocationId: SHOP,
      supermarketId: CHAIN,
      pricePaidCents: 95,
      paidFor: 1,
      pricePaidCurrency: 'EUR',
      itemSnapshot: MILK_NAME,
    });

    // The line's own change row, as any added line gets, and no buy row:
    // the line asked for nothing before and after.
    const changes = await dataSource
      .getRepository(ListLineChange)
      .find({ where: { lineId: made[0].id } });
    expect(changes.map((change) => change.kind)).toEqual([
      LineChangeKind.ADDED,
    ]);
    expect(emitted).toEqual(['line.added', 'line.settled']);
    // The buy bumps the line's version as a settle does, so the event after
    // it carries a newer one than the line was born with.
    expect(made[0].version).toBe(2);
    expect(versions).toEqual([
      { event: 'line.added', version: 1 },
      { event: 'line.settled', version: 2 },
    ]);
    expect(result.entries.map((entry) => entry.lineId).sort()).toEqual(
      [w.milk.id, made[0].id].sort()
    );
  });

  it('names the new line by the product, never by the row line’s typed text (spec 8)', async () => {
    const w = await world();

    await buy(w, { content: 'Leche entera' });

    const [made] = await linesOf(w.other);
    expect(made).toMatchObject({
      content: 'Leche entera',
      named: false,
      quantity: 0,
    });
    expect(made.content).not.toBe(w.milk.content);
  });

  it('answers basket_product_has_no_name and writes nothing when no name is known (spec 8)', async () => {
    const w = await world();

    await expect(
      buy(w, { content: undefined, itemSnapshot: null })
    ).rejects.toBeInstanceOf(BasketProductHasNoNameException);
    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
    expect(emitted).toEqual([]);
  });

  it('answers catalog_unavailable and writes nothing when catalog did not answer for the name (spec 8)', async () => {
    const w = await world();

    await expect(
      buy(w, {
        content: undefined,
        itemSnapshot: null,
        paid: undefined,
        catalogUnanswered: true,
      })
    ).rejects.toBeInstanceOf(CatalogUnavailableException);
    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
    expect(emitted).toEqual([]);
  });

  it('buys on the line the list already holds when catalog did not answer, which needs no name (spec 8)', async () => {
    const w = await world();
    const held = await line(w.other, w.userId, 0);

    await buy(w, {
      lineId: held.id,
      content: undefined,
      itemSnapshot: null,
      paid: undefined,
      catalogUnanswered: true,
    });

    expect(await linesOf(w.other)).toHaveLength(1);
    expect(await standingOf(held.id)).toHaveLength(1);
  });

  it('refuses a list the actor may only read with 403 and writes nothing (spec 5)', async () => {
    const w = await world();
    // A member whose grant on the second list is READ alone.
    const reader = randomUUID();
    const { zoneId } = await dataSource
      .getRepository(ShoppingList)
      .findOneByOrFail({ id: w.other });
    const membership = await dataSource.getRepository(ZoneMembership).save({
      zoneId,
      userId: reader,
      username: 'Reader',
      role: ZoneRole.MEMBER,
      status: MembershipStatus.APPROVED,
    });
    await dataSource.getRepository(ListAccess).save({
      listId: w.other,
      membershipId: membership.id,
      permissions: [ListPermission.READ],
    });
    const shopper = await participant(
      w.basket,
      ParticipantKind.REGISTERED,
      reader
    );

    await expect(
      buy(w, { participantId: shopper, userId: reader })
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
  });

  it('records the buy on the lineId given and makes no line (spec 2)', async () => {
    const w = await world();
    const kept = await line(w.other, w.userId, 0);

    await buy(w, { lineId: kept.id });

    expect((await linesOf(w.other)).map((row) => row.id)).toEqual([kept.id]);
    // A found line at 0 is bumped as a settle bumps one.
    expect(
      (
        await dataSource
          .getRepository(ListLine)
          .findOneByOrFail({ id: kept.id })
      ).version
    ).toBe(kept.version + 1);
    expect(versions).toEqual([
      { event: 'line.settled', version: kept.version + 1 },
    ]);
    const bought = await standingOf(kept.id);
    expect(bought.map((row) => row.quantity)).toEqual([2]);
    expect(
      (
        await dataSource
          .getRepository(ListLine)
          .findOneByOrFail({ id: kept.id })
      ).quantity
    ).toBe(0);
    expect(emitted).toEqual(['line.settled']);
  });

  it('uses the list’s line of the product at 0 when no lineId is given', async () => {
    const w = await world();
    const kept = await line(w.other, w.userId, 0);

    await buy(w);

    expect((await linesOf(w.other)).map((row) => row.id)).toEqual([kept.id]);
    expect((await standingOf(kept.id)).map((row) => row.quantity)).toEqual([2]);
  });

  it('buys on the list’s line of the product in another unit, in that unit, when it converts (plan 0299, section 5.2)', async () => {
    const w = await world();
    const kept = await line(w.other, w.userId, 0);
    await dataSource
      .getRepository(ListLine)
      .update(kept.id, { unit: 'MILLILITER' });

    // With no size fields nothing converts, as before.
    await expect(buy(w)).rejects.toMatchObject({ code: 'line_unit_differs' });
    expect(await settlementsOnList(w.other)).toBe(0);

    await buy(w, {
      sizing: {
        [MILK]: {
          defaultUnit: 'LITER' as ItemSnapshot['defaultUnit'],
          unitSize: 1,
          approxWeight: null,
        },
      },
    });

    expect((await linesOf(w.other)).map((row) => row.id)).toEqual([kept.id]);
    expect((await standingOf(kept.id))[0]).toMatchObject({
      quantity: 2000,
      unit: 'MILLILITER',
      pricePaidCents: 95,
      paidFor: 1000,
      estimated: false,
    });
  });

  describe('a price the row’s unit cannot give comes from the line it lands on (plan 0299, section 4)', () => {
    type Sizing = NonNullable<BuyForListBasketRequest['sizing']>[string];
    const KILO: Sizing = {
      defaultUnit: 'KILOGRAM' as Sizing['defaultUnit'],
      unitSize: null,
      approxWeight: null,
    };
    /** A box counted in pieces, which says no weight. */
    const BOX: Sizing = {
      defaultUnit: 'UNIT' as Sizing['defaultUnit'],
      unitSize: 6,
      approxWeight: null,
    };

    it.each<
      [
        string,
        {
          quantity: number;
          unit: LineUnit;
          sizing: Sizing;
          sizingRead?: boolean;
        },
        { unit: LineUnit; estimate: number },
        Record<string, unknown>,
      ]
    >([
      [
        '2 pieces of a kilo product on a line of grams that states 125 g',
        { quantity: 2, unit: 'UNIT' as const, sizing: KILO },
        { unit: 'GRAM' as const, estimate: 125 },
        { quantity: 250, unit: 'GRAM', pricePaidCents: 995, paidFor: 1000 },
      ],
      [
        '700 g of a pack with no weight on a line of pieces that states 400 g',
        { quantity: 700, unit: 'GRAM' as const, sizing: BOX },
        { unit: 'UNIT' as const, estimate: 400 },
        { quantity: 2, unit: 'UNIT', pricePaidCents: 995, paidFor: 1 },
      ],
      [
        '2 pieces of a kilo product on a line of pieces that states 125 g',
        { quantity: 2, unit: 'UNIT' as const, sizing: KILO },
        { unit: 'UNIT' as const, estimate: 125 },
        { quantity: 2, unit: 'UNIT', pricePaidCents: 124, paidFor: 1 },
      ],
      [
        '2 pieces of a kilo product on a line of pieces that states 125 g, when the separate read of the size fields failed',
        {
          quantity: 2,
          unit: 'UNIT' as const,
          sizing: KILO,
          sizingRead: false,
        },
        { unit: 'UNIT' as const, estimate: 125 },
        { quantity: 2, unit: 'UNIT', pricePaidCents: 124, paidFor: 1 },
      ],
    ])('%s', async (_what, said, landing, recorded) => {
      const w = await world();
      const lines = dataSource.getRepository(ListLine);
      await lines.update(w.milk.id, { unit: said.unit });
      const kept = await line(w.other, w.userId, 0);
      await lines.update(kept.id, {
        unit: landing.unit,
        pieceEstimate: landing.estimate,
        pieceEstimateUnit: 'GRAM',
      });

      await buy(w, {
        quantity: said.quantity,
        unit: said.unit,
        ...(said.sizingRead === false
          ? {}
          : { sizing: { [MILK]: said.sizing } }),
        // What the gateway sends when the row's unit gives no price.
        paid: undefined,
        offer: {
          priceScopeId: SCOPE,
          supermarketLocationId: SHOP,
          supermarketId: CHAIN,
          pricePaidCurrency: 'EUR',
          price: 9.95,
          piecePrice: null,
          sizing: said.sizing,
        },
      });

      expect((await linesOf(w.other)).map((row) => row.id)).toEqual([kept.id]);
      const bought = await standingOf(kept.id);
      expect(bought).toHaveLength(1);
      expect(bought[0]).toMatchObject({
        ...recorded,
        estimated: true,
        pricePaidCurrency: 'EUR',
        priceScopeId: SCOPE,
        supermarketLocationId: SHOP,
        supermarketId: CHAIN,
      });
    });
  });

  it('answers basket_line_already_in_row for a line that is an entry (spec 3)', async () => {
    const w = await world();

    await expect(
      buy(w, { targetListId: w.asking, lineId: w.milk.id })
    ).rejects.toBeInstanceOf(BasketLineAlreadyInRowException);
    // The same answer when the list's line of the product is the entry.
    await expect(buy(w, { targetListId: w.asking })).rejects.toBeInstanceOf(
      BasketLineAlreadyInRowException
    );
    expect(await settlementsOnList(w.asking)).toBe(0);
  });

  it('answers basket_line_already_in_row before the unit, for an entry sent in another unit (spec 3)', async () => {
    const w = await world();

    await expect(
      buy(w, { targetListId: w.asking, lineId: w.milk.id, unit: 'GRAM' })
    ).rejects.toBeInstanceOf(BasketLineAlreadyInRowException);
    expect(await settlementsOnList(w.asking)).toBe(0);
  });

  it('answers "Line not found" and writes nothing for a lineId on another list (spec 2)', async () => {
    const w = await world();
    const elsewhere = await world();

    await expect(buy(w, { lineId: elsewhere.milk.id })).rejects.toMatchObject({
      code: 'not_found',
      message: 'Line not found',
    });
    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
    expect(await standingOf(elsewhere.milk.id)).toHaveLength(0);
    expect(emitted).toEqual([]);
  });

  it('refuses a lineId whose line does not hold the row’s product and writes nothing (spec 2)', async () => {
    const w = await world();
    const bread = await line(w.other, w.userId, 0, [randomUUID()], 'Bread');

    await expect(buy(w, { lineId: bread.id })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect((await linesOf(w.other)).map((row) => row.id)).toEqual([bread.id]);
    expect(await settlementsOnList(w.other)).toBe(0);
    expect(emitted).toEqual([]);
  });

  it('answers 409 conflict and writes nothing when the row holds another product than the gateway priced', async () => {
    const w = await world();

    // The gateway priced and named another product; the row key's line holds
    // milk by the time core reads it.
    await expect(
      buy(w, { expectedItemId: randomUUID() })
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
    expect(emitted).toEqual([]);
  });

  it('refuses a guest and writes nothing (spec 4)', async () => {
    const w = await world();
    const guest = await participant(w.basket, ParticipantKind.GUEST, null);

    await expect(buy(w, { participantId: guest })).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
  });

  it('answers 404 for a list the basket does not cover (spec 5)', async () => {
    const w = await world();
    const elsewhere = await world();

    await expect(
      buy(w, { targetListId: elsewhere.other })
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await linesOf(elsewhere.other)).toHaveLength(0);
  });

  it('leaves no line and no settlement when the settlement insert fails (spec 6)', async () => {
    const w = await world();
    const original = dataSource.transaction.bind(dataSource) as (
      work: (manager: EntityManager) => Promise<unknown>
    ) => Promise<unknown>;
    jest
      .spyOn(dataSource, 'transaction')
      .mockImplementationOnce(((work: (m: EntityManager) => Promise<unknown>) =>
        original((manager) => work(failingSettlements(manager)))) as never);

    await expect(buy(w)).rejects.toThrow('forced settlement failure');

    expect(await linesOf(w.other)).toHaveLength(0);
    expect(await settlementsOnList(w.other)).toBe(0);
    expect(emitted).toEqual([]);
  });

  it('makes an entry asking 0 that settles and reverts by its line (spec 7)', async () => {
    const w = await world();

    /** The row that holds this line, as the basket read serves it. */
    const rowOf = async (lineId: string) => {
      const view = await readService.read({
        basketId: w.basket.id,
        participantId: w.participantId,
      });
      const row = view.rows.find((candidate) =>
        candidate.entries.some((entry) => entry.lineId === lineId)
      );
      if (!row) {
        throw new Error(`no row holds ${lineId}`);
      }
      return row;
    };
    /** The entry's ask on the wire, as the read serves it (plan 0274). */
    const askedOf = async (lineId: string) =>
      (await rowOf(lineId)).entries.find((one) => one.lineId === lineId)?.asked;

    const answer = await buy(w);
    const [made] = await linesOf(w.other);

    // The buy met no ask: the line asked for nothing (plan 0273, section 1).
    expect((await standingOf(made.id)).map((row) => row.applied)).toEqual([0]);
    // The buy's own answer carries the new entry's ask, through the builder
    // every entry is made by (plan 0274).
    expect(answer.entries.find((one) => one.lineId === made.id)).toMatchObject({
      asked: 0,
      left: 0,
      bought: 2,
    });
    const afterBuy = await rowOf(made.id);
    expect(
      afterBuy.entries.find((one) => one.lineId === made.id)
    ).toMatchObject({ asked: 0, left: 0, bought: 2 });
    expect(await askedOf(made.id)).toBe(0);
    // The row asks for the first list's 2 alone: the new entry adds nothing.
    expect(afterBuy).toMatchObject({ asked: w.milk.quantity, bought: 2 });

    const settled = await settleService.settle({
      basketId: w.basket.id,
      participantId: w.participantId,
      rowKey: made.id,
      lineIds: [made.id],
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 1,
      from: 0,
      itemId: MILK,
    });
    const entry = settled.entries.find((one) => one.lineId === made.id);
    expect(entry).toMatchObject({ asked: 0, left: 0, bought: 3 });
    expect(await askedOf(made.id)).toBe(0);

    const reverted = await revertService.revert({
      basketId: w.basket.id,
      participantId: w.participantId,
      rowKey: made.id,
      lineIds: [made.id],
      target: 'UNITS',
      units: 1,
      from: 3,
    });
    expect(
      reverted.entries.find((one) => one.lineId === made.id)
    ).toMatchObject({
      asked: 0,
      bought: 2,
      // The revert gives back only units that met an ask (plan 0274, section
      // 4), and none did, so the list still asks for nothing.
      left: 0,
    });
    expect(
      (await standingOf(made.id)).reduce((sum, row) => sum + row.quantity, 0)
    ).toBe(2);
    expect(await askedOf(made.id)).toBe(0);
    expect(await rowOf(made.id)).toMatchObject({
      asked: w.milk.quantity,
      bought: 2,
    });
  });

  describe('a row with no product (plan 0280)', () => {
    /** "Bananas" typed with no product on the first list, asking 2. */
    const typed = (w: World) =>
      line(w.asking, w.userId, 2, [], 'Bananas', true);

    /** A line of the second list, with no product unless one is given. */
    async function onOther(
      w: World,
      content: string,
      over: {
        quantity?: number;
        unit?: ListLine['unit'];
        itemIds?: string[];
        approvalStatus?: LineApprovalStatus;
      } = {}
    ): Promise<ListLine> {
      const saved = await line(
        w.other,
        w.userId,
        over.quantity ?? 0,
        over.itemIds ?? [],
        content,
        true
      );
      const changed = {
        ...(over.unit ? { unit: over.unit } : {}),
        ...(over.approvalStatus ? { approvalStatus: over.approvalStatus } : {}),
      };
      if (Object.keys(changed).length > 0) {
        await dataSource.getRepository(ListLine).update(saved.id, changed);
      }
      return dataSource
        .getRepository(ListLine)
        .findOneByOrFail({ id: saved.id });
    }

    const buyTyped = (
      w: World,
      rowKey: string,
      extra: Partial<BuyForListBasketRequest> = {}
    ) =>
      service.buyForList({
        basketId: w.basket.id,
        participantId: w.participantId,
        userId: w.userId,
        rowKey,
        targetListId: w.other,
        // The gateway read no product, so it priced nothing and names none.
        expectedItemId: null,
        quantity: 2,
        unit: 'UNIT',
        ...extra,
      });

    it('makes a line of the row’s name alone, and one BOUGHT settlement with no product (spec 5)', async () => {
      const w = await world();
      const row = await typed(w);

      await buyTyped(w, row.id);

      const made = await linesOf(w.other);
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({
        content: 'Bananas',
        quantity: 0,
        unit: 'UNIT',
        named: true,
        itemSetHash: null,
        productGroupId: null,
        favoriteItemId: null,
        preferredSupermarketId: null,
      });
      expect(
        await dataSource
          .getRepository(ListLineItem)
          .count({ where: { lineId: made[0].id } })
      ).toBe(0);
      const bought = await standingOf(made[0].id);
      expect(bought).toHaveLength(1);
      expect(bought[0]).toMatchObject({
        outcome: SettlementOutcome.BOUGHT,
        itemId: null,
        quantity: 2,
        applied: 0,
        basketId: w.basket.id,
        priceScopeId: null,
        pricePaidCents: null,
        itemSnapshot: null,
      });
      expect(emitted).toEqual(['line.added', 'line.settled']);

      const view = await readService.read({
        basketId: w.basket.id,
        participantId: w.participantId,
      });
      const drawn = view.rows.find((candidate) =>
        candidate.entries.some((entry) => entry.lineId === row.id)
      );
      expect(drawn?.entries.map((entry) => entry.lineId).sort()).toEqual(
        [row.id, made[0].id].sort()
      );
      expect(
        drawn?.entries.find((entry) => entry.lineId === made[0].id)
      ).toMatchObject({ asked: 0, bought: 2 });
    });

    it('names the line as the anchor holds the name, whatever another entry spells or the body sends (spec 6)', async () => {
      const w = await world();
      const row = await typed(w);
      // A third covered list that spells the name its own way, which joins
      // the same row after the anchor.
      const { zoneId } = await dataSource
        .getRepository(ShoppingList)
        .findOneByOrFail({ id: w.other });
      const third = await dataSource.getRepository(ShoppingList).save({
        zoneId,
        name: 'Third',
        createdByUserId: w.userId,
      });
      await dataSource.getRepository(BasketSource).save({
        basketId: w.basket.id,
        zoneId,
        listId: third.id,
      });
      await line(third.id, w.userId, 1, [], ' BANANAS', true);

      await buyTyped(w, row.id, { content: 'Something else' });

      const [made] = await linesOf(w.other);
      expect(made.content).toBe('Bananas');
    });

    it('records on the lineId of a line of the name and unit at zero, and makes no line (spec 7)', async () => {
      const w = await world();
      const row = await typed(w);
      const zero = await onOther(w, 'bananas');

      await buyTyped(w, row.id, { lineId: zero.id });

      expect(await linesOf(w.other)).toHaveLength(1);
      expect(await standingOf(zero.id)).toHaveLength(1);
    });

    it('answers basket_line_already_in_row for a lineId that is an entry, and 404 for a line of another shape (spec 7)', async () => {
      const w = await world();
      const row = await typed(w);
      const entry = await onOther(w, 'Bananas', { quantity: 1 });
      await expect(
        buyTyped(w, row.id, { lineId: entry.id })
      ).rejects.toBeInstanceOf(BasketLineAlreadyInRowException);

      const shapes = [
        await onOther(w, 'Bananas', { itemIds: [MILK] }),
        await onOther(w, 'Apples'),
        await onOther(w, 'Bananas', { unit: 'GRAM' }),
      ];
      for (const shape of shapes) {
        await expect(
          buyTyped(w, row.id, { lineId: shape.id })
        ).rejects.toBeInstanceOf(NotFoundException);
      }
      expect(await settlementsOnList(w.other)).toBe(0);
    });

    it('answers conflict and writes nothing when the list has the name in another unit (spec 8)', async () => {
      const w = await world();
      const row = await typed(w);
      await onOther(w, 'bananas', { unit: 'GRAM' });

      await expect(buyTyped(w, row.id)).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(await linesOf(w.other)).toHaveLength(1);
      expect(await settlementsOnList(w.other)).toBe(0);
      expect(emitted).toEqual([]);
    });

    it('records on a PENDING line and leaves it PENDING (spec 9)', async () => {
      const w = await world();
      const row = await typed(w);
      const pending = await onOther(w, 'Bananas', {
        approvalStatus: LineApprovalStatus.PENDING,
      });

      await buyTyped(w, row.id);

      expect(await linesOf(w.other)).toHaveLength(1);
      expect(await standingOf(pending.id)).toHaveLength(1);
      expect(
        (
          await dataSource
            .getRepository(ListLine)
            .findOneByOrFail({ id: pending.id })
        ).approvalStatus
      ).toBe(LineApprovalStatus.PENDING);
    });

    it('makes a PENDING line for a writer without DECIDE on a list that does not approve by itself (spec 9)', async () => {
      const w = await world();
      const row = await typed(w);
      const writer = randomUUID();
      const { zoneId } = await dataSource
        .getRepository(ShoppingList)
        .findOneByOrFail({ id: w.other });
      const membership = await dataSource.getRepository(ZoneMembership).save({
        zoneId,
        userId: writer,
        username: 'Writer',
        role: ZoneRole.MEMBER,
        status: MembershipStatus.APPROVED,
      });
      await dataSource.getRepository(ListAccess).save({
        listId: w.other,
        membershipId: membership.id,
        permissions: [ListPermission.READ, ListPermission.WRITE],
      });
      const shopper = await participant(
        w.basket,
        ParticipantKind.REGISTERED,
        writer
      );

      await buyTyped(w, row.id, { participantId: shopper, userId: writer });

      const [made] = await linesOf(w.other);
      expect(made.approvalStatus).toBe(LineApprovalStatus.PENDING);
      expect(await standingOf(made.id)).toHaveLength(1);
    });

    describe('and a category (plan 0298)', () => {
      const FRUIT = randomUUID();
      const SWEETS = randomUUID();

      /** The row's line, and lines of the other list, given categories. */
      const store = async (saved: ListLine, categoryId: string) => {
        await dataSource
          .getRepository(ListLine)
          .update(saved.id, { categoryId });
        return saved;
      };

      /** The rows of the name, as the basket draws them now. */
      const drawn = async (w: World) =>
        (
          await readService.read({
            basketId: w.basket.id,
            participantId: w.participantId,
          })
        ).rows
          .filter((one) => one.content === 'Bananas')
          .map((one) => ({
            categoryId: one.categoryId,
            bought: one.bought,
            lines: one.entries.map((entry) => entry.lineId),
          }));
      const listsOf = async (w: World, row: ListLine) =>
        (
          await productService.rowLists({
            basketId: w.basket.id,
            participantId: w.participantId,
            rowKey: row.id,
          })
        ).lists.map((one) => [one.listId, one.lineId]);

      it('buys on the line of the row’s own category, and leaves the others of the name alone', async () => {
        const w = await world();
        const row = await store(await typed(w), FRUIT);
        const none = await onOther(w, 'Bananas');
        const sweets = await store(await onOther(w, 'Bananas'), SWEETS);
        const fruit = await store(await onOther(w, 'bananas'), FRUIT);
        expect(await listsOf(w, row)).toEqual([[w.other, fruit.id]]);

        await buyTyped(w, row.id);

        expect(await linesOf(w.other)).toHaveLength(3);
        expect(await standingOf(fruit.id)).toHaveLength(1);
        expect(await standingOf(none.id)).toHaveLength(0);
        expect(await standingOf(sweets.id)).toHaveLength(0);
        expect(await drawn(w)).toEqual([
          { categoryId: FRUIT, bought: 2, lines: [row.id, fruit.id] },
        ]);
        expect(announcer.calls.linesChanged).toEqual([]);
      });

      it.each<[string, string | null, string | null]>([
        [
          'with none, for a list that has the name under a category',
          null,
          FRUIT,
        ],
        [
          'with a category, for a list that has the name with none',
          FRUIT,
          null,
        ],
        [
          'with a category, for a list that has the name under another',
          FRUIT,
          SWEETS,
        ],
      ])(
        'buys a row %s, by adding a line of the row’s own category',
        async (_, rows, held) => {
          const w = await world();
          const plain = await typed(w);
          const row = rows ? await store(plain, rows) : plain;
          const saved = await onOther(w, 'Bananas', { quantity: 1 });
          const other = held ? await store(saved, held) : saved;
          // The list is offered as one with no line of the row.
          expect(await listsOf(w, row)).toEqual([[w.other, null]]);

          const answer = await buyTyped(w, row.id);

          const lines = await linesOf(w.other);
          expect(lines).toHaveLength(2);
          const made = lines.find((one) => one.id !== other.id) as ListLine;
          expect(made).toMatchObject({
            content: 'Bananas',
            categoryId: rows,
            quantity: 0,
          });
          expect(await standingOf(made.id)).toHaveLength(1);
          expect(
            answer.entries.find((entry) => entry.lineId === made.id)
          ).toMatchObject({ categoryId: rows, bought: 2 });
          // The line of the other thing is as it was.
          expect(lines.find((one) => one.id === other.id)).toMatchObject({
            categoryId: held,
            quantity: 1,
            version: other.version,
          });
          expect(await standingOf(other.id)).toHaveLength(0);
          expect(await drawn(w)).toEqual([
            { categoryId: rows, bought: 2, lines: [row.id, made.id] },
            { categoryId: held, bought: 0, lines: [other.id] },
          ]);

          // The made line is an entry now, so the next buy is a settle.
          await expect(
            buyTyped(w, row.id, { lineId: made.id })
          ).rejects.toBeInstanceOf(BasketLineAlreadyInRowException);
        }
      );

      it.each<[string, string | null, string | null]>([
        ['with a category, beside a line of another', FRUIT, SWEETS],
        ['with a category, beside a line with none', FRUIT, null],
        ['with none, beside a line of a category', null, FRUIT],
      ])(
        'takes back the buy of a row %s: the made line stays at 0 and is not drawn, and the other line is as it was',
        async (_, rows, held) => {
          const w = await world();
          const plain = await typed(w);
          const row = rows ? await store(plain, rows) : plain;
          const saved = await onOther(w, 'Bananas', { quantity: 1 });
          if (held) {
            await store(saved, held);
          }
          const other = (await linesOf(w.other))[0];
          await buyTyped(w, row.id);
          const made = (await linesOf(w.other)).find(
            (one) => one.id !== other.id
          ) as ListLine;

          const answer = await revertService.revert({
            basketId: w.basket.id,
            participantId: w.participantId,
            rowKey: row.id,
            lineIds: [row.id, made.id],
            target: 'UNITS',
            units: 2,
            from: 2,
          });

          // The line asked for nothing, so nothing goes back onto it: it is on
          // its list at zero, as any line made by a buy that was taken back.
          const after = await linesOf(w.other);
          expect(after).toHaveLength(2);
          expect(after.find((one) => one.id === made.id)).toMatchObject({
            content: 'Bananas',
            categoryId: rows,
            quantity: 0,
            approvalStatus: LineApprovalStatus.APPROVED,
          });
          expect(await standingOf(made.id)).toHaveLength(0);
          expect(after.find((one) => one.id === other.id)).toEqual(other);
          expect(await settlementsOnList(w.other)).toBe(1);

          // The basket draws what it drew before the buy.
          expect(answer.entries.map((entry) => entry.lineId)).toEqual([row.id]);
          expect(await drawn(w)).toEqual([
            { categoryId: rows, bought: 0, lines: [row.id] },
            { categoryId: held, bought: 0, lines: [other.id] },
          ]);

          // A buy after the undo uses the line again and makes no third one.
          await buyTyped(w, row.id);
          expect(await linesOf(w.other)).toHaveLength(2);
          expect(await standingOf(made.id)).toHaveLength(1);
        }
      );

      it.each<[string, string | null, string | null]>([
        ['another category', FRUIT, SWEETS],
        ['none where the row has one', FRUIT, null],
        ['one where the row has none', null, FRUIT],
      ])(
        'answers 409 conflict for a lineId of a line of the name that stores %s, drawn or not',
        async (_, rows, held) => {
          const w = await world();
          const plain = await typed(w);
          const row = rows ? await store(plain, rows) : plain;

          for (const quantity of [0, 1]) {
            const saved = await onOther(w, 'Bananas', { quantity });
            const other = held ? await store(saved, held) : saved;

            const refused = await buyTyped(w, row.id, {
              lineId: other.id,
            }).catch((error: unknown) => error);

            expect(refused).toBeInstanceOf(ConflictException);
            expect(refused).toMatchObject({ code: 'conflict' });
          }
          expect(await linesOf(w.other)).toHaveLength(2);
          expect(await settlementsOnList(w.other)).toBe(0);
          expect((await linesOf(w.other)).map((one) => one.categoryId)).toEqual(
            [held, held]
          );
        }
      );
    });

    it('leaves no line and no settlement when the settlement insert fails (spec 10)', async () => {
      const w = await world();
      const row = await typed(w);
      const original = dataSource.transaction.bind(dataSource) as (
        work: (manager: EntityManager) => Promise<unknown>
      ) => Promise<unknown>;
      jest
        .spyOn(dataSource, 'transaction')
        .mockImplementationOnce(((
          work: (m: EntityManager) => Promise<unknown>
        ) =>
          original((manager) => work(failingSettlements(manager)))) as never);

      await expect(buyTyped(w, row.id)).rejects.toThrow(
        'forced settlement failure'
      );
      expect(await linesOf(w.other)).toHaveLength(0);
      expect(await settlementsOnList(w.other)).toBe(0);
      expect(emitted).toEqual([]);
    });
  });

  /** The caller's manager, whose settlement repository throws on save. */
  function failingSettlements(manager: EntityManager): EntityManager {
    return new Proxy(manager, {
      get(target, prop, receiver) {
        if (prop === 'getRepository') {
          return (entity: unknown) => {
            const repo = target.getRepository(entity as never);
            if (entity !== LineSettlement) {
              return repo;
            }
            return new Proxy(repo, {
              get(inner, key, innerReceiver) {
                if (key === 'save') {
                  return async () => {
                    throw new Error('forced settlement failure');
                  };
                }
                const value = Reflect.get(inner, key, innerReceiver);
                return typeof value === 'function' ? value.bind(inner) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }
});
