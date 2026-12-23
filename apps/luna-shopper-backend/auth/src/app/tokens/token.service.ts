import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import {
  permissionsOf,
  type AccessTokenClaims,
  type AuthTokens,
} from '@portfolio/luna-shopper/contracts';
import {
  ImpersonationEndedException,
  UnauthorizedException,
} from '@portfolio/luna-shopper/platform';
import { createHash, randomBytes } from 'node:crypto';
import {
  IsNull,
  Repository,
  type DeepPartial,
  type EntityManager,
} from 'typeorm';
import type { AuthConfig } from '../config/app-config';
import {
  RefreshToken,
  type ImpersonationSession,
  type User,
} from '../entities';
import { parseDurationMs } from './duration';

/**
 * How long after its rotation a refresh row whose successor was never
 * presented can obtain a fresh pair one time (plan 0292, section 3.2, decision
 * D1).
 *
 * The retry it exists for is not a lost answer, which the same page retries
 * within seconds, but a lost write: the browser never stored the successor,
 * and the next app open presents the spent row hours or days later. The rows
 * say whether that is safe, not the clock. A successor that was never
 * presented means nobody used the newer token. The bound only limits how long
 * a stolen copy of the previous token stays usable against an idle victim.
 *
 * Seven days covers a week without the app, which is what a weekly shopper
 * does. The longest gap between two app opens of the user who was signed out
 * on 2026-12-10 was four days. A copy of the previous token now works for as
 * long while the victim is idle, and a later presentation of the successor
 * that this reissue revoked is the theft signal that ends it (section 3.3).
 * The row's own `expiresAt` stays the hard ceiling, and is judged first.
 */
export const REFRESH_REUSE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How soon after a rotation finished a second presentation of its row is still
 * taken as a copy of the same request and not as a retry (plan 0229).
 *
 * A retry needs the answer to be lost first, and then the client sends a
 * request, gets 401 and refreshes: at least two round trips from the browser.
 * The measured retry began 65 to 80 ms after the rotation, on localhost. A
 * copy of the same request lags only by what the server adds, such as a new
 * pool connection: 11 ms in the run that showed it. Thirty milliseconds sits
 * between the two, nearer the copy, because a retry taken for a copy is the
 * sign out this plan exists to stop.
 */
export const REFRESH_RETRY_FLOOR_MS = 30;

/**
 * Why a refresh was refused (plan 0229, section 3.2, and plan 0292, section
 * 3.1). Logged, and never sent: the client gets one message for each of them,
 * so that the answer does not tell a caller which of their guesses was once a
 * real token.
 */
export type RefreshRefusal =
  | 'unknown'
  | 'expired'
  | 'superseded_presented'
  | 'revoked'
  | 'grace_over'
  | 'in_flight'
  | 'reissued_before'
  | 'successor_spent';

/** The one message of every refused refresh, whatever the reason. */
const REFRESH_REFUSED = 'Invalid or expired refresh token';

/**
 * The row that a rotation spent. `reissued` is true when the row was spent
 * before, inside the grace, and its unused successor was revoked in its place.
 * `supersededRowId` names that revoked successor, null on an ordinary spend:
 * the caller records on it the row that superseded it, once that row exists
 * ({@link TokenService.recordSuccessor}).
 */
export interface SpentRefreshToken {
  id: string;
  userId: string;
  impersonationSessionId: string | null;
  reissued: boolean;
  supersededRowId: string | null;
}

/**
 * A presentation of a successor that a reissue revoked (plan 0292, section
 * 3.3). It is a refusal, but its write must survive the 401, so it comes back
 * as a value. The caller commits, then calls
 * {@link TokenService.refuseSupersededPresentation}. `headId` is the live head
 * of the chain that this presentation revoked, null when no head was live.
 */
export interface SupersededPresentation {
  supersededPresented: {
    rowId: string;
    userId: string;
    headId: string | null;
  };
}

/** What a rotation found: a spent row, or a superseded row presented. */
export type RotationOutcome = SpentRefreshToken | SupersededPresentation;

/**
 * A pair, and the id of the refresh row that it wrote. A rotation records that
 * id on the row it spent, so it gets it from the insert and not from a second
 * read by hash.
 */
export interface RecordedTokens {
  tokens: AuthTokens;
  refreshRowId: string;
}

