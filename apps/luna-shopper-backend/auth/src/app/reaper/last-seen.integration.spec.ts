import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserKind } from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { generateKeyPairSync } from 'node:crypto';
import { of } from 'rxjs';
import { DataSource, type Repository } from 'typeorm';
import { AuthAuditService } from '../audit/auth-audit.service';
import { AUTH_MIGRATIONS } from '../db/migrations';
import { AUTH_ENTITIES, RefreshToken, User } from '../entities';
import { IdentityService } from '../identity/identity.service';
import { TokenGrantService } from '../tokens/token-grant.service';
import { TokenService } from '../tokens/token.service';
import { UsernameGenerator } from '../username/username-generator.service';
import { OrphanUserReaperService } from './orphan-user-reaper.service';

/**
 * A guest account in use is not reaped (plan 0290, section 1), against real
 * Postgres.
 *
 * What only a database can answer: that the conditional write of `lastSeenAt`
 * on a refresh happens when the stored value is null or more than an hour old
 * and not otherwise, on the clock of the database, and that the reaper's
 * candidate query judges a guest by its last use and by `createdAt` while it
 * has none. Which candidates core reports as memberless is core's question,
 * answered against its own database in
 * `core/src/app/account/users-without-memberships.integration.spec.ts`. Here
 * core is a double that answers every candidate as memberless, so a deleted
 * account is exactly a candidate.
 *
 * It works in a scratch schema of its own and drops it afterwards.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up <n> --services auth
 *   LUNA_INTEGRATION=1 AUTH_DB_URL=postgres://luna_auth:luna_auth@localhost:<port>/luna_auth \
 *     npx nx run luna-shopper-backend-auth:test-integration --testFile=last-seen.integration
 */
const SCHEMA = 'plan0290_last_seen_test';

const DAY = 24 * 60 * 60 * 1000;
const GRACE_MS = 30 * DAY;

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

