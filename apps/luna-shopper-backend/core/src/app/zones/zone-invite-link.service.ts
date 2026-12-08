import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  INVITE_LINK_DEFAULT_TTL_SECONDS,
  InviteLinkState,
  RealtimeEvent,
  ZoneRole,
  type CreateZoneInviteLinkRequest,
  type InviteLinkOptions,
  type InviteLinkPersonView,
  type InviteLinkUseOutcome,
  type UpdateZoneInviteLinkRequest,
  type ZoneIdRequest,
  type ZoneInviteLinkHistory,
  type ZoneInviteLinkRequest,
  type ZoneInviteLinksChangedPayload,
  type ZoneInviteLinkView,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  InviteLinkLimitBelowUsesException,
  InviteLinkNotWorkingException,
  NotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { randomBytes } from 'node:crypto';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { Zone, ZoneInviteLink, ZoneMembership } from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import { ZoneAuthzService } from './zone-authz.service';
import {
  HISTORY_SQL,
  INSERT_LINK_SQL,
  LOCK_LINK_SQL,
  LOCK_MAKER_SQL,
  NEWEST_OPTIONS_SQL,
  NEWEST_WORKING_SQL,
  ONE_LINK_SQL,
  PEOPLE_SQL,
  REVOKE_LINK_SQL,
  UPDATE_LINK_SQL,
} from './zone-invite-link.sql';

/** The roles that may hold the invite links of a group ("staff"). */
const STAFF = [ZoneRole.OWNER, ZoneRole.ADMIN];

/** The largest value an `integer` column holds. */
const INT_MAX = 2_147_483_647;

/** One row of {@link HISTORY_SQL} or {@link ONE_LINK_SQL}. */
interface LinkRow {
  id: string;
  zoneId: string;
  token: string;
  createdByUserId: string;
  createdByUsername: string;
  ttlSeconds: number | null;
  expiresAt: Date | null;
  maxUses: number | null;
  useCount: number;
  requiresApproval: boolean;
  createdAt: Date;
  joinedCount: number;
  waitingCount: number;
  endedAt: Date | null;
  state: InviteLinkState;
}

/** One row of {@link PEOPLE_SQL}. */
interface PersonRow {
  linkId: string;
  username: string;
  outcome: InviteLinkUseOutcome;
  joinedAt: Date | null;
}

/** The options a request may name; an absent one is `undefined`. */
type GivenOptions = Partial<InviteLinkOptions>;

/**
 * The rows a `query()` answered. TypeORM answers a `SELECT` and an `INSERT`
 * with the rows, and an `UPDATE` or a `DELETE` with `[rows, count]`.
 */
function rowsOf<T>(answered: unknown): T[] {
  if (
    Array.isArray(answered) &&
    answered.length === 2 &&
    Array.isArray(answered[0]) &&
    typeof answered[1] === 'number'
  ) {
    return answered[0] as T[];
  }
  return Array.isArray(answered) ? (answered as T[]) : [];
}

const iso = (value: Date | null): string | null =>
  value ? new Date(value).toISOString() : null;

/**
 * The invite links of a group (backend plan 0287).
 *
 * Staff is an APPROVED owner or admin. A link belongs to the admin who made
 * it: only they change it, any staff member revokes it, and it keeps working
 * after its maker lost the role. Whether a link works is read on the database
 * clock by one SQL fragment, and every write that depends on it locks the row
 * first.
 *
 * Every change to a link emits `zone.inviteLinksChanged` after its
 * transaction committed, which the realtime service sends to the staff room
 * only.
 */
