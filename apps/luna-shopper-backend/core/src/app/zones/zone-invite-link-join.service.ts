import { Injectable } from '@nestjs/common';
import {
  InviteLinkUseOutcome,
  InviteLinkViewer,
  JoinWaitReason,
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
  type InviteLinkPreviewRequest,
  type InviteLinkPreviewView,
  type JoinedMembershipView,
  type JoinZoneRequest,
  type MembershipView,
  type ZoneInviteLinksChangedPayload,
} from '@portfolio/luna-shopper/contracts';
import {
  ConflictException,
  ForbiddenException,
  InviteLinkNotFoundException,
} from '@portfolio/luna-shopper/platform';
import { DataSource } from 'typeorm';
import { ZoneMembership } from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import { MembershipService } from './membership.service';
import { ZoneCountsService } from './zone-counts.service';
import {
  COUNT_USE_SQL,
  INSERT_USE_SQL,
  LOCK_LINK_BY_TOKEN_SQL,
  PREVIEW_SQL,
  RENEW_USE_SQL,
} from './zone-invite-link.sql';
import { toMembershipView } from './zone.mappers';

/** One row of {@link LOCK_LINK_BY_TOKEN_SQL}. */
interface LockedLink {
  id: string;
  zoneId: string;
  createdByUserId: string;
  requiresApproval: boolean;
  works: boolean;
}

/** One row of {@link PREVIEW_SQL}. */
interface PreviewRow {
  zoneId: string;
  zoneName: string;
  createdByUsername: string;
  requiresApproval: boolean;
  works: boolean;
  onlyUsedUp: boolean;
  membershipStatus: MembershipStatus | null;
}

/** What a join decided, for the events after its transaction. */
interface JoinOutcome {
  /** The row as a join writes it, before any approval. */
  pending: MembershipView;
  /** The approved row, when the person is in. */
  approved: ZoneMembership | null;
  saved: ZoneMembership;
  waitReason: JoinWaitReason | null;
}

/**
 * The caller's standing in a group, from their membership there (section 1).
 * Named one by one, so a status added later is not read as somebody's.
 */
function viewerOf(status: MembershipStatus | null): InviteLinkViewer {
  switch (status) {
    case MembershipStatus.APPROVED:
      return InviteLinkViewer.MEMBER;
    case MembershipStatus.PENDING:
      return InviteLinkViewer.WAITING;
    case MembershipStatus.KICKED:
      return InviteLinkViewer.KICKED;
    case MembershipStatus.REJECTED:
      return InviteLinkViewer.REJECTED;
    case MembershipStatus.BANNED:
      return InviteLinkViewer.BANNED;
    default:
      return InviteLinkViewer.NONE;
  }
}

/**
 * A person uses an invite link (backend plan 0288): the public preview, and
 * the join with a token.
 *
 * The join is one transaction. It locks the link, so the check of its limit
 * and the count of the use happen under the same row lock and the limit holds
 * under two joins at once. A person who comes straight in is approved by
 * {@link MembershipService.approveIn}, the body every approval runs, in this
 * transaction: the shared lists are granted before anything commits.
 */
