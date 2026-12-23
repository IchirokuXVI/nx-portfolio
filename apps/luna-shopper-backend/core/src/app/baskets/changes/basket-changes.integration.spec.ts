import {
  BASKET_CHANGE_LIMITS,
  BasketKind,
  BasketRowMark,
  BasketRowState,
  BasketStatus,
  LineApprovalStatus,
  LineChangeKind,
  ListPermission,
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
import { CoreAuditService } from '../../audit/core-audit.service';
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
} from '../../entities';
import { LineChangeRecorder } from '../../lists/changes/line-change.recorder';
import { ListLineChangeSweepService } from '../../lists/changes/list-line-change-sweep.service';
import { LineMergeService } from '../../lists/line-merge.service';
import { LineService } from '../../lists/line.service';
import { ListAccessService } from '../../lists/list-access.service';
import { ZoneAuthzService } from '../../zones/zone-authz.service';
import { fakeBasketAnnouncer } from '../basket-announcer.fake';
import { CHANGE_MARK_WINDOW_MS, fakeCoreConfig } from '../basket-config.fake';
import { BasketCoverageService } from '../basket-coverage.service';
import { BasketReadService } from '../basket-read.service';
import { BasketRedaction } from '../basket-redaction';
import { BasketRevertService } from '../basket-revert.service';
import { BasketRowResolver } from '../basket-row-resolver';
import { BasketSettleService } from '../basket-settle.service';
import { BasketSkipService } from '../basket-skip.service';
import { BASKET_TRIP_ROWS_FREEZE_SQL } from '../basket-trip-rows.sql';
import { BasketWriteContext } from '../basket-write.context';
import { fakeLineClaims } from '../line-claims.fake';
import { fakeOwnerListAccess } from '../list-access.fake';
import { BasketChangesService } from './basket-changes.service';
import { BasketMarksReader } from './basket-marks.reader';

/**
 * Plan 0139 gave this service a basket announcer. Every write here is asserted
 * through the events it publishes, and the announcement is not one of them: it
 * is a nudge the basket rooms hear, tested in `basket-announcer.spec.ts`.
 */
const announcer = fakeBasketAnnouncer();

/**
 * What one viewer is told has changed, against real Postgres (plan 0138, section
 * 13, tests 5 to 15).
 *
 * **Every rule here is a comparison of database times**, which is the reason none
 * of it can be asserted anywhere else: whether a change is unseen, whether an
 * acknowledged one is still lingering, whether a row is old enough to sweep. The
 * clock is moved by writing `ackedAt` and `createdAt`, never by waiting and never
 * by faking a timer, because the values under test are `now()` inside a statement.
 *
 * The changes are seeded with `INSERT` rather than by driving writes. What each
 * write records is `line-change.integration.spec.ts`; this file is about what a
 * reader is then told, and seeding the rows is what lets it put one three weeks in
 * the past. The cases named "written by LineService" are the exception: they
 * prove that the rows a rename, a merge and a category edit really write are the
 * ones the marks read (plan 0297).
 */
