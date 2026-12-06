import {
  InviteLinkUseOutcome,
  InviteLinkViewer,
  JoinWaitReason,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
  ZoneStatus,
  type ZoneInviteLinkView,
} from '@portfolio/luna-shopper/contracts';
import {
  ConflictException,
  ForbiddenException,
  InviteLinkNotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import {
  CORE_ENTITIES,
  ListAccess,
  MergeRequest,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import { SharedListGrantService } from '../lists/shared-list-grant.service';
import { MergeService } from '../merge/merge.service';
import { MembershipService } from './membership.service';
import { ZoneAuthzService } from './zone-authz.service';
import { ZoneCountsService } from './zone-counts.service';
import { ZoneInviteLinkJoinService } from './zone-invite-link-join.service';
import { ZoneInviteLinkService } from './zone-invite-link.service';
import { ZoneController } from './zone.controller';
import { ZoneService } from './zone.service';

/**
 * A person joins with an invite link (backend plan 0288, section 1), against
 * real Postgres. Whether a link works is SQL on the database clock, the limit
 * holds under a row lock, and the shared list grant runs inside the join's
 * transaction, so only a real database proves them.
 *
 * Spec 8, a guest with no session, and spec 12, a body with both or neither,
 * are the gateway's (`zone-join-invite.controller.spec.ts`) and the backend
 * e2e's; this file asserts that core refuses both or neither too.
 */
describeIntegration(
  'a person joins with an invite link (real Postgres)',
  () => {
    let dataSource: DataSource;
    let links: ZoneInviteLinkService;
    let joins: ZoneInviteLinkJoinService;
    let memberships: MembershipService;
    let controller: ZoneController;
    let zoneService: ZoneService;
    let merges: MergeService;
    const emitted: string[] = [];
    const events = {
      emit: jest.fn((event: RealtimeEvent) => {
        emitted.push(event);
      }),
      emitToUsers: jest.fn(),
      emitTo: jest.fn((event: RealtimeEvent) => {
        emitted.push(event);
      }),
    };
    const zoneIds: string[] = [];

    interface Group {
      zone: string;
      owner: string;
      admin: string;
      member: string;
      list: string;
    }

    async function makeGroup(): Promise<Group> {
      const zones = dataSource.getRepository(Zone);
      const repo = dataSource.getRepository(ZoneMembership);
      const g = {
        owner: randomUUID(),
        admin: randomUUID(),
        member: randomUUID(),
      };
      const zone = await zones.save(
        zones.create({
          name: 'Link Zone',
          joinCode: `LNK${randomUUID().slice(0, 8)}`,
          status: ZoneStatus.ACTIVE,
          ownerUserId: g.owner,
          config: {},
        })
      );
      zoneIds.push(zone.id);
      const row = (userId: string, username: string, role: ZoneRole) =>
        repo.create({
          zoneId: zone.id,
          userId,
          username,
          role,
          status: MembershipStatus.APPROVED,
        });
      await repo.save([
        row(g.owner, 'Owner', ZoneRole.OWNER),
        row(g.admin, 'Admin', ZoneRole.ADMIN),
        row(g.member, 'Member', ZoneRole.MEMBER),
      ]);
      const lists = dataSource.getRepository(ShoppingList);
      const list = await lists.save(
        lists.create({
          zoneId: zone.id,
          name: 'Shared',
          createdByUserId: g.owner,
          sharedWithZone: true,
        })
      );
      return { zone: zone.id, ...g, list: list.id };
    }

    async function link(
      g: Group,
      options: { maxUses?: number | null; requiresApproval?: boolean } = {}
    ): Promise<ZoneInviteLinkView> {
      return links.create({ userId: g.admin, zoneId: g.zone, ...options });
    }

    async function membershipOf(
      g: Group,
      userId: string
    ): Promise<ZoneMembership> {
      return dataSource
        .getRepository(ZoneMembership)
        .findOneOrFail({ where: { zoneId: g.zone, userId } });
    }

    async function useOf(
      linkId: string,
      userId: string
    ): Promise<{ outcome: string; joinedAt: Date | null } | undefined> {
      const [row] = await dataSource.query(
        `SELECT "outcome", "joinedAt" FROM "zone_invite_link_uses"
        WHERE "linkId" = $1 AND "userId" = $2`,
        [linkId, userId]
      );
      return row;
    }

    async function useCount(linkId: string): Promise<number> {
      const [row] = await dataSource.query(
        `SELECT "useCount" FROM "zone_invite_links" WHERE "id" = $1`,
        [linkId]
      );
      return row.useCount;
    }

    async function setStatus(
      g: Group,
      userId: string,
      status: MembershipStatus
    ): Promise<void> {
      const repo = dataSource.getRepository(ZoneMembership);
      await repo.save(
        repo.create({
          zoneId: g.zone,
          userId,
          username: 'Before',
          role: ZoneRole.MEMBER,
          status,
        })
      );
    }

    const join = (token: string, userId: string, username = 'Guest') =>
      joins.join({ userId, inviteToken: token, username });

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
      const authz = new ZoneAuthzService(repo);
      const counts = new ZoneCountsService(repo, events as never);
      links = new ZoneInviteLinkService(
        dataSource,
        dataSource.getRepository(Zone),
        authz,
        events as never,
        audit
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
      joins = new ZoneInviteLinkJoinService(
        dataSource,
        memberships,
        counts,
        events as never
      );
      const zones = new ZoneService(
        dataSource,
        dataSource.getRepository(Zone),
        repo,
        authz,
        counts,
        events as never,
        audit,
        announcer
      );
      controller = new ZoneController(zones, joins);
      zoneService = zones;
      merges = new MergeService(
        dataSource,
        dataSource.getRepository(MergeRequest),
        repo,
        authz,
        events as never,
        announcer
      );
    });

    afterAll(async () => {
      for (const id of zoneIds) {
        await dataSource.getRepository(Zone).delete({ id });
      }
      await dataSource?.destroy();
    });

    beforeEach(() => {
      emitted.length = 0;
      events.emit.mockClear();
      events.emitTo.mockClear();
    });

    it('1. the preview names the group and its inviter, and one 404 for every dead token', async () => {
      const g = await makeGroup();
      const working = await link(g, { requiresApproval: true });

      await expect(
        joins.preview({ token: working.token as string })
      ).resolves.toEqual({
        zoneName: 'Link Zone',
        invitedBy: 'Admin',
        requiresApproval: true,
        viewer: null,
      });

      const expired = await link(g);
      await dataSource.query(
        `UPDATE "zone_invite_links" SET "expiresAt" = now() - interval '1 minute'
        WHERE "id" = $1`,
        [expired.id]
      );
      const revoked = await link(g);
      await links.revoke({
        userId: g.owner,
        zoneId: g.zone,
        linkId: revoked.id,
      });
      const usedUp = await link(g, { maxUses: 1 });
      await join(usedUp.token as string, randomUUID());
      const invented = randomBytes(24).toString('base64url');

      const answers: unknown[] = [];
      for (const token of [
        expired.token,
        revoked.token,
        usedUp.token,
        invented,
      ]) {
        answers.push(
          await joins
            .preview({ token: token as string, userId: randomUUID() })
            .catch((error: unknown) => error)
        );
      }
      for (const answer of answers) {
        expect(answer).toBeInstanceOf(InviteLinkNotFoundException);
      }
      // The same message for each, so not even the detail tells them apart.
      expect(new Set(answers.map((a) => (a as Error).message)).size).toBe(1);
      // Read only: a preview counted nothing.
      expect(await useCount(working.id)).toBe(0);
    });

    it('2. the preview answers viewer from the session, and zoneId only to a member or a person who waits', async () => {
      const g = await makeGroup();
      const l = await link(g, { maxUses: 1 });
      const token = l.token as string;
      const waiting = randomUUID();
      const kicked = randomUUID();
      const rejected = randomUUID();
      const banned = randomUUID();
      await setStatus(g, waiting, MembershipStatus.PENDING);
      await setStatus(g, kicked, MembershipStatus.KICKED);
      await setStatus(g, rejected, MembershipStatus.REJECTED);
      await setStatus(g, banned, MembershipStatus.BANNED);

      const cases: [string, InviteLinkViewer, boolean][] = [
        [g.member, InviteLinkViewer.MEMBER, true],
        [waiting, InviteLinkViewer.WAITING, true],
        [kicked, InviteLinkViewer.KICKED, false],
        [rejected, InviteLinkViewer.REJECTED, false],
        [banned, InviteLinkViewer.BANNED, false],
        [randomUUID(), InviteLinkViewer.NONE, false],
      ];
      for (const [userId, viewer, withZone] of cases) {
        const view = await joins.preview({ token, userId });
        expect(view.viewer).toBe(viewer);
        if (withZone) {
          expect(view.zoneId).toBe(g.zone);
        } else {
          expect(view).not.toHaveProperty('zoneId');
        }
      }

      // Used up: a member and a person who waits still get the 200, nobody
      // else does.
      await join(token, randomUUID());
      await expect(
        joins.preview({ token, userId: g.member })
      ).resolves.toMatchObject({
        viewer: InviteLinkViewer.MEMBER,
        zoneId: g.zone,
      });
      await expect(
        joins.preview({ token, userId: waiting })
      ).resolves.toMatchObject({ viewer: InviteLinkViewer.WAITING });
      await expect(
        joins.preview({ token, userId: kicked })
      ).rejects.toBeInstanceOf(InviteLinkNotFoundException);
      await expect(joins.preview({ token })).rejects.toBeInstanceOf(
        InviteLinkNotFoundException
      );
    });

    it('3. a link with no approval lets the person in, with the shared lists, the maker as approver and a JOINED use', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const guest = randomUUID();
      emitted.length = 0;

      const answer = await join(l.token as string, guest, 'Gus');

      expect(answer).toMatchObject({
        status: MembershipStatus.APPROVED,
        userId: guest,
        username: 'Gus',
        waitReason: null,
      });
      const row = await membershipOf(g, guest);
      expect(row.approvedByUserId).toBe(g.admin);
      expect(row.inviteLinkId).toBe(l.id);
      const access = await dataSource
        .getRepository(ListAccess)
        .findOne({ where: { listId: g.list, membershipId: row.id } });
      expect(access?.permissions).toEqual(
        expect.arrayContaining([ListPermission.READ])
      );
      const use = await useOf(l.id, guest);
      expect(use?.outcome).toBe(InviteLinkUseOutcome.JOINED);
      expect(use?.joinedAt).not.toBeNull();
      expect(await useCount(l.id)).toBe(1);

      // Section 5: what a join emits, then what an approval emits, then the
      // links changed.
      expect(emitted).toEqual([
        RealtimeEvent.MemberJoined,
        RealtimeEvent.ZoneCountsUpdated,
        RealtimeEvent.MemberApproved,
        RealtimeEvent.ZoneCountsUpdated,
        RealtimeEvent.ZoneInviteLinksChanged,
      ]);
      expect(events.emitTo.mock.calls[0][2]).toMatchObject({
        status: MembershipStatus.PENDING,
      });
    });

    it('4. a link with approval waits; an approval then joins, a rejection rejects', async () => {
      const g = await makeGroup();
      const l = await link(g, { requiresApproval: true });
      const first = randomUUID();
      const second = randomUUID();
      emitted.length = 0;

      const a = await join(l.token as string, first);
      const b = await join(l.token as string, second);
      expect(a).toMatchObject({
        status: MembershipStatus.PENDING,
        waitReason: JoinWaitReason.LINK,
      });
      expect(b.waitReason).toBe(JoinWaitReason.LINK);
      expect(await useOf(l.id, first)).toMatchObject({
        outcome: InviteLinkUseOutcome.WAITING,
        joinedAt: null,
      });
      expect(emitted).toEqual([
        RealtimeEvent.MemberJoined,
        RealtimeEvent.ZoneCountsUpdated,
        RealtimeEvent.ZoneInviteLinksChanged,
        RealtimeEvent.MemberJoined,
        RealtimeEvent.ZoneCountsUpdated,
        RealtimeEvent.ZoneInviteLinksChanged,
      ]);

      emitted.length = 0;
      await memberships.approve({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: a.id,
      });
      const joined = await useOf(l.id, first);
      expect(joined?.outcome).toBe(InviteLinkUseOutcome.JOINED);
      expect(joined?.joinedAt).not.toBeNull();
      expect((await membershipOf(g, first)).approvedByUserId).toBe(g.owner);
      expect(emitted).toContain(RealtimeEvent.ZoneInviteLinksChanged);

      await memberships.reject({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: b.id,
      });
      expect(await useOf(l.id, second)).toMatchObject({
        outcome: InviteLinkUseOutcome.REJECTED,
        joinedAt: null,
      });
    });

    it('5. a kicked or a rejected person waits on a link with no approval', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const kicked = randomUUID();
      const rejected = randomUUID();
      await setStatus(g, kicked, MembershipStatus.KICKED);
      await setStatus(g, rejected, MembershipStatus.REJECTED);

      await expect(join(l.token as string, kicked)).resolves.toMatchObject({
        status: MembershipStatus.PENDING,
        waitReason: JoinWaitReason.KICKED,
      });
      await expect(join(l.token as string, rejected)).resolves.toMatchObject({
        status: MembershipStatus.PENDING,
        waitReason: JoinWaitReason.REJECTED,
      });
      expect((await useOf(l.id, kicked))?.outcome).toBe(
        InviteLinkUseOutcome.WAITING
      );
      expect(await useCount(l.id)).toBe(2);
    });

    it('6. a banned person and a member are refused, and no use is counted', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const banned = randomUUID();
      const waiting = randomUUID();
      await setStatus(g, banned, MembershipStatus.BANNED);
      await setStatus(g, waiting, MembershipStatus.PENDING);

      await expect(join(l.token as string, banned)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      await expect(join(l.token as string, g.member)).rejects.toBeInstanceOf(
        ConflictException
      );
      await expect(join(l.token as string, waiting)).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(await useCount(l.id)).toBe(0);
      await expect(
        dataSource.query(
          `SELECT 1 FROM "zone_invite_link_uses" WHERE "linkId" = $1`,
          [l.id]
        )
      ).resolves.toEqual([]);
    });

    it('7. two joins at once on a link with one place left: one is in, one gets the 404', async () => {
      const g = await makeGroup();
      const l = await link(g, { maxUses: 2 });
      await join(l.token as string, randomUUID());

      // Two joins that merely start together usually run one after the other,
      // which proves nothing. A third connection holds a lock that lets every
      // plain read through and stops the row lock each join takes first, and
      // lets go only once both joins wait on it. Then one takes the row, and
      // the other reads it again as the first one left it.
      const blocker = dataSource.createQueryRunner();
      await blocker.connect();
      await blocker.startTransaction();
      await blocker.query(`LOCK TABLE "zone_invite_links" IN EXCLUSIVE MODE`);
      const both = Promise.allSettled([
        join(l.token as string, randomUUID()),
        join(l.token as string, randomUUID()),
      ]);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [{ n }] = await dataSource.query(
          `SELECT count(*)::int AS n FROM pg_locks
          WHERE NOT granted AND relation = '"zone_invite_links"'::regclass`
        );
        if (n >= 2 || Date.now() > deadline) {
          expect(n).toBeGreaterThanOrEqual(2);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await blocker.commitTransaction();
      await blocker.release();

      const results = await both;
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected'
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(InviteLinkNotFoundException);
      expect(await useCount(l.id)).toBe(2);
    });

    it('9. a kick after a direct join sets the use to KICKED and keeps joinedAt', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const guest = randomUUID();
      const joined = await join(l.token as string, guest);
      const before = await useOf(l.id, guest);

      await memberships.kick({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: joined.id,
      });

      const after = await useOf(l.id, guest);
      expect(after?.outcome).toBe(InviteLinkUseOutcome.KICKED);
      expect(after?.joinedAt).toEqual(before?.joinedAt);
      expect(after?.joinedAt).not.toBeNull();

      // A ban moves it again.
      await memberships.ban({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: joined.id,
      });
      expect((await useOf(l.id, guest))?.outcome).toBe(
        InviteLinkUseOutcome.BANNED
      );
    });

    it('10. a person who joins through a second link keeps the use on the first', async () => {
      const g = await makeGroup();
      const first = await link(g);
      const second = await link(g);
      const guest = randomUUID();
      const joined = await join(first.token as string, guest);
      await memberships.kick({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: joined.id,
      });

      await expect(join(second.token as string, guest)).resolves.toMatchObject({
        waitReason: JoinWaitReason.KICKED,
      });
      expect((await membershipOf(g, guest)).inviteLinkId).toBe(second.id);

      await memberships.approve({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: joined.id,
      });
      expect((await useOf(second.id, guest))?.outcome).toBe(
        InviteLinkUseOutcome.JOINED
      );
      expect((await useOf(first.id, guest))?.outcome).toBe(
        InviteLinkUseOutcome.KICKED
      );
    });

    it('counts a person once per link when they use it again', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const guest = randomUUID();
      const joined = await join(l.token as string, guest);
      await memberships.kick({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: joined.id,
      });

      await join(l.token as string, guest);

      expect(await useCount(l.id)).toBe(1);
      expect((await useOf(l.id, guest))?.outcome).toBe(
        InviteLinkUseOutcome.WAITING
      );
    });

    it('12. core refuses both and neither of inviteToken and joinCode', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const zone = await dataSource
        .getRepository(Zone)
        .findOneByOrFail({ id: g.zone });

      expect(() =>
        controller.join({
          userId: randomUUID(),
          username: 'Both',
          inviteToken: l.token as string,
          joinCode: zone.joinCode,
        })
      ).toThrow(ValidationException);
      expect(() =>
        controller.join({ userId: randomUUID(), username: 'Neither' })
      ).toThrow(ValidationException);
    });

    it('13. a join with a code behaves as before: PENDING, no use, no link', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const zone = await dataSource
        .getRepository(Zone)
        .findOneByOrFail({ id: g.zone });
      const guest = randomUUID();
      emitted.length = 0;

      const answer = await controller.join({
        userId: guest,
        username: 'Coder',
        joinCode: zone.joinCode,
      });

      expect(answer.status).toBe(MembershipStatus.PENDING);
      expect(answer).not.toHaveProperty('waitReason');
      expect((await membershipOf(g, guest)).inviteLinkId).toBeNull();
      expect(await useCount(l.id)).toBe(0);
      expect(emitted).not.toContain(RealtimeEvent.ZoneInviteLinksChanged);
    });

    it('a merge that kicks its source sets the use of its link to KICKED and announces the links', async () => {
      const g = await makeGroup();
      const l = await link(g);
      const guest = randomUUID();
      await join(l.token as string, guest);
      const before = await useOf(l.id, guest);
      expect(before?.outcome).toBe(InviteLinkUseOutcome.JOINED);
      const request = await merges.request({
        userId: g.owner,
        zoneId: g.zone,
        sourceUserId: guest,
        targetUserId: g.member,
      });
      emitted.length = 0;

      await merges.approve({ userId: g.owner, mergeId: request.id });

      expect((await membershipOf(g, guest)).status).toBe(
        MembershipStatus.KICKED
      );
      const after = await useOf(l.id, guest);
      expect(after?.outcome).toBe(InviteLinkUseOutcome.KICKED);
      expect(after?.joinedAt).toEqual(before?.joinedAt);
      expect(emitted).toContain(RealtimeEvent.ZoneInviteLinksChanged);
    });

    it('an ownership transfer to a person who waits on a link sets the use to JOINED and announces the links', async () => {
      const g = await makeGroup();
      const l = await link(g, { requiresApproval: true });
      const guest = randomUUID();
      const waiting = await join(l.token as string, guest);
      expect(waiting.status).toBe(MembershipStatus.PENDING);
      expect((await useOf(l.id, guest))?.outcome).toBe(
        InviteLinkUseOutcome.WAITING
      );
      emitted.length = 0;

      await zoneService.transferOwnership({
        userId: g.owner,
        zoneId: g.zone,
        membershipId: waiting.id,
      });

      expect((await membershipOf(g, guest)).status).toBe(
        MembershipStatus.APPROVED
      );
      const after = await useOf(l.id, guest);
      expect(after?.outcome).toBe(InviteLinkUseOutcome.JOINED);
      expect(after?.joinedAt).not.toBeNull();
      expect(emitted).toContain(RealtimeEvent.ZoneInviteLinksChanged);
    });
  }
);