@Injectable()
export class ZoneInviteLinkJoinService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly membershipService: MembershipService,
    private readonly counts: ZoneCountsService,
    private readonly events: CoreEventsPublisher
  ) {}

  /**
   * What a link says before anybody uses it (section 1). It writes nothing.
   *
   * One statement reads the link, its group and the caller's row whatever the
   * token is, and every way a link fails to work is the same exception thrown
   * at the same point, so neither the answer nor its cost tells a dead link
   * from an invented one. A member or a person who waits gets the 200 for a
   * link that is only used up, because they are not asking to use it.
   */
  async preview(req: InviteLinkPreviewRequest): Promise<InviteLinkPreviewView> {
    const [row] = (await this.dataSource.query(PREVIEW_SQL, [
      req.token,
      req.userId ?? null,
    ])) as PreviewRow[];
    const viewer =
      req.userId === undefined ? null : viewerOf(row?.membershipStatus ?? null);
    const inside =
      viewer === InviteLinkViewer.MEMBER || viewer === InviteLinkViewer.WAITING;
    if (!row || !(row.works || (inside && row.onlyUsedUp))) {
      throw new InviteLinkNotFoundException();
    }
    return {
      zoneName: row.zoneName,
      invitedBy: row.createdByUsername,
      requiresApproval: row.requiresApproval,
      viewer,
      ...(inside && { zoneId: row.zoneId }),
    };
  }

  /**
   * Join with a token (sections 3 to 5). The person is in, or waits when the
   * link asks for approval or when their row is `KICKED` or `REJECTED`.
   */
  async join(req: JoinZoneRequest): Promise<JoinedMembershipView> {
    const token = req.inviteToken;
    if (!token) {
      throw new InviteLinkNotFoundException();
    }
    const outcome = await this.dataSource.transaction(async (m) => {
      // 1. The link, locked. A link that does not work is the preview's 404.
      const [link] = (await m.query(LOCK_LINK_BY_TOKEN_SQL, [
        token,
      ])) as LockedLink[];
      if (!link || !link.works) {
        throw new InviteLinkNotFoundException();
      }

      // 2. The caller's row. Refused before any use is counted.
      const repo = m.getRepository(ZoneMembership);
      const existing = await repo.findOne({
        where: { zoneId: link.zoneId, userId: req.userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing?.status === MembershipStatus.BANNED) {
        throw new ForbiddenException('You are banned from this zone');
      }
      if (
        existing &&
        existing.status !== MembershipStatus.KICKED &&
        existing.status !== MembershipStatus.REJECTED
      ) {
        // APPROVED or PENDING, and any status added later.
        throw new ConflictException('You are already a member of this zone');
      }

      // 4. The door. The link's approval wins: velista plan 0216 draws the
      // page of a removed or rejected person only on a link with none.
      const waitReason: JoinWaitReason | null = link.requiresApproval
        ? JoinWaitReason.LINK
        : existing?.status === MembershipStatus.KICKED
          ? JoinWaitReason.KICKED
          : existing?.status === MembershipStatus.REJECTED
            ? JoinWaitReason.REJECTED
            : null;

      // 3. The use, counted once per person and link. It waits until the
      // approval below, which every approval runs, makes it `JOINED`.
      const inserted = (await m.query(INSERT_USE_SQL, [
        link.id,
        link.zoneId,
        req.userId,
        req.username,
        InviteLinkUseOutcome.WAITING,
      ])) as { id: string }[];
      if (inserted.length > 0) {
        await m.query(COUNT_USE_SQL, [link.id]);
      } else {
        await m.query(RENEW_USE_SQL, [
          link.id,
          req.userId,
          req.username,
          InviteLinkUseOutcome.WAITING,
        ]);
      }

      // 5 and 7. The row is written `PENDING`, as a join writes it, with the
      // link it came through.
      const row =
        existing ??
        repo.create({
          zoneId: link.zoneId,
          userId: req.userId,
          username: req.username,
          role: ZoneRole.MEMBER,
        });
      row.status = MembershipStatus.PENDING;
      row.username = req.username;
      row.inviteLinkId = link.id;
      const saved = await repo.save(row);
      const pending = toMembershipView(saved);
      if (waitReason !== null) {
        return { pending, approved: null, saved, waitReason };
      }

      // 6. In: the approval body, with the link's maker as the approver.
      const approved = await this.membershipService.approveIn(
        m,
        saved,
        link.createdByUserId
      );
      return { pending, approved, saved: approved, waitReason };
    });

    await this.announce(outcome);
    return {
      ...toMembershipView(outcome.saved),
      waitReason: outcome.waitReason,
    };
  }

  /**
   * The events, once the transaction is over (section 5). A wait emits what a
   * join that waits has always emitted. A direct join emits that, then what an approval
   * emits, in that order, so every client that already listens stays right.
   * Both end with `zone.inviteLinksChanged`, which the approval sends itself.
   */
  private async announce(outcome: JoinOutcome): Promise<void> {
    const { pending } = outcome;
    this.events.emitTo(
      RealtimeEvent.MemberJoined,
      { zoneId: pending.zoneId, userIds: [pending.userId] },
      pending
    );
    await this.counts.emitZoneCounts(pending.zoneId);
    if (outcome.approved) {
      await this.membershipService.announceApproval(outcome.approved);
      return;
    }
    const payload: ZoneInviteLinksChangedPayload = { zoneId: pending.zoneId };
    this.events.emit(
      RealtimeEvent.ZoneInviteLinksChanged,
      pending.zoneId,
      payload
    );
  }
}
