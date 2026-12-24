import {
  BasketKind,
  BasketStatus,
  LineApprovalStatus,
  LineSuggestionReason,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  SettlementOutcome,
  ZoneRole,
  ZoneStatus,
  type LineUnit,
  type UpdateLineRequest,
} from '@portfolio/luna-shopper/contracts';
import { ForbiddenException } from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CoreAuditService } from '../../audit/core-audit.service';
import { fakeBasketAnnouncer } from '../../baskets/basket-announcer.fake';
import { BasketTripRowsService } from '../../baskets/basket-trip-rows.service';
import { fakeLineClaims } from '../../baskets/line-claims.fake';
import {
  Basket,
  BasketSource,
  BasketTripRow,
  CORE_ENTITIES,
  LineSettlement,
  ListAccess,
  ListLine,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../../entities';
import { ZoneAuthzService } from '../../zones/zone-authz.service';
import { LineChangeRecorder } from '../changes/line-change.recorder';
import { LineMergeService } from '../line-merge.service';
import { LineService } from '../line.service';
import { ListAccessService } from '../list-access.service';
import { DAY_MS } from './suggestions.constants';
import { SuggestionsService } from './suggestions.service';

/** The claim window the spec runs under: sixty hours, the shipped default. */
const WINDOW_MS = 60 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * The lines a list suggests, against real Postgres (plan 0123, section 7, tests 7
 * to 12).
 *
 * Which lines are candidates, what counts as a purchase and which baskets are
 * trips of the list are all `WHERE` clauses, so a mocked repository would agree
 * with whatever the SQL said.
 *
 * **No calendar date appears here.** Every instant is `daysAgo` from the moment
 * the test runs, so nothing in this file can start failing on a particular day.
 * One zone for the file and a fresh list per test, so each count is its own.
 */
describeIntegration('the lines a list suggests (real Postgres)', () => {
  let dataSource: DataSource;
  const tripRows = new BasketTripRowsService();
  let suggestions: SuggestionsService;
  // What writes a reminder (plan 0301), so its reads are of a real write.
  let lines: LineService;
  const emit = jest.fn();

  const ids = {
    zone: '',
    shopper: randomUUID(),
    stranger: randomUUID(),
    reader: randomUUID(),
    writer: randomUUID(),
  };
  let position = 0;

  function daysAgo(days: number, hours = 0): Date {
    return new Date(Date.now() - days * DAY_MS + hours * HOUR_MS);
  }

  async function list(name: string): Promise<string> {
    const repo = dataSource.getRepository(ShoppingList);
    const saved = await repo.save(
      repo.create({ zoneId: ids.zone, name, createdByUserId: ids.shopper })
    );
    return saved.id;
  }

  /** A zone line, at zero and approved unless the test says otherwise. */
  async function line(
    listId: string,
    content: string,
    options: { quantity?: number; approvalStatus?: LineApprovalStatus } = {}
  ): Promise<string> {
    const repo = dataSource.getRepository(ListLine);
    position += 1;
    const saved = await repo.save(
      repo.create({
        listId,
        content,
        quantity: options.quantity ?? 0,
        approvalStatus: options.approvalStatus ?? LineApprovalStatus.APPROVED,
        position,
        createdByUserId: ids.shopper,
      })
    );
    return saved.id;
  }

  /** The row of a line as the table holds it. */
  function stored(lineId: string): Promise<ListLine> {
    return dataSource.getRepository(ListLine).findOneByOrFail({ id: lineId });
  }

  /** What a plain member of the zone may do on one list. */
  async function grant(
    listId: string,
    userId: string,
    permissions: ListPermission[]
  ): Promise<void> {
    const membership = await dataSource
      .getRepository(ZoneMembership)
      .findOneByOrFail({ zoneId: ids.zone, userId });
    const access = dataSource.getRepository(ListAccess);
    await access.save(
      access.create({ listId, membershipId: membership.id, permissions })
    );
  }

  async function basket(
    status: BasketStatus,
    generatedAt: Date
  ): Promise<string> {
    const repo = dataSource.getRepository(Basket);
    const saved = await repo.save(
      repo.create({
        ownerUserId: ids.shopper,
        name: null,
        status,
        generatedAt,
        kind: BasketKind.GENERATED,
        idempotencyKey: null,
      })
    );
    return saved.id;
  }

  /**
   * What a run was asked to draw from (plan 0133, section 4).
   *
   * This is the whole of what an **open** basket holds about a list since plan
   * 0136: a source row naming the zone, or that one list, and the owner's
   * `WRITE` on it. There is no copy of a line to seed any more.
   */
  async function source(
    basketId: string,
    listId: string | null
  ): Promise<void> {
    const repo = dataSource.getRepository(BasketSource);
    await repo.save(repo.create({ basketId, zoneId: ids.zone, listId }));
  }

  /** The freeze that ends a trip (plan 0135), run against the basket's coverage. */
  async function freeze(basketId: string): Promise<void> {
    await tripRows.thaw(dataSource.manager, basketId);
    await tripRows.freeze(dataSource.manager, basketId);
  }

  /**
   * An ended basket that asked for each of these lines, `quantity` of each.
   *
   * The rows are written straight into `basket_trip_rows`, which is what a
   * finish would have written: an ended trip's ask is those rows and nothing
   * else (plan 0135, and plan 0136 section 7.2, which left that half alone).
   * Going through the freeze instead would ask the list as it stands **now**,
   * and every candidate here sits at zero, so a freeze would write no row at
   * all.
   */
  async function endedTrip(
    listId: string,
    at: Date,
    lines: readonly string[],
    quantity = 1
  ): Promise<string> {
    const id = await basket(BasketStatus.FINISHED, at);
    await source(id, listId);
    const rows = dataSource.getRepository(BasketTripRow);
    for (const lineId of lines) {
      await rows.insert({ basketId: id, listId, lineId, asked: quantity });
    }
    return id;
  }

  async function settled(
    listId: string,
    lineId: string,
    at: Date,
    options: {
      outcome?: SettlementOutcome;
      quantity?: number;
      reverted?: boolean;
      basketId?: string;
      unit?: LineUnit;
    } = {}
  ): Promise<void> {
    const repo = dataSource.getRepository(LineSettlement);
    const outcome = options.outcome ?? SettlementOutcome.BOUGHT;
    const byBasket = options.basketId !== undefined;
    await repo.save(
      repo.create({
        lineId,
        listId,
        itemId: null,
        outcome,
        quantity:
          outcome === SettlementOutcome.BOUGHT ? (options.quantity ?? 1) : 0,
        // Every unit met the ask, which is what a buy before plan 0274 reads as.
        applied:
          outcome === SettlementOutcome.BOUGHT ? (options.quantity ?? 1) : 0,
        unit: options.unit ?? 'UNIT',
        settledByUserId: byBasket ? null : ids.shopper,
        settledByParticipantId: byBasket ? randomUUID() : null,
        settledAt: at,
        revertedAt: options.reverted ? new Date() : null,
        revertedByParticipantId: options.reverted ? randomUUID() : null,
        basketId: options.basketId ?? null,
        pricePaidCents: null,
        supermarketLocationId: null,
      })
    );
  }

  /**
   * A weekly history whose last purchase was `lastDaysAgo` days ago: three
   * purchases a week apart, so the period is 7, the window 2, and the line is
   * due from 5 days on.
   */
  async function weekly(
    listId: string,
    lineId: string,
    lastDaysAgo: number
  ): Promise<void> {
    for (const weeks of [2, 1, 0]) {
      await settled(listId, lineId, daysAgo(lastDaysAgo + weeks * 7));
    }
  }

  async function read(listId: string) {
    return (await suggestions.list({ userId: ids.shopper, listId })).items;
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
    suggestions = new SuggestionsService(dataSource, listAccess, {
      since: () => new Date(Date.now() - WINDOW_MS),
      // The candidates read shares the claim's coverage fragment, which carries
      // the skip window since plan 0137. Nothing here skips anything, so the
      // default is the only value it has to be.
      skipWindow: () => 12 * 60 * 60 * 1000,
    } as never);

    lines = new LineService(
      dataSource,
      dataSource.getRepository(ListLine),
      dataSource.getRepository(ListLineItem),
      dataSource.getRepository(ListLineGroupRemoval),
      dataSource.getRepository(LineSettlement),
      listAccess,
      fakeLineClaims().service,
      { emit } as never,
      new CoreAuditService(dataSource),
      new LineMergeService(new LineChangeRecorder()),
      new LineChangeRecorder(),
      fakeBasketAnnouncer()
    );

    const zones = dataSource.getRepository(Zone);
    const zone = await zones.save(
      zones.create({
        name: 'Suggestions',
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
    for (const [userId, username] of [
      [ids.reader, 'Reader'],
      [ids.writer, 'Writer'],
    ]) {
      await memberships.save(
        memberships.create({
          zoneId: zone.id,
          userId,
          username,
          role: ZoneRole.MEMBER,
          status: MembershipStatus.APPROVED,
        })
      );
    }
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

  it('suggests a line whose period has come, with its numbers', async () => {
    const flat = await list('Flat');
    const milk = await line(flat, 'Milk');
    await weekly(flat, milk, 6);

    expect(await read(flat)).toEqual([
      {
        lineId: milk,
        reason: LineSuggestionReason.PERIOD,
        periodDays: 7,
        chosen: false,
        daysSinceBought: 6,
        tripsWith: null,
        tripsSeen: null,
        quantity: 1,
      },
    ]);
  });

  it('does not suggest a line whose period is still far off', async () => {
    const flat = await list('Flat');
    const milk = await line(flat, 'Milk');
    await weekly(flat, milk, 2);

    expect(await read(flat)).toEqual([]);
  });

  describe('a live basket holds a line (test 7)', () => {
    /**
     * Plan 0136, section 7.3 **widens** this rule, and the widening is asserted
     * below rather than worked around.
     *
     * The hold used to be an origin row naming this zone line, so a live basket
     * held exactly the lines its run had copied into it. A basket holds no copy
     * of a line any more, so the question the candidates read asks is
     * `openBasketCoversLine`: is an open trip looking at this list at all. A
     * candidate is a line **at zero** by definition, which no run would ever
     * have copied, and it is held all the same. That is the intended answer: a
     * shopper standing in the shop with this list open should not be handed the
     * line back as a suggestion behind their back.
     */
    it('holds every candidate on a covered list, at zero and never in any basket, until the trip ends', async () => {
      const flat = await list('Flat');
      const bought = await line(flat, 'Bought in the shop');
      const waiting = await line(flat, 'Never copied into anything');
      await weekly(flat, bought, 6);
      await weekly(flat, waiting, 6);

      const live = await basket(BasketStatus.OPEN, daysAgo(0, -1));
      await source(live, flat);
      // Bought through the basket a moment ago, so this line's own claim has
      // already ended. The coverage holds it regardless, which is the wider
      // question section 7.3 asks.
      await settled(flat, bought, daysAgo(0), { basketId: live });

      expect(await read(flat)).toEqual([]);

      await dataSource
        .getRepository(Basket)
        .update({ id: live }, { status: BasketStatus.FINISHED });
      // The status moved by hand here rather than through the service, so the
      // freeze that ends a trip has to be applied by hand too (plan 0135).
      await freeze(live);

      // The basket settle just now is a new purchase, which starts the period
      // again, so the bought line is no longer due by period. The other still is.
      expect((await read(flat)).map((row) => row.lineId)).toEqual([waiting]);
    });

    it('lets a live basket older than the claim window hold nothing', async () => {
      const flat = await list('Flat');
      const milk = await line(flat, 'Milk');
      await weekly(flat, milk, 6);
      const stale = await basket(BasketStatus.OPEN, daysAgo(4));
      await source(stale, flat);

      expect((await read(flat)).map((row) => row.lineId)).toEqual([milk]);
    });

    it('is never held by the permanent basket, which covers every list', async () => {
      // `openBasketCoversLine` joins `basket_sources`, which a `LIVE` basket has
      // none of (plan 0133, section 6). Without that join every list its owner
      // can write would be held for ever and nothing would ever be suggested.
      const flat = await list('Flat');
      const milk = await line(flat, 'Milk');
      await weekly(flat, milk, 6);
      const repo = dataSource.getRepository(Basket);
      await repo.save(
        repo.create({
          ownerUserId: ids.shopper,
          name: null,
          status: BasketStatus.OPEN,
          generatedAt: daysAgo(0, -1),
          kind: BasketKind.LIVE,
          idempotencyKey: null,
        })
      );

      expect((await read(flat)).map((row) => row.lineId)).toEqual([milk]);
    });
  });

  describe('what a purchase is (test 8)', () => {
    it('does not count NOT_AVAILABLE rows or reverted rows', async () => {
      const flat = await list('Flat');
      const counted = await line(flat, 'Three purchases');
      const unavailable = await line(flat, 'Two purchases and two nones');
      const reverted = await line(flat, 'Two purchases and one taken back');
      const never = await line(flat, 'Only ever none');

      await weekly(flat, counted, 6);

      // Both lines were bought twice, forty days apart, which gives no time.
      // Any other row that counted would make the line due today.
      await settled(flat, unavailable, daysAgo(60));
      await settled(flat, unavailable, daysAgo(50), {
        outcome: SettlementOutcome.NOT_AVAILABLE,
      });
      await settled(flat, unavailable, daysAgo(30), {
        outcome: SettlementOutcome.NOT_AVAILABLE,
      });
      await settled(flat, unavailable, daysAgo(20));

      await settled(flat, reverted, daysAgo(60));
      await settled(flat, reverted, daysAgo(40), { reverted: true });
      await settled(flat, reverted, daysAgo(20));

      await settled(flat, never, daysAgo(20), {
        outcome: SettlementOutcome.NOT_AVAILABLE,
      });
      await settled(flat, never, daysAgo(6), {
        outcome: SettlementOutcome.NOT_AVAILABLE,
      });

      expect((await read(flat)).map((row) => row.lineId)).toEqual([counted]);
    });
  });

  describe('which lines are never candidates (test 9)', () => {
    it('never suggests a pending line, a rejected line or a line above zero', async () => {
      const flat = await list('Flat');
      const pending = await line(flat, 'Pending', {
        approvalStatus: LineApprovalStatus.PENDING,
      });
      const rejected = await line(flat, 'Rejected', {
        approvalStatus: LineApprovalStatus.REJECTED,
      });
      const wanted = await line(flat, 'Already wanted', { quantity: 2 });
      const due = await line(flat, 'Due');
      for (const lineId of [pending, rejected, wanted, due]) {
        await weekly(flat, lineId, 6);
      }

      expect((await read(flat)).map((row) => row.lineId)).toEqual([due]);
    });

    it('never suggests a line nobody has bought, however many baskets asked for it', async () => {
      const flat = await list('Flat');
      const unbought = await line(flat, 'Asked and never bought');
      for (const days of [28, 21, 14, 7]) {
        await endedTrip(flat, daysAgo(days), [unbought]);
      }

      expect(await read(flat)).toEqual([]);
    });
  });

  describe('the quantity (test 10)', () => {
    it('follows what the newest ended basket asked for the line', async () => {
      const flat = await list('Flat');
      const milk = await line(flat, 'Milk');
      // Three purchases a week apart, so the period is 7 and the line is due.
      // The last of them came off the newest basket that asked for milk, which
      // is what keeps that basket the last word on the line (plan 0142,
      // section 8.2).
      await settled(flat, milk, daysAgo(20));
      await settled(flat, milk, daysAgo(13));
      const newest = await endedTrip(flat, daysAgo(6), [milk], 3);
      await settled(flat, milk, daysAgo(6), { basketId: newest });
      // An older basket that asked for a different number is not the newest.
      await endedTrip(flat, daysAgo(20), [milk], 2);
      // A newer basket that asked for something else says nothing about milk.
      const bread = await line(flat, 'Bread', { quantity: 1 });
      await endedTrip(flat, daysAgo(4), [bread], 5);

      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 3 }),
      ]);
    });

    it('reads what the trip asked as its purchases plus what was left (plan 0136, section 7.2)', async () => {
      // This test asserted plan 0094's sum: two sibling basket lines of one
      // basket each carried a part of one ask, and the trip asked for the
      // total. Those rows are gone with the basket's own, and the sum that
      // replaced them is the freeze's: `asked` is `bought + left`. So a line
      // bought all the way down to zero freezes at what the trip asked for
      // rather than at nothing, and it is still one row per zone line.
      const flat = await list('Flat');
      const milk = await line(flat, 'Milk');
      const id = await basket(BasketStatus.FINISHED, daysAgo(6));
      await source(id, flat);
      // Three purchases a week apart, so the period is 7 and the line is due.
      // The last one is the trip's, and it took the line to zero. It is the
      // last one so that the trip is still the last word on the line, which is
      // what plan 0142 section 8.2 makes the estimate ask.
      await settled(flat, milk, daysAgo(20));
      await settled(flat, milk, daysAgo(13));
      await settled(flat, milk, daysAgo(6), { quantity: 3, basketId: id });
      await freeze(id);

      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 3 }),
      ]);
    });

    it('falls back to the units of the last merged purchase', async () => {
      const flat = await list('Flat');
      const milk = await line(flat, 'Milk');
      await settled(flat, milk, daysAgo(20), { quantity: 6 });
      await settled(flat, milk, daysAgo(13), { quantity: 6 });
      // One trip that wrote two rows an hour apart: one purchase of three.
      await settled(flat, milk, daysAgo(6), { quantity: 2 });
      await settled(flat, milk, daysAgo(6, 1), { quantity: 1 });

      expect(await read(flat)).toEqual([
        expect.objectContaining({
          lineId: milk,
          periodDays: 7,
          daysSinceBought: 6,
          quantity: 3,
        }),
      ]);
    });
  });

  /**
   * An ended trip answers from its frozen rows, and a basket seeded here holds
   * nothing but those rows: plan 0136 left no second place for its ask.
   */
  describe('where an ended trip’s ask comes from (plan 0135, test 13)', () => {
    it('reads the quantity off the trip’s frozen rows', async () => {
      const flat = await list('Origins taken away');
      const milk = await line(flat, 'Milk');
      await weekly(flat, milk, 6);
      // Newer than the line's last purchase, which is the other half of plan
      // 0142 section 8.2: a basket that asked after the last shop is still the
      // last word on the line even though nothing was bought off it.
      await endedTrip(flat, daysAgo(4), [milk], 4);

      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 4 }),
      ]);
    });
  });

  describe('the quantity when a session came later (plan 0142, section 8.2)', () => {
    it('follows the basket trip when the line was last bought on it', async () => {
      const flat = await list('Bought on the basket');
      const milk = await line(flat, 'Milk');
      await settled(flat, milk, daysAgo(20), { quantity: 1 });
      await settled(flat, milk, daysAgo(13), { quantity: 1 });
      const trip = await endedTrip(flat, daysAgo(6), [milk], 3);
      await settled(flat, milk, daysAgo(6), { quantity: 1, basketId: trip });

      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 3 }),
      ]);
    });

    // Without this the basket would decide the quantity for ever, because a
    // session asks for nothing and so can never replace the number.
    it('follows the last purchase when a newer session bought a different number', async () => {
      const flat = await list('Bought off the list page since');
      const milk = await line(flat, 'Milk');
      const trip = await endedTrip(flat, daysAgo(20), [milk], 3);
      await settled(flat, milk, daysAgo(20), { quantity: 3, basketId: trip });
      await settled(flat, milk, daysAgo(13), { quantity: 2 });
      await settled(flat, milk, daysAgo(6), { quantity: 2 });

      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 2 }),
      ]);
    });
  });

  describe('every due line, in order (test 11, amended by plan 0125)', () => {
    it('answers all twenty five due lines, the most overdue first', async () => {
      const flat = await list('Flat');
      const byOverdue: string[] = [];
      // Created least overdue first, so position order is the reverse of the
      // order the answer must have. The last one is 29 days old, which is short
      // of the stop of plan 0301.
      for (let i = 0; i < 25; i += 1) {
        const lineId = await line(flat, `Due ${i}`);
        await weekly(flat, lineId, 5 + i);
        byOverdue.unshift(lineId);
      }

      const rows = await read(flat);

      expect(rows).toHaveLength(25);
      expect(rows.map((row) => row.lineId)).toEqual(byOverdue);
    });
  });

  describe('time alone, and what a person chose (plan 0301, section 7)', () => {
    const update = (
      lineId: string,
      edit: Partial<UpdateLineRequest>,
      userId = ids.shopper
    ) => lines.update({ userId, lineId, ...edit });

    const reminderOf = (listId: string, lineId: string) =>
      suggestions.reminder({ userId: ids.shopper, listId, lineId });

    it('does not suggest a line for being in every recent trip (test 7)', async () => {
      const flat = await list('Every trip');
      const milk = await line(flat, 'Milk');
      const eggs = await line(flat, 'Eggs', { quantity: 1 });
      const bread = await line(flat, 'Bread', { quantity: 1 });
      const butter = await line(flat, 'Butter');
      // Two purchases too far apart for a time, and two close ones whose time
      // has not come.
      await settled(flat, milk, daysAgo(53));
      await settled(flat, milk, daysAgo(8));
      await settled(flat, butter, daysAgo(9));
      await settled(flat, butter, daysAgo(2));
      for (const days of [22, 15, 8, 2]) {
        await endedTrip(flat, daysAgo(days), [milk, butter, eggs, bread]);
      }

      expect(await read(flat)).toEqual([]);
    });

    it('suggests a line bought twice when the two are less than thirty days apart', async () => {
      const flat = await list('Bought twice');
      const close = await line(flat, 'Ten days apart');
      const far = await line(flat, 'Forty five days apart');
      await settled(flat, close, daysAgo(17));
      await settled(flat, close, daysAgo(7));
      await settled(flat, far, daysAgo(95));
      await settled(flat, far, daysAgo(50));

      expect(await read(flat)).toEqual([
        expect.objectContaining({
          lineId: close,
          periodDays: 10,
          chosen: false,
          daysSinceBought: 7,
        }),
      ]);
    });

    it('suggests chosen days five days early at most', async () => {
      const flat = await list('Long chosen days');
      const early = await line(flat, 'Day 84');
      const due = await line(flat, 'Day 85');
      await settled(flat, early, daysAgo(84));
      await settled(flat, due, daysAgo(85));
      for (const lineId of [early, due]) {
        await update(lineId, { reminder: { days: 90 } });
      }

      expect((await read(flat)).map((row) => row.lineId)).toEqual([due]);
    });

    it('does not suggest a line that is switched off, and does again (test 8)', async () => {
      const flat = await list('Switched off');
      const milk = await line(flat, 'Milk');
      await weekly(flat, milk, 6);

      await update(milk, { reminder: { days: 5, amount: 4 } });
      await update(milk, { reminder: { enabled: false } });
      expect(await read(flat)).toEqual([]);

      // Off kept both values (R6).
      const on = await update(milk, { reminder: { enabled: true } });
      expect(on.reminder).toEqual({ enabled: true, days: 5, amount: 4 });
      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, periodDays: 5, quantity: 4 }),
      ]);
    });

    it('comes with the chosen amount, and with the calculated one again (test 9)', async () => {
      const flat = await list('Amounts');
      const milk = await line(flat, 'Milk');
      for (const days of [20, 13, 6]) {
        await settled(flat, milk, daysAgo(days), { quantity: 2 });
      }

      await update(milk, { reminder: { amount: 5 } });
      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 5 }),
      ]);
      // What was chosen does not change what was calculated.
      expect((await reminderOf(flat, milk)).calculatedAmount).toBe(2);

      await update(milk, { reminder: { amount: null } });
      expect(await read(flat)).toEqual([
        expect.objectContaining({ lineId: milk, quantity: 2 }),
      ]);
    });

    it('puts the most overdue first across chosen and calculated lines (test 10)', async () => {
      const flat = await list('Both kinds');
      // Calculated: 7 less 2, so 1 and 10 days overdue.
      const little = await line(flat, 'Little');
      const more = await line(flat, 'More');
      await weekly(flat, little, 6);
      await weekly(flat, more, 15);
      // Chosen: 14 less 4, so 5 and 390 days overdue, from one purchase.
      const chosen = await line(flat, 'Chosen');
      const longAgo = await line(flat, 'Chosen long ago');
      await settled(flat, chosen, daysAgo(15));
      await settled(flat, longAgo, daysAgo(400));
      // Calculated and past the stop.
      const stopped = await line(flat, 'Stopped');
      await weekly(flat, stopped, 31);
      for (const lineId of [chosen, longAgo]) {
        await update(lineId, { reminder: { days: 14 } });
      }

      expect(
        (await read(flat)).map((row) => [
          row.lineId,
          row.periodDays,
          row.chosen,
        ])
      ).toEqual([
        [longAgo, 14, true],
        [more, 7, false],
        [chosen, 14, true],
        [little, 7, false],
      ]);
    });

    it('answers what it calculated for one line (test 11)', async () => {
      const flat = await list('One line');
      const never = await line(flat, 'Never bought');
      const two = await line(flat, 'Bought twice', { quantity: 3 });
      const rare = await line(flat, 'Bought twice, far apart');
      const three = await line(flat, 'Bought three times');
      const stopped = await line(flat, 'Stopped');
      await settled(flat, two, daysAgo(13));
      await settled(flat, two, daysAgo(6), { quantity: 2 });
      await settled(flat, rare, daysAgo(51));
      await settled(flat, rare, daysAgo(6));
      await weekly(flat, three, 6);
      await weekly(flat, stopped, 31);

      expect(await reminderOf(flat, never)).toEqual({
        lineId: never,
        calculatedDays: null,
        calculatedAmount: null,
        purchases: 0,
        daysSinceBought: null,
        stopped: false,
      });
      // Above zero, and answered all the same.
      expect(await reminderOf(flat, two)).toEqual({
        lineId: two,
        calculatedDays: 7,
        calculatedAmount: 2,
        purchases: 2,
        daysSinceBought: 6,
        stopped: false,
      });
      expect(await reminderOf(flat, rare)).toMatchObject({
        calculatedDays: null,
        purchases: 2,
        stopped: false,
      });
      expect(await reminderOf(flat, three)).toMatchObject({
        calculatedDays: 7,
        purchases: 3,
        stopped: false,
      });
      expect(await reminderOf(flat, stopped)).toMatchObject({
        calculatedDays: 7,
        daysSinceBought: 31,
        stopped: true,
      });
      expect(await read(flat)).not.toContainEqual(
        expect.objectContaining({ lineId: stopped })
      );

      // Chosen days never stop, and the calculated number is still there.
      await update(stopped, { reminder: { days: 20 } });
      expect(await reminderOf(flat, stopped)).toMatchObject({
        calculatedDays: 7,
        stopped: false,
      });
      expect(await read(flat)).toContainEqual(
        expect.objectContaining({ lineId: stopped, chosen: true })
      );
    });

    it('answers for a line a live basket holds', async () => {
      const flat = await list('Held');
      const milk = await line(flat, 'Milk');
      await weekly(flat, milk, 6);
      await source(await basket(BasketStatus.OPEN, daysAgo(0, -1)), flat);

      expect(await read(flat)).toEqual([]);
      expect(await reminderOf(flat, milk)).toMatchObject({ calculatedDays: 7 });
    });

    it('does not find a deleted line or a line of another list, and refuses a stranger', async () => {
      const flat = await list('Flat');
      const other = await list('Other');
      const milk = await line(flat, 'Milk');
      const gone = await line(flat, 'Gone');
      await dataSource.getRepository(ListLine).softDelete({ id: gone });

      await expect(reminderOf(other, milk)).rejects.toThrow('Line not found');
      await expect(reminderOf(flat, gone)).rejects.toThrow('Line not found');
      await expect(
        suggestions.reminder({
          userId: ids.stranger,
          listId: flat,
          lineId: milk,
        })
      ).rejects.toThrow();
    });

    it('is written with WRITE alone and leaves the approval (test 12)', async () => {
      const flat = await list('Shared');
      const milk = await line(flat, 'Milk');
      await grant(flat, ids.reader, [ListPermission.READ]);
      await grant(flat, ids.writer, [
        ListPermission.READ,
        ListPermission.WRITE,
      ]);

      await expect(
        update(milk, { reminder: { days: 14 } }, ids.reader)
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect((await stored(milk)).remindDays).toBeNull();

      emit.mockClear();
      const view = await update(milk, { reminder: { days: 14 } }, ids.writer);

      expect(view.reminder).toEqual({ enabled: true, days: 14, amount: null });
      expect(await stored(milk)).toMatchObject({
        remindDays: 14,
        approvalStatus: LineApprovalStatus.APPROVED,
      });
      // The event everybody on the list hears carries it.
      expect(emit).toHaveBeenCalledWith(
        RealtimeEvent.LineUpdated,
        ids.zone,
        expect.objectContaining({ id: milk, reminder: view.reminder }),
        flat
      );
    });

    it('loses the chosen amount with a change of unit, and keeps the days (test 13)', async () => {
      const flat = await list('Units');
      const milk = await line(flat, 'Milk');
      await update(milk, { reminder: { days: 14, amount: 6 } });

      // The unit it already has is no change.
      await update(milk, { unit: 'UNIT', quantity: 1 });
      expect((await stored(milk)).remindAmount).toBe(6);

      await update(milk, { unit: 'MILLILITER', quantity: 1000 });
      expect(await stored(milk)).toMatchObject({
        remindDays: 14,
        remindAmount: null,
      });

      // On a rename too.
      await update(milk, { reminder: { amount: 500 } });
      await update(milk, { content: 'Oat milk', unit: 'UNIT', quantity: 1 });
      expect(await stored(milk)).toMatchObject({
        content: 'Oat milk',
        remindDays: 14,
        remindAmount: null,
      });
    });

    describe('an amount in the unit the line has now', () => {
      /** Both reads of one line: they never disagree about its amount. */
      async function amounts(listId: string, lineId: string) {
        const [suggested] = await read(listId);
        const reminder = await reminderOf(listId, lineId);
        return {
          suggested: suggested.quantity,
          calculated: reminder.calculatedAmount,
          days: reminder.calculatedDays,
          purchases: reminder.purchases,
        };
      }

      /**
       * Change the unit as a person does, then take the line back to zero.
       * Answers what the pane says in between, while the line asks for
       * `quantity`. The list never suggests a line above zero.
       */
      async function changeUnit(
        listId: string,
        lineId: string,
        unit: LineUnit,
        quantity: number
      ): Promise<number | null> {
        await update(lineId, { unit, quantity });
        expect(await read(listId)).toEqual([]);
        const { calculatedAmount } = await reminderOf(listId, lineId);
        await update(lineId, { quantity: 0 });
        return calculatedAmount;
      }

      it('is what the line asks for from pieces to grams, else the default, until grams are bought', async () => {
        const flat = await list('Pieces to grams');
        const flour = await line(flat, 'Flour');
        for (const days of [20, 13, 6]) {
          await settled(flat, flour, daysAgo(days), { quantity: 2 });
        }
        expect(await changeUnit(flat, flour, 'GRAM', 500)).toBe(500);

        // The purchases in pieces still count for the time.
        expect(await amounts(flat, flour)).toEqual({
          suggested: 25,
          calculated: 25,
          days: 7,
          purchases: 3,
        });

        await settled(flat, flour, daysAgo(5.9), {
          quantity: 750,
          unit: 'GRAM',
        });
        expect(await amounts(flat, flour)).toMatchObject({
          suggested: 750,
          calculated: 750,
          purchases: 3,
        });
      });

      it('is what the line asks for from grams to pieces, else the default, or the newest purchase in pieces', async () => {
        const flat = await list('Grams to pieces');
        const flour = await line(flat, 'Flour');
        await update(flour, { unit: 'GRAM', quantity: 500 });
        for (const days of [20, 13, 6]) {
          await settled(flat, flour, daysAgo(days), {
            quantity: 500,
            unit: 'GRAM',
          });
        }
        expect(await changeUnit(flat, flour, 'UNIT', 4)).toBe(4);

        expect(await amounts(flat, flour)).toEqual({
          suggested: 1,
          calculated: 1,
          days: 7,
          purchases: 3,
        });

        // Older than every purchase in grams, and the newest one in pieces.
        await settled(flat, flour, daysAgo(27), { quantity: 3 });
        expect(await amounts(flat, flour)).toEqual({
          suggested: 3,
          calculated: 3,
          days: 7,
          purchases: 4,
        });
      });

      it('sums the rows in the unit alone when one session holds both', async () => {
        const flat = await list('Mixed session');
        const flour = await line(flat, 'Flour');
        await settled(flat, flour, daysAgo(20), { quantity: 2 });
        await settled(flat, flour, daysAgo(13), { quantity: 2 });
        await settled(flat, flour, daysAgo(6), { quantity: 2 });
        await settled(flat, flour, daysAgo(6, 1), {
          quantity: 500,
          unit: 'GRAM',
        });
        await settled(flat, flour, daysAgo(6, 2), {
          quantity: 250,
          unit: 'GRAM',
        });

        const same = { days: 7, purchases: 3 };
        expect(await amounts(flat, flour)).toEqual({
          suggested: 2,
          calculated: 2,
          ...same,
        });

        // A purchase in grams wins over what the line asks for.
        expect(await changeUnit(flat, flour, 'GRAM', 500)).toBe(750);
        expect(await amounts(flat, flour)).toEqual({
          suggested: 750,
          calculated: 750,
          ...same,
        });
      });
    });

    it('keeps the reminder of the line that survives a merge', async () => {
      const flat = await list('Merged');
      const above = await line(flat, 'Milk');
      const below = await line(flat, 'Leche');
      await dataSource
        .getRepository(ListLine)
        .update({ id: below }, { joinedAt: daysAgo(3) });
      await update(above, { reminder: { days: 9 } });
      await update(below, { reminder: { days: 20, amount: 4 } });

      const view = await lines.merge({
        userId: ids.shopper,
        lineId: above,
        otherLineId: below,
      });

      expect(view.id).toBe(above);
      expect(view.reminder).toEqual({ enabled: true, days: 9, amount: null });
    });
  });

  describe('access (test 12)', () => {
    it('refuses a caller without READ on the list', async () => {
      const flat = await list('Flat');
      const milk = await line(flat, 'Milk');
      await weekly(flat, milk, 6);

      await expect(
        suggestions.list({ userId: ids.stranger, listId: flat })
      ).rejects.toThrow();
    });
  });
});
