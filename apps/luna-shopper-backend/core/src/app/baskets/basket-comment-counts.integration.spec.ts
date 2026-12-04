import {
  BasketKind,
  BasketStatus,
  LineApprovalStatus,
  ListPermission,
  MembershipStatus,
  ParticipantKind,
  SettlementOutcome,
  ZoneRole,
  ZoneStatus,
  type BasketRowEntryView,
  type BasketView,
} from '@portfolio/luna-shopper/contracts';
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
  BasketTripRow,
  CORE_ENTITIES,
  LineComment,
  ListAccess,
  ListLine,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineChangeRecorder } from '../lists/changes/line-change.recorder';
import { LINE_COMMENT_COUNTS_SQL } from '../lists/line-comment-counts';
import { ListAccessService } from '../lists/list-access.service';
import { LIST_PERMISSIONS_AMONG_SQL } from '../lists/list-permissions.sql';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { BasketAnnouncer } from './basket-announcer.service';
import { fakeCoreConfig } from './basket-config.fake';
import { BasketCoverageService } from './basket-coverage.service';
import { BasketMembersService } from './basket-members.service';
import { BasketPatchReader } from './basket-patch.reader';
import { BasketReadService } from './basket-read.service';
import { BasketRowResolver } from './basket-row-resolver';
import { BasketSettleService } from './basket-settle.service';
import { BasketSharingService } from './basket-sharing.service';
import { BasketWriteContext } from './basket-write.context';
import { fakeBasketMarks } from './changes/basket-marks.fake';

/**
 * A basket row counts each line's comments, for the reader who can read them
 * (plan 0281).
 *
 * Against Postgres, because both answers are queries: the reader's
 * permissions are a join through `zone_memberships` and `list_access`, and the
 * count is a `GROUP BY` over `line_comments`. The access read, the sharing
 * service, the read and the settle are the real ones.
 *
 * One zone for the file. Its owner holds every permission on every list; the
 * member writes the weekly list, only reads the party list, decides on the
 * club list without writing it, and holds nothing on the private list.
 */
