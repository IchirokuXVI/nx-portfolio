import {
  BasketKind,
  BasketRowState,
  BasketStatus,
  LineApprovalStatus,
  MembershipStatus,
  ParticipantKind,
  SettlementOutcome,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull } from 'typeorm';
import {
  Basket,
  BasketParticipant,
  BasketSource,
  CORE_ENTITIES,
  LineSettlement,
  ListAccess,
  ListLine,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineChangeRecorder } from '../lists/changes/line-change.recorder';
import { LineMergeService } from '../lists/line-merge.service';
import { LineService } from '../lists/line.service';
import { ListAccessService } from '../lists/list-access.service';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { BasketAnnouncer } from './basket-announcer.service';
import { fakeCoreConfig } from './basket-config.fake';
import { BasketCoverageService } from './basket-coverage.service';
import { BasketLineAddService } from './basket-line-add.service';
import { BasketPatchReader } from './basket-patch.reader';
import { BasketReadService } from './basket-read.service';
import { BasketRedaction } from './basket-redaction';
import { BasketRevertService } from './basket-revert.service';
import { BasketRowResolver } from './basket-row-resolver';
import { BasketSettleService } from './basket-settle.service';
import { BasketWriteContext } from './basket-write.context';
import { fakeBasketMarks } from './changes/basket-marks.fake';
import { fakeOwnerListAccess } from './list-access.fake';

/**
 * The **real** announcer, wired to the same publisher fake the rest of this file
 * asserts through (plan 0139, section 3).
 *
 * `basket.linesChanged` is one of the events this file exists to prove, so it is
 * published here rather than stubbed. It is built in `beforeAll`, because it
 * needs the coverage service and therefore the database.
 */
let announcer: BasketAnnouncer;

/** A chain's catchment and one of its shops, both opaque to core (plan 0143). */
const SCOPE = 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73';
const SHOP = '9a1d73b4-e2c6-4a81-b37d-95f80b2c6e4f';

/**
 * The writes on a basket row (plan 0136, section 13, tests 8 to 10).
 *
 * Against Postgres, because what is asserted is a lock order, a decrement, a
 * split that copies every column of a row, and a `from` bargain checked against
 * what the lock read. None of those is a fact about a spy.
 *
 * The settle and the revert are here and the other three are not: those two are
 * the ones that write `line_settlements` and move a zone line's quantity, which
 * is the pair of tables only a database can answer for. The demand goes through
 * `LineService.addQuantity`, which has its own integration spec, and the add and
 * the rename go through `LineService.add` and `planListRename`, which have
 * theirs.
 *
 * Every write names its lines since plan 0201, and answers those lines and no
 * row. The cases about rows that merge on a product are in
 * `basket-product-rows.integration.spec.ts`.
 */
