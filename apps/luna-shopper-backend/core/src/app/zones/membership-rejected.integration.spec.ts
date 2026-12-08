import {
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  NotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { insertWorkingInviteLink } from '@portfolio/luna-shopper/test-fixtures';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import {
  CORE_ENTITIES,
  ListAccess,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import { SharedListGrantService } from '../lists/shared-list-grant.service';
import { MemberListingService } from './member-listing.service';
import { MembershipService } from './membership.service';
import { ZoneAuthzService } from './zone-authz.service';
import { ZoneCountsService } from './zone-counts.service';
import { ZoneInviteLinkJoinService } from './zone-invite-link-join.service';
import { ZoneService } from './zone.service';

/**
 * A rejected request keeps its row (backend plan 0286, section 1), against
 * real Postgres. The status is a value the migration adds to an enum type, so
 * only a real database proves that the write lands and that every reader's
 * status filter leaves the row out.
 */
describeIntegration('a rejected request keeps its row (real Postgres)', () => {
  let dataSource: DataSource;
  let zones: ZoneService;
  let memberships: MembershipService;
  let members: MemberListingService;
  let authz: ZoneAuthzService;
  let counts: ZoneCountsService;
  const emitted: [RealtimeEvent, unknown, unknown][] = [];
  const events = {
    emit: jest.fn(),
    emitToUsers: jest.fn(),
    emitTo: jest.fn(
      (event: RealtimeEvent, audience: unknown, payload: unknown) => {
        emitted.push([event, audience, payload]);
      }
    ),
  };

  const ids = {
    zone: '',
    owner: randomUUID(),
    member: randomUUID(),
    applicant: randomUUID(),
    secondApplicant: randomUUID(),
    thirdApplicant: randomUUID(),
    sharedApplicant: randomUUID(),
    operatorSharedApplicant: randomUUID(),
    operator: randomUUID(),
  };
  let inviteToken = '';
  let joins: ZoneInviteLinkJoinService;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: requiredEnv('CORE_DB_URL'),
      entities: CORE_ENTITIES,
      synchronize: false,
    });
    await dataSource.initialize();

    const repo = dataSource.getRepository(ZoneMembership);
    const audit = new CoreAuditService(dataSource);
    const announcer = fakeBasketAnnouncer();
    authz = new ZoneAuthzService(repo);
    counts = new ZoneCountsService(repo, events as never);
    zones = new ZoneService(
      dataSource,
      dataSource.getRepository(Zone),
      repo,
      authz,
      counts,
      events as never,
      audit,
      announcer
    );
    memberships = new MembershipService(
      dataSource,
      repo,
      authz,
      new SharedListGrantService(),
      counts,
      events as never,
      audit,
      announcer
    );
    members = new MemberListingService(repo, authz);
    joins = new ZoneInviteLinkJoinService(
      dataSource,
      memberships,
      counts,
      events as never
    );

    const zone = await dataSource.getRepository(Zone).save(
      dataSource.getRepository(Zone).create({
        name: 'Rejection Zone',
        status: ZoneStatus.ACTIVE,
        ownerUserId: ids.owner,
        config: {},
      })
    );
    ids.zone = zone.id;
    // A link that asks for approval, so every request below waits, as a
    // request by code did before backend plan 0289.
    inviteToken = await insertWorkingInviteLink(dataSource, {
      zoneId: zone.id,
      createdByUserId: ids.owner,
      createdByUsername: 'Owner',
      requiresApproval: true,
    });
    await repo.save([
      repo.create({
        zoneId: zone.id,
        userId: ids.owner,
        username: 'Owner',
        role: ZoneRole.OWNER,
        status: MembershipStatus.APPROVED,
      }),
      repo.create({
        zoneId: zone.id,
        userId: ids.member,
        username: 'Member',
        role: ZoneRole.MEMBER,
        status: MembershipStatus.APPROVED,
      }),
    ]);
  });

  afterAll(async () => {
    if (ids.zone) {
      await dataSource.getRepository(Zone).delete({ id: ids.zone });
    }
    await dataSource?.destroy();
  });

  beforeEach(() => {
    emitted.length = 0;
    events.emit.mockClear();
    events.emitToUsers.mockClear();
    events.emitTo.mockClear();
  });

  async function rowsOf(userId: string): Promise<ZoneMembership[]> {
    return dataSource
      .getRepository(ZoneMembership)
      .find({ where: { zoneId: ids.zone, userId } });
  }

  async function ask(userId: string, username: string): Promise<string> {
    const view = await joins.join({ userId, inviteToken, username });
    expect(view.status).toBe(MembershipStatus.PENDING);
    return view.id;
  }

  describe('the owner rejects a pending request', () => {
    let membershipId = '';

    beforeAll(async () => {
      membershipId = await ask(ids.applicant, 'Applicant');
    });

    it('leaves one row with REJECTED, and emits MemberRejected as before', async () => {
      const pendingBefore = (await counts.countsFor(ids.zone))
        .pendingRequestCount;

      await expect(
        memberships.reject({
          userId: ids.owner,
          zoneId: ids.zone,
          membershipId,
        })
      ).resolves.toEqual({ id: membershipId });

      const rows = await rowsOf(ids.applicant);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: membershipId,
        status: MembershipStatus.REJECTED,
      });
      expect(emitted).toContainEqual([
        RealtimeEvent.MemberRejected,
        { zoneId: ids.zone, userIds: [ids.applicant] },
        { id: membershipId, userId: ids.applicant },
      ]);
      // The staff counts no longer count the request.
      expect((await counts.countsFor(ids.zone)).pendingRequestCount).toBe(
        pendingBefore - 1
      );
    });

    it('answers listMine, countsMine and get as if the row did not exist', async () => {
      const page = await zones.listMine({ userId: ids.applicant });
      expect(page.items.map((zone) => zone.id)).not.toContain(ids.zone);

      await expect(
        zones.countsMine({ userId: ids.applicant })
      ).resolves.toEqual({ owned: 0, joined: 0, pending: 0, total: 0 });

      await expect(
        zones.get({ userId: ids.applicant, zoneId: ids.zone })
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('gives no access, with the same 404 a missing row gave', async () => {
      await expect(
        authz.requireApproved(ids.zone, ids.applicant)
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        authz.requireMember(ids.zone, ids.applicant)
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is not in the default roster or the pending requests', async () => {
      const roster = await members.list({
        userId: ids.owner,
        zoneId: ids.zone,
      });
      expect(roster.items.map((m) => m.id)).not.toContain(membershipId);

      const pending = await members.list({
        userId: ids.owner,
        zoneId: ids.zone,
        statuses: [MembershipStatus.PENDING],
      });
      expect(pending.items.map((m) => m.id)).not.toContain(membershipId);
    });

    it('answers statuses=REJECTED to an admin and refuses a member', async () => {
      const page = await members.list({
        userId: ids.owner,
        zoneId: ids.zone,
        statuses: [MembershipStatus.REJECTED],
      });
      expect(page.items.map((m) => [m.id, m.status])).toEqual([
        [membershipId, MembershipStatus.REJECTED],
      ]);

      await expect(
        members.list({
          userId: ids.member,
          zoneId: ids.zone,
          statuses: [MembershipStatus.REJECTED],
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a second rejection of a row that is not pending, as today', async () => {
      await expect(
        memberships.reject({
          userId: ids.owner,
          zoneId: ids.zone,
          membershipId,
        })
      ).rejects.toBeInstanceOf(ValidationException);
      const rows = await rowsOf(ids.applicant);
      expect(rows[0].status).toBe(MembershipStatus.REJECTED);
    });

    it('lets the person ask again, landing in PENDING on the same row', async () => {
      const again = await ask(ids.applicant, 'Applicant again');

      expect(again).toBe(membershipId);
      const rows = await rowsOf(ids.applicant);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: membershipId,
        status: MembershipStatus.PENDING,
        username: 'Applicant again',
      });
    });
  });

  describe('an operator rejects a pending request', () => {
    it('keeps the row as REJECTED and writes its audit line', async () => {
      const membershipId = await ask(ids.secondApplicant, 'Second');
      emitted.length = 0;

      await expect(
        memberships.rejectAsOperator(ids.zone, membershipId, ids.operator)
      ).resolves.toEqual({ id: membershipId });

      const rows = await rowsOf(ids.secondApplicant);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe(MembershipStatus.REJECTED);
      expect(emitted).toContainEqual([
        RealtimeEvent.MemberRejected,
        { zoneId: ids.zone, userIds: [ids.secondApplicant] },
        { id: membershipId, userId: ids.secondApplicant },
      ]);

      const trail = (await dataSource.query(
        `SELECT "actorId", "action", "entity", "before", "after"
           FROM "core_audit" WHERE "entityId" = $1::uuid`,
        [membershipId]
      )) as {
        actorId: string;
        action: string;
        entity: string;
        before: Record<string, unknown>;
        after: Record<string, unknown>;
      }[];
      expect(trail).toEqual([
        {
          actorId: ids.operator,
          action: 'UPDATE',
          entity: 'zone_memberships',
          before: { status: MembershipStatus.PENDING },
          after: { status: MembershipStatus.REJECTED },
        },
      ]);

      await expect(
        memberships.rejectAsOperator(ids.zone, membershipId, ids.operator)
      ).rejects.toBeInstanceOf(ValidationException);
    });
  });

  describe('a mutator aimed at a REJECTED row', () => {
    let membershipId = '';
    let before: ZoneMembership;

    beforeAll(async () => {
      membershipId = await ask(ids.thirdApplicant, 'Third');
      await memberships.reject({
        userId: ids.owner,
        zoneId: ids.zone,
        membershipId,
      });
      [before] = await rowsOf(ids.thirdApplicant);
      expect(before.status).toBe(MembershipStatus.REJECTED);
    });

    const attempts: [string, () => Promise<unknown>][] = [
      [
        'kick',
        () =>
          memberships.kick({
            userId: ids.owner,
            zoneId: ids.zone,
            membershipId,
          }),
      ],
      [
        'ban',
        () =>
          memberships.ban({
            userId: ids.owner,
            zoneId: ids.zone,
            membershipId,
          }),
      ],
      [
        'kickAsOperator',
        () => memberships.kickAsOperator(ids.zone, membershipId, ids.operator),
      ],
      [
        'banAsOperator',
        () => memberships.banAsOperator(ids.zone, membershipId, ids.operator),
      ],
      [
        'setRole',
        () =>
          zones.setRole({
            userId: ids.owner,
            zoneId: ids.zone,
            membershipId,
            role: ZoneRole.ADMIN,
          }),
      ],
      [
        'setRoleAsOperator',
        () =>
          zones.setRoleAsOperator(
            ids.zone,
            membershipId,
            ZoneRole.ADMIN,
            ids.operator
          ),
      ],
      [
        'transferOwnership',
        () =>
          zones.transferOwnership({
            userId: ids.owner,
            zoneId: ids.zone,
            membershipId,
          }),
      ],
      [
        'transferOwnershipAsOperator',
        () =>
          zones.transferOwnershipAsOperator(
            ids.zone,
            membershipId,
            ids.operator
          ),
      ],
    ];

    it.each(attempts)(
      '%s answers the 404 a deleted row gave, changes nothing and emits nothing',
      async (_name, attempt) => {
        await expect(attempt()).rejects.toThrow(
          new NotFoundException('Membership not found in this zone')
        );

        const [row] = await rowsOf(ids.thirdApplicant);
        expect(row).toMatchObject({
          status: MembershipStatus.REJECTED,
          role: before.role,
          updatedAt: before.updatedAt,
        });
        const zone = await dataSource
          .getRepository(Zone)
          .findOneByOrFail({ id: ids.zone });
        expect(zone.ownerUserId).toBe(ids.owner);
        expect(events.emit).not.toHaveBeenCalled();
        expect(events.emitToUsers).not.toHaveBeenCalled();
        expect(events.emitTo).not.toHaveBeenCalled();

        const trail = (await dataSource.query(
          `SELECT 1 FROM "core_audit" WHERE "entityId" = $1::uuid`,
          [membershipId]
        )) as unknown[];
        expect(trail).toEqual([]);
      }
    );
  });

  describe('the list access rows of a rejected request', () => {
    let listId = '';

    beforeAll(async () => {
      const lists = dataSource.getRepository(ShoppingList);
      const list = await lists.save(
        lists.create({
          zoneId: ids.zone,
          name: 'Shared before approval',
          createdByUserId: ids.owner,
        })
      );
      listId = list.id;
    });

    async function grantTo(membershipId: string): Promise<void> {
      const access = dataSource.getRepository(ListAccess);
      await access.save(
        access.create({
          listId,
          membershipId,
          permissions: [ListPermission.READ, ListPermission.WRITE],
        })
      );
      expect(await access.countBy({ membershipId })).toBe(1);
    }

    it.each([
      ['the owner', 'owner'],
      ['an operator', 'operator'],
    ] as const)(
      'are deleted when %s rejects, as the cascade did, and do not return on rejoin',
      async (_label, by) => {
        const person =
          by === 'owner' ? ids.sharedApplicant : ids.operatorSharedApplicant;
        const membershipId = await ask(person, `Shared ${by}`);
        await grantTo(membershipId);

        if (by === 'owner') {
          await memberships.reject({
            userId: ids.owner,
            zoneId: ids.zone,
            membershipId,
          });
        } else {
          await memberships.rejectAsOperator(
            ids.zone,
            membershipId,
            ids.operator
          );
        }

        const access = dataSource.getRepository(ListAccess);
        expect(await access.countBy({ membershipId })).toBe(0);

        const again = await ask(person, `Shared ${by} again`);
        expect(again).toBe(membershipId);
        expect(await access.countBy({ membershipId })).toBe(0);
      }
    );
  });
});
