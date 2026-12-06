import { inject } from '@angular/core';
import type { Wire } from '@portfolio/luna-shopper-admin/models';
import { serviceToken } from '@portfolio/shared/data-access';
import { DirectoryMemory } from './directory-memory';
import type { PasswordResetSent, RecoveryLinks } from './recovery-links';

/**
 * The things an operator can do to a person or a household that are not a field
 * (plan 0007, section 1, widened by plan 0009).
 *
 * **Named acts and not a row editor.** A catalog item's name is a name, and
 * writing it is safe and complete. A list line participates in settlements,
 * basket bindings, permission sets and realtime broadcasts other
 * clients have already applied, and deleting a user runs
 * `account-deletion.service` across three databases. The invariants live in
 * services rather than in constraints, so each of these calls the same service
 * the user facing app calls and none of them writes a row.
 *
 * Plan 0009 made most of those rows editable through the record page, and the
 * ones that stayed here are the ones that are still not fields. Each of them
 * does more than write a column: a zone's deletion mark is two columns written
 * together, a membership's status is four verbs along a state machine, and a
 * line's approval is a service call that emits.
 *
 * An action with no service behind it is not here. If an operator needs
 * something this interface does not offer, it is a backend plan and not a form
 * (plan 0007, section 1).
 */
export interface DirectoryServiceI {
  /**
   * Delete somebody's account, and everything the cascade takes with it.
   *
   * Idempotent at the gateway: a second call answers that nothing was deleted
   * rather than failing, because an operator who clicked twice has not made a
   * mistake worth an error.
   */
  deleteUser(userId: string): Promise<void>;

  /**
   * Send the confirmation mail again, past the throttle the user's own route
   * carries.
   *
   * `locale` is the language of the mail. Absent means the request's own, which
   * is what an operator resending on somebody's behalf usually wants least, so
   * the screen offers it.
   */
  resendVerification(userId: string, locale?: string): Promise<void>;

  /**
   * Mail somebody the password reset grant, with both of its links (backend
   * plan 0210, target state 7). Answers when the links stop working.
   *
   * Refused for a guest (`recovery_needs_email`) and for an account with no
   * password (`recovery_needs_password`). The page does not offer it to
   * either, so the refusals are a backstop.
   */
  sendPasswordReset(
    userId: string,
    locale?: string
  ): Promise<PasswordResetSent>;

  /**
   * Create the two links of a reset grant and hand them to the operator, with
   * no mail of the links (backend plan 0210, target state 8). The person gets
   * a notice that they exist.
   *
   * The answer is a key to the account. The caller keeps it in a component
   * and nowhere else.
   */
  createRecoveryLinks(userId: string, locale?: string): Promise<RecoveryLinks>;

  /**
   * Whether this deployment lets an operator open the app as a person (backend
   * plan 0194, `GET /v1/admin/impersonation`). One switch in auth answers it.
   */
  impersonationEnabled(): Promise<boolean>;

  /**
   * Start a support session for one person and answer with the link that
   * hands it to the app (backend plan 0194, target state 6; admin plan 0062).
   *
   * The answer holds a code that opens the account once. The caller keeps it
   * in a component and nowhere else, and shows the URL only as a link.
   * Refused with `impersonation_disabled` where the switch is off, and with a
   * 404 for an account that is gone.
   */
  startImpersonation(
    userId: string,
    start: ImpersonationStart
  ): Promise<ImpersonationSession>;

  /**
   * Replace somebody's roles with exactly these (backend plan 0175).
   *
   * The whole set rather than a grant or a revoke, which is what the account
   * page's switches describe: a repeat is harmless, and two operators racing
   * end on the second one's set. An empty array takes every role away. A guest
   * is refused with `guest_has_no_roles`, and the account carries its new
   * permissions from its next token refresh, at most 15 minutes later.
   */
  setUserRoles(userId: string, roles: readonly AccountRole[]): Promise<void>;

  /** Delete a zone, through the reaper that owns what deleting one means. */
  deleteZone(zoneId: string): Promise<void>;

  /**
   * The invite links of a zone (backend plan 0287, target state 12): every
   * link that works, newest first, then every ended link that somebody used.
   * Each link carries its people. The token is answered for a working link
   * only.
   */
  zoneInviteLinks(zoneId: string): Promise<ZoneInviteLinks>;

