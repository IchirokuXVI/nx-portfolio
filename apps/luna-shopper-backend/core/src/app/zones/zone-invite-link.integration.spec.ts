import {
  INVITE_LINK_DEFAULT_TTL_SECONDS,
  InviteLinkState,
  InviteLinkUseOutcome,
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
  ZoneStatus,
  type ZoneInviteLinkView,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  InviteLinkLimitBelowUsesException,
  InviteLinkNotWorkingException,
  NotFoundException,
} from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { CORE_ENTITIES, Zone, ZoneMembership } from '../entities';
import { ZoneAuthzService } from './zone-authz.service';
import { ZoneInviteLinkSweepService } from './zone-invite-link-sweep.service';
import { ZoneInviteLinkService } from './zone-invite-link.service';

/**
 * A group has invite links (backend plan 0287, section 1), against real
 * Postgres. Whether a link works is one SQL fragment on the database clock,
 * the lock of `current` is a Postgres advisory lock, and the sweep is a raw
 * `DELETE`, so only a real database proves any of them.
 *
 * Spec 12, the staff room, is `invite-links-fanout.spec.ts` in realtime; this
 * file asserts the half core owns, that every change emits the event.
 */
describeIntegration('a group has invite links (real Postgres)', () => {
  let dataSource: DataSource;
  let links: ZoneInviteLinkService;
  let sweep: ZoneInviteLinkSweepService;
  const events = { emit: jest.fn(), emitToUsers: jest.fn(), emitTo: jest.fn() };
  const zoneIds: string[] = [];

  /** A group with an owner, an admin, a second admin and a plain member. */
  interface Group {
    zone: string;
    owner: string;
    admin: string;
    other: string;
    member: string;
  }

  async function makeGroup(): Promise<Group> {
    const zones = dataSource.getRepository(Zone);
    const memberships = dataSource.getRepository(ZoneMembership);
    const group = {
      owner: randomUUID(),
      admin: randomUUID(),
      other: randomUUID(),
      member: randomUUID(),
    };
    const zone = await zones.save(
      zones.create({
        name: 'Invite Zone',
        joinCode: `INV${randomUUID().slice(0, 8)}`,
        status: ZoneStatus.ACTIVE,
        ownerUserId: group.owner,
        config: {},
      })
    );
    zoneIds.push(zone.id);
    const row = (userId: string, username: string, role: ZoneRole) =>
      memberships.create({
        zoneId: zone.id,
        userId,
        username,
        role,
        status: MembershipStatus.APPROVED,
      });
    await memberships.save([
      row(group.owner, 'Owner', ZoneRole.OWNER),
      row(group.admin, 'Admin', ZoneRole.ADMIN),
      row(group.other, 'Other', ZoneRole.ADMIN),
      row(group.member, 'Member', ZoneRole.MEMBER),
    ]);
    return { zone: zone.id, ...group };
  }

  /** A use of a link, as backend plan 0288 will write it. */
  async function use(
    link: ZoneInviteLinkView,
    outcome: InviteLinkUseOutcome,
    joined: boolean
  ): Promise<void> {
    await dataSource.query(
      `INSERT INTO "zone_invite_link_uses"
         ("linkId", "zoneId", "userId", "username", "joinedAt", "outcome")
       VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END, $6)`,
      [link.id, link.zoneId, randomUUID(), 'Guest', joined, outcome]
    );
    await dataSource.query(
      `UPDATE "zone_invite_links" SET "useCount" = "useCount" + 1 WHERE "id" = $1`,
      [link.id]
    );
  }

  async function rowCount(zoneId: string, userId: string): Promise<number> {
    const [row] = await dataSource.query(
      `SELECT count(*)::int AS n FROM "zone_invite_links"
        WHERE "zoneId" = $1 AND "createdByUserId" = $2`,
      [zoneId, userId]
    );
    return row.n;
  }

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: requiredEnv('CORE_DB_URL'),
      entities: CORE_ENTITIES,
      synchronize: false,
    });
    await dataSource.initialize();
    links = new ZoneInviteLinkService(
      dataSource,
      dataSource.getRepository(Zone),
      new ZoneAuthzService(dataSource.getRepository(ZoneMembership)),
      events as never,
      new CoreAuditService(dataSource)
    );
    sweep = new ZoneInviteLinkSweepService(dataSource, {
      log: jest.fn(),
      error: jest.fn(),
    } as never);
  });

  afterAll(async () => {
    for (const id of zoneIds) {
      await dataSource.getRepository(Zone).delete({ id });
    }
    await dataSource?.destroy();
  });

  beforeEach(() => {
    events.emit.mockClear();
  });

  it('1. current makes a seven day link with no limit and no approval, then answers it again', async () => {
    const g = await makeGroup();

    const first = await links.current({ userId: g.owner, zoneId: g.zone });
    expect(first).toMatchObject({
      state: InviteLinkState.WORKING,
      ttlSeconds: INVITE_LINK_DEFAULT_TTL_SECONDS,
      maxUses: null,
      requiresApproval: false,
      useCount: 0,
      createdByUsername: 'Owner',
      createdByMe: true,
      people: [],
      endedAt: null,
    });
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(
      Date.parse(first.expiresAt as string) - Date.parse(first.createdAt)
    ).toBe(INVITE_LINK_DEFAULT_TTL_SECONDS * 1000);
    expect(events.emit).toHaveBeenCalledWith(
      RealtimeEvent.ZoneInviteLinksChanged,
      g.zone,
      { zoneId: g.zone }
    );

    events.emit.mockClear();
    const again = await links.current({ userId: g.owner, zoneId: g.zone });
    expect(again.id).toBe(first.id);
    expect(again.token).toBe(first.token);
    // Answering a link changes nothing, so it tells nobody.
    expect(events.emit).not.toHaveBeenCalled();
    expect(await rowCount(g.zone, g.owner)).toBe(1);
  });

  it('2. two current calls at once make one link', async () => {
    const g = await makeGroup();

    // Two calls that merely start together usually run one after the other,
    // which proves nothing. So a third connection holds a lock that lets
    // every read through and stops every insert, and is released only once
    // both calls are waiting on a lock. Without the advisory lock both calls
    // read "no link" and both wait at their insert, and two links are made;
    // with it, the second waits before its read and finds the first link.
    const blocker = dataSource.createQueryRunner();
    await blocker.connect();
    await blocker.startTransaction();
    await blocker.query(
      `LOCK TABLE "zone_invite_links" IN SHARE ROW EXCLUSIVE MODE`
    );
    const both = Promise.all([
      links.current({ userId: g.admin, zoneId: g.zone }),
      links.current({ userId: g.admin, zoneId: g.zone }),
    ]);
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [{ n }] = await dataSource.query(
        `SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`
      );
      if (n >= 2 || Date.now() > deadline) {
        expect(n).toBeGreaterThanOrEqual(2);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await blocker.commitTransaction();
    await blocker.release();

    const [a, b] = await both;
    expect(a.id).toBe(b.id);
    expect(await rowCount(g.zone, g.admin)).toBe(1);
  });

  it('3. two admins get two links', async () => {
    const g = await makeGroup();

    const owners = await links.current({ userId: g.owner, zoneId: g.zone });
    const admins = await links.current({ userId: g.admin, zoneId: g.zone });

    expect(owners.id).not.toBe(admins.id);
    expect(admins.createdByUsername).toBe('Admin');
  });

  it('4. a member who is not staff is refused on every route', async () => {
    const g = await makeGroup();
    const link = await links.current({ userId: g.owner, zoneId: g.zone });
    const asMember = { userId: g.member, zoneId: g.zone };

    await expect(links.current(asMember)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(links.create(asMember)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(
      links.update({ ...asMember, linkId: link.id, maxUses: 3 })
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      links.revoke({ ...asMember, linkId: link.id })
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(links.history(asMember)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(await rowCount(g.zone, g.member)).toBe(0);
  });

  it('5. POST makes a second link and leaves the first working; current then answers the new one', async () => {
    const g = await makeGroup();
    const first = await links.current({ userId: g.owner, zoneId: g.zone });

    const second = await links.create({ userId: g.owner, zoneId: g.zone });

    expect(second.id).not.toBe(first.id);
    const history = await links.history({ userId: g.owner, zoneId: g.zone });
    expect(history.working.map((l) => l.id)).toEqual([second.id, first.id]);
    const current = await links.current({ userId: g.owner, zoneId: g.zone });
    expect(current.id).toBe(second.id);
  });

  it('6. a new link copies the last link, except that no end gives seven days', async () => {
    const g = await makeGroup();
    const chosen = await links.create({
      userId: g.owner,
      zoneId: g.zone,
      ttlSeconds: null,
      maxUses: 5,
      requiresApproval: true,
    });
    expect(chosen).toMatchObject({
      ttlSeconds: null,
      expiresAt: null,
      maxUses: 5,
      requiresApproval: true,
    });

    const copied = await links.create({ userId: g.owner, zoneId: g.zone });
    expect(copied).toMatchObject({
      ttlSeconds: INVITE_LINK_DEFAULT_TTL_SECONDS,
      maxUses: 5,
      requiresApproval: true,
    });

    // An option the body names wins over the copy.
    const named = await links.create({
      userId: g.owner,
      zoneId: g.zone,
      ttlSeconds: 3600,
      maxUses: null,
    });
    expect(named).toMatchObject({
      ttlSeconds: 3600,
      maxUses: null,
      requiresApproval: true,
    });

    // Another admin's links are not theirs to copy.
    const others = await links.current({ userId: g.admin, zoneId: g.zone });
    expect(others).toMatchObject({
      ttlSeconds: INVITE_LINK_DEFAULT_TTL_SECONDS,
      maxUses: null,
      requiresApproval: false,
    });
  });

  describe('7. PATCH', () => {
    let g: Group;
    let link: ZoneInviteLinkView;

    beforeAll(async () => {
      g = await makeGroup();
      link = await links.current({ userId: g.owner, zoneId: g.zone });
    });

    it('keeps the token, and leaves the end alone for the same ttl or a change of approval', async () => {
      const changed = await links.update({
        userId: g.owner,
        zoneId: g.zone,
        linkId: link.id,
        ttlSeconds: link.ttlSeconds,
        requiresApproval: true,
      });

      expect(changed.token).toBe(link.token);
      expect(changed.requiresApproval).toBe(true);
      expect(changed.expiresAt).toBe(link.expiresAt);
      expect(events.emit).toHaveBeenCalledWith(
        RealtimeEvent.ZoneInviteLinksChanged,
        g.zone,
        { zoneId: g.zone }
      );
    });

    it('moves the end from the moment of the change when ttl changes', async () => {
      const [{ now }] = await dataSource.query(`SELECT now() AS now`);
      const changed = await links.update({
        userId: g.owner,
        zoneId: g.zone,
        linkId: link.id,
        ttlSeconds: 3600,
      });

      expect(changed.token).toBe(link.token);
      expect(changed.ttlSeconds).toBe(3600);
      const end = Date.parse(changed.expiresAt as string);
      expect(end).toBeGreaterThanOrEqual(new Date(now).getTime() + 3600_000);
      expect(end).toBeLessThan(Date.parse(link.expiresAt as string));
    });

    it('refuses a limit at or below the uses, and takes one above', async () => {
      await use(link, InviteLinkUseOutcome.JOINED, true);
      await use(link, InviteLinkUseOutcome.WAITING, false);

      await expect(
        links.update({
          userId: g.owner,
          zoneId: g.zone,
          linkId: link.id,
          maxUses: 2,
        })
      ).rejects.toBeInstanceOf(InviteLinkLimitBelowUsesException);

      const changed = await links.update({
        userId: g.owner,
        zoneId: g.zone,
        linkId: link.id,
        maxUses: 3,
      });
      expect(changed).toMatchObject({
        maxUses: 3,
        useCount: 2,
        joinedCount: 1,
        waitingCount: 1,
      });
    });

    it('refuses an admin who did not make the link', async () => {
      await expect(
        links.update({
          userId: g.admin,
          zoneId: g.zone,
          linkId: link.id,
          maxUses: 10,
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a link that does not work', async () => {
      await links.revoke({ userId: g.owner, zoneId: g.zone, linkId: link.id });

      await expect(
        links.update({
          userId: g.owner,
          zoneId: g.zone,
          linkId: link.id,
          maxUses: 10,
        })
      ).rejects.toBeInstanceOf(InviteLinkNotWorkingException);
    });
  });

  it('8. any staff member revokes; a revoked link is listed only if it was used', async () => {
    const g = await makeGroup();
    const unused = await links.create({ userId: g.owner, zoneId: g.zone });
    const used = await links.create({ userId: g.owner, zoneId: g.zone });
    await use(used, InviteLinkUseOutcome.JOINED, true);

    const revoked = await links.revoke({
      userId: g.admin,
      zoneId: g.zone,
      linkId: unused.id,
    });
    expect(revoked).toMatchObject({
      state: InviteLinkState.REVOKED,
      token: null,
      createdByMe: false,
    });
    expect(revoked.endedAt).not.toBeNull();
    await links.revoke({ userId: g.admin, zoneId: g.zone, linkId: used.id });

    // A second revoke of a dead link is refused.
    await expect(
      links.revoke({ userId: g.owner, zoneId: g.zone, linkId: unused.id })
    ).rejects.toBeInstanceOf(InviteLinkNotWorkingException);

    const history = await links.history({ userId: g.owner, zoneId: g.zone });
    expect(history.working).toEqual([]);
    expect(history.ended.map((l) => l.id)).toEqual([used.id]);
    expect(history.ended[0]).toMatchObject({
      state: InviteLinkState.REVOKED,
      token: null,
      joinedCount: 1,
      people: [{ username: 'Guest', outcome: InviteLinkUseOutcome.JOINED }],
    });
  });

  it('9. a link is EXPIRED once the database clock passes its end, with no write', async () => {
    const g = await makeGroup();
    const link = await links.create({
      userId: g.owner,
      zoneId: g.zone,
      ttlSeconds: 1,
    });
    await use(link, InviteLinkUseOutcome.JOINED, true);
    const [{ updatedAt: before }] = await dataSource.query(
      `SELECT "updatedAt" FROM "zone_invite_links" WHERE "id" = $1`,
      [link.id]
    );

    await new Promise((resolve) => setTimeout(resolve, 1500));

    const history = await links.history({ userId: g.owner, zoneId: g.zone });
    expect(history.working).toEqual([]);
    expect(history.ended[0]).toMatchObject({
      id: link.id,
      state: InviteLinkState.EXPIRED,
      token: null,
      endedAt: link.expiresAt,
    });
    const [{ updatedAt: after, revokedAt }] = await dataSource.query(
      `SELECT "updatedAt", "revokedAt" FROM "zone_invite_links" WHERE "id" = $1`,
      [link.id]
    );
    expect(after).toEqual(before);
    expect(revokedAt).toBeNull();
    // `current` no longer answers it.
    const current = await links.current({ userId: g.owner, zoneId: g.zone });
    expect(current.id).not.toBe(link.id);
  });

  it('a link whose limit is reached is USED_UP and ended at its last use', async () => {
    const g = await makeGroup();
    const link = await links.create({
      userId: g.owner,
      zoneId: g.zone,
      maxUses: 1,
    });
    await use(link, InviteLinkUseOutcome.JOINED, true);

    const history = await links.history({ userId: g.owner, zoneId: g.zone });
    const [{ usedAt }] = await dataSource.query(
      `SELECT "usedAt" FROM "zone_invite_link_uses" WHERE "linkId" = $1`,
      [link.id]
    );
    expect(history.ended[0]).toMatchObject({
      id: link.id,
      state: InviteLinkState.USED_UP,
      endedAt: new Date(usedAt).toISOString(),
    });
  });

  it('10. the history lists the working links of every admin, and ended links only with a use', async () => {
    const g = await makeGroup();
    const owners = await links.current({ userId: g.owner, zoneId: g.zone });
    const admins = await links.current({ userId: g.admin, zoneId: g.zone });
    const unusedEnded = await links.create({ userId: g.other, zoneId: g.zone });
    await links.revoke({
      userId: g.other,
      zoneId: g.zone,
      linkId: unusedEnded.id,
    });

    const history = await links.history({ userId: g.admin, zoneId: g.zone });

    expect(history.working.map((l) => l.id)).toEqual([admins.id, owners.id]);
    expect(history.working.map((l) => l.createdByMe)).toEqual([true, false]);
    // The token is answered for every working link, whoever made it.
    expect(history.working.every((l) => l.token !== null)).toBe(true);
    expect(history.ended).toEqual([]);
  });

  it("11. a demoted admin's link still works and still lists", async () => {
    const g = await makeGroup();
    const link = await links.current({ userId: g.admin, zoneId: g.zone });

    await dataSource.query(
      `UPDATE "zone_memberships" SET "role" = 'MEMBER'
        WHERE "zoneId" = $1 AND "userId" = $2`,
      [g.zone, g.admin]
    );

    const history = await links.history({ userId: g.owner, zoneId: g.zone });
    expect(history.working.map((l) => l.id)).toContain(link.id);
    expect(history.working.find((l) => l.id === link.id)?.state).toBe(
      InviteLinkState.WORKING
    );
    // They are no longer staff, so the routes refuse them.
    await expect(
      links.history({ userId: g.admin, zoneId: g.zone })
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Any staff member revokes it.
    await expect(
      links.revoke({ userId: g.owner, zoneId: g.zone, linkId: link.id })
    ).resolves.toMatchObject({ state: InviteLinkState.REVOKED });
  });

  it('12. every change emits zone.inviteLinksChanged with no token', async () => {
    const g = await makeGroup();
    const link = await links.create({ userId: g.owner, zoneId: g.zone });
    await links.update({
      userId: g.owner,
      zoneId: g.zone,
      linkId: link.id,
      maxUses: 4,
    });
    await links.revoke({ userId: g.owner, zoneId: g.zone, linkId: link.id });

    expect(events.emit).toHaveBeenCalledTimes(3);
    for (const call of events.emit.mock.calls) {
      expect(call).toEqual([
        RealtimeEvent.ZoneInviteLinksChanged,
        g.zone,
        { zoneId: g.zone },
      ]);
    }
  });

  it('13. the sweep deletes an old ended link with no use and keeps one with a use', async () => {
    const g = await makeGroup();
    const oldUnused = await links.create({ userId: g.owner, zoneId: g.zone });
    const oldUsed = await links.create({ userId: g.owner, zoneId: g.zone });
    const recentUnused = await links.create({
      userId: g.owner,
      zoneId: g.zone,
    });
    const working = await links.create({ userId: g.owner, zoneId: g.zone });
    await use(oldUsed, InviteLinkUseOutcome.LEFT, true);
    for (const link of [oldUnused, oldUsed, recentUnused]) {
      await links.revoke({ userId: g.owner, zoneId: g.zone, linkId: link.id });
    }
    await dataSource.query(
      `UPDATE "zone_invite_links" SET "revokedAt" = now() - interval '31 days'
        WHERE "id" = ANY($1::uuid[])`,
      [[oldUnused.id, oldUsed.id]]
    );
    await dataSource.query(
      `UPDATE "zone_invite_links" SET "revokedAt" = now() - interval '10 days'
        WHERE "id" = $1`,
      [recentUnused.id]
    );
    // A membership that came through the deleted link loses only the pointer.
    await dataSource.query(
      `UPDATE "zone_memberships" SET "inviteLinkId" = $1
        WHERE "zoneId" = $2 AND "userId" = $3`,
      [oldUnused.id, g.zone, g.member]
    );

    expect(await sweep.sweep()).toBeGreaterThanOrEqual(1);

    const left = await dataSource.query(
      `SELECT "id" FROM "zone_invite_links" WHERE "zoneId" = $1`,
      [g.zone]
    );
    const ids = left.map((r: { id: string }) => r.id);
    expect(ids).not.toContain(oldUnused.id);
    expect(ids).toEqual(
      expect.arrayContaining([oldUsed.id, recentUnused.id, working.id])
    );
    const [membership] = await dataSource.query(
      `SELECT "inviteLinkId" FROM "zone_memberships"
        WHERE "zoneId" = $1 AND "userId" = $2`,
      [g.zone, g.member]
    );
    expect(membership.inviteLinkId).toBeNull();
  });

  describe('12. the operator', () => {
    it('reads the same history, made by nobody it knows', async () => {
      const g = await makeGroup();
      const link = await links.current({ userId: g.owner, zoneId: g.zone });

      const history = await links.historyAsOperator(g.zone);

      expect(history.working.map((l) => l.id)).toEqual([link.id]);
      expect(history.working[0].createdByMe).toBe(false);
    });

    it('revokes with an audit line', async () => {
      const g = await makeGroup();
      const link = await links.current({ userId: g.owner, zoneId: g.zone });
      const operator = randomUUID();

      const revoked = await links.revokeAsOperator(g.zone, link.id, operator);

      expect(revoked.state).toBe(InviteLinkState.REVOKED);
      const audit = await dataSource.query(
        `SELECT "actorId", "action", "before", "after" FROM "core_audit"
          WHERE "entity" = 'zone_invite_links' AND "entityId" = $1`,
        [link.id]
      );
      expect(audit).toHaveLength(1);
      expect(audit[0].actorId).toBe(operator);
      expect(audit[0].after.revokedByUserId).toBe(operator);
      expect(audit[0].before.revokedAt).toBeNull();
      // Only the revoke columns moved, so the token is not in the trail.
      expect(audit[0].after.token).toBeUndefined();
      expect(events.emit).toHaveBeenCalledWith(
        RealtimeEvent.ZoneInviteLinksChanged,
        g.zone,
        { zoneId: g.zone }
      );
    });
  });

  it('14. a link of another group is not found on a change, a revoke and an operator revoke', async () => {
    const mine = await makeGroup();
    const theirs = await makeGroup();
    const foreign = await links.current({
      userId: theirs.owner,
      zoneId: theirs.zone,
    });
    events.emit.mockClear();

    // The caller is staff of their own group and names it, with the id of a
    // link that belongs to the other group.
    await expect(
      links.update({
        userId: mine.owner,
        zoneId: mine.zone,
        linkId: foreign.id,
        maxUses: 5,
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      links.revoke({
        userId: mine.owner,
        zoneId: mine.zone,
        linkId: foreign.id,
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      links.revokeAsOperator(mine.zone, foreign.id, randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);

    // The other group's link is untouched, and nobody was told anything.
    const [row] = await dataSource.query(
      `SELECT "maxUses", "revokedAt", "revokedByUserId" FROM "zone_invite_links"
        WHERE "id" = $1`,
      [foreign.id]
    );
    expect(row).toEqual({
      maxUses: null,
      revokedAt: null,
      revokedByUserId: null,
    });
    const audit = await dataSource.query(
      `SELECT 1 FROM "core_audit"
        WHERE "entity" = 'zone_invite_links' AND "entityId" = $1`,
      [foreign.id]
    );
    expect(audit).toEqual([]);
    expect(events.emit).not.toHaveBeenCalled();
  });
});