describeIntegration('the last use of an account (real Postgres)', () => {
  let dataSource: DataSource;
  let users: Repository<User>;
  let tokens: TokenService;
  let identity: IdentityService;
  let reaper: OrphanUserReaperService;
  const deleted: string[] = [];

  beforeAll(async () => {
    const url = requiredEnv('AUTH_DB_URL');

    const bootstrap = new DataSource({ type: 'postgres', url });
    await bootstrap.initialize();
    await bootstrap.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await bootstrap.query(`CREATE SCHEMA "${SCHEMA}"`);
    await bootstrap.destroy();

    dataSource = new DataSource({
      type: 'postgres',
      url,
      schema: SCHEMA,
      entities: AUTH_ENTITIES,
      migrations: AUTH_MIGRATIONS,
      synchronize: false,
      extra: { options: `-c search_path=${SCHEMA},public` },
    });
    await dataSource.initialize();
    await dataSource.runMigrations();
    users = dataSource.getRepository(User);

    const config = {
      getOrThrow: () => ({
        jwt: {
          privateKey: privateKey
            .export({ type: 'pkcs8', format: 'pem' })
            .toString(),
          kid: 'test-kid',
          accessTokenTtl: '15m',
          refreshTokenTtl: '30d',
          participantTokenTtl: '15m',
        },
        smtp: { enabled: false },
        google: { enabled: false },
        impersonation: { enabled: false },
        reaper: {
          enabled: false,
          graceMs: GRACE_MS,
          intervalMs: 60_000,
          batchSize: 200,
        },
      }),
    } as never;

    tokens = new TokenService(
      new JwtService(),
      config,
      dataSource.getRepository(RefreshToken)
    );
    identity = new IdentityService(
      dataSource,
      tokens,
      new TokenGrantService(),
      { hash: jest.fn(), verify: jest.fn() } as never,
      { sendVerificationEmail: jest.fn() } as never,
      {} as never,
      new UsernameGenerator(),
      new AuthAuditService(dataSource),
      config,
      // A support session, the Terms, the deletion outbox and the Google ID
      // token verifier are not reached by a refresh of an ordinary row.
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    reaper = new OrphanUserReaperService(
      dataSource,
      // Core answers every candidate as memberless.
      {
        send: (_pattern: string, req: { userIds: string[] }) =>
          of({ userIds: req.userIds }),
      } as never,
      {
        deleteAccount: async ({ userId }: { userId: string }) => {
          deleted.push(userId);
          await users.delete({ id: userId });
          return { userId, deleted: true };
        },
      } as never,
      { log: jest.fn(), error: jest.fn() } as never,
      config
    );
  }, 120_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await dataSource.destroy();
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  let serial = 0;

  /**
   * An account made `createdDaysAgo` days ago and last seen `seenAgoMs` ago,
   * or never when null. Both moments are set on the clock of the database.
   */
  async function account(
    kind: UserKind,
    createdDaysAgo: number,
    seenAgoMs: number | null
  ): Promise<User> {
    serial += 1;
    const user = await users.save(
      users.create({
        kind,
        username: `Guest ${serial}`,
        email: kind === UserKind.REGISTERED ? `p${serial}@plan0290.test` : null,
      })
    );
    await dataSource.query(
      `UPDATE "users"
          SET "createdAt" = now() - make_interval(secs => $2),
              "lastSeenAt" = CASE WHEN $3::float8 IS NULL THEN NULL
                                  ELSE now() - make_interval(secs => $3::float8) END
        WHERE "id" = $1`,
      [
        user.id,
        (createdDaysAgo * DAY) / 1000,
        seenAgoMs === null ? null : seenAgoMs / 1000,
      ]
    );
    return user;
  }

  /** The stored `lastSeenAt`, and how many seconds ago it is. */
  async function seen(
    userId: string
  ): Promise<{ at: Date | null; agoSeconds: number | null }> {
    const [row] = (await dataSource.query(
      `SELECT "lastSeenAt" AS at,
              EXTRACT(EPOCH FROM now() - "lastSeenAt")::float8 AS "agoSeconds"
         FROM "users" WHERE "id" = $1`,
      [userId]
    )) as Array<{ at: Date | null; agoSeconds: number | null }>;
    return row;
  }

  describe('the write', () => {
    it('sets lastSeenAt when tokens are issued', async () => {
      const user = await account(UserKind.TEMPORARY, 0, null);
      await tokens.issueTokens(user);
      const after = await seen(user.id);
      expect(after.at).not.toBeNull();
      expect(after.agoSeconds).toBeLessThan(5);
    });

    it('sets lastSeenAt on a refresh when it is null', async () => {
      const user = await account(UserKind.TEMPORARY, 0, null);
      const pair = await tokens.issueTokensRecorded(user);
      expect((await seen(user.id)).at).toBeNull();

      await identity.refresh(pair.tokens.refreshToken);

      expect((await seen(user.id)).agoSeconds).toBeLessThan(5);
    });

    it('sets lastSeenAt on a refresh when it is more than an hour old', async () => {
      const user = await account(UserKind.TEMPORARY, 0, 61 * 60 * 1000);
      const pair = await tokens.issueTokensRecorded(user);

      await identity.refresh(pair.tokens.refreshToken);

      expect((await seen(user.id)).agoSeconds).toBeLessThan(5);
    });

    it('does not write on a refresh when it is less than an hour old', async () => {
      const user = await account(UserKind.TEMPORARY, 0, 59 * 60 * 1000);
      const pair = await tokens.issueTokensRecorded(user);
      const before = await seen(user.id);

      await identity.refresh(pair.tokens.refreshToken);

      const after = await seen(user.id);
      expect(after.at).toEqual(before.at);
      expect(after.agoSeconds).toBeGreaterThan(58 * 60);
    });

    it('answers the tokens of a refresh whose write fails', async () => {
      const user = await account(UserKind.TEMPORARY, 0, null);
      const pair = await tokens.issueTokensRecorded(user);
      // The write runs on the default manager after the rotation commits; the
      // rotation runs on a manager of its own and is not touched.
      const query = dataSource.manager.query.bind(dataSource.manager);
      jest
        .spyOn(dataSource.manager, 'query')
        .mockImplementation(async (sql: string, parameters?: unknown[]) => {
          if (sql.includes('"lastSeenAt"')) {
            throw new Error('fault injected in the last seen write');
          }
          return query(sql, parameters);
        });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const next = await identity.refresh(pair.tokens.refreshToken);

      expect(next.userId).toBe(user.id);
      expect(next.refreshToken).not.toBe(pair.tokens.refreshToken);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          msg: 'Last seen not recorded',
          userId: user.id,
        })
      );
      jest.restoreAllMocks();
      expect((await seen(user.id)).at).toBeNull();
    });
  });

  describe('the reaper', () => {
    it('keeps a guest made 60 days ago and seen yesterday, deletes one not seen for 31 days, and judges a never seen one by createdAt', async () => {
      const inUse = await account(UserKind.TEMPORARY, 60, DAY);
      const unused = await account(UserKind.TEMPORARY, 60, 31 * DAY);
      const neverSeenOld = await account(UserKind.TEMPORARY, 31, null);
      const neverSeenNew = await account(UserKind.TEMPORARY, 10, null);
      const registered = await account(UserKind.REGISTERED, 90, null);
      deleted.length = 0;

      await expect(reaper.reap()).resolves.toBe(2);

      expect(deleted.sort()).toEqual([unused.id, neverSeenOld.id].sort());
      const left = (await users.find({ select: { id: true } })).map(
        (u) => u.id
      );
      expect(left).toEqual(
        expect.arrayContaining([inUse.id, neverSeenNew.id, registered.id])
      );
    });
  });
});
