import {
  LineApprovalStatus,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  SettlementOutcome,
  ZoneRole,
  type LineSettlementResult,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';
import type { DataSource, EntityManager } from 'typeorm';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import { fakeLineClaims } from '../baskets/line-claims.fake';
import type { ListAccess, ListLine, ShoppingList } from '../entities';
import { LineSettlement, ListLineItem } from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { fakeLineChanges } from './changes/line-change.fake';
import { fakeLineItems } from './line-items.fake';
import { fakeLineSettlements } from './line-settlements.fake';
import { ListAccessService } from './list-access.service';
import { toLineSettlementView } from './list.mappers';
import { SettlementService } from './settlement.service';

/**
 * Plan 0139 gave this service a basket announcer. Every write here is asserted
 * through the events it publishes, and the announcement is not one of them: it
 * is a nudge the basket rooms hear, tested in `basket-announcer.spec.ts`.
 */
const announcer = fakeBasketAnnouncer();

/**
 * Settling a line (plan 0047, section 4).
 *
 * The table the plan states is the shape of this file: `BOUGHT` writes a
 * settlement and decrements, `NOT_AVAILABLE` writes one and moves nothing, and
 * skipping is not a call. What is asserted most often is the pair of numbers
 * that make the model work, what was recorded and what is still wanted, because
 * they come apart in exactly the cases a naive implementation gets wrong: a
 * partial settle, and buying more than was asked for.
 *
 * The reads are not here. They are cursors over a table, and a mocked repository
 * has no rows to order; `line-settlement.integration.spec.ts` runs them against
 * real Postgres, which is also the only thing that can prove the access filter on
 * the cross list history.
 */

const LIST_ID = 'l1';
const ZONE_ID = 'z1';
const SHOPPER = 'u-shopper';
const AUTHOR = 'u-author';
const MILK_ITEM = '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13';
const BREAD_ITEM = '7c2b9d41-5e6a-4f38-9b02-1a4c7e8d5f62';
/** A chain's catchment and one of its shops, both opaque here (plan 0143). */
const SCOPE = 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73';
const SHOP = '9a1d73b4-e2c6-4a81-b37d-95f80b2c6e4f';

interface Harness {
  service: SettlementService;
  saved: Partial<ListLine>[];
  written: Partial<LineSettlement>[];
  events: { event: RealtimeEvent; payload: LineSettlementResult }[];
  line: ListLine;
}

function build(options: {
  permissions?: ListPermission[];
  quantity?: number;
  approvalStatus?: LineApprovalStatus;
  /** The line's product set, in the order it was attached. */
  itemIds?: string[];
  /** What the line counts in (plan 0246). `UNIT` when absent. */
  unit?: LineUnit;
}): Harness {
  const list = {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Groceries',
    createdByUserId: AUTHOR,
    autoApproveLines: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  } as ShoppingList;

  const line = {
    id: 'li1',
    listId: LIST_ID,
    content: 'Milk',
    quantity: options.quantity ?? 2,
    unit: options.unit ?? 'UNIT',
    itemSetHash: null,
    position: 10,
    approvalStatus: options.approvalStatus ?? LineApprovalStatus.APPROVED,
    createdByUserId: AUTHOR,
    approvedByUserId: AUTHOR,
    version: 4,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  } as ListLine;

  const saved: Partial<ListLine>[] = [];
  const events: { event: RealtimeEvent; payload: LineSettlementResult }[] = [];

  const lineRepo = {
    findOne: async () => line,
    save: async (row: Partial<ListLine>) => {
      const stored = {
        ...row,
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      };
      saved.push(stored);
      return stored;
    },
  };

  // The shared fake rather than a save-only stub: the settle reads the table
  // back after the insert, to count what the line has now been bought (plan
  // 0047, section 5). Its own row list is what the assertions read, so what is
  // asserted is what the service could have gone on to read.
  const settlements = fakeLineSettlements();
  const settlementRepo = settlements.repo;
  const written = settlements.rows;

  const memberships = {
    findOne: async () =>
      ({
        id: 'm1',
        zoneId: ZONE_ID,
        userId: SHOPPER,
        role: ZoneRole.MEMBER,
        status: MembershipStatus.APPROVED,
      }) as never,
  };

  const accessRepo = {
    findOne: async () =>
      ({
        id: 'a1',
        listId: LIST_ID,
        membershipId: 'm1',
        // `WRITE` since plan 0131, which is what a settle now asks for.
        permissions: options.permissions ?? [
          ListPermission.READ,
          ListPermission.WRITE,
        ],
      }) as ListAccess,
  };

  const listAccess = new ListAccessService(
    { findOne: async () => list } as never,
    accessRepo as never,
    lineRepo as never,
    new ZoneAuthzService(memberships as never)
  );

  const lineItems = fakeLineItems(
    (options.itemIds ?? []).map((itemId, position) => ({
      lineId: line.id,
      itemId,
      position,
    }))
  );

  const dataSource = {
    transaction: async <T>(run: (m: EntityManager) => Promise<T>) =>
      run({
        getRepository: (entity: unknown) => {
          if (entity === ListLineItem) {
            return lineItems.repo;
          }
          return entity === LineSettlement ? settlementRepo : lineRepo;
        },
      } as unknown as EntityManager),
    // `line.settlePick` reads the product set outside any transaction (plan
    // 0151), from the same rows the settle locks and reads.
    getRepository: (entity: unknown) =>
      entity === ListLineItem ? lineItems.repo : lineRepo,
  } as unknown as DataSource;

  const publisher = {
    emit: (
      event: RealtimeEvent,
      _zoneId: string,
      payload: LineSettlementResult
    ) => events.push({ event, payload }),
  } as unknown as CoreEventsPublisher;

  const service = new SettlementService(
    dataSource,
    settlementRepo as never,
    listAccess,
    fakeLineClaims().service,
    publisher,
    announcer,
    fakeLineChanges().recorder
  );

  return { service, saved, written, events, line };
}

describe('line.settle (plan 0047, section 4)', () => {
  it('records the purchase, decrements the line, and leaves it in place', async () => {
    const w = build({ quantity: 2 });

    const { line, settlement } = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 2,
    });

    expect(settlement.outcome).toBe(SettlementOutcome.BOUGHT);
    expect(settlement.quantity).toBe(2);
    expect(settlement.settledByUserId).toBe(SHOPPER);
    // Zero is stocked, not deleted: the line is still there, holding everything
    // it knows about itself (section 2.2).
    expect(line.quantity).toBe(0);
    expect(w.saved).toHaveLength(1);
    expect(w.written).toHaveLength(1);
  });

  it('came through no basket, and still names the line it bought', async () => {
    // Plan 0134, section 2: null `basketId` is the list page. It used to be
    // null together with `basketLineId`, and that column is deleted with
    // the table it pointed at (plan 0136, section 9), so what is left to assert
    // is the other half of the same migration: `lineId` and `listId` are `NOT
    // NULL` again, because there is no waiting settlement any more. Every
    // purchase belongs to a line of a list, whichever screen it came from.
    const w = build({ quantity: 2 });

    await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 2,
    });

    expect(w.written[0]).not.toHaveProperty('basketLineId');
    expect(w.written[0]).toMatchObject({
      basketId: null,
      lineId: 'li1',
      listId: LIST_ID,
    });
  });

  /**
   * The two indicators the list page draws every row from (section 5).
   *
   * They are on the answer rather than left to a second read because the client
   * cannot compute either: `quantity = 0` alone cannot tell a thing that has just
   * been bought from a thing somebody typed and has never needed, and "they did
   * not have it" is a fact about the last trip that expires the moment somebody
   * does buy it.
   */
  describe('the two indicators it carries back', () => {
    it('counts the purchase it has just written, not the one before it', async () => {
      const w = build({ quantity: 2 });

      const { line } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
      });

      // One, and not zero: the count is read after the insert, inside the same
      // transaction, so a line that is at zero because it was just bought is
      // distinguishable from one that has never been wanted.
      expect(line.boughtCount).toBe(1);
      expect(line.lastSettlementOutcome).toBe(SettlementOutcome.BOUGHT);
    });

    it('accumulates across settles', async () => {
      const w = build({ quantity: 3 });

      await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
      });
      const second = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
      });

      expect(second.line.boughtCount).toBe(2);
    });

    it('reports a missing product without counting it as a purchase', async () => {
      const w = build({ quantity: 1 });

      const { line } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
      });

      // Nothing was bought, so nothing is counted, and the line still wants one.
      // What changed is only the most recent outcome, which is what draws "not in
      // the shop last time" on a line that is emphatically still wanted.
      expect(line.boughtCount).toBe(0);
      expect(line.lastSettlementOutcome).toBe(SettlementOutcome.NOT_AVAILABLE);
      expect(line.quantity).toBe(1);
    });

    it('lets a purchase clear a previous not available', async () => {
      const w = build({ quantity: 1 });

      await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
      });
      const bought = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
      });

      // The most recent one wins, which is the whole reason it is read off the
      // top of the history rather than stored as a flag somebody has to clear.
      expect(bought.line.lastSettlementOutcome).toBe(SettlementOutcome.BOUGHT);
      expect(bought.line.boughtCount).toBe(1);
    });
  });

  it('leaves the remainder wanted, and a second settle finishes it', async () => {
    // Nothing about settling is terminal (section 4.1), which is the property a
    // basket worked through two shops in one afternoon depends on.
    const w = build({ quantity: 3 });

    const first = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 2,
    });
    expect(first.line.quantity).toBe(1);

    const second = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 1,
    });
    expect(second.line.quantity).toBe(0);
    expect(w.written.map((row) => row.quantity)).toEqual([2, 1]);
  });

  it('floors the quantity at zero and records what was really bought', async () => {
    // Section 4.2. The extra unit is real and belongs in the consumption
    // history even though it has no demand to satisfy, and a settlement clamped
    // to the outstanding demand would under report what the household gets
    // through.
    const w = build({ quantity: 2 });

    const { line, settlement } = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 3,
    });

    expect(line.quantity).toBe(0);
    expect(settlement.quantity).toBe(3);
  });

  it('buys one when the caller named no number', async () => {
    const w = build({ quantity: 2 });

    const { line, settlement } = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
    });

    expect(settlement.quantity).toBe(1);
    expect(line.quantity).toBe(1);
  });

  it('records that the shop did not have it, and moves nothing', async () => {
    const w = build({ quantity: 2 });

    const { line, settlement } = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.NOT_AVAILABLE,
      unit: 'UNIT',
    });

    expect(settlement.outcome).toBe(SettlementOutcome.NOT_AVAILABLE);
    expect(settlement.quantity).toBe(0);
    expect(line.quantity).toBe(2);
    // The line was not written at all, so its version did not move either: a
    // report that nothing was obtained is not an edit of the line.
    expect(w.saved).toHaveLength(0);
    expect(w.written).toHaveLength(1);
  });

  it('refuses a quantity on a line the shop did not have', async () => {
    // Rather than ignoring one. A caller sending "they had none, quantity 3" has
    // misunderstood the call badly enough that writing a zero over it would hide
    // the mistake.
    const w = build({ quantity: 2 });

    await expect(
      w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
        quantity: 3,
      })
    ).rejects.toThrow(/no quantity/);
    expect(w.written).toHaveLength(0);
  });

  it('refuses a quantity that is not a whole number of units', async () => {
    const w = build({ quantity: 2 });

    await expect(
      w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 0,
      })
    ).rejects.toThrow(/whole number/);
    expect(w.written).toHaveLength(0);
  });

  it('never reopens an approval', async () => {
    // Section 7: approval answers whether the thing belongs on the list, and
    // buying it is not an opinion about that. An edit would put a rejected line
    // back to PENDING; this is not an edit.
    const w = build({
      quantity: 2,
      approvalStatus: LineApprovalStatus.REJECTED,
    });

    const { line } = await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 1,
    });

    expect(line.approvalStatus).toBe(LineApprovalStatus.REJECTED);
  });

  it('announces the line and the settlement together, after the write', async () => {
    // Section 8: a phone in the shop and a phone at home agree from this without
    // a refetch, which a bare line update could not give them.
    const w = build({ quantity: 2 });

    await w.service.settle({
      userId: SHOPPER,
      lineId: 'li1',
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 1,
    });

    expect(w.events).toHaveLength(1);
    expect(w.events[0].event).toBe(RealtimeEvent.LineSettled);
    expect(w.events[0].payload.line.quantity).toBe(1);
    expect(w.events[0].payload.settlement.quantity).toBe(1);
  });

  describe('the product it records (section 3.2)', () => {
    it('copies the only product of a line that carries one', async () => {
      // No argument needed: there is one answer, and asking every caller to
      // repeat it would make the ordinary settle two round trips.
      const w = build({ quantity: 1, itemIds: [MILK_ITEM] });

      const { settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
      });

      expect(settlement.itemId).toBe(MILK_ITEM);
    });

    it('records the one the caller named, out of a set', async () => {
      const w = build({ quantity: 1, itemIds: [MILK_ITEM, BREAD_ITEM] });

      const { settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        itemId: BREAD_ITEM,
      });

      expect(settlement.itemId).toBe(BREAD_ITEM);
    });

    it('records nothing when a line carries several and nobody said which', async () => {
      // Honest rather than a guess: something was bought and the record does not
      // claim to know which of them it was.
      const w = build({ quantity: 1, itemIds: [MILK_ITEM, BREAD_ITEM] });

      const { settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
      });

      expect(settlement.itemId).toBeNull();
    });

    it('records nothing for a free text line', async () => {
      const w = build({ quantity: 1 });

      const { settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
      });

      expect(settlement.itemId).toBeNull();
    });

    it('refuses a product the line does not stand for', async () => {
      // It would otherwise put a purchase into the cross list history of
      // something nobody bought.
      const w = build({ quantity: 1, itemIds: [MILK_ITEM] });

      await expect(
        w.service.settle({
          userId: SHOPPER,
          lineId: 'li1',
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          itemId: BREAD_ITEM,
        })
      ).rejects.toThrow(/not one this line stands for/);
      expect(w.written).toHaveLength(0);
    });

    it('refuses a product reference that is not one', async () => {
      const w = build({ quantity: 1, itemIds: [MILK_ITEM] });

      await expect(
        w.service.settle({
          userId: SHOPPER,
          lineId: 'li1',
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          itemId: 'the milk',
        })
      ).rejects.toThrow(/valid item reference/);
    });
  });

  it('is refused for a caller who may only read the list', async () => {
    const w = build({ permissions: [ListPermission.READ] });

    await expect(
      w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
      })
    ).rejects.toThrow();
    expect(w.written).toHaveLength(0);
    expect(w.events).toHaveLength(0);
  });

  // Plan 0131, section 3. The two surfaces that record a purchase asked two
  // different people for it until this; these are the pair that pins which one
  // won.
  describe('who may settle (plan 0131)', () => {
    it('admits a WRITE holder on an approved line, and leaves it approved', async () => {
      const w = build({
        quantity: 2,
        permissions: [ListPermission.READ, ListPermission.WRITE],
      });

      const result = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 1,
      });

      expect(w.written).toHaveLength(1);
      expect(result.line.quantity).toBe(1);
      expect(result.line.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    });

    it('refuses a DECIDE holder who cannot write, with the write sentence', async () => {
      const w = build({
        permissions: [ListPermission.READ, ListPermission.DECIDE],
      });

      await expect(
        w.service.settle({
          userId: SHOPPER,
          lineId: 'li1',
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
        })
      ).rejects.toThrow(/write access to this list/);
      expect(w.written).toHaveLength(0);
      expect(w.events).toHaveLength(0);
    });
  });

  /**
   * What was paid, recorded at the shelf (plan 0143, section 4.3).
   *
   * Core stores what the gateway said and reads no price of its own: it has no
   * catalog client, so every case here is about the shape of the message and
   * about which of its four values survive the outcome.
   */
  describe('the price it records (plan 0143)', () => {
    const PAID = {
      priceScopeId: SCOPE,
      supermarketLocationId: SHOP,
      pricePaidCents: 129,
      paidFor: 1,
      pricePaidCurrency: 'EUR',
    };

    it('records a GRAM settle in grams, at the price of a kilo for 1000, as an estimate (plan 0259)', async () => {
      // 750 g of cheese at 9,95 the kilo: the gateway sends the price of one
      // kilo and the flag, and core stores both beside the unit.
      const w = build({ quantity: 1000, unit: 'GRAM', itemIds: [MILK_ITEM] });

      const { line, settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'GRAM',
        quantity: 750,
        paid: {
          priceScopeId: SCOPE,
          supermarketLocationId: null,
          pricePaidCents: 995,
          paidFor: 1000,
          pricePaidCurrency: 'EUR',
          estimated: true,
        },
      });

      expect(w.written[0]).toMatchObject({
        quantity: 750,
        unit: 'GRAM',
        pricePaidCents: 995,
        paidFor: 1000,
        estimated: true,
      });
      expect(settlement).toMatchObject({
        unit: 'GRAM',
        estimated: true,
        pricePaidCents: 995,
        paidFor: 1000,
      });
      // What is still wanted stays in the line's unit.
      expect(line).toMatchObject({ quantity: 250, unit: 'GRAM' });
    });

    // Plan 0259: two 750 g packs for a 1 kg line. The gateway rounded to
    // 1500, and the row records what the till charged and how much of it met
    // the ask.
    const PACK = {
      priceScopeId: SCOPE,
      supermarketLocationId: null,
      pricePaidCents: 139,
      paidFor: 750,
      pricePaidCurrency: 'EUR',
      estimated: false,
    };

    it('records whole packs exactly, with what met the ask in applied (plan 0259)', async () => {
      const w = build({ quantity: 1000, unit: 'GRAM', itemIds: [MILK_ITEM] });

      const { line, settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'GRAM',
        quantity: 1500,
        paid: PACK,
      });

      expect(w.written[0]).toMatchObject({
        quantity: 1500,
        applied: 1000,
        pricePaidCents: 139,
        paidFor: 750,
        estimated: false,
      });
      expect(settlement).toMatchObject({
        quantity: 1500,
        applied: 1000,
        paidFor: 750,
        estimated: false,
      });
      expect(line).toMatchObject({ quantity: 0, unit: 'GRAM' });
    });

    it('marks a weighed quantity that is not whole packs as an estimate (plan 0259 M3)', async () => {
      const w = build({ quantity: 1000, unit: 'GRAM', itemIds: [MILK_ITEM] });

      await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'GRAM',
        quantity: 1000,
        paid: PACK,
      });

      expect(w.written[0]).toMatchObject({
        quantity: 1000,
        applied: 1000,
        paidFor: 750,
        estimated: true,
      });
    });

    it('writes applied 0 and the unit default for a close (plan 0259)', async () => {
      const w = build({ quantity: 1000, unit: 'GRAM', itemIds: [MILK_ITEM] });

      await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'GRAM',
        paid: PACK,
      });

      expect(w.written[0]).toMatchObject({
        quantity: 0,
        applied: 0,
        pricePaidCents: null,
        paidFor: 1000,
        estimated: false,
      });
    });

    it('refuses a settle in another unit than the line, and writes nothing', async () => {
      const w = build({ quantity: 1000, unit: 'GRAM' });

      await expect(
        w.service.settle({
          userId: SHOPPER,
          lineId: 'li1',
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
        })
      ).rejects.toMatchObject({ code: 'line_unit_mismatch' });
      expect(w.written).toHaveLength(0);
      expect(w.saved).toHaveLength(0);
    });

    it('writes all four columns on the settlement', async () => {
      const w = build({ quantity: 2 });

      const { settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
        paid: PAID,
      });

      expect(w.written[0]).toMatchObject(PAID);
      // All four are served to a reader of the list since plan 0151 section 5,
      // which put the shop back beside the scope.
      expect(settlement).toMatchObject(PAID);
    });

    // Plan 0151, section 5: the view says who settled. From the list page that
    // is the account, and the participant column is null by the actor check.
    it('serves who settled, with no participant from the list page', async () => {
      const w = build({ quantity: 2 });

      const { settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
      });

      expect(settlement).toMatchObject({
        settledByUserId: SHOPPER,
        settledByParticipantId: null,
        supermarketLocationId: null,
      });
    });

    it('records nothing at all when the message carried no price', async () => {
      const w = build({ quantity: 2 });

      await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: 2,
      });

      expect(w.written[0]).toMatchObject({
        pricePaidCents: null,
        pricePaidCurrency: null,
        priceScopeId: null,
        supermarketLocationId: null,
      });
    });

    // Which chain had none is the half of that outcome worth keeping, and
    // nothing was paid for a thing nobody got.
    it('keeps the place and drops the price on NOT_AVAILABLE', async () => {
      const w = build({ quantity: 2 });

      await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
        paid: PAID,
      });

      expect(w.written[0]).toMatchObject({
        pricePaidCents: null,
        pricePaidCurrency: null,
        priceScopeId: SCOPE,
        supermarketLocationId: SHOP,
      });
    });

    it.each([
      ['a negative amount', { ...PAID, pricePaidCents: -1 }],
      ['a fractional amount', { ...PAID, pricePaidCents: 12.5 }],
      ['a two letter currency', { ...PAID, pricePaidCurrency: 'EU' }],
      ['an amount with no currency', { ...PAID, pricePaidCurrency: null }],
      ['a currency with no amount', { ...PAID, pricePaidCents: null }],
      ['a scope that is not a uuid', { ...PAID, priceScopeId: 'nope' }],
      ['a shop that is not a uuid', { ...PAID, supermarketLocationId: 'no' }],
    ])('refuses %s, before anything is written', async (_name, paid) => {
      const w = build({ quantity: 2 });

      await expect(
        w.service.settle({
          userId: SHOPPER,
          lineId: 'li1',
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 2,
          paid,
        })
      ).rejects.toBeInstanceOf(ValidationException);
      expect(w.written).toHaveLength(0);
      expect(w.saved).toHaveLength(0);
    });
  });
});

