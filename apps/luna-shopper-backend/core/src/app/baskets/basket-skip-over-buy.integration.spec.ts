import {
  BasketKind,
  BasketRowState,
  BasketStatus,
  LineApprovalStatus,
  LineChangeKind,
  ListPermission,
  MembershipStatus,
  ParticipantKind,
  RealtimeEvent,
  SettlementOutcome,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource, In, IsNull, type QueryRunner } from 'typeorm';
import { LineClaimService } from '../baskets/line-claim.service';
import {
  Basket,
  BasketLineSkip,
  BasketParticipant,
  BasketSource,
  CORE_ENTITIES,
  LineSettlement,
  ListLine,
  ListLineChange,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineChangeRecorder } from '../lists/changes/line-change.recorder';
import { BasketAnnouncer } from './basket-announcer.service';
import { fakeCoreConfig } from './basket-config.fake';
import { BasketCoverageService } from './basket-coverage.service';
import { BasketPatchReader } from './basket-patch.reader';
import { BasketReadService } from './basket-read.service';
import { BasketRedaction } from './basket-redaction';
import { BasketRowResolver } from './basket-row-resolver';
import { BasketSettleService } from './basket-settle.service';
import { BasketSkipService } from './basket-skip.service';
import { BasketWriteContext } from './basket-write.context';
import { fakeBasketMarks } from './changes/basket-marks.fake';

/**
 * "Not today" and "they had none" over a buy, whoever on the basket made it
 * (plan 0282).
 *
 * Against Postgres, because the rules are the trip's scope, who a settlement
 * names, a skip that a revert brings back to life and one transaction for the
 * whole write. None of those is a fact about a spy.
 */