/** The row of a failed spend, read under its lock, with the clock judged in SQL. */
interface LockedRefreshRow {
  id: string;
  userId: string;
  impersonationSessionId: string | null;
  replacedById: string | null;
  replacedAt: Date | null;
  revokedAt: Date | null;
  supersededById: string | null;
  expired: boolean;
  graceOver: boolean | null;
  inFlight: boolean | null;
  /** Milliseconds since `revokedAt`, as `float8` so the driver gives a number. */
  spentAgoMs: number | null;
}

/**
 * How old the recorded use of an account must be before a refresh records it
 * again (plan 0290). An open app refreshes about every 15 minutes, and the
 * reaper's grace is 30 days, so an hour costs nothing in precision.
 */
export const LAST_SEEN_REFRESH_MS = 60 * 60 * 1000;

/**
 * Token issuance and rotation (plan 0005, section 3).
 *
 * The access token is a short lived JWT signed RS256 with the private key and a
 * `kid` header, verified offline everywhere by the public key (plan 0004,
 * section 10). The refresh token is opaque and high entropy, stored only as a
 * SHA-256 hash and rotated on every use, so a leaked database row never yields a
 * usable token and a stolen refresh token is single use.
 */
@Injectable()
export class TokenService {
  private readonly config: AuthConfig;
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly jwt: JwtService,
    configService: ConfigService,
    @InjectRepository(RefreshToken)
    private readonly refreshTokens: Repository<RefreshToken>
  ) {
    this.config = configService.getOrThrow<AuthConfig>('auth');
  }

  /**
   * Signs an access token carrying the user id, kind and permissions.
   *
   * `perms` is computed here from the account's roles with `permissionsOf`
   * (plan 0175) and never read from a column, so a change to `PERMISSIONS_OF`
   * reaches every account at its next refresh. Every flow that signs a token
   * has just loaded the user row, so the roles are the ones committed now.
   */
  private signAccessToken(
    user: Pick<User, 'id' | 'kind' | 'roles'>
  ): Promise<string> {
    return this.jwt.signAsync(
      { sub: user.id, kind: user.kind, perms: permissionsOf(user.roles ?? []) },
      {
        privateKey: this.config.jwt.privateKey,
        algorithm: 'RS256',
        keyid: this.config.jwt.kid,
        // The TTL is a validated duration string ('15m'); cast to the ms-typed
        // property jsonwebtoken accepts at runtime.
        expiresIn: this.config.jwt
          .accessTokenTtl as JwtSignOptions['expiresIn'],
      }
    );
  }

  /**
   * Sign a basket scoped socket token for a participant (plan 0051, section 9).
   *
   * The one token this service issues that **names no user**, and the reason plan
   * 0035's rule becomes "a token that names neither a user nor a live
   * participant". Three properties make that safe, and all three are here rather
   * than in a comment somewhere else:
   *
   * - **No `sub`.** Deliberately absent rather than null or empty: a participant
   *   is not a user, and a guard that reads `sub` and asks no further questions
   *   must fail to find one rather than find something it will mistake for an
   *   account.
   * - **`aud` is the one basket**, so the token is worthless anywhere else, and a
   *   socket presenting it is checked against the room it asks for.
   * - **Short lived, and refreshed by presenting the participant credential**,
   *   which is the database read that carries revocation. That is what keeps
   *   section 3.3's promise honest: the token itself cannot be revoked, so it
   *   does not live long enough to matter, and the thing that renews it can be.
   *
   * It is signed with the same key and `kid` as an access token, on purpose: the
   * realtime service already verifies with that public key, so a guest's socket
   * needs no second trust root.
   */
  async signParticipantToken(req: {
    participantId: string;
    basketId: string;
    kind: string;
  }): Promise<{ socketToken: string; socketTokenExpiresAt: string }> {
    const ttl = this.config.jwt.participantTokenTtl;
    const socketToken = await this.jwt.signAsync(
      {
        participantId: req.participantId,
        kind: req.kind,
      },
      {
        privateKey: this.config.jwt.privateKey,
        algorithm: 'RS256',
        keyid: this.config.jwt.kid,
        audience: req.basketId,
        expiresIn: ttl as JwtSignOptions['expiresIn'],
      }
    );
    return {
      socketToken,
      socketTokenExpiresAt: new Date(
        Date.now() + parseDurationMs(ttl)
      ).toISOString(),
    };
  }

  private hash(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Mints and persists a fresh refresh token, returning the raw value once.
   *
   * `session` is given only for a support session (plan 0194). The row then
   * names the session and dies at its deadline. Without it the row has the
   * configured life, 30 days, exactly as before.
   *
   * A `manager` joins the caller's transaction (plan 0229). The id of the row
   * comes back beside the raw value, for the rotation that records it.
   */
  private async issueRefreshToken(
    userId: string,
    session?: Pick<ImpersonationSession, 'id' | 'expiresAt'>,
    manager?: EntityManager
  ): Promise<{ raw: string; id: string }> {
    const repository = this.repositoryOf(manager);
    const raw = randomBytes(32).toString('base64url');
    const expiresAt =
      session?.expiresAt ??
      new Date(Date.now() + parseDurationMs(this.config.jwt.refreshTokenTtl));
    const row = await repository.save(
      repository.create({
        userId,
        tokenHash: this.hash(raw),
        expiresAt,
        impersonationSessionId: session?.id ?? null,
      })
    );
    return { raw, id: row.id };
  }

  /** The repository of the caller's transaction, or the injected one. */
  private repositoryOf(manager?: EntityManager): Repository<RefreshToken> {
    return manager ? manager.getRepository(RefreshToken) : this.refreshTokens;
  }

  /**
   * Issues the token pair of a support session (plan 0194), for the exchange
   * and for a refresh alike.
   *
   * Three things differ from {@link issueTokens}, and each one is the session
   * row cutting a token to its deadline:
   *
   * - The access token carries `act`: the operator, the session, the deadline.
   * - Its `exp` is the earlier of now plus `ACCESS_TOKEN_TTL` and the deadline,
   *   so no token of a session outlives the session.
   * - The refresh row expires at the deadline and names the session.
   *
   * The caller has already decided that the session is live. This method
   * refuses a deadline in the past anyway, because a token that expires before
   * it is signed is a mistake whoever calls.
   */
  async issueTokensForSession(
    user: Pick<User, 'id' | 'kind' | 'username' | 'roles'>,
    session: Pick<ImpersonationSession, 'id' | 'adminId' | 'expiresAt'>,
    manager?: EntityManager
  ): Promise<AuthTokens> {
    return (await this.issueTokensForSessionRecorded(user, session, manager))
      .tokens;
  }

  /**
   * {@link issueTokensForSession}, and the id of the refresh row it wrote. The
   * rotation of a support row uses it (plan 0229).
   */
  async issueTokensForSessionRecorded(
    user: Pick<User, 'id' | 'kind' | 'username' | 'roles'>,
    session: Pick<ImpersonationSession, 'id' | 'adminId' | 'expiresAt'>,
    manager?: EntityManager
  ): Promise<RecordedTokens> {
    const now = Math.floor(Date.now() / 1000);
    const until = Math.floor(session.expiresAt.getTime() / 1000);
    if (until <= now) {
      throw new ImpersonationEndedException('The support session is over');
    }
    const ttl = Math.floor(
      parseDurationMs(this.config.jwt.accessTokenTtl) / 1000
    );
    const claims: AccessTokenClaims = {
      sub: user.id,
      kind: user.kind,
      perms: permissionsOf(user.roles ?? []),
      act: { sub: session.adminId, sid: session.id, until },
      // Stated as a claim and not as `expiresIn`, because the value is a moment
      // and not a duration: the earlier of the two ends.
      exp: Math.min(now + ttl, until),
    };
    const [accessToken, refresh] = await Promise.all([
      this.jwt.signAsync(claims, {
        privateKey: this.config.jwt.privateKey,
        algorithm: 'RS256',
        keyid: this.config.jwt.kid,
      }),
      this.issueRefreshToken(user.id, session, manager),
    ]);
    return {
      tokens: {
        userId: user.id,
        kind: user.kind,
        username: user.username,
        accessToken,
        refreshToken: refresh.raw,
      },
      refreshRowId: refresh.id,
    };
  }

  /**
   * Revokes every live refresh row of one support session (plan 0194), and no
   * other row. The sessions the person holds are not touched.
   */
  async revokeAllForSession(
    sessionId: string,
    manager?: EntityManager
  ): Promise<void> {
    const repository = manager
      ? manager.getRepository(RefreshToken)
      : this.refreshTokens;
    await repository.update(
      { impersonationSessionId: sessionId, revokedAt: IsNull() },
      { revokedAt: new Date() }
    );
  }

  /**
   * Issues a full token pair for a user (used by every successful flow). The
   * global username rides in the response body, never in the signed claims (plan
   * 0018, section 9): every caller already has the user row loaded, so filling it
   * costs nothing, and the client learns its own name on each sign in and refresh
   * without a claim that would go stale for the token's whole lifetime.
   */
  async issueTokens(
    user: Pick<User, 'id' | 'kind' | 'username' | 'roles'>,
    manager?: EntityManager
  ): Promise<AuthTokens> {
    const { tokens } = await this.issueTokensRecorded(user, manager);
    // A sign in is a use of the account (plan 0290). The rotation of a
    // refresh row reaches `issueTokensRecorded` and records its use itself,
    // at most once an hour.
    await this.markSeen(user.id, { manager });
    return tokens;
  }

  /**
   * Records that the account was used now (plan 0290). With `olderThanMs`
   * the write happens only when the stored moment is null or older than
   * that, so an open app that refreshes every few minutes writes about once
   * an hour. The clock is the database's, as for the rotation.
   *
   * It never throws: a failed write is logged and the caller answers its
   * tokens. Inside a caller's transaction it runs in a savepoint, so a failure
   * here does not abort that transaction. A support session never calls it:
   * an operator in the account is not the person using it.
   */
  async markSeen(
    userId: string,
    options: { manager?: EntityManager; olderThanMs?: number } = {}
  ): Promise<void> {
    const { manager, olderThanMs } = options;
    const write = (on: EntityManager) =>
      olderThanMs === undefined
        ? on.query(`UPDATE "users" SET "lastSeenAt" = now() WHERE "id" = $1`, [
            userId,
          ])
        : on.query(
            `UPDATE "users" SET "lastSeenAt" = now()
              WHERE "id" = $1
                AND ("lastSeenAt" IS NULL
                  OR "lastSeenAt" < now() - make_interval(secs => $2))`,
            [userId, olderThanMs / 1000]
          );
    try {
      if (manager) {
        await manager.transaction((savepoint) => write(savepoint));
      } else {
        await write(this.refreshTokens.manager);
      }
    } catch (err) {
      this.logger.warn({ msg: 'Last seen not recorded', userId, err });
    }
  }

  /**
   * {@link issueTokens}, and the id of the refresh row it wrote. The rotation
   * of an ordinary row uses it (plan 0229).
   */
  async issueTokensRecorded(
    user: Pick<User, 'id' | 'kind' | 'username' | 'roles'>,
    manager?: EntityManager
  ): Promise<RecordedTokens> {
    const [accessToken, refresh] = await Promise.all([
      this.signAccessToken(user),
      this.issueRefreshToken(user.id, undefined, manager),
    ]);
    return {
      tokens: {
        userId: user.id,
        kind: user.kind,
        username: user.username,
        accessToken,
        refreshToken: refresh.raw,
      },
      refreshRowId: refresh.id,
    };
  }

  /**
   * Revokes every live refresh token a user holds (plan 0022, section 3.2).
   *
   * A password reset is usually somebody saying another person has their
   * password, so leaving that person's sessions alive means the reset changed
   * nothing for up to a refresh lifetime. The caller issues its own pair *after*
   * this, so the person doing the resetting stays signed in and everybody else
   * does not; doing it the other way round is the mistake this ordering exists to
   * avoid.
   *
   * Already revoked rows are left alone, so the update touches only what is live.
   * A `manager` joins the caller's transaction, so a reset that fails half way
   * does not leave a user signed out of everything with their old password still
   * working.
   */
  async revokeAllForUser(
    userId: string,
    manager?: EntityManager
  ): Promise<void> {
    const repository = manager
      ? manager.getRepository(RefreshToken)
      : this.refreshTokens;
    await repository.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date() }
    );
  }

  /**
   * Spends a presented refresh token on the caller's transaction, or refuses
   * (plan 0229, section 3).
   *
   * **One conditional statement spends the row** (section 3.1), as
   * `TokenGrantService.spend` spends a grant. It used to read the row and then
   * save it, and two requests at the same instant both passed the read: one
   * token had two live children. Now the condition is in the `WHERE` of the
   * write. Postgres takes the row lock before it evaluates the condition, so
   * the second statement waits, reads the row again, finds `revokedAt` set and
   * updates nothing. Expiry is judged on the clock of the database, the same
   * clock that writes `revokedAt`.
   *
   * **A spend that updates nothing takes the grace path** (section 3.2) before
   * it refuses. See {@link spendWithinGrace}.
   *
   * The caller issues the successor on the same `manager` and records it with
   * {@link recordSuccessor}. Every write of the rotation is on that manager, so
   * a failure after the spend rolls the spend back and leaves the presented row
   * live. The support session of the row comes back (plan 0194), null for an
   * ordinary row, so the caller issues the next pair for the same session.
   *
   * A presentation of a superseded row comes back as a
   * {@link SupersededPresentation} and not as a throw (plan 0292, section
   * 3.3): the caller commits its revocation and refuses after the commit.
   */
  async rotate(
    rawToken: string,
    manager: EntityManager
  ): Promise<RotationOutcome> {
    const tokenHash = this.hash(rawToken);
    const result = await manager
      .createQueryBuilder()
      .update(RefreshToken)
      .set({ revokedAt: () => 'now()' })
      .where(
        '"tokenHash" = :tokenHash AND "revokedAt" IS NULL AND "expiresAt" > now()',
        { tokenHash }
      )
      .returning('*')
      .execute();
    const row = (result.raw as Record<string, unknown>[] | undefined)?.[0];
    if (row) {
      const spent = this.fromRow(manager, row);
      return {
        id: spent.id,
        userId: spent.userId,
        impersonationSessionId: spent.impersonationSessionId ?? null,
        reissued: false,
        supersededRowId: null,
      };
    }
    return this.spendWithinGrace(tokenHash, manager);
  }

  /**
   * Points the spent row at the row that replaced it (plan 0229, section 2),
   * in the transaction of the rotation. After a reissue inside the grace this
   * moves the pointer to the newest successor.
   *
   * After a reissue it also points the successor that the reissue revoked,
   * `supersededId`, at the new row (plan 0292, section 3.3). That write waits
   * for this call because the new row did not exist when the successor was
   * revoked, and the column is a foreign key. It is in the same transaction,
   * so a revoked successor never lacks the row that superseded it.
   *
   * It is the last write of a rotation, and `replacedAt` takes the wall clock
   * of the database (`clock_timestamp()`, not the start of the transaction). So
   * `replacedAt` of a spent row is the moment its rotation finished, and a
   * later presentation can tell whether it began before that moment
   * ({@link spendWithinGrace}, `in_flight`). One statement writes the pointer
   * and the moment, so a row never has one without the other.
   */
  async recordSuccessor(
    spentId: string,
    successorId: string,
    manager: EntityManager,
    supersededId: string | null = null
  ): Promise<void> {
    if (supersededId) {
      await manager
        .createQueryBuilder()
        .update(RefreshToken)
        .set({ supersededById: successorId })
        .where('"id" = :id', { id: supersededId })
        .execute();
    }
    await manager
      .createQueryBuilder()
      .update(RefreshToken)
      .set({
        replacedById: successorId,
        replacedAt: () => 'clock_timestamp()',
      })
      .where('"id" = :id', { id: spentId })
      .execute();
  }

  /**
   * The grace path of a spend that updated nothing (plan 0229, section 3.2).
   *
   * The row is locked by its hash, so two retries of one lost answer queue on
   * the lock and do not decide at the same time. Every rule of time is judged
   * in the same SQL statement on the clock of the database: `now()` is the
   * start of this transaction, the clock that wrote `revokedAt`.
   *
   * Only a row that a rotation revoked has a successor. A row that a password
   * reset or the end of a support session revoked has none, and is refused at
   * once, inside the grace or outside it.
   *
   * When the successor was never presented, the answer that carried it was
   * lost, or the browser lost the write that stored it (plan 0292), and this
   * presentation is the retry (section 3.2.1). The successor is revoked in the
   * same conditional way as a spend, its id goes back to the caller, and the
   * caller issues a new one and records it on the revoked successor as
   * `supersededById`. So the chain keeps one live row. A successor that was
   * used, or that a reset revoked, is not live, the update spends nothing, and
   * the presentation is refused.
   *
   * **A superseded row presented later is a theft signal** (plan 0292, section
   * 3.3). No honest client holds a successor that lost to a presentation of
   * its parent, so one of the two holders is not the owner. The live head of
   * that chain is revoked ({@link revokeHeadAfter}) and the refusal comes back
   * as a value, so the caller commits the revocation before it answers 401.
   * It is judged before `revoked`, because a superseded row has no successor
   * of its own either and would read as revoked.
   *
   * Two more refusals keep the retry to what it is for:
   *
   * - **`in_flight`: this presentation began before the rotation that spent
   *   the row finished, or within {@link REFRESH_RETRY_FLOOR_MS} after it.**
   *   A lost answer is lost after the rotation committed, so its retry always
   *   begins later. A presentation that overlapped the rotation is a second
   *   copy of the same request (two tabs, a doubled send). Without this rule
   *   it would wait on the lock, find the successor unused, and both requests
   *   would get a pair: the fork of finding F3.
   * - **`reissued_before`: the grace gives one fresh pair, one time.** The
   *   first successor is created in the transaction that revoked the row, so
   *   its `createdAt` equals the row's `revokedAt` (both are `now()` of that
   *   transaction). A successor created later is a reissue, and the row has
   *   had its one.
   *
   * **The successor is read in a second statement, after the lock is held.**
   * A statement that waited on the lock sees the presented row in its newest
   * version, but every other row in the snapshot it took before it waited. A
   * successor that the lock holder inserted is not in that snapshot, so a
   * subquery in the locking statement would read no successor and let a
   * second reissue through. The second statement takes a new snapshot, which
   * holds everything the lock holder committed. A pointer whose successor even
   * that statement cannot find counts as reissued: with `ON DELETE SET NULL`
   * the pointer would be gone with the row, so only a write that is not yet
   * visible can leave it dangling.
   */
  private async spendWithinGrace(
    tokenHash: string,
    manager: EntityManager
  ): Promise<RotationOutcome> {
    const [locked] = (await manager.query(
      `SELECT "id", "userId", "impersonationSessionId", "replacedById", "replacedAt", "revokedAt",
              "supersededById",
              "expiresAt" <= now() AS "expired",
              "revokedAt" < now() - ($2::integer * interval '1 millisecond') AS "graceOver",
              now() < "replacedAt" + ($3::integer * interval '1 millisecond') AS "inFlight",
              round(extract(epoch FROM now() - "revokedAt") * 1000)::float8 AS "spentAgoMs"
         FROM "refresh_tokens"
        WHERE "tokenHash" = $1
        FOR UPDATE`,
      [tokenHash, REFRESH_REUSE_GRACE_MS, REFRESH_RETRY_FLOOR_MS]
    )) as LockedRefreshRow[];
    if (!locked) {
      return this.refuse('unknown');
    }
    const row = { rowId: locked.id, userId: locked.userId };
    if (locked.expired) {
      return this.refuse('expired', row);
    }
    if (locked.supersededById) {
      return {
        supersededPresented: {
          ...row,
          headId: await this.revokeHeadAfter(locked.supersededById, manager),
        },
      };
    }
    // A live row has no successor either. It cannot reach this line, because
    // the spend before it would have spent it. A pointer without its moment
    // cannot be written (one statement writes both), and is refused the same.
    if (!locked.revokedAt || !locked.replacedById || !locked.replacedAt) {
      return this.refuse('revoked', row);
    }
    if (locked.graceOver) {
      return this.refuse('grace_over', row);
    }
    if (locked.inFlight) {
      return this.refuse('in_flight', row);
    }
    const [read] = (await manager.query(
      `SELECT s."createdAt" > p."revokedAt" AS "reissuedBefore"
         FROM "refresh_tokens" s, "refresh_tokens" p
        WHERE s."id" = $1 AND p."id" = $2`,
      [locked.replacedById, locked.id]
    )) as Array<{ reissuedBefore: boolean | null }>;
    if (!read || read.reissuedBefore !== false) {
      return this.refuse('reissued_before', row);
    }
    const successor = await manager
      .createQueryBuilder()
      .update(RefreshToken)
      .set({ revokedAt: () => 'now()' })
      .where('"id" = :id AND "revokedAt" IS NULL', {
        id: locked.replacedById,
      })
      .execute();
    if (!successor.affected) {
      return this.refuse('successor_spent', row);
    }
    // How long after its rotation the row came back, so that the owner can
    // read how long real retries take and move the window with evidence
    // (plan 0292, section 3.4).
    this.logger.log({
      msg: 'Refresh reissued inside the grace',
      reason: 'reissued',
      ...row,
      spentAgoMs: locked.spentAgoMs === null ? null : Number(locked.spentAgoMs),
    });
    return {
      id: locked.id,
      userId: locked.userId,
      impersonationSessionId: locked.impersonationSessionId ?? null,
      reissued: true,
      supersededRowId: locked.replacedById,
    };
  }

  /**
   * Revokes the live head of the chain that continues from `fromId`, and
   * returns its id, or null when no row of the chain is live (plan 0292,
   * section 3.3).
   *
   * The chain runs forward by `replacedById`, the rotation of a row, or by
   * `supersededById`, the reissue that replaced it. A recursive read finds
   * the head that the snapshot of that statement sees, which is one step in
   * the ordinary case. It is not trusted alone: a rotation of that head may
   * commit between the read and the revoke, and its child would stay live.
   * So the revoke is the conditional update of a spend, and when it updates
   * nothing the walk reads the row again in a new statement and steps on.
   * Each statement of this transaction takes a new snapshot (READ COMMITTED),
   * so a step sees every rotation and reissue that committed before it, and
   * an update that waited on the lock of a rotation in flight sees its
   * outcome. The walk ends at a row it revoked, or at a revoked row with no
   * next row.
   */
  private async revokeHeadAfter(
    fromId: string,
    manager: EntityManager
  ): Promise<string | null> {
    const [candidate] = (await manager.query(
      `WITH RECURSIVE "chain" AS (
         SELECT "id", COALESCE("replacedById", "supersededById") AS "next", 0 AS "depth"
           FROM "refresh_tokens" WHERE "id" = $1
         UNION ALL
         SELECT t."id", COALESCE(t."replacedById", t."supersededById"), c."depth" + 1
           FROM "refresh_tokens" t
           JOIN "chain" c ON t."id" = c."next"
       )
       SELECT "id" FROM "chain" ORDER BY "depth" DESC LIMIT 1`,
      [fromId]
    )) as Array<{ id: string }>;
    let current: string | null = candidate?.id ?? fromId;
    while (current) {
      const revoked = await manager
        .createQueryBuilder()
        .update(RefreshToken)
        .set({ revokedAt: () => 'now()' })
        .where('"id" = :id AND "revokedAt" IS NULL', { id: current })
        .execute();
      if (revoked.affected) {
        return current;
      }
      const [step] = (await manager.query(
        `SELECT COALESCE("replacedById", "supersededById") AS "next"
           FROM "refresh_tokens" WHERE "id" = $1`,
        [current]
      )) as Array<{ next: string | null }>;
      current = step?.next ?? null;
    }
    return null;
  }

  /**
   * Logs and throws the refusal of a superseded row presented later (plan
   * 0292, section 3.3), after the caller committed the revocation of its
   * head. So the line never claims a revocation that rolled back. It names
   * the presented row, the head that was revoked and the user, and the answer
   * is the one message of every refusal.
   */
  refuseSupersededPresentation({
    supersededPresented,
  }: SupersededPresentation): never {
    return this.refuse('superseded_presented', supersededPresented);
  }

  /**
   * Logs one refusal and throws the one answer of every refusal (plan 0229,
   * section 3.4). The line names the reason and the row. It never names the
   * token, its hash or a prefix of either: a log line is not a place to keep a
   * credential.
   */
  private refuse(
    reason: RefreshRefusal,
    row?: { rowId: string; userId: string; headId?: string | null }
  ): never {
    this.logger.warn({ msg: 'Refresh refused', reason, ...row });
    throw new UnauthorizedException(REFRESH_REFUSED);
  }

  /**
   * An entity from a raw `RETURNING` row, by the column names of the table,
   * as `TokenGrantService` maps a spent grant.
   */
  private fromRow(
    manager: EntityManager,
    row: Record<string, unknown>
  ): RefreshToken {
    const fields: Record<string, unknown> = {};
    for (const column of manager.connection.getMetadata(RefreshToken).columns) {
      if (column.databaseName in row) {
        fields[column.propertyName] = row[column.databaseName];
      }
    }
    return manager
      .getRepository(RefreshToken)
      .create(fields as DeepPartial<RefreshToken>);
  }
}