/**
 * A settle never deletes a line. The settle saves the lowered line BEFORE it
 * inserts the buy, so a rule that fired on any save of a line at 0 would delete
 * a line that is about to hold a purchase. Plan 0263 proposed deleting a line
 * at 0 and the owner withdrew it on 2026-11-12; this pins the settle half.
 *
 * The line is as bare as a line gets: a product from a card, never named, no
 * chain, no favourite, no comment and no buy.
 */
describe('a settle keeps the line it lowers to 0', () => {
  function bare(quantity: number): Harness {
    const w = build({ quantity, itemIds: [MILK_ITEM] });
    Object.assign(w.line, {
      named: false,
      favoriteItemId: null,
      preferredSupermarketId: null,
      productGroupId: null,
      deletedAt: null,
    });
    return w;
  }

  it.each([1, 3])(
    'BOUGHT %i of a bare line at 1 leaves it standing at 0 with its buy',
    async (bought) => {
      const w = bare(1);

      const { line, settlement } = await w.service.settle({
        userId: SHOPPER,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity: bought,
      });

      // Floored at 0, and the buy records what was bought (plan 0047, 4.2).
      expect(line.quantity).toBe(0);
      expect(settlement.quantity).toBe(bought);
      expect(line.boughtCount).toBe(1);
      // One save of the line, at 0 and not deleted, then one buy.
      expect(w.saved).toHaveLength(1);
      expect(w.saved[0]).toMatchObject({ quantity: 0, deletedAt: null });
      expect(w.written).toHaveLength(1);
      expect(w.written[0]).toMatchObject({ lineId: 'li1' });
      // The line's own event, and never a deletion.
      expect(w.events.map((entry) => entry.event)).not.toContain(
        RealtimeEvent.LineDeleted
      );
    }
  );
});

