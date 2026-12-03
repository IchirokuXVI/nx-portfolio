import {
  BasketKind,
  BasketStatus,
  LineApprovalStatus,
  ListPermission,
  MembershipStatus,
  ParticipantKind,
  ZoneRole,
  ZoneStatus,
  type BasketRowEntryView,
  type BasketView,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  BasketRowSupermarketLockedException,
  ForbiddenException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource, In, Repository } from 'typeorm';
import {
  Basket,
  BasketParticipant,
  BasketShareLink,
  BasketSource,
  CORE_ENTITIES,
  ListAccess,
  ListLine,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineService } from '../lists/line.service';
import { ListAccessService } from '../lists/list-access.service';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { BasketAnnouncer } from './basket-announcer.service';
import { fakeCoreConfig } from './basket-config.fake';
import { BasketCoverageService } from './basket-coverage.service';
import { BasketMembersService } from './basket-members.service';
import { BasketPatchReader } from './basket-patch.reader';
import { BasketReadService } from './basket-read.service';
import { BasketRowResolver } from './basket-row-resolver';
import { BasketRowSupermarketService } from './basket-row-supermarket.service';
import { BasketSharingService } from './basket-sharing.service';
import { BasketWriteContext } from './basket-write.context';
import { fakeBasketMarks } from './changes/basket-marks.fake';

/**
 * A basket row reads and sets its lines' preferred supermarket (plan 0283).
 *
 * Against Postgres, because the refusal is decided on rows the transaction
 * locked, and the flag on the read is decided from the reader's permissions,
 * a join through `zone_memberships` and `list_access`. The access read, the
 * sharing service, the read, the write context and the announcer are the real
 * ones; the announcer's `linesChangedAcross` is watched.
 *
 * One zone for the file. Its owner holds every permission on every list. The
 * member writes the plain list, writes the list that approves by itself, and
 * writes and decides on the decided list.
 */