describeIntegration('writing on a basket row (real Postgres)', () => {
  let dataSource: DataSource;
  let settleService: BasketSettleService;
  let revertService: BasketRevertService;
  let reader: BasketReadService;
  let addService: BasketLineAddService;

  const ids = { zone: '', shopper: randomUUID() };
  let position = 0;

  /** Every event the writes emit, so a test can assert one was announced. */
  const emitted: { event: string; payload: unknown }[] = [];
  const events = {
    emit: (event: string, _zoneId: string, payload: unknown) =>
      emitted.push({ event, payload }),
    emitTo: (event: string, _audience: unknown, payload: unknown) =>
      emitted.push({ event, payload }),
    emitToUsers: (event: string, _users: string[], payload: unknown) =>
      emitted.push({ event, payload }),
  };

  /** The claim, which has its own integration spec and is not this one's. */
  const claims = {
    claimsOf: async () => new Map(),
    claimOf: async () => ({ claimed: false, claimedByUserId: null }),
    announceReleased: async () => undefined,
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
    announcer = new BasketAnnouncer(
      coverage,
      events as unknown as CoreEventsPublisher,
      new BasketPatchReader(baskets, fakeCoreConfig())
    );
    const resolver = new BasketRowResolver(baskets, fakeCoreConfig());

    // The three methods the context and the read ask of it. A real one needs a
    // share link table and a members service, and none of the rules under test
    // is about sharing.
    const sharing = {
      writableAmong: async (_userId: string, listIds: readonly string[]) =>
        new Set(listIds),
      liveParticipantById: async (participantId: string) =>
        dataSource
          .getRepository(BasketParticipant)
          .findOne({ where: { id: participantId } }),
      // The real rows, because the read looks its caller up in them: a
      // participant the list does not name is a revocation that landed between
      // the guard and the read, and the answer would be a refusal.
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

    // The shopper owns the zone and every basket here, so holds all four on
    // each list; nobody else holds a grant (plans 0131 and 0281).
    const listAccess = fakeOwnerListAccess(new Set([ids.shopper])) as never;

    const read = new BasketReadService(
      baskets,
      coverage,
      sharing,
      listAccess,
      { order: async <T>(_userId: string, rows: T[]) => rows } as never,
      // What changed since somebody looked (plan 0138). The writes here answer a
      // row rather than a banner, and the marks have their own file.
      fakeBasketMarks(),
      // The skip window (plan 0137). Nothing here skips anything, and the two
      // that do have their own file.
      fakeCoreConfig()
    );
    reader = read;
    const context = new BasketWriteContext(
      baskets,
      coverage,
      sharing,
      resolver,
      read,
      announcer
    );
    settleService = new BasketSettleService(
      dataSource,
      baskets,
      context,
      claims as never,
      events as never,
      new LineChangeRecorder()
    );
    revertService = new BasketRevertService(
      dataSource,
      context,
      claims as never,
      events as never,
      new LineChangeRecorder()
    );

    addService = new BasketLineAddService(
      context,
      new LineService(
        dataSource,
        dataSource.getRepository(ListLine),
        dataSource.getRepository(ListLineItem),
        dataSource.getRepository(ListLineGroupRemoval),
        dataSource.getRepository(LineSettlement),
        new ListAccessService(
          dataSource.getRepository(ShoppingList),
          dataSource.getRepository(ListAccess),
          dataSource.getRepository(ListLine),
          new ZoneAuthzService(dataSource.getRepository(ZoneMembership))
        ),
        claims as never,
        events as never,
        {} as never,
        new LineMergeService(new LineChangeRecorder()),
        new LineChangeRecorder(),
        announcer
      ),
      {} as never,
      events as never,
      {} as never
    );

    const zones = dataSource.getRepository(Zone);
    const zone = await zones.save(
      zones.create({
        name: 'Basket writes',
        status: ZoneStatus.ACTIVE,
        ownerUserId: ids.shopper,
        config: {},
      })
    );
    ids.zone = zone.id;
    const memberships = dataSource.getRepository(ZoneMembership);
    await memberships.save(
      memberships.create({
        zoneId: zone.id,
        userId: ids.shopper,
        username: 'Shopper',
        role: ZoneRole.OWNER,
        status: MembershipStatus.APPROVED,
      })
    );
  });

  beforeEach(() => {
    emitted.length = 0;
  });

  afterAll(async () => {
    if (ids.zone) {
      await dataSource.getRepository(Zone).delete({ id: ids.zone });
    }
    await dataSource?.destroy();
  });

  // --- fixtures ------------------------------------------------------------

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
    quantity = 2
  ): Promise<ListLine> {
    const repo = dataSource.getRepository(ListLine);
    position += 1;
    return repo.save(
      repo.create({
        listId,
        content,
        quantity,
        position,
        createdByUserId: ids.shopper,
        approvalStatus: LineApprovalStatus.APPROVED,
      })
    );
  }

  /**
   * A basket covering exactly the lists it is given, and the owner's row.
   *
   * Named lists rather than the whole zone, so one test's lines never reach
   * another test's basket. Coverage over a whole zone is what
   * `basket-coverage.integration.spec.ts` proves; here it would only make every
   * case depend on the order the file happens to run in.
   */
  async function basket(
    ...listIds: string[]
  ): Promise<{ basket: Basket; participantId: string }> {
    const repo = dataSource.getRepository(Basket);
    const saved = await repo.save(
      repo.create({
        ownerUserId: ids.shopper,
        kind: BasketKind.GENERATED,
        name: 'Saturday',
        status: BasketStatus.OPEN,
        generatedAt: new Date(),
        idempotencyKey: null,
      })
    );
    const sources = dataSource.getRepository(BasketSource);
    for (const listId of listIds) {
      await sources.save(
        sources.create({ basketId: saved.id, zoneId: ids.zone, listId })
      );
    }
    const participants = dataSource.getRepository(BasketParticipant);
    const participant = await participants.save(
      participants.create({
        basketId: saved.id,
        shareLinkId: null,
        kind: ParticipantKind.OWNER,
        userId: ids.shopper,
        displayName: null,
        username: 'Shopper',
        guestNumber: null,
        sessionSecretHash: null,
        userAgent: null,
        joinedAt: new Date(),
        lastSeenAt: new Date(),
        revokedAt: null,
      })
    );
    return { basket: saved, participantId: participant.id };
  }

  const quantityOf = async (id: string) =>
    (await dataSource.getRepository(ListLine).findOneByOrFail({ id })).quantity;

  const standingOf = (lineId: string) =>
    dataSource.getRepository(LineSettlement).find({
      where: { lineId, revertedAt: IsNull() },
      order: { settledAt: 'ASC', id: 'ASC' },
    });

  // --- 8. settle -----------------------------------------------------------

  describe('settle (test 8)', () => {
    it('decrements the line and writes one settlement naming the basket', async () => {
      const listId = await list('Weekly');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Milk', 2);

      const result = await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
        from: 2,
      });

      expect(await quantityOf(row.id)).toBe(0);
      const [written] = await standingOf(row.id);
      expect(written.basketId).toBe(held.id);
      // The participant, always, including for the owner
      // (`ck_line_settlements_actor`).
      expect(written.settledByParticipantId).toBe(participantId);
      expect(written.settledByUserId).toBeNull();
      // Both set, always, since plan 0136: there is no waiting settlement left
      // for either to be null on.
      expect(written.lineId).toBe(row.id);
      expect(written.listId).toBe(listId);
      // The purchase is in scope, so the line stays in the basket and reads
      // DONE. The answer is the named line as it is now, and no row (plan 0201,
      // section 4).
      expect(result).not.toHaveProperty('row');
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0]).toMatchObject({
        lineId: row.id,
        state: BasketRowState.DONE,
        bought: 2,
        left: 0,
      });
      expect(result.progress).toEqual({
        done: 1,
        unavailable: 0,
        total: 1,
        pending: 0,
      });
    });

    it('refuses a settle whose `from` no longer matches', async () => {
      const listId = await list('Raced');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Bread', 3);

      // Somebody else moved the line between the read and the tap.
      await dataSource.getRepository(ListLine).update(row.id, { quantity: 1 });

      await expect(
        settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 3,
        })
      ).rejects.toMatchObject({ code: 'stale_quantity' });
      // Nothing was written: the refusal is before any settlement row.
      expect(await standingOf(row.id)).toHaveLength(0);
    });

    it('refuses the second of two identical taps', async () => {
      const listId = await list('Double tap');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Cheese', 2);
      const tap = {
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        quantity: 2,
        unit: 'UNIT' as const,
        from: 2,
      };

      await settleService.settle(tap);
      // The `from` bargain is what catches it, which is why the units are not
      // capped at `left` any more (plan 0136, section 5.1).
      await expect(settleService.settle(tap)).rejects.toMatchObject({
        code: 'stale_quantity',
      });
      expect(await standingOf(row.id)).toHaveLength(1);
    });

    it('records three bought of a line that says two', async () => {
      const listId = await list('Extra');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Apples', 2);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 3,
        from: 2,
      });

      // Plan 0047 section 4.2: the extra unit is real and belongs in the
      // consumption history even though it had no demand to satisfy. The line
      // floors at zero; the settlement keeps what was actually bought.
      expect(await quantityOf(row.id)).toBe(0);
      expect((await standingOf(row.id))[0].quantity).toBe(3);
    });

    it('writes a close per entry with no units, and refuses one on a finished row', async () => {
      const flat = await list('Flat');
      const parents = await list('Parents');
      const { basket: held, participantId } = await basket(flat, parents);
      const first = await line(flat, 'Yeast', 1);
      const second = await line(parents, 'yeast', 1);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: first.id,
        lineIds: [first.id, second.id],
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
        from: 2,
      });

      // One row per entry with `quantity` zero, which is what makes the
      // indicator of plan 0047 section 5 derivable. Nothing moved.
      const rows = await dataSource.getRepository(LineSettlement).find({
        where: { basketId: held.id, revertedAt: IsNull() },
      });
      expect(rows).toHaveLength(2);
      expect(rows.every((entry) => entry.quantity === 0)).toBe(true);
      expect(await quantityOf(first.id)).toBe(1);
    });

    it('refuses a close on a row that has nothing left to close', async () => {
      const listId = await list('Finished');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Salt', 1);

      // Bought to zero first, which is what keeps the row in the view at all:
      // a line at zero with nothing bought is not covered, and the resolver
      // answers `not_found` rather than a conflict.
      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
        from: 1,
      });

      // A conflict rather than a validation failure (plan 0054, section 4): the
      // request is well formed and the state refuses it.
      await expect(
        settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 0,
        })
      ).rejects.toMatchObject({ code: 'conflict' });
    });

    it('records an itemId that is on none of the named lines', async () => {
      const listId = await list('Swap');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Milk', 1);
      const swapped = randomUUID();

      // Before plan 0201 this was refused: a swap was only allowed to one of
      // the row's own options. It is a change "for this trip only" now, and
      // the gateway refuses an id the catalog does not know before core is
      // asked.
      const result = await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
        from: 1,
        itemId: swapped,
      });

      const [written] = await standingOf(row.id);
      expect(written.itemId).toBe(swapped);
      // The line counts as that product until the trip ends.
      expect(result.entries[0].tripItemId).toBe(swapped);
    });

    it('allocates oldest first across two households', async () => {
      const flat = await list('Flat');
      const parents = await list('Parents');
      const { basket: held, participantId } = await basket(flat, parents);
      const older = await line(flat, 'Milk', 2);
      const newer = await line(parents, 'milk', 1);

      const result = await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: older.id,
        // Newest first on purpose: the order is the age of the lines and not
        // the order the request named them in.
        lineIds: [newer.id, older.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
        from: 3,
      });

      // Deterministic, explicable in one sentence, and identical to the obvious
      // answer on the overwhelmingly common single entry row.
      expect(await quantityOf(older.id)).toBe(0);
      expect(await quantityOf(newer.id)).toBe(1);
      // A `BOUGHT` with a zero allocation writes nothing at all.
      expect(await standingOf(newer.id)).toHaveLength(0);
      // Every named line is answered, also the one this settle wrote nothing
      // on: the client holds both.
      expect(
        result.entries.map((entry) => [entry.lineId, entry.left, entry.bought])
      ).toEqual([
        [older.id, 0, 2],
        [newer.id, 1, 0],
      ]);
    });

    it('draws two free text lines of one name on one list as one row, and a buy settles both (backend plan 0293, case 9)', async () => {
      // A rename with `allowSameName` leaves exactly this: two lines of one
      // name on one list, with no product.
      const listId = await list('Kept both');
      const { basket: held, participantId } = await basket(listId);
      const older = await line(listId, 'Milk', 2);
      const newer = await line(listId, 'milk', 1);

      const { rows } = await reader.rowsOf(
        held,
        [listId],
        BasketRedaction.unredacted([listId])
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].entries.map((entry) => entry.lineId).sort()).toEqual(
        [older.id, newer.id].sort()
      );
      expect(rows[0].left).toBe(3);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: rows[0].rowKey,
        lineIds: [older.id, newer.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 3,
        from: 3,
      });

      expect(await quantityOf(older.id)).toBe(0);
      expect(await quantityOf(newer.id)).toBe(0);
      expect(await standingOf(older.id)).toHaveLength(1);
      expect(await standingOf(newer.id)).toHaveLength(1);
    });

    /**
     * What was paid, recorded at the shelf (plan 0143).
     *
     * Against Postgres, because three of the four rules here are check
     * constraints: a price with no currency, a negative price and a price on a
     * close are refused by the table and not by the service.
     */
    describe('the price it records (plan 0143)', () => {
      const PAID = {
        priceScopeId: SCOPE,
        supermarketLocationId: SHOP,
        pricePaidCents: 129,
        paidFor: 1,
        pricePaidCurrency: 'EUR',
      };

      it('writes the same four values on every row of a settle over two entries', async () => {
        const flat = await list('Flat priced');
        const parents = await list('Parents priced');
        const { basket: held, participantId } = await basket(flat, parents);
        const older = await line(flat, 'Milk', 2);
        const newer = await line(parents, 'milk', 2);

        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: older.id,
          lineIds: [older.id, newer.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 4,
          from: 4,
          paid: PAID,
        });

        // A price per unit needs no dividing between the households, which is
        // the first of the two reasons section 2 gives for the column being one
        // unit rather than a total.
        for (const lineId of [older.id, newer.id]) {
          const [written] = await standingOf(lineId);
          expect(written).toMatchObject(PAID);
        }
      });

      it('writes a price of its own on each line that says one piece is another weight (plan 0299 F7)', async () => {
        const flat = await list('Flat pieces');
        const parents = await list('Parents pieces');
        const { basket: held, participantId } = await basket(flat, parents);
        const older = await line(flat, 'Onions', 2);
        const newer = await line(parents, 'onions', 2);

        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: older.id,
          lineIds: [older.id, newer.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 4,
          from: 4,
          paidByLine: [
            {
              lineId: older.id,
              paid: { ...PAID, pricePaidCents: 124, estimated: true },
            },
            { lineId: newer.id, paid: null },
          ],
        });

        expect((await standingOf(older.id))[0]).toMatchObject({
          pricePaidCents: 124,
          paidFor: 1,
          estimated: true,
        });
        expect((await standingOf(newer.id))[0]).toMatchObject({
          pricePaidCents: null,
          estimated: false,
        });
      });

      it('keeps the place and writes no price on a close', async () => {
        const listId = await list('Closed priced');
        const { basket: held, participantId } = await basket(listId);
        const row = await line(listId, 'Yeast', 1);

        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 1,
          paid: PAID,
        });

        // `ck_line_settlements_price_bought` holds the same rule, so a caller
        // that reached the insert another way is refused rather than stored.
        const [written] = await standingOf(row.id);
        expect(written).toMatchObject({
          pricePaidCents: null,
          paidFor: 1,
          pricePaidCurrency: null,
          priceScopeId: SCOPE,
          supermarketLocationId: SHOP,
        });
      });

      it.each([
        [
          'a price with no currency',
          { pricePaidCents: 100, pricePaidCurrency: null },
        ],
        [
          'a currency with no price',
          { pricePaidCents: null, pricePaidCurrency: 'EUR' },
        ],
        ['a negative price', { pricePaidCents: -1, pricePaidCurrency: 'EUR' }],
      ])('refuses %s by constraint', async (_name, price) => {
        const listId = await list(`Constraint ${_name}`);
        const row = await line(listId, 'Salt', 1);

        await expect(
          dataSource.getRepository(LineSettlement).insert({
            lineId: row.id,
            listId,
            itemId: null,
            outcome: SettlementOutcome.BOUGHT,
            quantity: 1,
            applied: 1,
            settledByUserId: ids.shopper,
            settledByParticipantId: null,
            settledAt: new Date(),
            priceScopeId: SCOPE,
            supermarketLocationId: null,
            ...price,
          })
        ).rejects.toThrow();
      });

      it('refuses a price on a close by constraint', async () => {
        const listId = await list('Constraint close');
        const row = await line(listId, 'Pepper', 1);

        await expect(
          dataSource.getRepository(LineSettlement).insert({
            lineId: row.id,
            listId,
            itemId: null,
            outcome: SettlementOutcome.NOT_AVAILABLE,
            quantity: 0,
            applied: 0,
            settledByUserId: ids.shopper,
            settledByParticipantId: null,
            settledAt: new Date(),
            priceScopeId: SCOPE,
            supermarketLocationId: null,
            pricePaidCents: 100,
            paidFor: 1,
            pricePaidCurrency: 'EUR',
          })
        ).rejects.toThrow();
      });

      // Plan 0163, section 5: a settle at a shop writes the shop's chain beside
      // it, and one in "any shop" mode writes neither.
      it('writes the chain beside the shop, and neither in any shop mode', async () => {
        const CHAIN = '0163abcd-1111-4000-a000-000000000003';
        const listId = await list('Chain priced');
        const { basket: held, participantId } = await basket(listId);
        const atShop = await line(listId, 'Bread', 1);
        const anyShop = await line(listId, 'Butter', 1);

        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: atShop.id,
          lineIds: [atShop.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 1,
          paid: { ...PAID, supermarketId: CHAIN },
        });
        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: anyShop.id,
          lineIds: [anyShop.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 1,
          paid: { ...PAID, supermarketLocationId: null, supermarketId: null },
        });

        const [shopRow] = await standingOf(atShop.id);
        expect(shopRow).toMatchObject({
          priceScopeId: SCOPE,
          supermarketLocationId: SHOP,
          supermarketId: CHAIN,
        });
        const [anyRow] = await standingOf(anyShop.id);
        expect(anyRow).toMatchObject({
          priceScopeId: SCOPE,
          supermarketLocationId: null,
          supermarketId: null,
        });
      });

      it('refuses a chain with no shop by constraint', async () => {
        const listId = await list('Constraint chain');
        const row = await line(listId, 'Vinegar', 1);

        await expect(
          dataSource.getRepository(LineSettlement).insert({
            lineId: row.id,
            listId,
            itemId: null,
            outcome: SettlementOutcome.BOUGHT,
            quantity: 1,
            applied: 1,
            settledByUserId: ids.shopper,
            settledByParticipantId: null,
            settledAt: new Date(),
            priceScopeId: SCOPE,
            supermarketLocationId: null,
            supermarketId: '0163abcd-1111-4000-a000-000000000003',
            pricePaidCents: null,
            paidFor: 1,
            pricePaidCurrency: null,
          })
        ).rejects.toThrow(/ck_line_settlements_location_scope/);
      });

      it('refuses a shop with no scope by constraint', async () => {
        const listId = await list('Constraint shop');
        const row = await line(listId, 'Oil', 1);

        await expect(
          dataSource.getRepository(LineSettlement).insert({
            lineId: row.id,
            listId,
            itemId: null,
            outcome: SettlementOutcome.BOUGHT,
            quantity: 1,
            applied: 1,
            settledByUserId: ids.shopper,
            settledByParticipantId: null,
            settledAt: new Date(),
            priceScopeId: null,
            supermarketLocationId: SHOP,
            pricePaidCents: null,
            paidFor: 1,
            pricePaidCurrency: null,
          })
        ).rejects.toThrow();
      });
    });
  });

  // --- 9. two settles that share a line -----------------------------------

  describe('the lock order (test 9)', () => {
    it('lets two settles on two rows that share a list both commit', async () => {
      const listId = await list('Shared');
      const { basket: held, participantId } = await basket(listId);
      const first = await line(listId, 'Rice', 1);
      const second = await line(listId, 'Beans', 1);

      // Both entries are locked in ascending id order, one order for every
      // caller, so two settles wait for each other instead of deadlocking.
      const [a, b] = await Promise.all([
        settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: first.id,
          lineIds: [first.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 1,
        }),
        settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: second.id,
          lineIds: [second.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 1,
        }),
      ]);

      expect(a.entries.map((entry) => entry.bought)).toEqual([1]);
      expect(b.entries.map((entry) => entry.bought)).toEqual([1]);
      expect(await quantityOf(first.id)).toBe(0);
      expect(await quantityOf(second.id)).toBe(0);
    });
  });

  // --- 10. revert ----------------------------------------------------------

  describe('revert (test 10)', () => {
    it('takes the newest purchase back first and puts the units on by addition', async () => {
      const listId = await list('Revert');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Milk', 4);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
        from: 4,
      });
      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
        from: 3,
      });
      expect(await quantityOf(row.id)).toBe(1);

      const result = await revertService.revert({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        target: 'UNITS',
        units: 2,
        from: 3,
      });

      // The units this basket took off are the units it puts back, added to
      // whatever the line says now rather than restored to a remembered number.
      expect(await quantityOf(row.id)).toBe(3);
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0]).toMatchObject({ bought: 1, left: 3 });
      // The older purchase still stands: the walk runs newest first.
      const standing = await standingOf(row.id);
      expect(standing.map((entry) => entry.quantity)).toEqual([1]);
    });

    it('splits a purchase taken back in part, copying every column', async () => {
      const listId = await list('Split');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Eggs', 6);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 6,
        from: 6,
      });
      const [original] = await standingOf(row.id);

      await revertService.revert({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        target: 'UNITS',
        units: 2,
        from: 6,
      });

      // Plan 0104 section 3.2: the original is reverted in full and the
      // remainder is appended as an ordinary settlement carrying the buyer, the
      // product, the line, the basket and the **time the shopping happened**.
      const standing = await standingOf(row.id);
      expect(standing).toHaveLength(1);
      expect(standing[0].quantity).toBe(4);
      expect(standing[0].id).not.toBe(original.id);
      expect(standing[0].basketId).toBe(held.id);
      expect(standing[0].settledByParticipantId).toBe(participantId);
      expect(standing[0].settledAt.getTime()).toBe(
        original.settledAt.getTime()
      );
      expect(await quantityOf(row.id)).toBe(2);
    });

    it('carries all four price columns onto the half that still stands', async () => {
      const listId = await list('Split priced');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Flour', 6);
      const paid = {
        priceScopeId: SCOPE,
        supermarketLocationId: SHOP,
        // The chain goes with the shop onto the half that stands (plan 0163).
        supermarketId: '0163abcd-1111-4000-a000-000000000003',
        pricePaidCents: 89,
        paidFor: 1,
        pricePaidCurrency: 'EUR',
      };

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 6,
        from: 6,
        paid,
      });
      await revertService.revert({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        target: 'UNITS',
        units: 2,
        from: 6,
      });

      // Plan 0143, section 4.3: a reverted row keeps its price because it is
      // history, and the remainder keeps it because it is still what was paid
      // for those units. This is the second reason the column is a price per
      // unit: a total would have to be divided here.
      const standing = await standingOf(row.id);
      expect(standing).toHaveLength(1);
      expect(standing[0]).toMatchObject({ ...paid, quantity: 4 });
    });

    it('takes a whole close back, and the close held no units', async () => {
      const flat = await list('Flat close');
      const parents = await list('Parents close');
      const { basket: held, participantId } = await basket(flat, parents);
      const first = await line(flat, 'Yeast', 1);
      const second = await line(parents, 'yeast', 1);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: first.id,
        lineIds: [first.id, second.id],
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
        from: 2,
      });
      const result = await revertService.revert({
        basketId: held.id,
        participantId,
        rowKey: first.id,
        lineIds: [first.id, second.id],
        target: 'CLOSE',
      });

      // One `NOT_AVAILABLE` settle writes a row per entry sharing a
      // `settledAt`: they were one gesture and they go back as one.
      expect(await standingOf(first.id)).toHaveLength(0);
      expect(await standingOf(second.id)).toHaveLength(0);
      // A close moved no units, so taking it back moves none either.
      expect(await quantityOf(first.id)).toBe(1);
      expect(result.entries.map((entry) => entry.state)).toEqual([
        BasketRowState.WANTED,
        BasketRowState.WANTED,
      ]);
    });

    it('refuses a revert whose `from` no longer matches', async () => {
      const listId = await list('Revert raced');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Flour', 2);
      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
        from: 2,
      });

      await expect(
        revertService.revert({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          target: 'UNITS',
          units: 1,
          // The client believed two had been bought; one has.
          from: 2,
        })
      ).rejects.toMatchObject({ code: 'stale_quantity' });
    });

    it('leaves a deleted line’s purchase standing, and reverts what is left', async () => {
      const flat = await list('Flat gone');
      const parents = await list('Parents gone');
      const { basket: held, participantId } = await basket(flat, parents);
      const first = await line(flat, 'Milk', 1);
      const second = await line(parents, 'milk', 1);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: first.id,
        lineIds: [first.id, second.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
        from: 2,
      });
      // The household deleted their line after the purchase (plan 0132). Its
      // settlement survives, because that is what plan 0132 bought: a deleted
      // line keeps its purchases.
      await dataSource
        .getRepository(ListLine)
        .update(second.id, { deletedAt: new Date() });
      expect(await standingOf(second.id)).toHaveLength(1);

      // A client that still draws both lines names both, and the whole write
      // is refused: a deleted line is not a row of the basket (plan 0201,
      // section 4). Nothing is applied to the line that was found.
      await expect(
        revertService.revert({
          basketId: held.id,
          participantId,
          rowKey: first.id,
          lineIds: [first.id, second.id],
          target: 'UNITS',
          units: 1,
          from: 2,
        })
      ).rejects.toMatchObject({ code: 'not_found', message: 'Row not found' });
      expect(await quantityOf(first.id)).toBe(0);

      // After its next read the client names the one line that is left, and
      // the revert acts on that one.
      const result = await revertService.revert({
        basketId: held.id,
        participantId,
        rowKey: first.id,
        lineIds: [first.id],
        target: 'UNITS',
        units: 1,
        from: 1,
      });

      expect(result.entries).toHaveLength(1);
      expect(result.entries[0].bought).toBe(0);
      expect(await quantityOf(first.id)).toBe(1);
      // Untouched: nothing may write to a list the basket no longer covers.
      expect(await standingOf(second.id)).toHaveLength(1);
    });
  });

  // --- the event both writes emit ------------------------------------------

  // The rules are the list's own and its spec holds them all; these are the
  // same answers through the basket's door (plan 0300, rule 12).
  describe('a typed name added from the basket (plan 0300)', () => {
    const SOUPS = randomUUID();

    async function opened(quantity = 1) {
      const listId = await list('Soups');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Sopa', quantity);
      const add = (
        fields: Partial<Parameters<BasketLineAddService['add']>[0]> = {}
      ) =>
        addService.add({
          basketId: held.id,
          participantId,
          userId: ids.shopper,
          targetListId: listId,
          content: 'sopa',
          ...fields,
        });
      const count = () =>
        dataSource.getRepository(ListLine).countBy({ listId });
      return { row, add, count };
    }

    it('asks about the one line, and a choice adds a step to it', async () => {
      const { row, add } = await opened();

      await expect(add({ askIfAmbiguous: true })).rejects.toMatchObject({
        code: 'line_add_needs_choice',
        details: {
          lines: [{ lineId: row.id, outcome: 'RAISED', resultingQuantity: 2 }],
          newLineOffered: true,
        },
      });
      expect(await quantityOf(row.id)).toBe(1);

      const chosen = await add({ intoLineId: row.id });
      expect(chosen.addOutcome).toBe('RAISED');
      expect(chosen.entries).toHaveLength(1);
      expect(chosen.entries[0]).toMatchObject({ lineId: row.id, left: 2 });
      expect(await quantityOf(row.id)).toBe(2);
    });

    it('makes a new line in a free category, refuses a taken one, and tells null from no field', async () => {
      const { row, add, count } = await opened();

      await expect(
        add({ newLine: true, categoryId: null })
      ).rejects.toMatchObject({
        code: 'line_category_taken',
        details: { lineId: row.id, categoryId: null },
      });
      expect((await add({ newLine: true })).addOutcome).toBe('ALREADY_ON_LIST');
      expect(await count()).toBe(1);
      expect((await add({ newLine: true, categoryId: SOUPS })).addOutcome).toBe(
        'CREATED'
      );
      expect(await count()).toBe(2);
    });

    it('lands on the line there is when it cannot ask, and leaves its category', async () => {
      const { row, add, count } = await opened();

      expect((await add({ categoryId: SOUPS })).addOutcome).toBe(
        'ALREADY_ON_LIST'
      );
      await dataSource.getRepository(ListLine).update(row.id, { quantity: 0 });
      expect((await add({ categoryId: SOUPS })).addOutcome).toBe('RAISED');
      expect(
        await dataSource.getRepository(ListLine).findOneByOrFail({ id: row.id })
      ).toMatchObject({ quantity: 1, categoryId: null });
      expect(await count()).toBe(1);
    });
  });

  describe('what a write announces (section 8)', () => {
    it('emits the list’s own line.settled and basket.linesChanged with what the line reads now', async () => {
      const listId = await list('Announced');
      const { basket: held, participantId } = await basket(listId);
      const row = await line(listId, 'Milk', 1);

      await settleService.settle({
        basketId: held.id,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
        from: 1,
      });

      expect(emitted.map((entry) => entry.event)).toContain('line.settled');
      // The basket's own event is not awaited by the write it follows (plan
      // 0204, section 3), so it lands a moment after the answer.
      const found = () =>
        emitted.find((entry) => entry.event === 'basket.linesChanged');
      for (let waited = 0; !found() && waited < 5000; waited += 20) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // The ids and the numbers of each line, which is the least privileged
      // view of a basket (plan 0130, section 6; plan 0204, section 1): a guest
      // reads both on every read, and is never told where a line is.
      expect(found()?.payload).toEqual({
        lineIds: [row.id],
        entries: [
          expect.objectContaining({
            lineId: row.id,
            left: 0,
            bought: 1,
            boughtElsewhere: 0,
            state: BasketRowState.DONE,
            // The buy named no product, so the line counts as what it did.
            tripItemId: null,
          }),
        ],
      });
      expect(JSON.stringify(found()?.payload)).not.toContain(listId);
    });
  });
});
