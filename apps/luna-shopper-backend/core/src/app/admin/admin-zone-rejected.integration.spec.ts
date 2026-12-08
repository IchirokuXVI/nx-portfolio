import {
  MembershipStatus,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import { insertWorkingInviteLink } from '@portfolio/luna-shopper/test-fixtures';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import { CORE_MIGRATIONS } from '../db/migrations';
import { CORE_ENTITIES, ShoppingList, Zone, ZoneMembership } from '../entities';
import { SharedListGrantService } from '../lists/shared-list-grant.service';
import { MemberListingService } from '../zones/member-listing.service';
import { MembershipService } from '../zones/membership.service';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { ZoneCountsService } from '../zones/zone-counts.service';
import { ZoneInviteLinkJoinService } from '../zones/zone-invite-link-join.service';
import { ZoneService } from '../zones/zone.service';
import { AdminZoneService } from './admin-zone.service';
import { CorePlatformAdminService } from './platform-admin.service';

/**
 * The operator readers of memberships after a rejection (backend plan 0286,
 * target state 4), against real Postgres.
 *
 * A rejection used to delete the row and now keeps it as `REJECTED`. The three
 * back office readers that list memberships of any status must therefore
 * answer, for the rejected person, exactly what they answered before the person
 * ever asked: the zone detail with its members and counts, the membership
 * collection scoped and unscoped, and "zones this person is in". Each reader is
 * read before the request exists and again after the rejection, and the two
 * answers are compared whole.
 *
 * It works in a scratch schema of its own, so the unscoped reads see only this
 * file's rows, and drops it afterwards.
 */
const SCHEMA = 'plan0286_admin_rejected_test';

const OPERATOR = '66666666-6666-4666-8666-666666666666';
const CREDENTIAL = { userId: OPERATOR, adminToken: 'stub' };

describeIntegration(
  'operator readers leave a REJECTED row out (real Postgres)',
  () => {
    let dataSource: DataSource;
    let admin: AdminZoneService;
    let zones: ZoneService;
    let memberships: MembershipService;
    let members: MemberListingService;

    const ids = {
      zone: '',
      owner: randomUUID(),
      member: randomUUID(),
      applicant: randomUUID(),
      operatorApplicant: randomUUID(),
    };
    let inviteToken = '';
    let joins: ZoneInviteLinkJoinService;

    beforeAll(async () => {
      const url = requiredEnv('CORE_DB_URL');

      const bootstrap = new DataSource({ type: 'postgres', url });
      await bootstrap.initialize();
      await bootstrap.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await bootstrap.query(`CREATE SCHEMA "${SCHEMA}"`);
      await bootstrap.destroy();

      dataSource = new DataSource({
        type: 'postgres',
        url,
        schema: SCHEMA,
        entities: CORE_ENTITIES,
        migrations: CORE_MIGRATIONS,
        synchronize: false,
        extra: { options: `-c search_path=${SCHEMA},public` },
      });
      await dataSource.initialize();
      await dataSource.runMigrations();

      const repo = dataSource.getRepository(ZoneMembership);
      const events = {
        emit: jest.fn(),
        emitToUsers: jest.fn(),
        emitTo: jest.fn(),
      };
      const audit = new CoreAuditService(dataSource);
      const announcer = fakeBasketAnnouncer();
      const authz = new ZoneAuthzService(repo);
      const counts = new ZoneCountsService(repo, events as never);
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

      // The gate has its own specs and needs a keypair. Here it stands for a
      // request that already carried a live operator token.
      const gate = {
        requireAdmin: jest.fn(async () => OPERATOR),
      } as unknown as CorePlatformAdminService;
      admin = new AdminZoneService(
        dataSource.getRepository(Zone),
        repo,
        dataSource.getRepository(ShoppingList),
        gate,
        zones,
        memberships,
        {} as never
      );

      const zone = await dataSource.getRepository(Zone).save(
        dataSource.getRepository(Zone).create({
          name: 'Operator Rejection Zone',
          status: ZoneStatus.ACTIVE,
          ownerUserId: ids.owner,
          config: {},
        })
      );
      ids.zone = zone.id;
      // A link that asks for approval, so every request waits, as a request by
      // code did before backend plan 0289.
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
    }, 120_000);

    afterAll(async () => {
      if (dataSource?.isInitialized) {
        await dataSource.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
        await dataSource.destroy();
      }
    });

    /** Every operator answer this plan touches, for one person. */
    async function snapshot(userId: string) {
      const detail = await admin.get({ ...CREDENTIAL, zoneId: ids.zone });
      return {
        detail,
        scoped: await admin.listMemberships({
          ...CREDENTIAL,
          zoneId: ids.zone,
        }),
        unscoped: await admin.listMemberships({ ...CREDENTIAL }),
        zonesOfPerson: await admin.list({
          ...CREDENTIAL,
          targetUserId: userId,
        }),
        allZones: await admin.list({ ...CREDENTIAL }),
        withPending: await admin.list({ ...CREDENTIAL, hasPending: true }),
      };
    }

    /**
     * The zone's `updatedAt` is left out of the comparison: a join may touch the
     * zone's clock, it is not a count, and this plan says nothing about it.
     */
    function withoutZoneClock<T>(value: T): T {
      return JSON.parse(
        JSON.stringify(value, (key, field) =>
          key === 'updatedAt' ? undefined : field
        )
      ) as T;
    }

    async function ask(userId: string, username: string): Promise<string> {
      const view = await joins.join({ userId, inviteToken, username });
      expect(view.status).toBe(MembershipStatus.PENDING);
      return view.id;
    }

    it.each([
      ['the owner', 'owner'],
      ['an operator', 'operator'],
    ] as const)(
      'answers for a person %s rejected exactly as before the request existed',
      async (_label, by) => {
        const person = by === 'owner' ? ids.applicant : ids.operatorApplicant;
        const before = await snapshot(person);
        // Before the request the person is in no zone at all.
        expect(before.zonesOfPerson.items).toEqual([]);

        const membershipId = await ask(person, `Applicant ${by}`);

        // While the request waits, the readers show it, as they always did.
        const waiting = await snapshot(person);
        expect(waiting.detail.pendingCount).toBe(
          before.detail.pendingCount + 1
        );
        expect(waiting.detail.members.map((m) => m.membershipId)).toContain(
          membershipId
        );
        expect(waiting.zonesOfPerson.items.map((z) => z.id)).toEqual([
          ids.zone,
        ]);
        expect(waiting.withPending.items.map((z) => z.id)).toEqual([ids.zone]);

        if (by === 'owner') {
          await memberships.reject({
            userId: ids.owner,
            zoneId: ids.zone,
            membershipId,
          });
        } else {
          await admin.reject({ ...CREDENTIAL, zoneId: ids.zone, membershipId });
        }

        const row = await dataSource
          .getRepository(ZoneMembership)
          .findOneByOrFail({ id: membershipId });
        expect(row.status).toBe(MembershipStatus.REJECTED);

        const after = await snapshot(person);
        expect(withoutZoneClock(after)).toEqual(withoutZoneClock(before));
        // Named as well as compared, so a failure says which number moved.
        expect(after.detail.memberCount).toBe(2);
        expect(after.detail.pendingCount).toBe(0);
        expect(after.detail.members).toHaveLength(2);
        expect(after.scoped.items).toHaveLength(2);
        expect(after.zonesOfPerson.items).toEqual([]);
        expect(after.withPending.items).toEqual([]);
      }
    );

    it('still answers the REJECTED rows to a caller who asks for that status', async () => {
      // None of the three operator readers takes a status filter. The one reader
      // that does, `membership.list`, keeps answering the rows on request.
      const page = await members.list({
        userId: ids.owner,
        zoneId: ids.zone,
        statuses: [MembershipStatus.REJECTED],
      });
      expect(page.items.map((m) => m.status)).toEqual([
        MembershipStatus.REJECTED,
        MembershipStatus.REJECTED,
      ]);
    });
  }
);