@Injectable()
export class ZoneInviteLinkService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Zone) private readonly zones: Repository<Zone>,
    private readonly authz: ZoneAuthzService,
    private readonly events: CoreEventsPublisher,
    private readonly audit: CoreAuditService
  ) {}

  /**
   * The caller's newest link of the group that works, or a new one when there
   * is none (sections 6 to 8). Two calls at once for one admin and one group
   * answer the same link: the advisory lock on the pair is taken before the
   * read, so the second call reads after the first committed.
   */
  async current(req: ZoneIdRequest): Promise<ZoneInviteLinkView> {
    const me = await this.authz.requireRole(req.zoneId, req.userId, STAFF);
    const { id, created } = await this.dataSource.transaction(async (m) => {
      await m.query(LOCK_MAKER_SQL, [req.zoneId, req.userId]);
      const [found] = rowsOf<{ id: string }>(
        await m.query(NEWEST_WORKING_SQL, [req.zoneId, req.userId])
      );
      if (found) {
        return { id: found.id, created: false };
      }
      return { id: await this.insert(m, me, {}), created: true };
    });
    if (created) {
      this.announce(req.zoneId);
    }
    return this.readOne(req.zoneId, id, req.userId);
  }

  /**
   * Another link for the caller (section 6). An option left out is copied
   * from the caller's newest link of the group (section 7). The earlier links
   * keep working.
   */
  async create(req: CreateZoneInviteLinkRequest): Promise<ZoneInviteLinkView> {
    const given = this.validOptions(req);
    const me = await this.authz.requireRole(req.zoneId, req.userId, STAFF);
    const id = await this.dataSource.transaction(async (m) => {
      // The same lock as `current`, so a create and a `current` at once never
      // both decide that the caller has no link.
      await m.query(LOCK_MAKER_SQL, [req.zoneId, req.userId]);
      return this.insert(m, me, given);
    });
    this.announce(req.zoneId);
    return this.readOne(req.zoneId, id, req.userId);
  }

  /**
   * Change the options of a link that works (section 9). Only its maker may.
   * The token never changes, and the end moves only when `ttlSeconds` does.
   */
  async update(req: UpdateZoneInviteLinkRequest): Promise<ZoneInviteLinkView> {
    const given = this.validOptions(req);
    await this.authz.requireRole(req.zoneId, req.userId, STAFF);
    await this.dataSource.transaction(async (m) => {
      const row = await this.lockLink(m, req.zoneId, req.linkId);
      if (row.createdByUserId !== req.userId) {
        throw new ForbiddenException(
          'Only the admin who made this link may change it'
        );
      }
      if (!row.works) {
        throw new InviteLinkNotWorkingException('This link no longer works');
      }
      if (
        given.maxUses !== undefined &&
        given.maxUses !== null &&
        given.maxUses <= row.useCount
      ) {
        throw new InviteLinkLimitBelowUsesException(
          'The limit is at or below the number of people who used the link'
        );
      }
      const ttlMoves =
        given.ttlSeconds !== undefined && given.ttlSeconds !== row.ttlSeconds;
      await m.query(UPDATE_LINK_SQL, [
        req.linkId,
        ttlMoves,
        ttlMoves ? given.ttlSeconds : null,
        given.maxUses !== undefined,
        given.maxUses ?? null,
        given.requiresApproval ?? null,
      ]);
    });
    this.announce(req.zoneId);
    return this.readOne(req.zoneId, req.linkId, req.userId);
  }

  /** Revoke a link that works (section 6). Any staff member may. */
  async revoke(req: ZoneInviteLinkRequest): Promise<ZoneInviteLinkView> {
    await this.authz.requireRole(req.zoneId, req.userId, STAFF);
    await this.dataSource.transaction((m) =>
      this.revokeIn(m, req.zoneId, req.linkId, req.userId)
    );
    this.announce(req.zoneId);
    return this.readOne(req.zoneId, req.linkId, req.userId);
  }

  /** The history of the group's links (section 10). */
  async history(req: ZoneIdRequest): Promise<ZoneInviteLinkHistory> {
    await this.authz.requireRole(req.zoneId, req.userId, STAFF);
    return this.readHistory(req.zoneId, req.userId);
  }

  /**
   * The same history for an operator who is not in the zone (section 12).
   * The gate ran before this; nothing here asks about a membership.
   */
  async historyAsOperator(zoneId: string): Promise<ZoneInviteLinkHistory> {
    await this.requireZone(zoneId);
    return this.readHistory(zoneId, null);
  }

  /**
   * Revoke for an operator, with an audit line (section 12). The same write a
   * staff member makes, recorded under the operator's id, which is also the
   * `revokedByUserId` of the link.
   */
  async revokeAsOperator(
    zoneId: string,
    linkId: string,
    actorId: string
  ): Promise<ZoneInviteLinkView> {
    await this.requireZone(zoneId);
    await this.audit.write(actorId, async (tx) => {
      await this.revokeIn(tx.manager, zoneId, linkId, actorId);
      const after = await tx.manager.findOneByOrFail(ZoneInviteLink, {
        id: linkId,
      });
      // The row as it was, which only the revoke columns differ from.
      const before = { ...after, revokedAt: null, revokedByUserId: null };
      await tx.recordUpdate(ZoneInviteLink, before, after);
    });
    this.announce(zoneId);
    return this.readOne(zoneId, linkId, null);
  }

  /** The lock, the refusals and the write of a revoke, in the caller's transaction. */
  private async revokeIn(
    m: EntityManager,
    zoneId: string,
    linkId: string,
    actorId: string
  ): Promise<void> {
    const row = await this.lockLink(m, zoneId, linkId);
    if (!row.works) {
      throw new InviteLinkNotWorkingException('This link no longer works');
    }
    await m.query(REVOKE_LINK_SQL, [linkId, actorId]);
  }

  private async lockLink(
    m: EntityManager,
    zoneId: string,
    linkId: string
  ): Promise<{
    createdByUserId: string;
    ttlSeconds: number | null;
    useCount: number;
    works: boolean;
  }> {
    const [row] = rowsOf<{
      createdByUserId: string;
      ttlSeconds: number | null;
      useCount: number;
      works: boolean;
    }>(await m.query(LOCK_LINK_SQL, [linkId, zoneId]));
    if (!row) {
      throw new NotFoundException('Invite link not found');
    }
    return row;
  }

  /**
   * Insert a link for the caller, its options resolved against their newest
   * link (section 7): an option left out is copied, a copied link with no end
   * takes seven days, and with no earlier link the options are seven days, no
   * limit and no approval.
   */
  private async insert(
    m: EntityManager,
    me: ZoneMembership,
    given: GivenOptions
  ): Promise<string> {
    const [last] = rowsOf<InviteLinkOptions>(
      await m.query(NEWEST_OPTIONS_SQL, [me.zoneId, me.userId])
    );
    const base: InviteLinkOptions = {
      ttlSeconds: last?.ttlSeconds ?? INVITE_LINK_DEFAULT_TTL_SECONDS,
      maxUses: last?.maxUses ?? null,
      requiresApproval: last?.requiresApproval ?? false,
    };
    const options: InviteLinkOptions = {
      ttlSeconds:
        given.ttlSeconds !== undefined ? given.ttlSeconds : base.ttlSeconds,
      maxUses: given.maxUses !== undefined ? given.maxUses : base.maxUses,
      requiresApproval: given.requiresApproval ?? base.requiresApproval,
    };
    const [inserted] = rowsOf<{ id: string }>(
      await m.query(INSERT_LINK_SQL, [
        me.zoneId,
        randomBytes(24).toString('base64url'),
        me.userId,
        me.username,
        options.ttlSeconds,
        options.maxUses,
        options.requiresApproval,
      ])
    );
    return inserted.id;
  }

  /**
   * The options a request named, refused when one is not a positive whole
   * number, null or a boolean as its field asks. The gateway validates the
   * same, and this is the check for a caller that is not the gateway.
   */
  private validOptions(req: GivenOptions): GivenOptions {
    const positiveOrNull = (value: unknown): boolean =>
      value === undefined ||
      value === null ||
      (Number.isInteger(value) &&
        (value as number) > 0 &&
        (value as number) <= INT_MAX);
    if (!positiveOrNull(req.ttlSeconds)) {
      throw new ValidationException(
        'ttlSeconds must be a positive integer or null'
      );
    }
    if (!positiveOrNull(req.maxUses)) {
      throw new ValidationException(
        'maxUses must be a positive integer or null'
      );
    }
    if (
      req.requiresApproval !== undefined &&
      typeof req.requiresApproval !== 'boolean'
    ) {
      throw new ValidationException('requiresApproval must be a boolean');
    }
    return {
      ttlSeconds: req.ttlSeconds,
      maxUses: req.maxUses,
      requiresApproval: req.requiresApproval,
    };
  }

  private async requireZone(zoneId: string): Promise<void> {
    if ((await this.zones.count({ where: { id: zoneId } })) === 0) {
      throw new NotFoundException('Zone not found');
    }
  }

  private announce(zoneId: string): void {
    const payload: ZoneInviteLinksChangedPayload = { zoneId };
    this.events.emit(RealtimeEvent.ZoneInviteLinksChanged, zoneId, payload);
  }

  private async readHistory(
    zoneId: string,
    callerId: string | null
  ): Promise<ZoneInviteLinkHistory> {
    const views = await this.toViews(
      rowsOf<LinkRow>(await this.dataSource.query(HISTORY_SQL, [zoneId])),
      callerId
    );
    return {
      working: views.filter((v) => v.state === InviteLinkState.WORKING),
      ended: views.filter((v) => v.state !== InviteLinkState.WORKING),
    };
  }

  private async readOne(
    zoneId: string,
    linkId: string,
    callerId: string | null
  ): Promise<ZoneInviteLinkView> {
    const [view] = await this.toViews(
      rowsOf<LinkRow>(
        await this.dataSource.query(ONE_LINK_SQL, [zoneId, linkId])
      ),
      callerId
    );
    if (!view) {
      throw new NotFoundException('Invite link not found');
    }
    return view;
  }

  private async toViews(
    rows: LinkRow[],
    callerId: string | null
  ): Promise<ZoneInviteLinkView[]> {
    const people = new Map<string, InviteLinkPersonView[]>();
    if (rows.length > 0) {
      const found = rowsOf<PersonRow>(
        await this.dataSource.query(PEOPLE_SQL, [rows.map((r) => r.id)])
      );
      for (const person of found) {
        const list = people.get(person.linkId) ?? [];
        list.push({
          username: person.username,
          outcome: person.outcome,
          joinedAt: iso(person.joinedAt),
        });
        people.set(person.linkId, list);
      }
    }
    return rows.map((row) => toInviteLinkView(row, callerId, people));
  }
}

/** Maps one row to the view (section 10). The token only while it works. */
function toInviteLinkView(
  row: LinkRow,
  callerId: string | null,
  people: Map<string, InviteLinkPersonView[]>
): ZoneInviteLinkView {
  const working = row.state === InviteLinkState.WORKING;
  return {
    id: row.id,
    zoneId: row.zoneId,
    token: working ? row.token : null,
    ttlSeconds: row.ttlSeconds,
    expiresAt: iso(row.expiresAt),
    maxUses: row.maxUses,
    requiresApproval: row.requiresApproval,
    useCount: row.useCount,
    joinedCount: row.joinedCount,
    waitingCount: row.waitingCount,
    state: row.state,
    endedAt: iso(row.endedAt),
    createdAt: new Date(row.createdAt).toISOString(),
    createdByUsername: row.createdByUsername,
    createdByMe: callerId !== null && row.createdByUserId === callerId,
    people: people.get(row.id) ?? [],
  };
}