describeIntegration(
  'not today or they had none over a buy (real Postgres)',
  () => {
    let dataSource: DataSource;
    let skipService: BasketSkipService;
    let settleService: BasketSettleService;
    let read: BasketReadService;

    const ids = { zone: '', shopper: randomUUID() };
    let position = 0;

    /** Every event the writes emit, in order. */
    const emitted: { event: string; payload: unknown }[] = [];
    /**
     * A test sets this to read the database at the moment an event is emitted,
     * through {@link probeRunner}: a connection of its own, open before the
     * write starts, so the read is sent at the emit and sees only what was
     * committed by then.
     */
    let probe: ((event: string, payload: unknown) => Promise<unknown>) | null =
      null;
    const probed: Promise<unknown>[] = [];
    const record = (event: string, payload: unknown) => {
      emitted.push({ event, payload });
      if (probe) {
        probed.push(probe(event, payload));
      }
    };
    const events = {
      emit: (event: string, _zoneId: string, payload: unknown) =>
        record(event, payload),
      emitTo: (event: string, _audience: unknown, payload: unknown) =>
        record(event, payload),
      emitToUsers: (event: string, _users: string[], payload: unknown) =>
        record(event, payload),
    };
    let probeRunner: QueryRunner;

    beforeAll(async () => {
      dataSource = new DataSource({
        type: 'postgres',
        url: requiredEnv('CORE_DB_URL'),
        entities: CORE_ENTITIES,
        synchronize: false,
      });
      await dataSource.initialize();
      probeRunner = dataSource.createQueryRunner();
      await probeRunner.connect();

      const baskets = dataSource.getRepository(Basket);
      const coverage = new BasketCoverageService(baskets);
      const announcer = new BasketAnnouncer(
        coverage,
        events as unknown as CoreEventsPublisher,
        new BasketPatchReader(baskets, fakeCoreConfig())
      );
      const resolver = new BasketRowResolver(baskets, fakeCoreConfig());
      const sharing = {
        writableAmong: async (_userId: string, listIds: readonly string[]) =>
          new Set(listIds),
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
      const listAccess = {
        permissionsAmong: async (_userId: string, listIds: readonly string[]) =>
          new Map(
            listIds.map((listId) => [
              listId,
              new Set([
                ListPermission.READ,
                ListPermission.WRITE,
                ListPermission.DECIDE,
                ListPermission.MANAGE,
              ]),
            ])
          ),
      } as never;
      read = new BasketReadService(
        baskets,
        coverage,
        sharing,
        listAccess,
        { order: async <T>(_userId: string, rows: T[]) => rows } as never,
        fakeBasketMarks(),
        fakeCoreConfig()
      );
      const context = new BasketWriteContext(
        baskets,
        coverage,
        sharing,
        resolver,
        read,
        announcer
      );
      const claims = new LineClaimService(
        dataSource,
        events as never,
        fakeCoreConfig()
      );
      skipService = new BasketSkipService(
        dataSource,
        context,
        claims,
        events as never,
        new LineChangeRecorder()
      );
      settleService = new BasketSettleService(
        dataSource,
        baskets,
        context,
        claims,
        events as never,
        new LineChangeRecorder()
      );

      const zones = dataSource.getRepository(Zone);
      const zone = await zones.save(
        zones.create({
          name: 'Skip over a buy',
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
      probe = null;
      probed.length = 0;
    });

    afterAll(async () => {
      await probeRunner?.release();
      if (ids.zone) {
        await dataSource.getRepository(Zone).delete({ id: ids.zone });
      }
      await dataSource?.destroy();
    });

    // --- fixtures -------------------------------------------------------------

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

    async function basket(
      kind: BasketKind,
      ...listIds: string[]
    ): Promise<{ basket: Basket; participantId: string }> {
      const repo = dataSource.getRepository(Basket);
      const saved = await repo.save(
        repo.create({
          ownerUserId: ids.shopper,
          kind,
          name: kind === BasketKind.LIVE ? null : 'Saturday',
          status: BasketStatus.OPEN,
          generatedAt: new Date(),
          idempotencyKey: null,
        })
      );
      if (kind === BasketKind.GENERATED) {
        const sources = dataSource.getRepository(BasketSource);
        for (const listId of listIds) {
          await sources.save(
            sources.create({ basketId: saved.id, zoneId: ids.zone, listId })
          );
        }
      }
      const participants = dataSource.getRepository(BasketParticipant);
      const owner = await participants.save(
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
          expiresAt: null,
        })
      );
      return { basket: saved, participantId: owner.id };
    }

    /** A guest on the basket, a second person shopping the same trip. */
    async function guest(basketId: string, number = 1): Promise<string> {
      const participants = dataSource.getRepository(BasketParticipant);
      const saved = await participants.save(
        participants.create({
          basketId,
          shareLinkId: null,
          kind: ParticipantKind.GUEST,
          userId: null,
          displayName: `Guest ${number}`,
          username: null,
          guestNumber: number,
          sessionSecretHash: randomUUID(),
          userAgent: null,
          joinedAt: new Date(),
          lastSeenAt: new Date(),
          revokedAt: null,
          expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000),
        })
      );
      return saved.id;
    }

    const buy = (
      basketId: string,
      participantId: string,
      row: ListLine,
      quantity: number,
      from: number
    ) =>
      settleService.settle({
        basketId,
        participantId,
        rowKey: row.id,
        lineIds: [row.id],
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
        quantity,
        from,
      });

    /** Until a basket patch is among the emitted events. */
    async function patchSent(): Promise<void> {
      const deadline = Date.now() + 5000;
      while (
        !emitted.some(
          (entry) => entry.event === RealtimeEvent.BasketLinesChanged
        )
      ) {
        if (Date.now() > deadline) {
          throw new Error('The basket patch of the buy was never sent.');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    async function rowOf(held: Basket, rowKey: string) {
      const fresh = await dataSource
        .getRepository(Basket)
        .findOneByOrFail({ id: held.id });
      const listIds = (
        await new BasketCoverageService(
          dataSource.getRepository(Basket)
        ).listsOf(fresh)
      ).map((row) => row.listId);
      const { rows } = await read.rowsOf(
        fresh,
        listIds,
        BasketRedaction.unredacted(listIds)
      );
      return rows.find((candidate) =>
        candidate.entries.some((entry) => entry.lineId === rowKey)
      );
    }

    const skipsOf = (basketId: string) =>
      dataSource
        .getRepository(BasketLineSkip)
        .find({ where: { basketId }, order: { skippedAt: 'ASC', id: 'ASC' } });

    const settlementsOf = (lineId: string) =>
      dataSource
        .getRepository(LineSettlement)
        .find({ where: { lineId }, order: { settledAt: 'ASC', id: 'ASC' } });

    const quantityOf = async (lineId: string) =>
      (await dataSource.getRepository(ListLine).findOneByOrFail({ id: lineId }))
        .quantity;

    /** What a refused write must leave: the same rows, the same line. */
    async function snapshot(basketId: string, lineId: string) {
      return {
        quantity: await quantityOf(lineId),
        settlements: (await settlementsOf(lineId)).map((row) => ({
          id: row.id,
          revertedAt: row.revertedAt,
        })),
        skips: (await skipsOf(basketId)).map((row) => ({
          id: row.id,
          revertedAt: row.revertedAt,
        })),
      };
    }

    // --- reads through the probe's own connection ------------------------------

    async function settlementRevertedAt(id: string): Promise<Date | null> {
      const [found] = (await probeRunner.query(
        `SELECT "revertedAt" FROM "line_settlements" WHERE id = $1::uuid`,
        [id]
      )) as { revertedAt: Date | null }[];
      return found.revertedAt;
    }

    async function standingSkipCount(
      basketId: string,
      lineId: string
    ): Promise<number> {
      const [found] = (await probeRunner.query(
        `SELECT count(*)::int AS "count" FROM "basket_line_skips"
          WHERE "basketId" = $1::uuid AND "lineId" = $2::uuid
            AND "revertedAt" IS NULL`,
        [basketId, lineId]
      )) as { count: number }[];
      return found.count;
    }

    async function standingOutcomes(lineId: string): Promise<string[]> {
      const rows = (await probeRunner.query(
        `SELECT "outcome" FROM "line_settlements"
          WHERE "lineId" = $1::uuid AND "revertedAt" IS NULL
          ORDER BY "settledAt", id`,
        [lineId]
      )) as { outcome: string }[];
      return rows.map((row) => row.outcome);
    }

    // --- not today over a buy ---------------------------------------------------

    describe('not today over the caller’s own buy', () => {
      it('takes the buy back and skips, and an unskip then reads wanted', async () => {
        const listId = await list('Skip over buy');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Milk', 2);
        await buy(held.id, participantId, row, 2, 2);
        expect((await rowOf(held, row.id))?.state).toBe(BasketRowState.DONE);

        const result = await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 2,
        });

        expect(result.entries[0].state).toBe(BasketRowState.SKIPPED);
        expect(result.entries[0].bought).toBe(0);
        expect(result.entries[0].left).toBe(2);
        const after = await rowOf(held, row.id);
        expect(after?.state).toBe(BasketRowState.SKIPPED);
        expect(after?.bought).toBe(0);
        expect(await quantityOf(row.id)).toBe(2);
        const [settlement] = await settlementsOf(row.id);
        expect(settlement.revertedAt).not.toBeNull();
        expect(settlement.revertedByParticipantId).toBe(participantId);

        await skipService.unskip({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
        });
        expect((await rowOf(held, row.id))?.state).toBe(BasketRowState.WANTED);
      });

      it('marks an older skip under the buy taken back and starts a new one at the press', async () => {
        const listId = await list('Older skip');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Bread', 2);
        await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
        });
        const [older] = await skipsOf(held.id);
        // Three hours ago, by the database's clock.
        await dataSource.query(
          `UPDATE "basket_line_skips"
           SET "skippedAt" = now() - interval '3 hours'
         WHERE id = $1::uuid`,
          [older.id]
        );
        // The buy ends the skip.
        await buy(held.id, participantId, row, 2, 2);

        const press = Date.now();
        await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 2,
        });

        const skips = await skipsOf(held.id);
        expect(skips).toHaveLength(2);
        const [old, fresh] = skips;
        expect(old.id).toBe(older.id);
        expect(old.revertedAt).not.toBeNull();
        expect(old.revertedByParticipantId).toBe(participantId);
        expect(fresh.revertedAt).toBeNull();
        expect(fresh.skippedByParticipantId).toBe(participantId);
        expect(Math.abs(fresh.skippedAt.getTime() - press)).toBeLessThan(
          60_000
        );
        expect((await rowOf(held, row.id))?.state).toBe(BasketRowState.SKIPPED);
      });

      it('lets a guest take back the guest’s own buy', async () => {
        const listId = await list('Guest buy');
        const { basket: held } = await basket(BasketKind.GENERATED, listId);
        const marta = await guest(held.id);
        const row = await line(listId, 'Eggs', 1);
        await buy(held.id, marta, row, 1, 1);

        const result = await skipService.skip({
          basketId: held.id,
          participantId: marta,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 1,
        });

        expect(result.entries[0].state).toBe(BasketRowState.SKIPPED);
        const [settlement] = await settlementsOf(row.id);
        expect(settlement.revertedByParticipantId).toBe(marta);
        const [skip] = await skipsOf(held.id);
        expect(skip.skippedByParticipantId).toBe(marta);
      });

      it('on a row of two lines on two lists, raises each, records each once and skips each afresh', async () => {
        const flat = await list('Two lists flat');
        const parents = await list('Two lists parents');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          flat,
          parents
        );
        const first = await line(flat, 'Yogurt', 2);
        const second = await line(parents, 'Yogurt', 1);
        const lineIds = [first.id, second.id];
        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: first.id,
          lineIds,
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 3,
          from: 3,
        });
        expect(await quantityOf(first.id)).toBe(0);
        expect(await quantityOf(second.id)).toBe(0);

        await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: first.id,
          lineIds,
          bought: 3,
        });

        expect(await quantityOf(first.id)).toBe(2);
        expect(await quantityOf(second.id)).toBe(1);
        const changes = await dataSource.getRepository(ListLineChange).find({
          where: { lineId: In(lineIds), kind: LineChangeKind.BUY_REVERTED },
        });
        expect(changes.map((change) => change.lineId).sort()).toEqual(
          [...lineIds].sort()
        );
        const skips = await skipsOf(held.id);
        expect(skips.map((skip) => skip.lineId).sort()).toEqual(
          [...lineIds].sort()
        );
        expect(skips.every((skip) => skip.revertedAt === null)).toBe(true);
        expect((await rowOf(held, first.id))?.state).toBe(
          BasketRowState.SKIPPED
        );
      });

      it('announces the taken back line before the skip, all after the commit', async () => {
        const listId = await list('Announce skip');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Rice', 2);
        await buy(held.id, participantId, row, 2, 2);
        // The buy answers before its own basket patch is read and sent. Wait for
        // that patch, or it lands among the events of the skip.
        await patchSent();
        emitted.length = 0;
        // What another connection sees as the taken back line is announced:
        // the buy already marked and the fresh skip already there, so the
        // whole write was committed before anyone heard of it.
        probe = async (event, payload) =>
          event === RealtimeEvent.LineSettled
            ? {
                buy: await settlementRevertedAt(
                  (payload as { settlement: { id: string } }).settlement.id
                ),
                skips: await standingSkipCount(held.id, row.id),
              }
            : null;

        await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 2,
        });
        // The basket patch and the claim are read after the commit and land
        // later; let them.
        await new Promise((resolve) => setTimeout(resolve, 200));

        const names = emitted.map((entry) => entry.event);
        const settled = names.indexOf(RealtimeEvent.LineSettled);
        expect(settled).toBe(0);
        expect(
          names.filter((name) => name === RealtimeEvent.LineSettled)
        ).toEqual([RealtimeEvent.LineSettled]);
        const payload = emitted[0].payload as {
          line: { quantity: number };
          settlement: { outcome: string; revertedAt: string | null };
        };
        expect(payload.settlement.outcome).toBe(SettlementOutcome.BOUGHT);
        expect(payload.settlement.revertedAt).not.toBeNull();
        expect(payload.line.quantity).toBe(2);
        expect(names.slice(1)).toContain(RealtimeEvent.BasketLinesChanged);
        const [seen] = (await Promise.all(probed)) as {
          buy: Date | null;
          skips: number;
        }[];
        expect(seen.buy).not.toBeNull();
        expect(seen.skips).toBe(1);
      });
    });

    // --- they had none over a buy -----------------------------------------------

    describe('they had none over the caller’s own buy', () => {
      it('takes the buy back and closes the row', async () => {
        const listId = await list('Close over buy');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Butter', 2);
        await buy(held.id, participantId, row, 2, 2);
        emitted.length = 0;
        // What another connection sees at each settled event: the buy already
        // marked and the close already written, from the first event on.
        probe = async (event) =>
          event === RealtimeEvent.LineSettled ? standingOutcomes(row.id) : null;

        const result = await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 0,
          bought: 2,
        });

        expect(result.entries[0].state).toBe(BasketRowState.NOT_AVAILABLE);
        expect(result.entries[0].bought).toBe(0);
        const after = await rowOf(held, row.id);
        expect(after?.state).toBe(BasketRowState.NOT_AVAILABLE);
        expect(after?.bought).toBe(0);
        expect(await quantityOf(row.id)).toBe(2);
        const [bought, close] = await settlementsOf(row.id);
        expect(bought.outcome).toBe(SettlementOutcome.BOUGHT);
        expect(bought.revertedAt).not.toBeNull();
        expect(close.outcome).toBe(SettlementOutcome.NOT_AVAILABLE);
        expect(close.revertedAt).toBeNull();
        expect(close.quantity).toBe(0);

        // The taken back buy is heard first, then the close.
        const settled = emitted
          .filter((entry) => entry.event === RealtimeEvent.LineSettled)
          .map(
            (entry) =>
              (entry.payload as { settlement: { outcome: string } }).settlement
                .outcome
          );
        expect(settled).toEqual([
          SettlementOutcome.BOUGHT,
          SettlementOutcome.NOT_AVAILABLE,
        ]);
        const seen = (await Promise.all(probed)).filter(
          (entry) => entry !== null
        );
        expect(seen).toEqual([
          [SettlementOutcome.NOT_AVAILABLE],
          [SettlementOutcome.NOT_AVAILABLE],
        ]);
      });
    });

    // --- over a buy somebody else made -------------------------------------------

    // Anyone live on the basket, guests included, takes back any buy made
    // through it, whoever made it (owner, 2026-12-04), as the plain revert
    // does. A buy made through another basket stays out of reach.
    describe('over a buy somebody else made', () => {
      it('not today takes back the guest’s buy for the owner and skips', async () => {
        const listId = await list('Other buyer skip');
        const { basket: held, participantId: ana } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const ben = await guest(held.id);
        const row = await line(listId, 'Tea', 1);
        await buy(held.id, ben, row, 1, 1);

        const result = await skipService.skip({
          basketId: held.id,
          participantId: ana,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 1,
        });

        expect(result.entries[0].state).toBe(BasketRowState.SKIPPED);
        expect(await quantityOf(row.id)).toBe(1);
        const [settlement] = await settlementsOf(row.id);
        expect(settlement.settledByParticipantId).toBe(ben);
        expect(settlement.revertedAt).not.toBeNull();
        expect(settlement.revertedByParticipantId).toBe(ana);
        const [skip] = await skipsOf(held.id);
        expect(skip.skippedByParticipantId).toBe(ana);
        expect((await rowOf(held, row.id))?.state).toBe(BasketRowState.SKIPPED);
      });

      it('a guest takes back the owner’s buy with not today', async () => {
        const listId = await list('Guest over owner');
        const { basket: held, participantId: ana } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const ben = await guest(held.id);
        const row = await line(listId, 'Oats', 2);
        await buy(held.id, ana, row, 2, 2);

        await skipService.skip({
          basketId: held.id,
          participantId: ben,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 2,
        });

        expect(await quantityOf(row.id)).toBe(2);
        const [settlement] = await settlementsOf(row.id);
        expect(settlement.settledByParticipantId).toBe(ana);
        expect(settlement.revertedByParticipantId).toBe(ben);
        const [skip] = await skipsOf(held.id);
        expect(skip.skippedByParticipantId).toBe(ben);
        expect((await rowOf(held, row.id))?.state).toBe(BasketRowState.SKIPPED);
      });

      it('they had none takes back the owner’s buy for a guest and closes', async () => {
        const listId = await list('Other buyer close');
        const { basket: held, participantId: ana } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const ben = await guest(held.id);
        const row = await line(listId, 'Cocoa', 2);
        await buy(held.id, ana, row, 2, 2);

        const result = await settleService.settle({
          basketId: held.id,
          participantId: ben,
          rowKey: row.id,
          lineIds: [row.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 0,
          bought: 2,
        });

        expect(result.entries[0].state).toBe(BasketRowState.NOT_AVAILABLE);
        expect(await quantityOf(row.id)).toBe(2);
        const [bought, close] = await settlementsOf(row.id);
        expect(bought.settledByParticipantId).toBe(ana);
        expect(bought.revertedAt).not.toBeNull();
        expect(bought.revertedByParticipantId).toBe(ben);
        expect(close.outcome).toBe(SettlementOutcome.NOT_AVAILABLE);
        expect(close.revertedAt).toBeNull();
        expect(close.settledByParticipantId).toBe(ben);
        expect((await rowOf(held, row.id))?.state).toBe(
          BasketRowState.NOT_AVAILABLE
        );
      });

      it('takes back a row bought by both, with not today and with they had none', async () => {
        const listId = await list('Both bought');
        const { basket: held, participantId: ana } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const ben = await guest(held.id);
        const skipped = await line(listId, 'Coffee', 2);
        await buy(held.id, ana, skipped, 1, 2);
        await buy(held.id, ben, skipped, 1, 1);
        const closed = await line(listId, 'Capers', 2);
        await buy(held.id, ana, closed, 1, 2);
        await buy(held.id, ben, closed, 1, 1);

        await skipService.skip({
          basketId: held.id,
          participantId: ben,
          rowKey: skipped.id,
          lineIds: [skipped.id],
          bought: 2,
        });
        await settleService.settle({
          basketId: held.id,
          participantId: ana,
          rowKey: closed.id,
          lineIds: [closed.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 0,
          bought: 2,
        });

        expect(await quantityOf(skipped.id)).toBe(2);
        const skippedBuys = await settlementsOf(skipped.id);
        expect(skippedBuys).toHaveLength(2);
        expect(
          skippedBuys.map((settlement) => settlement.revertedByParticipantId)
        ).toEqual([ben, ben]);
        expect((await rowOf(held, skipped.id))?.state).toBe(
          BasketRowState.SKIPPED
        );

        expect(await quantityOf(closed.id)).toBe(2);
        const closedBuys = (await settlementsOf(closed.id)).filter(
          (settlement) => settlement.outcome === SettlementOutcome.BOUGHT
        );
        expect(closedBuys).toHaveLength(2);
        expect(
          closedBuys.map((settlement) => settlement.revertedByParticipantId)
        ).toEqual([ana, ana]);
        expect((await rowOf(held, closed.id))?.state).toBe(
          BasketRowState.NOT_AVAILABLE
        );
      });

      it('takes back this basket’s buy and leaves another basket’s buy on the same line standing', async () => {
        const listId = await list('Two baskets');
        const { basket: mine, participantId: ana } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const ben = await guest(mine.id);
        const { basket: theirs, participantId: them } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Lentils', 2);
        await buy(mine.id, ana, row, 1, 2);
        await buy(theirs.id, them, row, 1, 1);

        await skipService.skip({
          basketId: mine.id,
          participantId: ben,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 1,
        });

        expect(await quantityOf(row.id)).toBe(1);
        const after = await settlementsOf(row.id);
        const ours = after.find(
          (settlement) => settlement.basketId === mine.id
        );
        const other = after.find(
          (settlement) => settlement.basketId === theirs.id
        );
        expect(ours?.revertedByParticipantId).toBe(ben);
        expect(other?.revertedAt).toBeNull();
        expect(other?.revertedByParticipantId).toBeNull();
      });
    });

    // --- refusals ---------------------------------------------------------------

    describe('what is refused, and leaves everything as it was', () => {
      it('refuses a skip with bought on a row closed through another basket', async () => {
        const listId = await list('Closed elsewhere');
        const { basket: mine, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const { basket: theirs, participantId: them } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Capers', 1);
        await settleService.settle({
          basketId: theirs.id,
          participantId: them,
          rowKey: row.id,
          lineIds: [row.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 1,
        });
        const before = await snapshot(theirs.id, row.id);
        const mineBefore = await skipsOf(mine.id);

        await expect(
          skipService.skip({
            basketId: mine.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });
        expect(await snapshot(theirs.id, row.id)).toEqual(before);
        expect(await skipsOf(mine.id)).toEqual(mineBefore);
      });

      it('refuses a bought that no longer matches, and one on a row with units left', async () => {
        const listId = await list('Stale bought');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Salt', 2);
        await buy(held.id, participantId, row, 2, 2);
        const before = await snapshot(held.id, row.id);

        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            bought: 1,
          })
        ).rejects.toMatchObject({
          code: 'stale_quantity',
          // The current numbers: nothing left, two bought.
          messageArgs: { current: 0, bought: 2 },
        });
        await expect(
          settleService.settle({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            outcome: SettlementOutcome.NOT_AVAILABLE,
            unit: 'UNIT',
            from: 0,
            bought: 3,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });
        expect(await snapshot(held.id, row.id)).toEqual(before);

        const partly = await line(listId, 'Pepper', 3);
        await buy(held.id, participantId, partly, 1, 3);
        const partlyBefore = await snapshot(held.id, partly.id);
        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: partly.id,
            lineIds: [partly.id],
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });
        await expect(
          settleService.settle({
            basketId: held.id,
            participantId,
            rowKey: partly.id,
            lineIds: [partly.id],
            outcome: SettlementOutcome.NOT_AVAILABLE,
            unit: 'UNIT',
            from: 2,
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });
        expect(await snapshot(held.id, partly.id)).toEqual(partlyBefore);
      });

      it('refuses a lineIds that does not include the row key', async () => {
        const listId = await list('Row key');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Jam', 1);
        const other = await line(listId, 'Honey', 1);
        await buy(held.id, participantId, row, 1, 1);

        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: other.id,
            lineIds: [row.id],
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'validation_failed' });
      });

      it('refuses a row bought only above the ask', async () => {
        const listId = await list('Above the ask');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Flour', 0);
        // Two units bought on a line that asked for none: none met the ask, so
        // taking them back gives the line nothing (plan 0274).
        await dataSource.query(
          `INSERT INTO "line_settlements"
           ("lineId", "listId", "outcome", "quantity", "applied",
            "settledByParticipantId", "settledAt", "basketId")
         VALUES ($1::uuid, $2::uuid, 'BOUGHT', 2, 0, $3::uuid, now(), $4::uuid)`,
          [row.id, listId, participantId, held.id]
        );
        expect((await rowOf(held, row.id))?.bought).toBe(2);
        const before = await snapshot(held.id, row.id);

        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            bought: 2,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });
        // Without `bought`, today's message.
        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
          })
        ).rejects.toMatchObject({ code: 'conflict' });
        expect(await snapshot(held.id, row.id)).toEqual(before);
      });

      it('never takes back a buy made through another basket', async () => {
        const listId = await list('Other basket');
        const { basket: mine, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const { basket: theirs, participantId: them } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Olives', 1);
        await buy(theirs.id, them, row, 1, 1);
        const before = await snapshot(theirs.id, row.id);

        // The buy is the other basket's, so this basket counts none of it and
        // the units the client named are not this trip's to take back.
        await expect(
          skipService.skip({
            basketId: mine.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });
        expect(await snapshot(theirs.id, row.id)).toEqual(before);
      });

      it('refuses both on a finished trip', async () => {
        const listId = await list('Finished trip');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Sugar', 1);
        await buy(held.id, participantId, row, 1, 1);
        await dataSource
          .getRepository(Basket)
          .update(held.id, { status: BasketStatus.FINISHED });

        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'basket_finished' });
        await expect(
          settleService.settle({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            outcome: SettlementOutcome.NOT_AVAILABLE,
            unit: 'UNIT',
            from: 0,
            bought: 1,
          })
        ).rejects.toMatchObject({ code: 'basket_finished' });
      });
    });

    // --- a LIVE basket's trip ---------------------------------------------------

    describe('a LIVE basket', () => {
      it('counts only this session, and leaves the older session’s buy standing', async () => {
        const listId = await list('Live session');
        const { basket: held, participantId } = await basket(
          BasketKind.LIVE,
          listId
        );
        const row = await line(listId, 'Cheese', 2);
        // A buy from two days ago, a session that is over.
        await dataSource.query(
          `INSERT INTO "line_settlements"
           ("lineId", "listId", "outcome", "quantity", "applied",
            "settledByParticipantId", "settledAt", "basketId")
         VALUES ($1::uuid, $2::uuid, 'BOUGHT', 1, 1, $3::uuid,
                 now() - interval '2 days', $4::uuid)`,
          [row.id, listId, participantId, held.id]
        );
        await buy(held.id, participantId, row, 2, 2);
        expect((await rowOf(held, row.id))?.bought).toBe(2);

        // A client that counted the older session drew three, and is stale.
        await expect(
          skipService.skip({
            basketId: held.id,
            participantId,
            rowKey: row.id,
            lineIds: [row.id],
            bought: 3,
          })
        ).rejects.toMatchObject({ code: 'stale_quantity' });

        await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
          bought: 2,
        });
        const settlements = await settlementsOf(row.id);
        expect(settlements.map((entry) => entry.revertedAt === null)).toEqual([
          true,
          false,
        ]);
        expect(await quantityOf(row.id)).toBe(2);
      });
    });

    // --- without bought ---------------------------------------------------------

    describe('without bought', () => {
      it('skips as before, and a second skip changes nothing', async () => {
        const listId = await list('Plain skip');
        const { basket: held, participantId } = await basket(
          BasketKind.GENERATED,
          listId
        );
        const row = await line(listId, 'Lemons', 3);
        await buy(held.id, participantId, row, 1, 3);
        const req = {
          basketId: held.id,
          participantId,
          rowKey: row.id,
          lineIds: [row.id],
        };

        await skipService.skip(req);
        const first = await skipsOf(held.id);
        await skipService.skip(req);
        expect(await skipsOf(held.id)).toEqual(first);
        // The part bought stays (item 8).
        expect((await settlementsOf(row.id))[0].revertedAt).toBeNull();
        expect(await quantityOf(row.id)).toBe(2);
      });
    });
  }
);