/**
 * Who settled a basket row, which the view could not say before plan 0151
 * section 5: `settledByUserId` is null there by the actor check.
 */
describe('the settlement view of a basket settle (plan 0151)', () => {
  it('names the participant and the shop', () => {
    const view = toLineSettlementView({
      id: 's1',
      lineId: 'li1',
      listId: LIST_ID,
      itemId: MILK_ITEM,
      outcome: SettlementOutcome.BOUGHT,
      quantity: 1,
      settledByUserId: null,
      settledByParticipantId: 'p-guest',
      settledAt: new Date('2026-09-01T18:40:00.000Z'),
      revertedAt: null,
      pricePaidCents: 95,
      pricePaidCurrency: 'EUR',
      priceScopeId: 'scope-1',
      supermarketLocationId: 'shop-1',
    } as LineSettlement);

    expect(view).toMatchObject({
      settledByUserId: null,
      settledByParticipantId: 'p-guest',
      supermarketLocationId: 'shop-1',
    });
  });
});

/**
 * Which product a settle that names none records, asked before the price is
 * read (plan 0151, section 3).
 *
 * The gateway prices this answer, so it has to be the product `line.settle`
 * then writes. Each case here mirrors one in "the product it records" above.
 */
describe('line.settlePick (plan 0151)', () => {
  const ask = (w: Harness) =>
    w.service.settlePick({ userId: SHOPPER, lineId: 'li1' });

  it('answers the only product of a line that carries one', async () => {
    const w = build({ itemIds: [MILK_ITEM] });

    expect(await ask(w)).toEqual({
      pickedItemId: MILK_ITEM,
      optionCount: 1,
      pieceEstimate: null,
    });
  });

  it('answers no product, and how many there are, for a line with several', async () => {
    const w = build({ itemIds: [MILK_ITEM, BREAD_ITEM] });

    expect(await ask(w)).toEqual({
      pickedItemId: null,
      optionCount: 2,
      pieceEstimate: null,
    });
  });

  it('answers no product for a free text line', async () => {
    const w = build({});

    expect(await ask(w)).toEqual({
      pickedItemId: null,
      optionCount: 0,
      pieceEstimate: null,
    });
  });

  it('is refused for a caller who could not settle the line', async () => {
    const w = build({
      permissions: [ListPermission.READ],
      itemIds: [MILK_ITEM],
    });

    await expect(ask(w)).rejects.toThrow();
  });
});
