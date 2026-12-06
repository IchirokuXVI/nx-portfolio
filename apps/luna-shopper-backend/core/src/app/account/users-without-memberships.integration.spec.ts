import { MembershipStatus } from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CORE_ENTITIES, ZoneMembership } from '../entities';
import { AccountDeletionService } from './account-deletion.service';

/**
 * The membership question of the orphan reaper, against real Postgres (plan
 * 0290, section 1, specs 3 and 4). Only an `APPROVED` or a `PENDING` row keeps
 * an account. A person whose only rows are `KICKED`, `REJECTED` or `BANNED` is
 * answered as holding no membership.
 *
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:<port>/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=users-without-memberships.integration.spec.ts
 */
describeIntegration('usersWithoutMemberships (real Postgres)', () => {
  let dataSource: DataSource;
  let service: AccountDeletionService;
  const zones: string[] = [];

  async function zone(): Promise<string> {
    const [row] = (await dataSource.query(
      `INSERT INTO "zones" ("name", "joinCode", "status", "ownerUserId", "config")
       VALUES ('Reaper', $1, 'ACTIVE', $2, '{}') RETURNING "id"`,
      [`RPR${randomUUID().replace(/-/g, '').slice(0, 13)}`, randomUUID()]
    )) as { id: string }[];
    zones.push(row.id);
    return row.id;
  }

  async function row(
    zoneId: string,
    userId: string,
    status: MembershipStatus
  ): Promise<void> {
    await dataSource.query(
      `INSERT INTO "zone_memberships" ("zoneId", "userId", "username", "role", "status")
       VALUES ($1, $2, 'Guest', 'MEMBER', $3)`,
      [zoneId, userId, status]
    );
  }

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: requiredEnv('CORE_DB_URL'),
      entities: CORE_ENTITIES,
      synchronize: false,
    });
    await dataSource.initialize();
    // The query reads only the membership repository.
    service = new AccountDeletionService(
      dataSource,
      dataSource.getRepository(ZoneMembership),
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      for (const id of zones) {
        await dataSource.query(
          `DELETE FROM "zone_memberships" WHERE "zoneId" = $1`,
          [id]
        );
        await dataSource.query(`DELETE FROM "zones" WHERE "id" = $1`, [id]);
      }
      await dataSource.destroy();
    }
  });

  it('answers a person with no row, or only turned away or removed rows', async () => {
    const a = await zone();
    const b = await zone();
    const c = await zone();
    const none = randomUUID();
    const kicked = randomUUID();
    const rejected = randomUUID();
    const banned = randomUUID();
    const allThree = randomUUID();
    await row(a, kicked, MembershipStatus.KICKED);
    await row(a, rejected, MembershipStatus.REJECTED);
    await row(a, banned, MembershipStatus.BANNED);
    await row(a, allThree, MembershipStatus.KICKED);
    await row(b, allThree, MembershipStatus.REJECTED);
    await row(c, allThree, MembershipStatus.BANNED);

    const ids = [none, kicked, rejected, banned, allThree];
    await expect(service.usersWithoutMemberships(ids)).resolves.toEqual(ids);
  });

  it('keeps a person who waits to join, and a member, also beside other rows', async () => {
    const a = await zone();
    const b = await zone();
    const waits = randomUUID();
    const member = randomUUID();
    const waitsAfterKick = randomUUID();
    const memberAfterReject = randomUUID();
    const gone = randomUUID();
    await row(a, waits, MembershipStatus.PENDING);
    await row(a, member, MembershipStatus.APPROVED);
    await row(a, waitsAfterKick, MembershipStatus.KICKED);
    await row(b, waitsAfterKick, MembershipStatus.PENDING);
    await row(a, memberAfterReject, MembershipStatus.REJECTED);
    await row(b, memberAfterReject, MembershipStatus.APPROVED);
    await row(a, gone, MembershipStatus.BANNED);

    await expect(
      service.usersWithoutMemberships([
        waits,
        member,
        waitsAfterKick,
        memberAfterReject,
        gone,
      ])
    ).resolves.toEqual([gone]);
  });
});