describeIntegration(
  'a basket row chooses its supermarket (real Postgres)',
  () => {
    let dataSource: DataSource;
    let baskets: Repository<Basket>;
    let lineRepo: Repository<ListLine>;
    let read: BasketReadService;
    let announcer: BasketAnnouncer;
    let service: BasketRowSupermarketService;

    const CHAIN = randomUUID();
    const OTHER_CHAIN = randomUUID();
    const users = { owner: randomUUID(), member: randomUUID() };
    const ids = { zone: '', plain: '', auto: '', decided: '' };
    let position = 0;

    const events = {
      emit: jest.fn(),
      emitTo: jest.fn(),
      emitToUsers: jest.fn(),
      emitToBaskets: jest.fn(),
    };

    beforeAll(async () => {
      dataSource = new DataSource({
        type: 'postgres',
        url: requiredEnv('CORE_DB_URL'),
        entities: CORE_ENTITIES,
        synchronize: false,
      });
      await dataSource.initialize();

      baskets = dataSource.getRepository(Basket);
      lineRepo = dataSource.getRepository(ListLine);
      const coverage = new BasketCoverageService(baskets);
      const sharing = new BasketSharingService(
        dataSource,
        baskets,
        dataSource.getRepository(BasketShareLink),
        dataSource.getRepository(BasketParticipant),
        new BasketMembersService(dataSource, events as never),
        fakeCoreConfig()
      );
      const listAccess = new ListAccessService(
        dataSource.getRepository(ShoppingList),
        dataSource.getRepository(ListAccess),
        dataSource.getRepository(ListLine),
        new ZoneAuthzService(dataSource.getRepository(ZoneMembership))
      );
      read = new BasketReadService(
        baskets,
        coverage,
        sharing,
        listAccess,
        // The walk order is not this file's: rows come back as they were drawn.
        { order: async <T>(_userId: string, rows: T[]) => rows } as never,
        fakeBasketMarks(),
        fakeCoreConfig()
      );
      announcer = new BasketAnnouncer(
        coverage,
        events as unknown as CoreEventsPublisher,
        new BasketPatchReader(baskets, fakeCoreConfig())
      );
      const context = new BasketWriteContext(
        baskets,
        coverage,
        sharing,
        new BasketRowResolver(baskets, fakeCoreConfig()),
        read,
        announcer
      );
      // The one method this write calls reads no dependency of the service, so
      // the real code runs on an instance with none.
      const lines = Object.create(LineService.prototype) as LineService;
      service = new BasketRowSupermarketService(
        dataSource,
        context,
        lines,
        listAccess,
        announcer
      );

      const zone = await dataSource.getRepository(Zone).save(
        dataSource.getRepository(Zone).create({
          name: 'Home',
          joinCode: randomUUID().replace(/-/g, '').slice(0, 12),
          status: ZoneStatus.ACTIVE,
          ownerUserId: users.owner,
          config: {},
        })
      );
      ids.zone = zone.id;
      const memberships = dataSource.getRepository(ZoneMembership);
      await memberships.save(
        memberships.create({
          zoneId: zone.id,
          userId: users.owner,
          username: 'Owner',
          role: ZoneRole.OWNER,
          status: MembershipStatus.APPROVED,
        })
      );
      const member = await memberships.save(
        memberships.create({
          zoneId: zone.id,
          userId: users.member,
          username: 'Member',
          role: ZoneRole.MEMBER,
          status: MembershipStatus.APPROVED,
        })
      );

      const listRepo = dataSource.getRepository(ShoppingList);
      const grants = dataSource.getRepository(ListAccess);
      const made: [keyof typeof ids, string, boolean, ListPermission[]][] = [
        ['plain', 'Weekly', false, [ListPermission.READ, ListPermission.WRITE]],
        ['auto', 'Party', true, [ListPermission.READ, ListPermission.WRITE]],
        [
          'decided',
          'Club',
          false,
          [ListPermission.READ, ListPermission.WRITE, ListPermission.DECIDE],
        ],
      ];
      for (const [key, name, autoApproveLines, permissions] of made) {
        ids[key] = (
          await listRepo.save(
            listRepo.create({
              zoneId: zone.id,
              name,
              createdByUserId: users.owner,
              autoApproveLines,
            })
          )
        ).id;
        await grants.save(
          grants.create({
            listId: ids[key],
            membershipId: member.id,
            permissions,
          })
        );
      }
    });

    afterAll(async () => {
      if (dataSource?.isInitialized) {
        await baskets.delete({ ownerUserId: users.owner });
        if (ids.zone) {
          await dataSource.getRepository(Zone).delete({ id: In([ids.zone]) });
        }
        await dataSource.destroy();
      }
    });

    beforeEach(() => {
      jest.restoreAllMocks();
    });

    // --- fixtures ------------------------------------------------------------

    async function line(
      listId: string,
      content: string,
      approvalStatus = LineApprovalStatus.APPROVED,
      preferredSupermarketId: string | null = null
    ): Promise<ListLine> {
      position += 1;
      return lineRepo.save(
        lineRepo.create({
          listId,
          content,
          quantity: 2,
          position,
          createdByUserId: users.owner,
          approvalStatus,
          preferredSupermarketId,
        })
      );
    }

    /** A basket of the owner's covering these lists, and its three readers. */
    async function basket(...listIds: string[]): Promise<{
      basket: Basket;
      owner: string;
      member: string;
      guest: string;
    }> {
      const saved = await baskets.save(
        baskets.create({
          ownerUserId: users.owner,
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
      const participant = async (
        kind: ParticipantKind,
        userId: string | null
      ): Promise<string> => {
        const guest = kind === ParticipantKind.GUEST;
        return (
          await participants.save(
            participants.create({
              basketId: saved.id,
              shareLinkId: null,
              kind,
              userId,
              displayName: guest ? 'Dani' : null,
              username: guest ? null : 'Shopper',
              guestNumber: guest ? 1 : null,
              sessionSecretHash: null,
              userAgent: null,
              joinedAt: new Date(),
              lastSeenAt: new Date(),
              revokedAt: null,
              // Every row but the owner's carries one, or
              // `ck_basket_participants_expiry` refuses it.
              expiresAt:
                kind === ParticipantKind.OWNER
                  ? null
                  : new Date(Date.now() + 60 * 60 * 1000),
            })
          )
        ).id;
      };
      return {
        basket: saved,
        owner: await participant(ParticipantKind.OWNER, users.owner),
        member: await participant(ParticipantKind.REGISTERED, users.member),
        guest: await participant(ParticipantKind.GUEST, null),
      };
    }

    const readAs = (basketId: string, participantId: string) =>
      read.read({ basketId, participantId });

    function entryOf(view: BasketView, lineId: string): BasketRowEntryView {
      const entry = view.rows
        .flatMap((row) => row.entries)
        .find((candidate) => candidate.lineId === lineId);
      if (!entry) {
        throw new Error(`No entry for line ${lineId}`);
      }
      return entry;
    }

    const reload = (id: string) => lineRepo.findOneByOrFail({ id });

    const setAs = (
      basketId: string,
      participantId: string,
      lineIds: string[],
      supermarketId = CHAIN
    ) =>
      service.set({
        basketId,
        participantId,
        rowKey: lineIds[0],
        lineIds,
        supermarketId,
      });

    // --- the cases -----------------------------------------------------------

    it('a row of two lines reads both, and a set and a clear write both', async () => {
      const weekly = await line(ids.plain, 'Milk');
      const party = await line(ids.auto, 'Milk', LineApprovalStatus.APPROVED);
      const { basket: held, owner } = await basket(ids.plain, ids.auto);

      const before = await readAs(held.id, owner);
      for (const lineId of [weekly.id, party.id]) {
        expect(entryOf(before, lineId)).toMatchObject({
          preferredSupermarketId: null,
          canChooseSupermarket: true,
        });
      }

      const set = await setAs(held.id, owner, [weekly.id, party.id]);
      // The answer carries the new fields as the read does.
      expect(set.entries.map((entry) => entry.preferredSupermarketId)).toEqual([
        CHAIN,
        CHAIN,
      ]);
      const afterSet = await readAs(held.id, owner);
      for (const lineId of [weekly.id, party.id]) {
        expect(entryOf(afterSet, lineId).preferredSupermarketId).toBe(CHAIN);
      }
      expect((await reload(weekly.id)).version).toBe(weekly.version + 1);

      await service.clear({
        basketId: held.id,
        participantId: owner,
        rowKey: party.id,
        lineIds: [weekly.id, party.id],
      });
      const afterClear = await readAs(held.id, owner);
      for (const lineId of [weekly.id, party.id]) {
        expect(entryOf(afterClear, lineId).preferredSupermarketId).toBeNull();
      }
      // An approved line stays approved through both.
      expect((await reload(weekly.id)).approvalStatus).toBe(
        LineApprovalStatus.APPROVED
      );
    });

    it('a plain writer on an approved line: the flag is false and the write is refused, nothing changed', async () => {
      const first = await line(ids.plain, 'Bread');
      const second = await line(ids.plain, 'Bread');
      const { basket: held, member } = await basket(ids.plain);

      const view = await readAs(held.id, member);
      expect(entryOf(view, first.id).canChooseSupermarket).toBe(false);

      await expect(
        setAs(held.id, member, [first.id, second.id])
      ).rejects.toBeInstanceOf(BasketRowSupermarketLockedException);
      for (const saved of [first, second]) {
        const now = await reload(saved.id);
        expect(now.preferredSupermarketId).toBeNull();
        expect(now.version).toBe(saved.version);
        expect(now.approvalStatus).toBe(LineApprovalStatus.APPROVED);
      }
    });

    it('a list that approves by itself: the flag is true and the write passes', async () => {
      const approved = await line(ids.auto, 'Cake');
      const { basket: held, member } = await basket(ids.auto);

      const view = await readAs(held.id, member);
      expect(entryOf(view, approved.id).canChooseSupermarket).toBe(true);

      await setAs(held.id, member, [approved.id]);
      const now = await reload(approved.id);
      expect(now.preferredSupermarketId).toBe(CHAIN);
      expect(now.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    });

    it('a pending line: the flag is true and the line stays pending', async () => {
      const pending = await line(ids.plain, 'Rice', LineApprovalStatus.PENDING);
      const { basket: held, member } = await basket(ids.plain);

      const view = await readAs(held.id, member);
      expect(entryOf(view, pending.id).canChooseSupermarket).toBe(true);

      await setAs(held.id, member, [pending.id]);
      const now = await reload(pending.id);
      expect(now.preferredSupermarketId).toBe(CHAIN);
      expect(now.approvalStatus).toBe(LineApprovalStatus.PENDING);
    });

    it('a rejected line is no row of the basket, so it is neither offered nor written', async () => {
      // The read covers approved and pending lines only, so the flag of a
      // rejected line is never drawn; the rule that would answer false for it
      // is stated in `list-acts.spec.ts` and `basket-rows.spec.ts`.
      const rejected = await line(
        ids.auto,
        'Salt',
        LineApprovalStatus.REJECTED
      );
      const { basket: held, owner } = await basket(ids.auto);

      const view = await readAs(held.id, owner);
      expect(
        view.rows.flatMap((row) => row.entries).map((entry) => entry.lineId)
      ).not.toContain(rejected.id);
      await expect(setAs(held.id, owner, [rejected.id])).rejects.toThrow();
      expect((await reload(rejected.id)).preferredSupermarketId).toBeNull();
    });

    it('a DECIDE holder on an approved line may write', async () => {
      const approved = await line(ids.decided, 'Eggs');
      const { basket: held, member } = await basket(ids.decided);

      const view = await readAs(held.id, member);
      expect(entryOf(view, approved.id).canChooseSupermarket).toBe(true);

      await setAs(held.id, member, [approved.id]);
      const now = await reload(approved.id);
      expect(now.preferredSupermarketId).toBe(CHAIN);
      expect(now.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    });

    it('an approval given between the read and the write refuses the write', async () => {
      const pending = await line(ids.plain, 'Tea', LineApprovalStatus.PENDING);
      const { basket: held, member } = await basket(ids.plain);

      const view = await readAs(held.id, member);
      expect(entryOf(view, pending.id).canChooseSupermarket).toBe(true);

      await lineRepo.update(
        { id: pending.id },
        { approvalStatus: LineApprovalStatus.APPROVED }
      );

      await expect(setAs(held.id, member, [pending.id])).rejects.toBeInstanceOf(
        BasketRowSupermarketLockedException
      );
      expect((await reload(pending.id)).preferredSupermarketId).toBeNull();
    });

    it('a guest reads every preference and no choice, and is refused the write', async () => {
      const chosen = await line(ids.plain, 'Pasta', undefined, CHAIN);
      const plain = await line(ids.auto, 'Pasta', LineApprovalStatus.PENDING);
      const { basket: held, guest } = await basket(ids.plain, ids.auto);

      const view = await readAs(held.id, guest);
      expect(entryOf(view, chosen.id)).toMatchObject({
        preferredSupermarketId: CHAIN,
        canChooseSupermarket: false,
      });
      expect(entryOf(view, plain.id)).toMatchObject({
        preferredSupermarketId: null,
        canChooseSupermarket: false,
      });

      await expect(setAs(held.id, guest, [plain.id])).rejects.toBeInstanceOf(
        ForbiddenException
      );
      await expect(
        service.clear({
          basketId: held.id,
          participantId: guest,
          rowKey: chosen.id,
          lineIds: [chosen.id],
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect((await reload(chosen.id)).preferredSupermarketId).toBe(CHAIN);
    });

    it('refuses lineIds that do not include the row key', async () => {
      const a = await line(ids.auto, 'Plums');
      const b = await line(ids.auto, 'Plums');
      const { basket: held, owner } = await basket(ids.auto);

      await expect(
        service.set({
          basketId: held.id,
          participantId: owner,
          rowKey: a.id,
          lineIds: [b.id],
          supermarketId: CHAIN,
        })
      ).rejects.toBeInstanceOf(ValidationException);
      expect((await reload(b.id)).preferredSupermarketId).toBeNull();
    });

    it('refuses a finished basket', async () => {
      const approved = await line(ids.auto, 'Honey');
      const { basket: held, owner } = await basket(ids.auto);
      await baskets.update({ id: held.id }, { status: BasketStatus.FINISHED });

      await expect(setAs(held.id, owner, [approved.id])).rejects.toBeInstanceOf(
        BasketFinishedException
      );
      expect((await reload(approved.id)).preferredSupermarketId).toBeNull();
    });

    it('the same value writes nothing and announces nothing', async () => {
      const held1 = await line(ids.auto, 'Oil', undefined, CHAIN);
      const held2 = await line(ids.plain, 'Oil', undefined, CHAIN);
      const { basket: held, member } = await basket(ids.auto, ids.plain);
      const announced = jest.spyOn(announcer, 'linesChangedAcross');

      // The plain list's approved line would refuse a change, and a write that
      // changes nothing is still asked the rule: so the owner of the value is
      // the auto list's line alone here.
      await setAs(held.id, member, [held1.id]);

      const now = await reload(held1.id);
      expect(now.version).toBe(held1.version);
      expect(now.preferredSupermarketId).toBe(CHAIN);
      expect(announced).not.toHaveBeenCalled();
      expect((await reload(held2.id)).version).toBe(held2.version);
    });

    it('announces once, with the changed lines only', async () => {
      const holds = await line(ids.auto, 'Flour', undefined, CHAIN);
      const moves = await line(ids.decided, 'Flour');
      const { basket: held, member } = await basket(ids.auto, ids.decided);
      const announced = jest.spyOn(announcer, 'linesChangedAcross');

      await setAs(held.id, member, [holds.id, moves.id], CHAIN);

      expect(announced).toHaveBeenCalledTimes(1);
      expect(announced).toHaveBeenCalledWith([
        { listId: ids.decided, lineId: moves.id },
      ]);
      expect((await reload(holds.id)).version).toBe(holds.version);
      expect((await reload(moves.id)).version).toBe(moves.version + 1);

      // A second chain moves both, and both are announced in the one call.
      announced.mockClear();
      await setAs(held.id, member, [holds.id, moves.id], OTHER_CHAIN);
      expect(announced).toHaveBeenCalledTimes(1);
      expect(
        (announced.mock.calls[0][0] as { lineId: string }[])
          .map((changed) => changed.lineId)
          .sort()
      ).toEqual([holds.id, moves.id].sort());
    });
  }
);