  /**
   * Revoke one invite link of a zone, with an audit line. A link that no
   * longer works is refused with `invite_link_not_working`.
   */
  revokeZoneInviteLink(zoneId: string, linkId: string): Promise<void>;

  /**
   * Hand the zone to one of its members.
   *
   * The outgoing owner is found rather than named, and may be nobody: a zone
   * whose owner deleted their account is ownerless, and rescuing exactly that
   * zone is what this is most useful for.
   */
  transferOwnership(zoneId: string, membershipId: string): Promise<void>;

  /** Remove a member from a zone. They can be invited back. */
  kickMember(zoneId: string, membershipId: string): Promise<void>;

  /** Remove a member and refuse them every way back in. */
  banMember(zoneId: string, membershipId: string): Promise<void>;

  /**
   * Mark a zone for deletion, or take the mark off again.
   *
   * One method for both directions, because `status` and `markedForDeletionAt`
   * are written and read together and typing either alone produces a zone the
   * reaper either never removes or removes anyway. Neither state is reachable
   * through any other code path and neither has a repair, which is why this is
   * an act rather than two fields (backend plan 0077, section 4.2).
   */
  setZoneDeletionMark(zoneId: string, marked: boolean): Promise<void>;

  /**
   * Let a waiting member in.
   *
   * `approvedByUserId` is left null, and the column stays nullable for exactly
   * this: an operator is not a member of the zone, so there is no membership id
   * to record, and every other reader treats that column as a user's id.
   */
  approveMember(zoneId: string, membershipId: string): Promise<void>;

  /** Refuse a waiting member, which removes the pending row. */
  rejectMember(zoneId: string, membershipId: string): Promise<void>;

  /**
   * Approve or reject one line of a standing list.
   *
   * One route and one service call, which is why it is an act rather than a
   * select on the form: an act can be confirmed and a select cannot.
   */
  setLineApproval(
    listId: string,
    lineId: string,
    status: LineApproval
  ): Promise<void>;
}

/** The invite links of a zone: the working ones, then the ended ones somebody used. */
export type ZoneInviteLinks = Wire.ZoneZoneInviteLinkHistory;

/** One invite link of a zone, with the people who came through it. */
export type ZoneInviteLink = Wire.ZoneZoneInviteLinkView;

/** One person who used an invite link, and what came of it. */
export type ZoneInviteLinkPerson = Wire.ZoneInviteLinkPersonView;

/** Why an operator opens an account: the body of the start (backend 0194). */
export type ImpersonationStart = Wire.StartImpersonationDto;

/** Why an operator opens an account, as the code the server keeps. */
export type ImpersonationReason = Wire.StartImpersonationDto['reason'];

/** What the start answers: the link, and when the code and session end. */
export type ImpersonationSession = Wire.ImpersonationStartImpersonationView;

/** Every reason, in the order the dialog offers them (admin plan 0062). */
export const IMPERSONATION_REASONS: readonly ImpersonationReason[] = [
  'BUG_REPORT',
  'SUPPORT_REQUEST',
  'TESTING',
  'OTHER',
];

/** A role on a velista account, which is the whole of `enums.AccountRole`. */
export type AccountRole = Wire.EnumsAccountRole;

/**
 * Every role, in the order the server lists them and a screen draws them.
 *
 * The server answers an account's roles in this order too, so a set that is
 * sent in it reads back unchanged.
 */
export const ACCOUNT_ROLES: readonly AccountRole[] = ['admin', 'premium'];

/** A set of roles, each once, in {@link ACCOUNT_ROLES} order. */
export function orderedRoles(roles: readonly string[]): AccountRole[] {
  return ACCOUNT_ROLES.filter((role) => roles.includes(role));
}

/** Where a line is in its approval, which is the whole of `LineApprovalStatus`. */
export type LineApproval = 'PENDING' | 'APPROVED' | 'REJECTED';

// Inject THIS token, typed as the interface, never the concrete class.
export const DIRECTORY_SERVICE = serviceToken<DirectoryServiceI>(
  'DIRECTORY_SERVICE',
  () => inject(DirectoryMemory)
);