describeIntegration('a basket row counts comments (real Postgres)', () => {
  let dataSource: DataSource;
  let baskets: Repository<Basket>;
  let listAccess: ListAccessService;
  let read: BasketReadService;
  let settle: BasketSettleService;

  const users = { owner: randomUUID(), member: randomUUID() };
  const ids = {
    zone: '',
    weekly: '',
    party: '',
    club: '',
    hidden: '',
  };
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
    const coverage = new BasketCoverageService(baskets);
    const sharing = new BasketSharingService(
      dataSource,
      baskets,
      dataSource.getRepository(BasketShareLink),
      dataSource.getRepository(BasketParticipant),
      new BasketMembersService(dataSource, events as never),
      fakeCoreConfig()
    );
    listAccess = new ListAccessService(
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
    const announcer = new BasketAnnouncer(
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
    settle = new BasketSettleService(
      dataSource,
      baskets,
      context,
      {
        claimsOf: async () => new Map(),
        claimOf: async () => ({ claimed: false, claimedByUserId: null }),
        announceReleased: async () => undefined,
      } as never,
      events as never,
      new LineChangeRecorder()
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

    const lists = dataSource.getRepository(ShoppingList);
    const grants = dataSource.getRepository(ListAccess);
    const granted: [keyof typeof ids, string, ListPermission[] | null][] = [
      ['weekly', 'Weekly', [ListPermission.READ, ListPermission.WRITE]],
      ['party', 'Party', [ListPermission.READ]],
      ['club', 'Club', [ListPermission.READ, ListPermission.DECIDE]],
      ['hidden', 'Private', null],
    ];
    for (const [key, name, permissions] of granted) {
      ids[key] = (
        await lists.save(
          lists.create({ zoneId: zone.id, name, createdByUserId: users.owner })
        )
      ).id;
      if (permissions) {
        await grants.save(
          grants.create({
            listId: ids[key],
            membershipId: member.id,
            permissions,
          })
        );
      }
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

  async function line(listId: string, content: string): Promise<ListLine> {
    const repo = dataSource.getRepository(ListLine);
    position += 1;
    return repo.save(
      repo.create({
        listId,
        content,
        quantity: 2,
        position,
        createdByUserId: users.owner,
        approvalStatus: LineApprovalStatus.APPROVED,
      })
    );
  }

  async function comment(lineId: string, times: number): Promise<void> {
    const repo = dataSource.getRepository(LineComment);
    for (let i = 0; i < times; i += 1) {
      await repo.save(
        repo.create({
          lineId,
          authorUserId: users.owner,
          body: `Comment ${i + 1}`,
        })
      );
    }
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

  /** The calls of the count statement made through the basket repository. */
  function countCalls(): jest.SpyInstance {
    return jest.spyOn(baskets, 'query');
  }

  const countsOf = (spy: jest.SpyInstance) =>
    spy.mock.calls.filter(([sql]) => sql === LINE_COMMENT_COUNTS_SQL).length;

  // --- the cases -----------------------------------------------------------

  it('a row of two served entries reads each line’s count', async () => {
    const quiet = await line(ids.weekly, 'Milk');
    const talked = await line(ids.party, 'Milk');
    await comment(talked.id, 3);
    const { basket: held, owner } = await basket(ids.weekly, ids.party);

    const view = await readAs(held.id, owner);

    // One row by name, both lines in it.
    const row = view.rows.find((candidate) =>
      candidate.entries.some((entry) => entry.lineId === quiet.id)
    );
    expect(row?.entries.map((entry) => entry.lineId).sort()).toEqual(
      [quiet.id, talked.id].sort()
    );
    expect(entryOf(view, quiet.id)).toMatchObject({
      listId: ids.weekly,
      commentCount: 0,
    });
    expect(entryOf(view, talked.id)).toMatchObject({
      listId: ids.party,
      commentCount: 3,
    });
    // Served entries name their list in `listId`, never in `commentListId`.
    expect(entryOf(view, quiet.id).commentListId).toBeUndefined();
    expect(entryOf(view, talked.id).commentListId).toBeUndefined();
    expect(view.commentLists).toEqual([]);
  });

  it('a list the reader only reads: the count, commentListId and no listId', async () => {
    const written = await line(ids.weekly, 'Bread');
    const readOnly = await line(ids.party, 'Bread');
    await comment(written.id, 1);
    await comment(readOnly.id, 3);
    const { basket: held, member } = await basket(ids.weekly, ids.party);

    const view = await readAs(held.id, member);

    const served = entryOf(view, written.id);
    expect(served).toMatchObject({
      listId: ids.weekly,
      canWrite: true,
      commentCount: 1,
    });
    expect(served.commentListId).toBeUndefined();

    const readEntry = entryOf(view, readOnly.id);
    expect(readEntry.commentCount).toBe(3);
    expect(readEntry.commentListId).toBe(ids.party);
    expect(readEntry.listId).toBeUndefined();
    expect(readEntry.canWrite).toBe(false);

    // `lists` keeps meaning "served"; the read only list is named apart.
    expect(view.lists.map((ref) => ref.listId)).toEqual([ids.weekly]);
    expect(view.commentLists).toEqual([
      {
        listId: ids.party,
        name: 'Party',
        zoneId: ids.zone,
        zoneName: 'Home',
        canComment: false,
      },
    ]);
  });

  it('DECIDE without WRITE: the list can be commented on', async () => {
    const decided = await line(ids.club, 'Eggs');
    await comment(decided.id, 2);
    const { basket: held, member } = await basket(ids.club);

    const view = await readAs(held.id, member);

    expect(entryOf(view, decided.id)).toMatchObject({
      commentCount: 2,
      commentListId: ids.club,
      canWrite: false,
    });
    expect(view.commentLists).toEqual([
      {
        listId: ids.club,
        name: 'Club',
        zoneId: ids.zone,
        zoneName: 'Home',
        canComment: true,
      },
    ]);
  });

  it('a list the reader cannot read: null, and no commentListId', async () => {
    const hidden = await line(ids.hidden, 'Cake');
    await comment(hidden.id, 4);
    const { basket: held, member } = await basket(ids.hidden);
    const queries = countCalls();

    const view = await readAs(held.id, member);

    const entry = entryOf(view, hidden.id);
    expect(entry.commentCount).toBeNull();
    expect(entry.commentListId).toBeUndefined();
    expect(entry.listId).toBeUndefined();
    expect(view.commentLists).toEqual([]);
    // No readable line, so nothing is counted.
    expect(countsOf(queries)).toBe(0);
  });

  it('a basket that covers nothing asks no permissions and counts nothing', async () => {
    const { basket: held, member } = await basket();
    const permissionQueries = jest.spyOn(
      dataSource.getRepository(ShoppingList),
      'query'
    );
    const queries = countCalls();

    const view = await readAs(held.id, member);

    expect(view.rows).toEqual([]);
    expect(view.commentLists).toEqual([]);
    expect(
      permissionQueries.mock.calls.filter(
        ([sql]) => sql === LIST_PERMISSIONS_AMONG_SQL
      )
    ).toHaveLength(0);
    expect(countsOf(queries)).toBe(0);
  });

  it('a guest reads null on every entry and no commentLists', async () => {
    const written = await line(ids.weekly, 'Rice');
    const readOnly = await line(ids.party, 'Pasta');
    await comment(written.id, 2);
    await comment(readOnly.id, 2);
    const { basket: held, guest } = await basket(ids.weekly, ids.party);
    const permissions = jest.spyOn(listAccess, 'permissionsAmong');
    const queries = countCalls();

    const view = await readAs(held.id, guest);

    for (const entry of view.rows.flatMap((row) => row.entries)) {
      expect(entry.commentCount).toBeNull();
      expect(entry.commentListId).toBeUndefined();
    }
    expect(view.commentLists).toEqual([]);
    // No permissions of the guest's own (they have no account) and no count.
    expect(
      permissions.mock.calls.filter(([userId]) => userId !== users.owner)
    ).toHaveLength(0);
    expect(countsOf(queries)).toBe(0);
  });

  it('one permissionsAmong for the reader and one count query per read', async () => {
    const a = await line(ids.weekly, 'Apples');
    const b = await line(ids.party, 'Pears');
    const c = await line(ids.club, 'Plums');
    await comment(a.id, 1);
    await comment(c.id, 1);
    const {
      basket: held,
      owner,
      member,
    } = await basket(ids.weekly, ids.party, ids.club);

    const permissions = jest.spyOn(listAccess, 'permissionsAmong');
    const queries = countCalls();
    const asMember = await readAs(held.id, member);
    // The member's own, and the owner's for `demandEditable`.
    expect(
      permissions.mock.calls.filter(([userId]) => userId === users.member)
    ).toHaveLength(1);
    expect(permissions).toHaveBeenCalledTimes(2);
    expect(countsOf(queries)).toBe(1);
    expect(entryOf(asMember, b.id).commentCount).toBe(0);

    permissions.mockClear();
    queries.mockClear();
    await readAs(held.id, owner);
    // The owner reading asks once: the same question answers both.
    expect(permissions).toHaveBeenCalledTimes(1);
    expect(countsOf(queries)).toBe(1);
  });

  it('a settle answers its entries with the count, as the read does', async () => {
    const milk = await line(ids.weekly, 'Oat milk');
    // The same name on a list the member only reads: one row, two entries.
    const partyMilk = await line(ids.party, 'Oat milk');
    await comment(milk.id, 2);
    await comment(partyMilk.id, 3);
    const { basket: held, member } = await basket(ids.weekly, ids.party);

    const result = await settle.settle({
      basketId: held.id,
      participantId: member,
      rowKey: milk.id,
      lineIds: [milk.id, partyMilk.id],
      outcome: SettlementOutcome.BOUGHT,
      unit: 'UNIT',
      quantity: 1,
      // Both lines ask for two.
      from: 4,
    });

    expect(result.entries).toHaveLength(2);
    const served = result.entries.find((entry) => entry.lineId === milk.id);
    expect(served).toMatchObject({
      listId: ids.weekly,
      commentCount: 2,
    });
    expect(served?.commentListId).toBeUndefined();
    const readOnly = result.entries.find(
      (entry) => entry.lineId === partyMilk.id
    );
    expect(readOnly).toMatchObject({
      commentListId: ids.party,
      commentCount: 3,
      canWrite: false,
    });
    expect(readOnly?.listId).toBeUndefined();
  });

  it('a finished trip counts no comments', async () => {
    const frozen = await line(ids.weekly, 'Tea');
    await comment(frozen.id, 1);
    const { basket: held, owner, member } = await basket(ids.weekly, ids.party);
    // What the finish freezes: the lines the trip asked (plan 0209).
    const trips = dataSource.getRepository(BasketTripRow);
    await trips.save(
      trips.create({
        basketId: held.id,
        listId: ids.weekly,
        lineId: frozen.id,
        asked: 2,
        unit: 'UNIT',
      } as never)
    );
    await baskets.update({ id: held.id }, { status: BasketStatus.FINISHED });
    const permissions = jest.spyOn(listAccess, 'permissionsAmong');

    for (const reader of [owner, member]) {
      const view = await readAs(held.id, reader);
      expect(entryOf(view, frozen.id).commentCount).toBeNull();
      expect(entryOf(view, frozen.id).commentListId).toBeUndefined();
      expect(view.commentLists).toEqual([]);
    }
    // No reader's permissions are asked for a finished trip.
    expect(
      permissions.mock.calls.filter(([userId]) => userId === users.member)
    ).toHaveLength(0);
  });
});