describeIntegration(
  'what changed, as one viewer reads it (real Postgres)',
  () => {
    let dataSource: DataSource;
    let read: BasketReadService;
    let changes: BasketChangesService;
    let marks: BasketMarksReader;
    let settleService: BasketSettleService;
    let revertService: BasketRevertService;
    let skipService: BasketSkipService;
    let lineService: LineService;

    const ids = {
      zone: '',
      membership: '',
      owner: randomUUID(),
      other: randomUUID(),
    };
    let position = 0;

    /** Which lists a reader is told about, rewritten per test. */
    let writable: Set<string> = new Set();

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
      marks = new BasketMarksReader(
        dataSource.getRepository(ListLineChange),
        fakeCoreConfig()
      );

      // The three methods the read and the context ask of sharing. `writable` is
      // per test, because the redaction is what tests 13 asserts.
      const sharing = {
        writableAmong: async (_userId: string, listIds: readonly string[]) =>
          new Set(listIds.filter((listId) => writable.has(listId))),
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

      // The owner owns the zone and every basket here, so holds all four on
      // each list; nobody else holds a grant (plans 0131 and 0281).
      const listAccess = fakeOwnerListAccess(new Set([ids.owner])) as never;

      read = new BasketReadService(
        baskets,
        coverage,
        sharing,
        listAccess,
        { order: async <T>(_userId: string, rows: T[]) => rows } as never,
        marks,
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
      changes = new BasketChangesService(
        dataSource.getRepository(ListLineChange),
        context,
        read,
        marks
      );

      const claims = {
        claimsOf: async () => new Map(),
        claimOf: async () => ({ claimed: false, claimedByUserId: null }),
        announceReleased: async () => undefined,
        announce: () => undefined,
      } as never;
      const events = {
        emit: () => undefined,
        emitTo: () => undefined,
      } as never;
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
      skipService = new BasketSkipService(
        dataSource,
        context,
        claims,
        events,
        new LineChangeRecorder()
      );

      lineService = new LineService(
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
        fakeLineClaims().service,
        events,
        new CoreAuditService(dataSource),
        new LineMergeService(new LineChangeRecorder()),
        new LineChangeRecorder(),
        announcer
      );

      const zones = dataSource.getRepository(Zone);
      const zone = await zones.save(
        zones.create({
          name: 'Basket changes',
          status: ZoneStatus.ACTIVE,
          ownerUserId: ids.owner,
          config: {},
        })
      );
      ids.zone = zone.id;
      const memberships = dataSource.getRepository(ZoneMembership);
      await memberships.save(
        memberships.create({
          zoneId: zone.id,
          userId: ids.owner,
          username: 'Owner',
          role: ZoneRole.OWNER,
          status: MembershipStatus.APPROVED,
        })
      );
      // The other person of the household, who writes what the owner then reads.
      ids.membership = (
        await memberships.save(
          memberships.create({
            zoneId: zone.id,
            userId: ids.other,
            username: 'Other',
            role: ZoneRole.MEMBER,
            status: MembershipStatus.APPROVED,
          })
        )
      ).id;
    });

    afterAll(async () => {
      if (ids.zone) {
        await dataSource.getRepository(Zone).delete({ id: ids.zone });
      }
      await dataSource?.destroy();
    });

    // --- fixtures -------------------------------------------------------------

    async function list(name: string): Promise<string> {
      const repo = dataSource.getRepository(ShoppingList);
      const saved = await repo.save(
        repo.create({ zoneId: ids.zone, name, createdByUserId: ids.owner })
      );
      writable = new Set([...writable, saved.id]);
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
          createdByUserId: ids.owner,
          approvalStatus: LineApprovalStatus.APPROVED,
        })
      );
    }

    /**
     * A basket covering the named lists, with the owner's participant row.
     *
     * `joinedAt` and `generatedAt` are both arguments, because where a viewer
     * **starts** is the later of the two and test 5 is about exactly that.
     */
    async function basket(
      listIds: string[],
      options: {
        generatedAt?: Date;
        joinedAt?: Date;
        userId?: string | null;
        kind?: ParticipantKind;
      } = {}
    ): Promise<{ basket: Basket; participantId: string }> {
      const repo = dataSource.getRepository(Basket);
      const saved = await repo.save(
        repo.create({
          ownerUserId: ids.owner,
          kind: BasketKind.GENERATED,
          name: 'Saturday',
          status: BasketStatus.OPEN,
          // A day back by default, so a seeded change is inside the window a
          // viewer may be told about: `start` is the later of these two, and a
          // change before it is not theirs to see.
          generatedAt:
            options.generatedAt ?? new Date(Date.now() - 24 * 60 * 60 * 1000),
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
      const kind = options.kind ?? ParticipantKind.OWNER;
      const participant = await participants.save(
        participants.create({
          basketId: saved.id,
          shareLinkId: null,
          kind,
          userId:
            options.userId === undefined
              ? kind === ParticipantKind.GUEST
                ? null
                : ids.owner
              : options.userId,
          displayName: kind === ParticipantKind.GUEST ? 'Dani' : null,
          username: kind === ParticipantKind.GUEST ? null : 'Owner',
          guestNumber: kind === ParticipantKind.GUEST ? 1 : null,
          sessionSecretHash: null,
          userAgent: null,
          joinedAt:
            options.joinedAt ?? new Date(Date.now() - 24 * 60 * 60 * 1000),
          lastSeenAt: new Date(),
          revokedAt: null,
          // A link visitor always carries one and the owner never does, which
          // plan 0140's `ck_basket_participants_expiry` holds.
          expiresAt:
            kind === ParticipantKind.OWNER
              ? null
              : new Date(Date.now() + 12 * 60 * 60 * 1000),
        })
      );
      return { basket: saved, participantId: participant.id };
    }

    /**
     * One change row, written straight in.
     *
     * `ago` moves its `createdAt` into the past **in the database**, which is what
     * lets one test put a change three weeks back without anybody's clock being
     * involved.
     */
    async function change(
      listId: string,
      lineId: string,
      over: {
        kind?: LineChangeKind;
        ago?: string;
        contentBefore?: string | null;
        contentAfter?: string | null;
        quantityBefore?: number | null;
        quantityAfter?: number | null;
        approvalBefore?: LineApprovalStatus | null;
        approvalAfter?: LineApprovalStatus | null;
        categoryIdBefore?: string | null;
        categoryIdAfter?: string | null;
        mergedIntoLineId?: string | null;
        actorUserId?: string | null;
        actorParticipantId?: string | null;
        basketId?: string | null;
      } = {}
    ): Promise<string> {
      const [row] = (await dataSource.query(
        `INSERT INTO "list_line_changes" (
         "createdAt", "zoneId", "listId", "lineId", "kind",
         "contentBefore", "contentAfter", "quantityBefore", "quantityAfter",
         "approvalBefore", "approvalAfter", "mergedIntoLineId",
         "actorUserId", "actorParticipantId", "basketId",
         "categoryIdBefore", "categoryIdAfter"
       ) VALUES (
         now() - ($1::text)::interval, $2, $3, $4, $5,
         $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
       ) RETURNING "id"`,
        [
          over.ago ?? '0 seconds',
          ids.zone,
          listId,
          lineId,
          over.kind ?? LineChangeKind.QUANTITY_CHANGED,
          over.contentBefore ?? null,
          over.contentAfter ?? null,
          over.quantityBefore ?? null,
          over.quantityAfter ?? null,
          over.approvalBefore ?? null,
          over.approvalAfter ?? null,
          over.mergedIntoLineId ?? null,
          over.actorUserId ?? null,
          over.actorParticipantId ?? null,
          over.basketId ?? null,
          over.categoryIdBefore ?? null,
          over.categoryIdAfter ?? null,
        ]
      )) as { id: string }[];
      return row.id;
    }

    /** Two lists of one basket, for the cases written by `LineService`. */
    async function household() {
      const flat = await list('Flat');
      const parents = await list('Parents');
      const access = dataSource.getRepository(ListAccess);
      await access.save(
        access.create({
          listId: parents,
          membershipId: ids.membership,
          permissions: [
            ListPermission.READ,
            ListPermission.WRITE,
            ListPermission.DECIDE,
          ],
        })
      );
      const { basket: held, participantId } = await basket([flat, parents]);
      const participants = dataSource.getRepository(BasketParticipant);
      const guest = await participants.save(
        participants.create({
          basketId: held.id,
          shareLinkId: null,
          kind: ParticipantKind.GUEST,
          userId: null,
          displayName: 'Dani',
          username: null,
          guestNumber: 1,
          sessionSecretHash: null,
          userAgent: null,
          joinedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
          lastSeenAt: new Date(),
          revokedAt: null,
          expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000),
        })
      );
      const seed = async (
        listId: string,
        content: string,
        set: Partial<
          Pick<ListLine, 'quantity' | 'approvalStatus' | 'categoryId' | 'named'>
        > = {}
      ): Promise<ListLine> => {
        const saved = await line(listId, content);
        await dataSource.getRepository(ListLine).update({ id: saved.id }, set);
        // Added before either reader joined, so nobody is told about it.
        await change(listId, saved.id, {
          kind: LineChangeKind.ADDED,
          contentAfter: content,
          quantityAfter: set.quantity ?? saved.quantity,
          approvalAfter: set.approvalStatus ?? saved.approvalStatus,
          categoryIdAfter: set.categoryId ?? null,
          actorUserId: ids.owner,
          ago: '2 days',
        });
        return saved;
      };
      const viewerOf = (id: string) => ({
        basketId: held.id,
        participantId: id,
      });
      return {
        owner: participantId,
        guest: guest.id,
        /** A line of the list only the owner writes. A later line is above. */
        ours: (content: string, set?: Parameters<typeof seed>[2]) =>
          seed(flat, content, set),
        /** A line of the list the other person writes. */
        theirs: (content: string, set?: Parameters<typeof seed>[2]) =>
          seed(parents, content, set),
        /** What the other person's phone sends for a line. */
        write: (
          target: ListLine,
          body: Omit<Parameters<LineService['update']>[0], 'userId' | 'lineId'>
        ) =>
          lineService.update({
            userId: ids.other,
            lineId: target.id,
            ...body,
          }),
        /** The products of a line, set by the owner. It writes no change. */
        hold: async (target: ListLine, itemIds: string[]) => {
          await lineService.update({
            userId: ids.owner,
            lineId: target.id,
            itemIds,
          });
        },
        /** Two lines of the other person made one by their ids. */
        mergeById: (target: ListLine, other: ListLine) =>
          lineService.merge({
            userId: ids.other,
            lineId: target.id,
            otherLineId: other.id,
          }),
        /** The marks by line, the count and what an acknowledgement sends. */
        read: async (id = participantId) => {
          const answered = await changes.marksOf(viewerOf(id));
          // The full read says the same of every row.
          const drawn = await view(held, id);
          expect(drawn.unseenChangeCount).toBe(answered.unseenChangeCount);
          expect(drawn.rows.filter((row) => row.mark !== null)).toHaveLength(
            new Set(
              answered.lines.map(
                (marked) =>
                  drawn.rows.find((row) =>
                    row.entries.some((entry) => entry.lineId === marked.lineId)
                  )?.rowKey
              )
            ).size
          );
          return {
            marks: Object.fromEntries(
              answered.lines.map((marked) => [marked.lineId, marked.mark])
            ),
            unseen: answered.unseenChangeCount,
            newest: answered.newestUnseenChangeId,
          };
        },
        /** Acknowledge what `read` answered, `ago`. */
        acknowledge: async (id: string, through: string, ago: string) => {
          await changes.acknowledge({ ...viewerOf(id), through });
          await ackedAgo(id, ago);
        },
      };
    }

    type Household = Awaited<ReturnType<typeof household>>;

    /** The basket as one participant reads it, marks and all. */
    async function view(held: Basket, participantId: string) {
      const participant = await dataSource
        .getRepository(BasketParticipant)
        .findOneByOrFail({ id: participantId });
      return read.view(held, participant);
    }

    /** The cursor row, read as text so nothing loses its microseconds. */
    async function cursorOf(participantId: string, changeId: string) {
      const [row] = (await dataSource.query(
        `SELECT c."seenFrom"::text AS "seenFrom",
              c."seenThrough"::text AS "seenThrough",
              c."ackedAt"::text AS "ackedAt",
              (c."seenThrough" = ch."createdAt") AS "matchesChange"
       FROM "basket_change_cursors" c
       LEFT JOIN "list_line_changes" ch ON ch.id = $2::uuid
       WHERE c."participantId" = $1::uuid`,
        [participantId, changeId]
      )) as {
        seenFrom: string;
        seenThrough: string;
        ackedAt: string;
        matchesChange: boolean | null;
      }[];
      return row;
    }

    /** Move this viewer's acknowledgement into the past, by the database's clock. */
    async function ackedAgo(participantId: string, ago: string): Promise<void> {
      await dataSource.query(
        `UPDATE "basket_change_cursors"
       SET "ackedAt" = now() - ($2::text)::interval
       WHERE "participantId" = $1::uuid`,
        [participantId, ago]
      );
    }

    // --- 5. where a viewer starts --------------------------------------------

    describe('a viewer with no cursor (test 5)', () => {
      it('sees every change since they joined, and none from before it', async () => {
        const listId = await list('Since joining');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId], {
          generatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
          joinedAt: new Date(Date.now() - 60 * 60 * 1000),
        });
        // Before they joined, and after the basket was made: the later of the two
        // decides, so this one is not theirs to be told about.
        await change(listId, milk.id, { ago: '2 hours' });
        const since = await change(listId, milk.id, { ago: '30 minutes' });

        const drawn = await view(held, participantId);

        expect(drawn.unseenChangeCount).toBe(1);
        expect(drawn.newestUnseenChangeId).toBe(since);
        expect(drawn.rows[0].mark).toBe(BasketRowMark.CHANGED);
      });

      it('starts at the basket for an owner whose row is older than it', async () => {
        const listId = await list('Since the basket');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId], {
          generatedAt: new Date(Date.now() - 60 * 60 * 1000),
          joinedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
        });
        await change(listId, milk.id, { ago: '2 hours' });

        const drawn = await view(held, participantId);

        expect(drawn.unseenChangeCount).toBe(0);
        expect(drawn.newestUnseenChangeId).toBeNull();
        expect(drawn.rows[0].mark).toBeNull();
      });
    });

    // --- 6, 7, 8, 9. the acknowledgement -------------------------------------

    describe('acknowledging (tests 6 to 9)', () => {
      it('moves the cursor to the change’s own time, microseconds intact', async () => {
        const listId = await list('Acknowledged');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const first = await change(listId, milk.id, { ago: '10 minutes' });

        const answered = await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: first,
        });

        const cursor = await cursorOf(participantId, first);
        // Compared **in the database**, which is the whole point: a `Date` in
        // JavaScript is milliseconds and a `timestamptz` is microseconds.
        expect(cursor.matchesChange).toBe(true);
        expect(answered.unseenChangeCount).toBe(0);
        expect(answered.marksLapseInMs).toBe(CHANGE_MARK_WINDOW_MS);
      });

      it('shifts the old value into seenFrom, so the marks linger', async () => {
        const listId = await list('Lingering');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const first = await change(listId, milk.id, { ago: '20 minutes' });
        const second = await change(listId, milk.id, { ago: '10 minutes' });

        await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: first,
        });
        const before = await cursorOf(participantId, first);
        await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: second,
        });
        const after = await cursorOf(participantId, second);

        expect(after.seenFrom).toBe(before.seenThrough);
        expect(after.matchesChange).toBe(true);
      });

      it('keeps a change marked for the window after it was acknowledged (test 7)', async () => {
        const listId = await list('Nine minutes');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const only = await change(listId, milk.id, { ago: '3 hours' });

        await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: only,
        });

        // The window runs from **the acknowledgement**, not from the change: a
        // phone in a pocket for three hours acknowledges nothing, and the mark is
        // there when it comes out.
        await ackedAgo(participantId, '9 minutes');
        const marked = await view(held, participantId);
        expect(marked.rows[0].mark).toBe(BasketRowMark.CHANGED);
        // ...and it is unseen no longer, so the banner says nothing.
        expect(marked.unseenChangeCount).toBe(0);

        await ackedAgo(participantId, '11 minutes');
        expect((await view(held, participantId)).rows[0].mark).toBeNull();
      });

      it('writes nothing for a through at or before the cursor (test 8)', async () => {
        const listId = await list('Idempotent');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const first = await change(listId, milk.id, { ago: '20 minutes' });
        const second = await change(listId, milk.id, { ago: '10 minutes' });

        await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: second,
        });
        const after = await cursorOf(participantId, second);
        // The older one, as a second phone of the same account would send it.
        await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: first,
        });

        const again = await cursorOf(participantId, second);
        expect(again.seenThrough).toBe(after.seenThrough);
        expect(again.seenFrom).toBe(after.seenFrom);
        // A cursor never moves backwards, so nothing it had acknowledged comes back.
        expect(again.matchesChange).toBe(true);
      });

      it('refuses a through from a list the basket does not cover (test 9)', async () => {
        const covered = await list('Covered');
        const outside = await list('Outside');
        const milk = await line(covered, 'Milk');
        const other = await line(outside, 'Bread');
        const { basket: held, participantId } = await basket([covered]);
        const elsewhere = await change(outside, other.id);
        await change(covered, milk.id);

        await expect(
          changes.acknowledge({
            basketId: held.id,
            participantId,
            through: elsewhere,
          })
        ).rejects.toMatchObject({ code: 'not_found' });
      });

      it('refuses a through older than the retention', async () => {
        const listId = await list('Too old to acknowledge');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const ancient = await change(listId, milk.id, { ago: '40 days' });

        // No read serves it, so there is nothing for a client to have drawn.
        await expect(
          changes.acknowledge({
            basketId: held.id,
            participantId,
            through: ancient,
          })
        ).rejects.toMatchObject({ code: 'not_found' });
      });
    });

    // --- 10. a viewer's own change -------------------------------------------

    describe('a viewer’s own change (test 10)', () => {
      it('is neither counted nor marked, by participant or by account', async () => {
        const listId = await list('My own');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        // One made through this basket by this participant, one made by the same
        // account from its own list page.
        await change(listId, milk.id, {
          actorParticipantId: participantId,
          basketId: held.id,
          actorUserId: ids.owner,
        });
        await change(listId, milk.id, { actorUserId: ids.owner });

        const drawn = await view(held, participantId);

        expect(drawn.unseenChangeCount).toBe(0);
        expect(drawn.rows[0].mark).toBeNull();
      });

      it('is still listed by the changes view, which is a history', async () => {
        const listId = await list('My own, listed');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const mine = await change(listId, milk.id, { actorUserId: ids.owner });

        const page = await changes.list({ basketId: held.id, participantId });

        expect(page.items.map((item) => item.id)).toEqual([mine]);
        expect(page.items[0].rowKey).toBe(milk.id);
      });
    });

    // --- 11 and 12. a line that left the basket ------------------------------

    describe('a line that left the basket (tests 11 and 12)', () => {
      it('is one disabled row that counts toward nothing', async () => {
        const listId = await list('Removed');
        const olives = await line(listId, 'Olives', 2);
        // A second line, so `progress` has something to count and the removed row
        // can be shown not to be in it.
        await line(listId, 'Milk', 1);
        const { basket: held, participantId } = await basket([listId]);
        await dataSource.getRepository(ListLine).softDelete({ id: olives.id });
        await change(listId, olives.id, {
          kind: LineChangeKind.DELETED,
          contentBefore: 'Olives',
          quantityBefore: 2,
        });

        const drawn = await view(held, participantId);

        const removed = drawn.rows.find(
          (row) => row.state === BasketRowState.REMOVED
        );
        expect(removed).toMatchObject({
          rowKey: olives.id,
          content: 'Olives',
          left: 0,
          mark: BasketRowMark.REMOVED,
          entries: [],
        });
        // It counts toward neither `progress` nor `pending`: only Milk does.
        expect(drawn.progress).toMatchObject({ total: 1, pending: 1, done: 0 });
      });

      it('marks the covered row instead when another household shares its name', async () => {
        const flat = await list('Flat');
        const parents = await list('Parents');
        const theirs = await line(parents, 'Milk', 1);
        const ours = await line(flat, 'Milk', 1);
        const { basket: held, participantId } = await basket([flat, parents]);
        await dataSource.getRepository(ListLine).softDelete({ id: theirs.id });
        await change(parents, theirs.id, {
          kind: LineChangeKind.DELETED,
          contentBefore: 'Milk',
        });

        const drawn = await view(held, participantId);

        expect(drawn.rows).toHaveLength(1);
        expect(drawn.rows[0].rowKey).toBe(ours.id);
        expect(drawn.rows[0].mark).toBe(BasketRowMark.CHANGED);
      });

      it('removes a row whose demand was set to zero, and not one bought to zero', async () => {
        const listId = await list('Zeroes');
        const zeroed = await line(listId, 'Capers', 2);
        const bought = await line(listId, 'Bread', 2);
        const { basket: held, participantId } = await basket([listId]);

        // Bought to zero **in this basket**, so the line is still covered (plan
        // 0130, section 3) and the row stays, so the revert has something to be
        // pressed on.
        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: bought.id,
          lineIds: [bought.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 2,
          from: 2,
        });
        // Set to zero by somebody, which takes it out of the basket.
        await dataSource
          .getRepository(ListLine)
          .update({ id: zeroed.id }, { quantity: 0 });
        await change(listId, zeroed.id, {
          quantityBefore: 2,
          quantityAfter: 0,
        });
        await change(listId, bought.id, {
          quantityBefore: 2,
          quantityAfter: 2,
          kind: LineChangeKind.RENAMED,
          contentBefore: 'Bread',
          contentAfter: 'Bread',
        });

        const drawn = await view(held, participantId);

        const removed = drawn.rows.filter(
          (row) => row.state === BasketRowState.REMOVED
        );
        expect(removed.map((row) => row.rowKey)).toEqual([zeroed.id]);
        const done = drawn.rows.find((row) => row.rowKey === bought.id);
        expect(done?.state).toBe(BasketRowState.DONE);
      });

      it('keeps what the basket bought of the line that went', async () => {
        const listId = await list('Removed but bought');
        const olives = await line(listId, 'Olives', 2);
        const { basket: held, participantId } = await basket([listId]);
        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: olives.id,
          lineIds: [olives.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 2,
        });
        await dataSource.getRepository(ListLine).softDelete({ id: olives.id });
        await change(listId, olives.id, {
          kind: LineChangeKind.DELETED,
          contentBefore: 'Olives',
        });

        const [removed] = (await view(held, participantId)).rows.filter(
          (row) => row.state === BasketRowState.REMOVED
        );
        expect(removed.bought).toBe(1);
        expect(removed.asked).toBe(1);
      });
    });

    // --- 13. redaction -------------------------------------------------------

    describe('what a reader may know (test 13)', () => {
      it('serves a guest no list and no account', async () => {
        const listId = await list('Guest reads');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId], {
          kind: ParticipantKind.GUEST,
          userId: null,
        });
        await change(listId, milk.id, { actorUserId: ids.other });

        const page = await changes.list({ basketId: held.id, participantId });

        expect(page.items).toHaveLength(1);
        expect('listId' in page.items[0]).toBe(false);
        expect(page.items[0].actor).toBeNull();
      });

      it('serves a named person their own list alone', async () => {
        const mine = await list('Mine');
        const theirs = await list('Theirs');
        const here = await line(mine, 'Milk');
        const there = await line(theirs, 'Bread');
        const { basket: held, participantId } = await basket([mine, theirs]);
        // Only one of the two is writable by this reader.
        writable = new Set([mine]);
        await change(mine, here.id, { actorUserId: ids.other });
        await change(theirs, there.id, { actorUserId: ids.other });

        const page = await changes.list({ basketId: held.id, participantId });
        writable = new Set([mine, theirs]);

        const served = page.items.filter((item) => item.listId !== undefined);
        expect(served).toHaveLength(1);
        expect(served[0].listId).toBe(mine);
        expect(served[0].actor).toEqual({ userId: ids.other });
        // The other one names neither the list nor the person.
        const withheld = page.items.find((item) => item.listId === undefined);
        expect(withheld?.actor).toBeNull();
      });

      it('serves both sides of a category change, and marks the row as changed (backend plan 0297)', async () => {
        const listId = await list('Categories move');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const dairy = randomUUID();
        await change(listId, milk.id, {
          kind: LineChangeKind.CATEGORY_CHANGED,
          categoryIdAfter: dairy,
          actorUserId: ids.other,
        });

        const page = await changes.list({ basketId: held.id, participantId });

        expect(page.items).toEqual([
          expect.objectContaining({
            kind: LineChangeKind.CATEGORY_CHANGED,
            rowKey: milk.id,
            categoryIdBefore: null,
            categoryIdAfter: dairy,
            actor: { userId: ids.other },
            unseen: true,
          }),
        ]);
        const [row] = (await view(held, participantId)).rows;
        expect(row.mark).toBe(BasketRowMark.CHANGED);
      });

      it.each([
        ['stands at quantity 0', { quantity: 0 }],
        ['is rejected', { approvalStatus: LineApprovalStatus.REJECTED }],
      ])(
        'marks no row and counts nothing for the category of a line that %s (backend plan 0297)',
        async (_label, uncovered) => {
          const repo = dataSource.getRepository(ListLine);
          const dairy = randomUUID();
          const flat = await list('Flat');
          const parents = await list('Parents');
          const ours = await line(flat, 'Milk');
          const theirs = await line(parents, 'Milk');
          await repo.update({ id: ours.id }, { categoryId: dairy });
          await repo.update({ id: theirs.id }, uncovered);
          const { basket: held, participantId } = await basket([flat, parents]);
          const viewer = { basketId: held.id, participantId };
          const recategorize = async (lineId: string, ago: string) => {
            await repo.update({ id: lineId }, { categoryId: dairy });
            return change(lineId === ours.id ? flat : parents, lineId, {
              kind: LineChangeKind.CATEGORY_CHANGED,
              categoryIdAfter: dairy,
              actorUserId: ids.other,
              ago,
            });
          };

          await recategorize(theirs.id, '1 minute');

          const drawn = await view(held, participantId);
          expect(drawn.rows.map((row) => [row.rowKey, row.mark])).toEqual([
            [ours.id, null],
          ]);
          expect(drawn).toMatchObject({
            unseenChangeCount: 0,
            newestUnseenChangeId: null,
          });
          expect(await changes.marksOf(viewer)).toEqual({
            unseenChangeCount: 0,
            newestUnseenChangeId: null,
            lines: [],
          });

          // The same edit on the line the row is made of marks the row, and it
          // is the one change that counts.
          const seen = await recategorize(ours.id, '2 minutes');
          const again = await view(held, participantId);
          expect(again.rows[0].mark).toBe(BasketRowMark.CHANGED);
          expect(again).toMatchObject({
            unseenChangeCount: 1,
            newestUnseenChangeId: seen,
          });
          // The uncovered edit is newer than the one acknowledged, and the
          // answer does not count it either.
          expect(
            await changes.acknowledge({ ...viewer, through: seen })
          ).toMatchObject({ unseenChangeCount: 0 });
        }
      );

      it('names a participant of this basket to a guest', async () => {
        const listId = await list('Participants are public');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId], {
          kind: ParticipantKind.GUEST,
          userId: null,
        });
        await change(listId, milk.id, {
          actorParticipantId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          basketId: held.id,
          actorUserId: ids.other,
        });

        const page = await changes.list({ basketId: held.id, participantId });

        // Everybody on a basket already sees its people.
        expect(page.items[0].actor).toEqual({
          participantId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
        });
      });
    });

    // --- a rename, and the row it leaves (plan 0297, 2026-12-23) ------------

    describe('a rename (plan 0297)', () => {
      /**
       * Two lists of one basket, read by its owner. The other household's line
       * is `theirs`; every line of `ours` is a row that stays.
       */
      async function world(ours: string[], theirs: string) {
        const flat = await list('Flat');
        const parents = await list('Parents');
        const rows: ListLine[] = [];
        for (const content of ours) {
          rows.push(await line(flat, content));
        }
        const moved = await line(parents, theirs);
        const { basket: held, participantId } = await basket([flat, parents]);
        const lines = dataSource.getRepository(ListLine);
        return {
          ours: rows,
          theirs: moved,
          /** One edit of their line: the row, and the change that says it. */
          edit: async (
            set: Partial<
              Pick<ListLine, 'content' | 'quantity' | 'approvalStatus'>
            >,
            over: Parameters<typeof change>[2]
          ) => {
            await lines.update({ id: moved.id }, set);
            return change(parents, moved.id, {
              actorUserId: ids.other,
              ...over,
            });
          },
          /** Their line deleted by the viewer, whose own change is not shown. */
          deleteAsViewer: async (quantityBefore: number) => {
            await lines.softDelete({ id: moved.id });
            await change(parents, moved.id, {
              kind: LineChangeKind.DELETED,
              contentBefore: 'Milk',
              quantityBefore,
              approvalBefore: LineApprovalStatus.APPROVED,
              actorUserId: ids.owner,
            });
          },
          /** Their line bought to zero through another basket, `ago`. */
          buyElsewhere: async (ago: string) => {
            const other = await basket([parents]);
            await settleService.settle({
              basketId: other.basket.id,
              participantId: other.participantId,
              rowKey: moved.id,
              lineIds: [moved.id],
              outcome: SettlementOutcome.BOUGHT,
              unit: 'UNIT',
              quantity: 2,
              from: 2,
            });
            for (const [table, column] of [
              ['line_settlements', 'settledAt'],
              ['list_line_changes', 'createdAt'],
            ]) {
              await dataSource.query(
                `UPDATE "${table}" SET "${column}" = now() - ($2::text)::interval
                 WHERE "lineId" = $1::uuid`,
                [moved.id, ago]
              );
            }
          },
          read: async () => {
            const drawn = await view(held, participantId);
            const viewer = { basketId: held.id, participantId };
            return {
              marks: Object.fromEntries(
                drawn.rows.map((row) => [row.content, row.mark])
              ),
              lines: (await changes.marksOf(viewer)).lines,
              unseen: drawn.unseenChangeCount,
              newest: drawn.newestUnseenChangeId,
            };
          },
        };
      }

      const renamed = (from: string, to: string, ago = '1 hour') => ({
        kind: LineChangeKind.RENAMED,
        contentBefore: from,
        contentAfter: to,
        ago,
      });
      const { CHANGED } = BasketRowMark;
      const NOTHING = { marks: { Milk: null }, unseen: 0, newest: null };

      it.each([
        ['stands at quantity 0', { quantity: 0 }],
        ['is rejected', { approvalStatus: LineApprovalStatus.REJECTED }],
      ])(
        'marks no row and counts nothing for a line that %s',
        async (_label, uncovered) => {
          const { edit, read: answer } = await world(['Milk'], 'Leche');
          await edit(
            { content: 'Milk', ...uncovered },
            renamed('Leche', 'Milk')
          );

          expect(await answer()).toEqual({ ...NOTHING, lines: [] });
        }
      );

      it('marks no row for a line that was bought before the window of a purchase', async () => {
        const {
          edit,
          buyElsewhere,
          read: answer,
        } = await world(['Milk'], 'Leche');
        await buyElsewhere('20 hours');
        await edit({ content: 'Milk' }, renamed('Leche', 'Milk'));

        expect((await answer()).marks).toEqual({ Milk: null });
      });

      it('marks no row for a line that was outside then, came in and left', async () => {
        const {
          edit,
          deleteAsViewer,
          read: answer,
        } = await world(['Milk'], 'Leche');
        await edit({ content: 'Milk' }, renamed('Leche', 'Milk'));
        // The viewer raised it off zero and then deleted it. The line reads 2
        // now, and only the later change says that it stood at zero then.
        await edit(
          { quantity: 2 },
          {
            quantityBefore: 0,
            quantityAfter: 2,
            ago: '30 minutes',
            actorUserId: ids.owner,
          }
        );
        await deleteAsViewer(2);

        expect(await answer()).toEqual({ ...NOTHING, lines: [] });
      });

      it.each([
        [
          'took it to zero',
          { quantity: 0 },
          { quantityBefore: 2, quantityAfter: 0 },
        ],
        [
          'rejected it',
          { approvalStatus: LineApprovalStatus.REJECTED },
          {
            approvalBefore: LineApprovalStatus.APPROVED,
            approvalAfter: LineApprovalStatus.REJECTED,
          },
        ],
      ])(
        'marks the row of the new name when the rename also %s',
        async (_label, set, moved) => {
          const {
            ours,
            edit,
            read: answer,
          } = await world(['Milk', 'Leche'], 'Leche');
          const change = await edit(
            { content: 'Milk', ...set },
            { ...renamed('Leche', 'Milk'), ...moved }
          );

          // And the row it stood in, which lost it.
          const answered = await answer();
          expect(answered).toMatchObject({
            marks: { Milk: CHANGED, Leche: CHANGED },
            unseen: 1,
            newest: change,
          });
          expect(answered.lines).toEqual(
            ours.map((row) => ({ lineId: row.id, mark: CHANGED }))
          );
        }
      );

      it('marks the row of the new name when the line was deleted since', async () => {
        const {
          edit,
          deleteAsViewer,
          read: answer,
        } = await world(['Milk'], 'Leche');
        await edit({ content: 'Milk' }, renamed('Leche', 'Milk'));
        await deleteAsViewer(2);

        // The delete is the viewer's own, so the rename alone marks the row.
        expect(await answer()).toMatchObject({
          marks: { Milk: CHANGED },
          unseen: 1,
        });
      });

      it('marks the row of the new name when the purchase that kept the line has lapsed since', async () => {
        const {
          edit,
          buyElsewhere,
          read: answer,
        } = await world(['Milk'], 'Leche');
        await buyElsewhere('7 hours');
        await edit({ content: 'Milk' }, renamed('Leche', 'Milk', '5 hours'));

        expect((await answer()).marks).toEqual({ Milk: CHANGED });
      });

      it('marks the row a line left for another, as a delete of the line does', async () => {
        const moved = await world(['Leche'], 'Leche');
        await moved.edit({ content: 'Milk' }, renamed('Leche', 'Milk'));

        expect(await moved.read()).toEqual({
          marks: { Leche: CHANGED, Milk: CHANGED },
          lines: [
            { lineId: moved.ours[0].id, mark: CHANGED },
            { lineId: moved.theirs.id, mark: CHANGED },
          ],
          unseen: 1,
          newest: expect.any(String),
        });
      });

      it('draws one row and no removed row when the old name is gone', async () => {
        const { edit, read: answer } = await world([], 'Leche');
        await edit({ content: 'Milk' }, renamed('Leche', 'Milk'));

        expect((await answer()).marks).toEqual({ Milk: CHANGED });
      });

      it('marks the row of each name the line had, and none for a name it had outside', async () => {
        const { edit, read: answer } = await world(
          ['Leche', 'Nata', 'Queso'],
          'Queso'
        );
        // At zero: this name was never in the basket.
        await edit(
          { quantity: 0 },
          { ...renamed('Queso', 'Leche', '4 hours'), actorUserId: ids.other }
        );
        await edit(
          { quantity: 2 },
          { quantityBefore: 0, quantityAfter: 2, ago: '3 hours' }
        );
        await edit({}, renamed('Leche', 'Nata', '2 hours'));
        // The viewer's own, which marks nothing. The rename above is still
        // read as one onto "Nata".
        await edit(
          { content: 'Milk' },
          { ...renamed('Nata', 'Milk'), actorUserId: ids.owner }
        );

        expect((await answer()).marks).toEqual({
          Leche: CHANGED,
          Nata: null,
          Queso: null,
          Milk: BasketRowMark.ADDED,
        });
      });

      describe('written by LineService', () => {
        const NOTHING_TOLD = { marks: {}, unseen: 0, newest: null };

        it('marks both rows for each reader until that reader acknowledged them', async () => {
          const home = await household();
          const stays = await home.ours('Leche');
          const moved = await home.theirs('Leche');
          await home.write(moved, { content: 'Milk' });

          const both = { [stays.id]: CHANGED, [moved.id]: CHANGED };
          const told = await home.read();
          expect(told).toMatchObject({ marks: both, unseen: 1 });
          expect(await home.read(home.guest)).toEqual(told);

          // Lingering first, then both marks go together.
          await home.acknowledge(home.owner, told.newest as string, '1 minute');
          expect(await home.read()).toEqual({
            marks: both,
            unseen: 0,
            newest: null,
          });
          await home.acknowledge(
            home.owner,
            told.newest as string,
            '11 minutes'
          );
          expect(await home.read()).toEqual(NOTHING_TOLD);
          // The guest has a cursor of their own.
          expect(await home.read(home.guest)).toEqual(told);
        });

        it('marks nothing for a rename of a line at 0', async () => {
          const home = await household();
          await home.ours('Milk');
          const outside = await home.theirs('Leche', { quantity: 0 });
          await home.write(outside, { content: 'Milk' });

          expect(await home.read()).toEqual(NOTHING_TOLD);
        });

        it('marks the row a line left by a rename that merged it, and the row it went to', async () => {
          const home = await household();
          const stays = await home.ours('Leche');
          const went = await home.theirs('Leche');
          const milk = await home.theirs('Milk');
          const merged = await home.write(went, {
            content: 'Milk',
            confirmMerge: true,
          });
          expect(merged).toMatchObject({
            id: milk.id,
            absorbedLineId: went.id,
          });

          const told = await home.read();
          expect(told).toMatchObject({
            marks: { [stays.id]: CHANGED, [milk.id]: CHANGED },
            unseen: 1,
          });
          expect(await home.read(home.guest)).toEqual(told);

          await home.acknowledge(
            home.guest,
            told.newest as string,
            '11 minutes'
          );
          expect(await home.read(home.guest)).toEqual(NOTHING_TOLD);
          expect(await home.read()).toEqual(told);
        });

        it('still marks the row it left when the survivor was deleted since', async () => {
          const home = await household();
          const stays = await home.ours('Leche');
          const went = await home.theirs('Leche');
          const milk = await home.theirs('Milk');
          await home.write(went, { content: 'Milk', confirmMerge: true });
          await lineService.delete({ userId: ids.owner, lineId: milk.id });

          expect((await home.read()).marks).toEqual({ [stays.id]: CHANGED });
        });

        it('marks nothing for a line at 0 that a rename merged into a row', async () => {
          const home = await household();
          await home.ours('Leche');
          const went = await home.theirs('Leche', { quantity: 0 });
          const milk = await home.theirs('Milk');
          const merged = await home.write(went, {
            content: 'Milk',
            confirmMerge: true,
          });
          expect(merged).toMatchObject({ id: milk.id, quantity: 2 });

          expect(await home.read()).toEqual(NOTHING_TOLD);
          expect(await home.read(home.guest)).toEqual(NOTHING_TOLD);
        });

        it('marks the survivor alone for a rejected line, which still brings its units', async () => {
          const home = await household();
          await home.ours('Leche');
          const went = await home.theirs('Leche', {
            approvalStatus: LineApprovalStatus.REJECTED,
          });
          const milk = await home.theirs('Milk');
          const merged = await home.write(went, {
            content: 'Milk',
            confirmMerge: true,
          });
          expect(merged).toMatchObject({ id: milk.id, quantity: 4 });

          expect(await home.read()).toMatchObject({
            marks: { [milk.id]: CHANGED },
            unseen: 1,
          });
        });

        it('marks the row a line at 0 comes into when the same write gives it an amount', async () => {
          const home = await household();
          await home.ours('Leche');
          const came = await home.theirs('Leche', { quantity: 0 });
          await home.theirs('Milk');
          const merged = await home.write(came, {
            content: 'Milk',
            quantity: 3,
            confirmMerge: true,
          });
          // It joined the list anew, so it is above and it is the one that stays.
          expect(merged).toMatchObject({ id: came.id, quantity: 5 });

          expect(await home.read()).toMatchObject({
            marks: { [came.id]: CHANGED },
            unseen: 1,
          });
        });

        it.each([
          ['a buy still stood', '1 hour', true],
          ['the buy was before the window of a purchase', '7 hours', false],
        ])(
          'reads a merged line at 0 as in the basket only while %s',
          async (_label, ago, held) => {
            const home = await household();
            const stays = await home.ours('Leche');
            const went = await home.theirs('Leche', { quantity: 0 });
            const milk = await home.theirs('Milk');
            // The change alone: the purchase itself moves to the survivor.
            await change(went.listId, went.id, {
              kind: LineChangeKind.BOUGHT,
              quantityBefore: 2,
              quantityAfter: 0,
              ago,
            });
            await home.write(went, { content: 'Milk', confirmMerge: true });

            const { marks: marked } = await home.read();
            expect(marked).toEqual(
              held ? { [stays.id]: CHANGED, [milk.id]: CHANGED } : {}
            );
          }
        );

        /** What a change written before the survivor columns holds in them. */
        const forgetSurvivor = (changeId: string) =>
          dataSource.getRepository(ListLineChange).update(
            { id: changeId },
            {
              survivorContentBefore: null,
              survivorQuantityBefore: null,
              survivorUnitBefore: null,
              survivorApprovalBefore: null,
              survivorCategoryIdBefore: null,
              survivorHeldProductBefore: null,
            }
          );

        it.each([
          ['in the basket', 2],
          ['at 0', 0],
        ])(
          'marks the row the renamed line left when that line stays, with the other line %s',
          async (_label, quantity) => {
            const home = await household();
            const stays = await home.ours('Leche');
            const absorbed = await home.theirs('Mílk', { quantity });
            const renamedLine = await home.theirs('Leche');
            const merged = await home.write(renamedLine, {
              content: 'milk',
              confirmMerge: true,
            });
            expect(merged).toMatchObject({
              id: renamedLine.id,
              absorbedLineId: absorbed.id,
            });

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [stays.id]: CHANGED, [renamedLine.id]: CHANGED },
              unseen: 1,
            });
            expect(await home.read(home.guest)).toEqual(told);

            await home.acknowledge(
              home.owner,
              told.newest as string,
              '11 minutes'
            );
            expect(await home.read()).toEqual(NOTHING_TOLD);
            expect(await home.read(home.guest)).toEqual(told);

            // A merge of before the columns: the new row alone, as it was.
            await forgetSurvivor(told.newest as string);
            expect(await home.read(home.guest)).toEqual({
              ...told,
              marks: { [renamedLine.id]: CHANGED },
            });
          }
        );

        it('still marks the row the survivor left when it was deleted since', async () => {
          const home = await household();
          const stays = await home.ours('Leche');
          await home.theirs('Milk', { quantity: 0 });
          const renamedLine = await home.theirs('Leche');
          await home.write(renamedLine, {
            content: 'Milk',
            confirmMerge: true,
          });
          await lineService.delete({
            userId: ids.owner,
            lineId: renamedLine.id,
          });

          expect(await home.read()).toMatchObject({
            marks: { [stays.id]: CHANGED },
            unseen: 1,
          });
        });

        it('marks the row of the old unit when the same rename gave the survivor another', async () => {
          const home = await household();
          const stays = await home.ours('Leche');
          const milk = await home.theirs('Milk', { quantity: 0 });
          await dataSource
            .getRepository(ListLine)
            .update({ id: milk.id }, { unit: 'GRAM' });
          const renamedLine = await home.theirs('Leche');
          const merged = await home.write(renamedLine, {
            content: 'Milk',
            unit: 'GRAM',
            quantity: 500,
            confirmMerge: true,
          });
          expect(merged).toMatchObject({ id: renamedLine.id, unit: 'GRAM' });

          expect((await home.read()).marks).toEqual({
            [stays.id]: CHANGED,
            [renamedLine.id]: CHANGED,
          });
        });

        it('marks one row for a merge whose survivor kept its name', async () => {
          const home = await household();
          await home.ours('Leche');
          const went = await home.theirs('Milk');
          const stands = await home.theirs('Milk');
          await lineService.merge({
            userId: ids.other,
            lineId: went.id,
            otherLineId: stands.id,
          });

          expect(await home.read()).toMatchObject({
            marks: { [stands.id]: CHANGED },
            unseen: 1,
          });
        });

        it('counts nothing for a merge of two lines at 0, whichever of them stays', async () => {
          const home = await household();
          await home.ours('Milk');
          await home.theirs('Milk', { quantity: 0 });
          const renamedLine = await home.theirs('Leche', { quantity: 0 });
          const merged = await home.write(renamedLine, {
            content: 'Milk',
            confirmMerge: true,
          });
          // The change then says "Milk" on both sides, and no row moved.
          expect(merged).toMatchObject({ id: renamedLine.id, quantity: 0 });

          expect(await home.read()).toEqual(NOTHING_TOLD);
          expect(await home.read(home.guest)).toEqual(NOTHING_TOLD);
        });

        it('still marks a merge of two lines at 0 whose survivor a buy keeps in the basket', async () => {
          const home = await household();
          await home.theirs('Milk', { quantity: 0 });
          const renamedLine = await home.theirs('Leche');
          const other = await basket([renamedLine.listId]);
          await settleService.settle({
            basketId: other.basket.id,
            participantId: other.participantId,
            rowKey: renamedLine.id,
            lineIds: [renamedLine.id],
            outcome: SettlementOutcome.BOUGHT,
            unit: 'UNIT',
            quantity: 2,
            from: 2,
          });
          await dataSource
            .getRepository(ListLineChange)
            .delete({ kind: LineChangeKind.BOUGHT, lineId: renamedLine.id });
          const merged = await home.write(renamedLine, {
            content: 'Milk',
            confirmMerge: true,
          });
          expect(merged).toMatchObject({ id: renamedLine.id, quantity: 0 });

          expect(await home.read()).toMatchObject({
            marks: { [renamedLine.id]: CHANGED },
            unseen: 1,
          });
        });

        describe('a merge whose survivor may hold a product', () => {
          it('marks the row of the name that the survivor left for the row of a product', async () => {
            const home = await household();
            const stays = await home.ours('Leche');
            const milk = await home.theirs('Milk', { quantity: 1 });
            await home.hold(milk, [randomUUID()]);
            const renamedLine = await home.theirs('Leche');
            const merged = await home.write(renamedLine, {
              content: 'Milk',
              confirmMerge: true,
            });
            expect(merged).toMatchObject({
              id: renamedLine.id,
              absorbedLineId: milk.id,
              quantity: 3,
            });

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [stays.id]: CHANGED, [renamedLine.id]: CHANGED },
              unseen: 1,
            });
            expect(await home.read(home.guest)).toEqual(told);

            await forgetSurvivor(told.newest as string);
            expect(await home.read()).toEqual({
              ...told,
              marks: { [renamedLine.id]: CHANGED },
            });
          });

          it('counts a merge by id of a line at 0 that brought the product', async () => {
            const home = await household();
            const stays = await home.ours('Milk');
            const leche = await home.theirs('Leche', { quantity: 0 });
            await home.hold(leche, [randomUUID()]);
            const milk = await home.theirs('Milk');
            const merged = await home.mergeById(leche, milk);
            expect(merged).toMatchObject({ id: milk.id, quantity: 2 });

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [stays.id]: CHANGED, [milk.id]: CHANGED },
              unseen: 1,
            });
            expect(await home.read(home.guest)).toEqual(told);

            await home.acknowledge(
              home.owner,
              told.newest as string,
              '11 minutes'
            );
            expect(await home.read()).toEqual(NOTHING_TOLD);

            await forgetSurvivor(told.newest as string);
            expect(await home.read(home.guest)).toEqual(NOTHING_TOLD);
          });

          it('does not blame the merge for a product the survivor got later', async () => {
            const home = await household();
            await home.ours('Milk');
            const leche = await home.theirs('Leche', { quantity: 0 });
            const milk = await home.theirs('Milk');
            await home.mergeById(leche, milk);
            await home.hold(milk, [randomUUID()]);

            expect(await home.read()).toEqual(NOTHING_TOLD);
          });

          it('marks no row of a name for a survivor that held a product already', async () => {
            const home = await household();
            await home.ours('Leche');
            await home.theirs('Milk', { quantity: 0 });
            const renamedLine = await home.theirs('Leche');
            await home.hold(renamedLine, [randomUUID()]);
            await home.write(renamedLine, {
              content: 'Milk',
              confirmMerge: true,
            });

            expect(await home.read()).toMatchObject({
              marks: { [renamedLine.id]: CHANGED },
              unseen: 1,
            });
          });
        });

        it.each([
          ['nothing when no row has its old name', false],
          ['the row of its old name', true],
        ])(
          'marks %s for a survivor that the same rename took to 0',
          async (_label, another) => {
            const home = await household();
            const stays = another ? await home.ours('Leche') : null;
            await home.theirs('Milk', { quantity: 0 });
            const renamedLine = await home.theirs('Leche');
            const merged = await home.write(renamedLine, {
              content: 'Milk',
              quantity: 0,
              confirmMerge: true,
            });
            expect(merged).toMatchObject({ id: renamedLine.id, quantity: 0 });

            const told = await home.read();
            expect(await home.read(home.guest)).toEqual(told);
            if (stays) {
              expect(told).toMatchObject({
                marks: { [stays.id]: CHANGED },
                unseen: 1,
              });
            } else {
              expect(told).toEqual(NOTHING_TOLD);
            }
          }
        );

        it.each([
          ['a buy still stood', '1 hour', true],
          ['the buy was before the window of a purchase', '7 hours', false],
        ])(
          'reads a survivor at 0 as in the basket only while %s',
          async (_label, ago, held) => {
            const home = await household();
            const stays = await home.ours('Leche');
            await home.theirs('Milk', { quantity: 0 });
            const renamedLine = await home.theirs('Leche', { quantity: 0 });
            await change(renamedLine.listId, renamedLine.id, {
              kind: LineChangeKind.BOUGHT,
              quantityBefore: 2,
              quantityAfter: 0,
              ago,
            });
            const merged = await home.write(renamedLine, {
              content: 'Milk',
              confirmMerge: true,
            });
            expect(merged).toMatchObject({ id: renamedLine.id, quantity: 0 });

            expect((await home.read()).marks).toEqual(
              held ? { [stays.id]: CHANGED } : {}
            );
          }
        );

        it('marks no row left by a survivor that was rejected', async () => {
          const home = await household();
          await home.ours('Leche');
          await home.theirs('Milk');
          const renamedLine = await home.theirs('Leche', {
            approvalStatus: LineApprovalStatus.REJECTED,
          });
          const merged = await home.write(renamedLine, {
            content: 'Milk',
            confirmMerge: true,
          });
          expect(merged).toMatchObject({ id: renamedLine.id, quantity: 4 });

          expect(await home.read()).toMatchObject({
            marks: { [renamedLine.id]: CHANGED },
            unseen: 1,
          });
        });

        it('marks the row a survivor left when a merge by id gave it the typed name', async () => {
          const home = await household();
          const stays = await home.ours('Leche');
          const milk = await home.theirs('Milk', { quantity: 0, named: true });
          const leche = await home.theirs('Leche', { named: false });
          const merged = await home.mergeById(milk, leche);
          expect(merged).toMatchObject({ id: leche.id, content: 'Milk' });

          expect(await home.read()).toMatchObject({
            marks: { [stays.id]: CHANGED, [leche.id]: CHANGED },
            unseen: 1,
          });
        });

        it.each([
          ['the renamed line stays', true],
          ['the other line stays', false],
        ])(
          'marks both rows for a rename of a basket row that merges, when %s',
          async (_label, renamedStays) => {
            const home = await household();
            const stays = await home.ours('Leche');
            const first = await home.theirs(renamedStays ? 'Milk' : 'Leche');
            const second = await home.theirs(renamedStays ? 'Leche' : 'Milk');
            const renamedLine = renamedStays ? second : first;
            await dataSource.transaction(async (manager) => {
              const locked = await lineService.lockListsForRename(manager, [
                renamedLine.listId,
              ]);
              const plan = await lineService.planListRename(
                manager,
                locked.get(renamedLine.listId) as ShoppingList,
                [renamedLine.id],
                'Milk',
                new Set([ListPermission.MANAGE]),
                { userId: ids.other, participantId: null, basketId: null }
              );
              await lineService.writeListRename(manager, plan);
            });

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [stays.id]: CHANGED, [second.id]: CHANGED },
              unseen: 1,
            });
            expect(await home.read(home.guest)).toEqual(told);
          }
        );
      });
    });

    // --- a category edit, and the row it leaves (plan 0298, 2026-12-23) -----

    describe('a category edit that moves a line to another row (plan 0298)', () => {
      const { CHANGED } = BasketRowMark;
      const dairy = randomUUID();
      const drinks = randomUUID();

      /**
       * "Milk" on two lists: `stays` stores `from`, and `moved` stored it until
       * another person gave it `to`.
       */
      async function moveCategory(from: string | null, to: string | null) {
        const repo = dataSource.getRepository(ListLine);
        const flat = await list('Flat');
        const parents = await list('Parents');
        const stays = await line(flat, 'Milk');
        const moved = await line(parents, 'Milk');
        await repo.update({ id: stays.id }, { categoryId: from });
        await repo.update({ id: moved.id }, { categoryId: to });
        const { basket: held, participantId } = await basket([flat, parents]);
        const edited = await change(parents, moved.id, {
          kind: LineChangeKind.CATEGORY_CHANGED,
          categoryIdBefore: from,
          categoryIdAfter: to,
          actorUserId: ids.other,
          ago: '1 hour',
        });
        return {
          repo,
          flat,
          parents,
          stays,
          moved,
          edited,
          viewer: { basketId: held.id, participantId },
          marks: async () => {
            const drawn = await view(held, participantId);
            return drawn.rows
              .map((row) => [row.categoryId, row.mark])
              .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
          },
        };
      }
      const sorted = (rows: [string | null, BasketRowMark | null][]) =>
        rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));

      it.each([
        ['set', null, dairy],
        ['changed', dairy, drinks],
        ['cleared', dairy, null],
      ])(
        'marks the row it left and the row it went to when it is %s',
        async (_label, from, to) => {
          const { marks, viewer, stays, moved, edited } = await moveCategory(
            from,
            to
          );

          expect(await marks()).toEqual(
            sorted([
              [from, CHANGED],
              [to, CHANGED],
            ])
          );
          expect(await changes.marksOf(viewer)).toEqual({
            unseenChangeCount: 1,
            newestUnseenChangeId: edited,
            lines: [
              { lineId: stays.id, mark: CHANGED },
              { lineId: moved.id, mark: CHANGED },
            ],
          });
        }
      );

      it('still marks the row it left when the line was deleted since', async () => {
        const { marks, repo, parents, moved } = await moveCategory(
          dairy,
          drinks
        );
        await repo.softDelete({ id: moved.id });
        // The viewer's own delete, so the category edit alone marks the row.
        await change(parents, moved.id, {
          kind: LineChangeKind.DELETED,
          contentBefore: 'Milk',
          quantityBefore: 2,
          approvalBefore: LineApprovalStatus.APPROVED,
          categoryIdBefore: drinks,
          actorUserId: ids.owner,
        });

        expect(await marks()).toEqual([[dairy, CHANGED]]);
      });

      it('draws no removed row when the row it left is gone', async () => {
        const { marks, repo, stays } = await moveCategory(dairy, drinks);
        await repo.update({ id: stays.id }, { categoryId: null });

        expect(await marks()).toEqual(
          sorted([
            [null, null],
            [drinks, CHANGED],
          ])
        );
      });

      it('keys a rename by the category of the time, and an edit by the name of the time', async () => {
        const { marks, repo, flat, parents, moved } = await moveCategory(
          dairy,
          drinks
        );
        // Before the category edit the line was renamed from "Leche", then
        // under dairy. After it the viewer renamed it to "Nata".
        const leche = await line(flat, 'Leche');
        await repo.update({ id: leche.id }, { categoryId: dairy });
        await change(parents, moved.id, {
          kind: LineChangeKind.RENAMED,
          contentBefore: 'Leche',
          contentAfter: 'Milk',
          actorUserId: ids.other,
          ago: '2 hours',
        });
        await repo.update({ id: moved.id }, { content: 'Nata' });
        await change(parents, moved.id, {
          kind: LineChangeKind.RENAMED,
          contentBefore: 'Milk',
          contentAfter: 'Nata',
          actorUserId: ids.owner,
        });

        // "Milk" and "Leche" under dairy, and "Nata" under drinks.
        expect(await marks()).toEqual(
          sorted([
            [dairy, CHANGED],
            [dairy, CHANGED],
            [drinks, CHANGED],
          ])
        );
      });

      describe('written by LineService', () => {
        const NOTHING_TOLD = { marks: {}, unseen: 0, newest: null };

        it.each([
          ['alone', LineChangeKind.CATEGORY_CHANGED, {}],
          ['and an amount', LineChangeKind.QUANTITY_CHANGED, { quantity: 3 }],
          [
            'and a unit',
            LineChangeKind.QUANTITY_CHANGED,
            { unit: 'GRAM' as const, quantity: 500 },
          ],
        ])(
          'marks both rows for a category edit %s, until each reader acknowledged it',
          async (_label, kind, more) => {
            const home = await household();
            const stays = await home.ours('Milk', { categoryId: dairy });
            const moved = await home.theirs('Milk', { categoryId: dairy });
            await home.write(moved, { categoryId: drinks, ...more });

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [stays.id]: CHANGED, [moved.id]: CHANGED },
              unseen: 1,
            });
            expect(
              await dataSource
                .getRepository(ListLineChange)
                .findOneByOrFail({ id: told.newest as string })
            ).toMatchObject({ kind, categoryIdBefore: dairy });
            expect(await home.read(home.guest)).toEqual(told);

            await home.acknowledge(
              home.owner,
              told.newest as string,
              '11 minutes'
            );
            expect(await home.read()).toEqual(NOTHING_TOLD);
            expect(await home.read(home.guest)).toEqual(told);
          }
        );

        it('marks both rows for a category edit that also changed the approval', async () => {
          const home = await household();
          const stays = await home.ours('Milk', { categoryId: dairy });
          const moved = await home.theirs('Milk', { categoryId: dairy });
          // Somebody who writes and does not decide: a category with another
          // choice in one request asks for the approval again.
          await dataSource
            .getRepository(ListAccess)
            .update(
              { listId: moved.listId },
              { permissions: [ListPermission.READ, ListPermission.WRITE] }
            );
          await home.write(moved, {
            categoryId: drinks,
            preferredSupermarketId: randomUUID(),
          });

          const told = await home.read();
          expect(told.marks).toEqual({
            [stays.id]: CHANGED,
            [moved.id]: CHANGED,
          });
          expect(
            await dataSource
              .getRepository(ListLineChange)
              .findOneByOrFail({ id: told.newest as string })
          ).toMatchObject({ kind: LineChangeKind.APPROVAL_CHANGED });
        });

        it('marks the new row alone for a line that the same edit took off zero', async () => {
          const home = await household();
          await home.ours('Milk', { categoryId: dairy });
          const came = await home.theirs('Milk', {
            categoryId: dairy,
            quantity: 0,
          });
          await home.write(came, { categoryId: drinks, quantity: 3 });

          expect(await home.read()).toMatchObject({
            marks: { [came.id]: BasketRowMark.ADDED },
            unseen: 1,
          });
        });

        it('marks nothing for a category edit of a line at 0', async () => {
          const home = await household();
          await home.ours('Milk', { categoryId: drinks });
          const outside = await home.theirs('Milk', {
            categoryId: dairy,
            quantity: 0,
          });
          await home.write(outside, { categoryId: drinks });

          expect(await home.read()).toEqual(NOTHING_TOLD);
        });

        it('marks the row of the old name under the category of the line a rename merged', async () => {
          const home = await household();
          const stays = await home.ours('Leche', { categoryId: dairy });
          // The same name under another category lost nothing.
          await home.ours('Leche', { categoryId: drinks });
          const went = await home.theirs('Leche', { categoryId: dairy });
          const milk = await home.theirs('Milk', { categoryId: dairy });
          const merged = await home.write(went, {
            content: 'Milk',
            confirmMerge: true,
          });
          expect(merged).toMatchObject({
            id: milk.id,
            absorbedLineId: went.id,
          });

          expect(await home.read()).toMatchObject({
            marks: { [stays.id]: CHANGED, [milk.id]: CHANGED },
            unseen: 1,
          });
        });

        it('counts nothing when the old name is left under another category alone', async () => {
          const home = await household();
          await home.ours('Leche', { categoryId: drinks });
          await home.theirs('Milk', { quantity: 0, categoryId: dairy });
          const renamedLine = await home.theirs('Leche', { categoryId: dairy });
          const merged = await home.write(renamedLine, {
            content: 'Milk',
            quantity: 0,
            confirmMerge: true,
          });
          expect(merged).toMatchObject({ id: renamedLine.id, quantity: 0 });

          expect(await home.read()).toEqual(NOTHING_TOLD);
        });

        describe('a merge by id that gives the line that stays a category', () => {
          /**
           * "Leche" merged into "Milk", which is above it. `ours` is another
           * household's "Milk" with no category.
           */
          async function mergeById(
            went: Parameters<Household['theirs']>[1],
            stood: Parameters<Household['theirs']>[1] = {}
          ) {
            const home = await household();
            const ours = await home.ours('Milk');
            const leche = await home.theirs('Leche', went);
            const milk = await home.theirs('Milk', stood);
            const merge = async () => {
              const merged = await lineService.merge({
                userId: ids.other,
                lineId: leche.id,
                otherLineId: milk.id,
              });
              expect(merged).toMatchObject({
                id: milk.id,
                absorbedLineId: leche.id,
              });
              return merged;
            };
            return { home, ours, milk, merge };
          }

          it('marks the row it left, until each reader acknowledged it', async () => {
            const { home, ours, milk, merge } = await mergeById({
              categoryId: dairy,
              quantity: 0,
            });
            expect(await merge()).toMatchObject({ categoryId: dairy });

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [ours.id]: CHANGED, [milk.id]: CHANGED },
              unseen: 1,
            });
            expect(await home.read(home.guest)).toEqual(told);

            await home.acknowledge(
              home.owner,
              told.newest as string,
              '11 minutes'
            );
            expect(await home.read()).toEqual(NOTHING_TOLD);
            expect(await home.read(home.guest)).toEqual(told);

            // A merge of before the columns marks nothing, as it did.
            await dataSource.getRepository(ListLineChange).update(
              { id: told.newest as string },
              {
                survivorContentBefore: null,
                survivorQuantityBefore: null,
                survivorUnitBefore: null,
                survivorApprovalBefore: null,
                survivorCategoryIdBefore: null,
                survivorHeldProductBefore: null,
              }
            );
            expect(await home.read(home.guest)).toEqual(NOTHING_TOLD);
          });

          it('marks nothing when that line kept its own category', async () => {
            const { home, merge } = await mergeById(
              { categoryId: dairy, quantity: 0 },
              { categoryId: drinks }
            );
            await merge();

            expect(await home.read()).toEqual(NOTHING_TOLD);
          });

          it('marks no row it left when it stood at 0', async () => {
            const { home, milk, merge } = await mergeById(
              { categoryId: dairy },
              { quantity: 0 }
            );
            await merge();

            expect(await home.read()).toMatchObject({
              marks: { [milk.id]: CHANGED },
              unseen: 1,
            });
          });

          it('keys the row it left for the row of a product by its category', async () => {
            const { home, ours, milk, merge } = await mergeById(
              { quantity: 0 },
              { categoryId: dairy }
            );
            const inDairy = await home.ours('Milk', { categoryId: dairy });
            await home.hold(
              await dataSource
                .getRepository(ListLine)
                .findOneByOrFail({ listId: milk.listId, content: 'Leche' }),
              [randomUUID()]
            );
            await merge();

            const told = await home.read();
            expect(told).toMatchObject({
              marks: { [inDairy.id]: CHANGED, [milk.id]: CHANGED },
              unseen: 1,
            });
            expect(told.marks).not.toHaveProperty(ours.id);
          });

          it('marks nothing when it holds a product, whose row it stays in', async () => {
            const { home, milk, merge } = await mergeById({
              categoryId: dairy,
              quantity: 0,
            });
            // The reader's own edit, which marks nothing.
            await lineService.update({
              userId: ids.owner,
              lineId: milk.id,
              itemIds: [randomUUID()],
            });
            await merge();

            expect(await home.read()).toEqual(NOTHING_TOLD);
          });
        });
      });
    });

    // --- 14. the cap and the paging -----------------------------------------

    describe('the cap and the paging (test 14)', () => {
      it('stops counting at the cap', async () => {
        const listId = await list('Three weeks away');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        await dataSource.query(
          `INSERT INTO "list_line_changes"
           ("zoneId", "listId", "lineId", "kind", "quantityBefore", "quantityAfter")
         SELECT $1, $2, $3, 'QUANTITY_CHANGED', 1, 2
         FROM generate_series(1, $4::int)`,
          [ids.zone, listId, milk.id, BASKET_CHANGE_LIMITS.countCap + 40]
        );

        const drawn = await view(held, participantId);

        expect(drawn.unseenChangeCount).toBe(BASKET_CHANGE_LIMITS.countCap);
        // And the row is still marked once, however many changes it took.
        expect(drawn.rows[0].mark).toBe(BasketRowMark.CHANGED);
      });

      it('pages across two changes that share a createdAt, visiting each once', async () => {
        const listId = await list('Tied times');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        // One statement, so both rows carry the transaction's start.
        await dataSource.query(
          `INSERT INTO "list_line_changes"
           ("zoneId", "listId", "lineId", "kind", "quantityBefore", "quantityAfter")
         SELECT $1, $2, $3, 'QUANTITY_CHANGED', 1, 2
         FROM generate_series(1, 2)`,
          [ids.zone, listId, milk.id]
        );

        const first = await changes.list({
          basketId: held.id,
          participantId,
          limit: 1,
        });
        expect(first.items).toHaveLength(1);
        expect(first.nextCursor).not.toBeNull();
        const second = await changes.list({
          basketId: held.id,
          participantId,
          limit: 1,
          cursor: first.nextCursor as string,
        });

        // The id is the tie break, in SQL, so neither row is skipped or repeated.
        expect(second.items).toHaveLength(1);
        expect(second.items[0].id).not.toBe(first.items[0].id);
        expect(second.nextCursor).toBeNull();
      });
    });

    // --- 15. the sweep -------------------------------------------------------

    describe('the retention sweep (test 15)', () => {
      it('deletes what is past the retention, oldest first and in batches', async () => {
        const listId = await list('Swept');
        const milk = await line(listId, 'Milk');
        // The sweep walks the **whole table**, oldest first, so the other tests'
        // stale rows would take this one's batch. Cleared first, which is what makes
        // the batch observable at all.
        await dataSource.query(
          `DELETE FROM "list_line_changes"
         WHERE "createdAt" < now() - interval '30 days'`
        );
        const old = [
          await change(listId, milk.id, { ago: '40 days' }),
          await change(listId, milk.id, { ago: '35 days' }),
        ];
        const young = await change(listId, milk.id, { ago: '1 hour' });

        const sweep = new ListLineChangeSweepService(
          dataSource.getRepository(ListLineChange),
          { error: () => undefined, log: () => undefined } as never,
          // One row per tick, so the batch is observable.
          {
            getOrThrow: () => ({
              listLineChange: {
                retentionMs: 30 * 24 * 60 * 60 * 1000,
                sweep: { enabled: false, intervalMs: 3600_000, batchSize: 1 },
              },
            }),
          } as never
        );

        expect(await sweep.sweep()).toBe(1);
        const left = await dataSource
          .getRepository(ListLineChange)
          .find({ where: { listId } });
        // The oldest went first.
        expect(left.map((row) => row.id).sort()).toEqual(
          [old[1], young].sort()
        );
        expect(await sweep.sweep()).toBe(1);
        expect(await sweep.sweep()).toBe(0);
      });

      it('serves a row past the retention to neither read before the sweep reaches it', async () => {
        const listId = await list('Invisible already');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId], {
          generatedAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
          joinedAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
        });
        await change(listId, milk.id, { ago: '40 days' });

        const drawn = await view(held, participantId);
        const page = await changes.list({ basketId: held.id, participantId });

        // Both reads filter the retention themselves, so no screen depends on
        // whether a timer fired.
        expect(drawn.unseenChangeCount).toBe(0);
        expect(drawn.rows[0].mark).toBeNull();
        expect(page.items).toEqual([]);
      });
    });

    // --- who asked for an amount is kept (plan 0294) -------------------------

    describe('the rows that set an amount are kept (plan 0294)', () => {
      /** The sweep with the default retention and a batch of `batchSize`. */
      function sweeper(batchSize = 5000): ListLineChangeSweepService {
        return new ListLineChangeSweepService(
          dataSource.getRepository(ListLineChange),
          { error: () => undefined, log: () => undefined } as never,
          {
            getOrThrow: () => ({
              listLineChange: {
                retentionMs: 30 * 24 * 60 * 60 * 1000,
                sweep: { enabled: false, intervalMs: 3600_000, batchSize },
              },
            }),
          } as never
        );
      }

      /**
       * Every batch until one deletes nothing. The sweep walks the whole table,
       * so the other suites' old rows go too; the cap only stops a loop that a
       * defect would make endless.
       */
      async function drain(): Promise<void> {
        const sweep = sweeper();
        for (let tick = 0; tick < 100; tick++) {
          if ((await sweep.sweep()) === 0) {
            return;
          }
        }
        throw new Error('the sweep never ran dry');
      }

      it('keeps every row of 31 days with a quantityAfter, and deletes the others (verification 1)', async () => {
        const listId = await list('Kept past the retention');
        const milk = await line(listId, 'Milk');
        const bread = await line(listId, 'Bread');
        const ago = '31 days';

        const kept = [
          await change(listId, milk.id, {
            kind: LineChangeKind.ADDED,
            ago,
            contentAfter: 'Milk',
            quantityAfter: 2,
            approvalAfter: LineApprovalStatus.APPROVED,
            actorUserId: ids.owner,
          }),
          // Raised by one person and lowered by another: both are kept.
          await change(listId, milk.id, {
            kind: LineChangeKind.QUANTITY_CHANGED,
            ago,
            quantityBefore: 2,
            quantityAfter: 5,
            actorUserId: ids.owner,
          }),
          await change(listId, milk.id, {
            kind: LineChangeKind.QUANTITY_CHANGED,
            ago,
            quantityBefore: 5,
            quantityAfter: 3,
            actorUserId: ids.other,
          }),
          // A rename that moved the amount too.
          await change(listId, milk.id, {
            kind: LineChangeKind.RENAMED,
            ago,
            contentBefore: 'Milk',
            contentAfter: 'Whole milk',
            quantityBefore: 3,
            quantityAfter: 4,
            actorUserId: ids.owner,
          }),
          await change(listId, bread.id, {
            kind: LineChangeKind.MERGED,
            ago,
            contentBefore: 'Bread',
            contentAfter: 'Whole milk',
            quantityBefore: 1,
            quantityAfter: 5,
            mergedIntoLineId: milk.id,
            actorUserId: ids.owner,
          }),
          await change(listId, milk.id, {
            kind: LineChangeKind.BOUGHT,
            ago,
            quantityBefore: 5,
            quantityAfter: 0,
            actorUserId: ids.owner,
          }),
          await change(listId, milk.id, {
            kind: LineChangeKind.BUY_REVERTED,
            ago,
            quantityBefore: 0,
            quantityAfter: 1,
            actorUserId: ids.owner,
          }),
        ];
        const swept = [
          await change(listId, bread.id, {
            kind: LineChangeKind.DELETED,
            ago,
            contentBefore: 'Bread',
            quantityBefore: 1,
            approvalBefore: LineApprovalStatus.APPROVED,
          }),
          await change(listId, milk.id, {
            kind: LineChangeKind.APPROVAL_CHANGED,
            ago,
            approvalBefore: LineApprovalStatus.PENDING,
            approvalAfter: LineApprovalStatus.APPROVED,
          }),
          // A rename that moved no amount.
          await change(listId, milk.id, {
            kind: LineChangeKind.RENAMED,
            ago,
            contentBefore: 'Whole milk',
            contentAfter: 'Milk',
          }),
        ];
        expect(swept).toHaveLength(3);

        await drain();

        const left = await dataSource
          .getRepository(ListLineChange)
          .find({ where: { listId } });
        expect(left.map((row) => row.id).sort()).toEqual([...kept].sort());

        // A kept row is kept whole: the name it holds is not cleared
        // (target state 4), nor its person or its amounts.
        const renamed = left.find((row) => row.id === kept[3]);
        expect(renamed).toMatchObject({
          kind: LineChangeKind.RENAMED,
          contentBefore: 'Milk',
          contentAfter: 'Whole milk',
          quantityBefore: 3,
          quantityAfter: 4,
          actorUserId: ids.owner,
        });
        const lowered = left.find((row) => row.id === kept[2]);
        expect(lowered).toMatchObject({
          quantityBefore: 5,
          quantityAfter: 3,
          actorUserId: ids.other,
        });
      });

      it('answers a basket read, its change log and its count the same with kept rows of 31 days as without them (verification 3)', async () => {
        const listId = await list('Kept and never shown');
        const milk = await line(listId, 'Milk');
        const bread = await line(listId, 'Bread');
        // The viewer starts 60 days back, so only the retention filter of the
        // reads stands between them and a row of 31 days.
        const { basket: held, participantId } = await basket([listId], {
          generatedAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
          joinedAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
        });
        await change(listId, milk.id, {
          ago: '1 hour',
          quantityBefore: 2,
          quantityAfter: 3,
          actorUserId: ids.other,
        });

        const answers = async () => {
          const drawn = await view(held, participantId);
          return {
            unseen: drawn.unseenChangeCount,
            newest: drawn.newestUnseenChangeId,
            rowMarks: drawn.rows.map((row) => row.mark),
            page: await changes.list({ basketId: held.id, participantId }),
            marks: await changes.marksOf({ basketId: held.id, participantId }),
          };
        };
        const without = await answers();
        // The young change is there, so the comparison is not of two empties.
        expect(without.unseen).toBe(1);
        expect(without.page.items).toHaveLength(1);

        const ago = '31 days';
        const kept = [
          await change(listId, milk.id, {
            ago,
            quantityBefore: 1,
            quantityAfter: 4,
            actorUserId: ids.other,
          }),
          await change(listId, bread.id, {
            kind: LineChangeKind.ADDED,
            ago,
            contentAfter: 'Bread',
            quantityAfter: 2,
            approvalAfter: LineApprovalStatus.APPROVED,
            actorUserId: ids.other,
          }),
          await change(listId, milk.id, {
            kind: LineChangeKind.BOUGHT,
            ago,
            quantityBefore: 4,
            quantityAfter: 2,
            actorUserId: ids.other,
          }),
        ];
        await drain();
        const stillThere = await dataSource
          .getRepository(ListLineChange)
          .find({ where: { listId } });
        expect(stillThere.map((row) => row.id)).toEqual(
          expect.arrayContaining(kept)
        );

        expect(await answers()).toEqual(without);
      });
    });

    // --- what a purchase, a revert and a skip record ------------------------

    describe('what a purchase records (plan 0203, section 1)', () => {
      it('writes one change for a buy and one for a buy taken back, and marks nothing in their own basket', async () => {
        const listId = await list('Shopping');
        const milk = await line(listId, 'Milk', 2);
        const { basket: held, participantId } = await basket([listId]);

        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: milk.id,
          lineIds: [milk.id],
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
          quantity: 1,
          from: 2,
        });
        await revertService.revert({
          basketId: held.id,
          participantId,
          rowKey: milk.id,
          lineIds: [milk.id],
          target: 'UNITS',
          units: 1,
          from: 1,
        });

        const recorded = await dataSource
          .getRepository(ListLineChange)
          .find({ where: { listId }, order: { createdAt: 'ASC', id: 'ASC' } });
        expect(recorded.map((row) => row.kind)).toEqual([
          LineChangeKind.BOUGHT,
          LineChangeKind.BUY_REVERTED,
        ]);
        expect(recorded[0]).toMatchObject({
          quantityBefore: 2,
          quantityAfter: 1,
          actorParticipantId: participantId,
          basketId: held.id,
        });
        expect(recorded[1]).toMatchObject({
          quantityBefore: 1,
          quantityAfter: 2,
          actorParticipantId: participantId,
          basketId: held.id,
        });

        // An own buy is not marked: a buy is shown to every basket but the one
        // it was made through.
        const drawn = await view(held, participantId);
        expect(drawn.rows[0].mark).toBeNull();
        expect(drawn.unseenChangeCount).toBe(0);
      });

      it('writes none for "they had none", a close taken back or a skip (test 9)', async () => {
        const listId = await list('Shopping');
        const milk = await line(listId, 'Milk', 2);
        const { basket: held, participantId } = await basket([listId]);

        await settleService.settle({
          basketId: held.id,
          participantId,
          rowKey: milk.id,
          lineIds: [milk.id],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          unit: 'UNIT',
          from: 2,
        });
        await revertService.revert({
          basketId: held.id,
          participantId,
          rowKey: milk.id,
          lineIds: [milk.id],
          target: 'CLOSE',
        });
        await skipService.skip({
          basketId: held.id,
          participantId,
          rowKey: milk.id,
          lineIds: [milk.id],
        });
        await skipService.unskip({
          basketId: held.id,
          participantId,
          rowKey: milk.id,
          lineIds: [milk.id],
        });

        // None of the three moves the quantity of the line, so none is a
        // change (plan 0203, section 1).
        expect(
          await dataSource
            .getRepository(ListLineChange)
            .find({ where: { listId } })
        ).toEqual([]);
        expect((await view(held, participantId)).rows[0].mark).toBeNull();
      });
    });

    // --- a finished trip (plan 0209, decision 5) ------------------------------

    describe('a finished basket', () => {
      it('answers no marks on any route, as the full read does', async () => {
        const listId = await list('Finished');
        const milk = await line(listId, 'Milk');
        const { basket: held, participantId } = await basket([listId]);
        const changed = await change(listId, milk.id, { ago: '10 minutes' });
        // Open, the change is a mark on every route.
        expect(
          (await changes.marksOf({ basketId: held.id, participantId }))
            .unseenChangeCount
        ).toBe(1);

        // The finish as `BasketService.update` writes it: the status and the
        // frozen rows, in one transaction.
        await dataSource.transaction(async (manager) => {
          await manager.update(
            Basket,
            { id: held.id },
            { status: BasketStatus.FINISHED }
          );
          await manager.query(BASKET_TRIP_ROWS_FREEZE_SQL, [held.id]);
        });
        const finished = await dataSource
          .getRepository(Basket)
          .findOneByOrFail({ id: held.id });

        const drawn = await view(finished, participantId);
        const marked = await changes.marksOf({
          basketId: held.id,
          participantId,
        });
        const page = await changes.list({ basketId: held.id, participantId });
        const acknowledged = await changes.acknowledge({
          basketId: held.id,
          participantId,
          through: changed,
        });

        expect(drawn.unseenChangeCount).toBe(0);
        expect(marked).toEqual({
          unseenChangeCount: 0,
          newestUnseenChangeId: null,
          lines: [],
        });
        // Still a history, with nothing on it unseen.
        expect(page.items.map((item) => [item.id, item.unseen])).toEqual([
          [changed, false],
        ]);
        expect(acknowledged.unseenChangeCount).toBe(0);
      });
    });

    // --- the unredacted reads ------------------------------------------------

    describe('a read with no viewer', () => {
      it('marks nothing and draws no removed row', async () => {
        // The history counts, the admin detail and the finish read the rows to
        // count or freeze them. There is nobody to measure, so inventing a viewer
        // would be a lie in whichever direction it was pointed.
        const listId = await list('No viewer');
        const olives = await line(listId, 'Olives', 2);
        const { basket: held } = await basket([listId]);
        await dataSource.getRepository(ListLine).softDelete({ id: olives.id });
        await change(listId, olives.id, {
          kind: LineChangeKind.DELETED,
          contentBefore: 'Olives',
        });

        const { rows, marks: answered } = await read.rowsOf(
          held,
          [listId],
          BasketRedaction.unredacted([listId])
        );

        expect(rows).toEqual([]);
        expect(answered.unseenChangeCount).toBe(0);
        expect(answered.removed).toEqual([]);
      });
    });
  }
);
