/**
 * The invite links of a group (velista `0215`, backend `0287`).
 *
 * The app's own shapes, mapped from the gateway's `ZoneInviteLinkView` and
 * `ZoneInviteLinkHistory` (rule D4). The enums are this build's: a state or an
 * outcome it does not know is dropped by the mapper, never drawn raw.
 */

/** Whether a link still lets people in, and if not, why. */
export const INVITE_LINK_STATES = [
  'WORKING',
  'EXPIRED',
  'REVOKED',
  'USED_UP',
] as const;
export type InviteLinkState = (typeof INVITE_LINK_STATES)[number];

/** What became of one person who used a link. */
export const INVITE_LINK_OUTCOMES = [
  'WAITING',
  'JOINED',
  'REJECTED',
  'KICKED',
  'BANNED',
  'LEFT',
] as const;
export type InviteLinkOutcome = (typeof INVITE_LINK_OUTCOMES)[number];

/** One person who used a link, with their name at that moment. */
export interface InviteLinkPerson {
  readonly username: string;
  readonly outcome: InviteLinkOutcome;
  /** When they were let in, or null for somebody who never was. */
  readonly joinedAt: Date | null;
}

/**
 * The three options of a link. The server takes a duration and never a date, so a
 * phone with a wrong clock cannot make a dead link.
 */
export interface InviteLinkOptions {
  /** Seconds the link works for from the moment it was set, or null for no end. */
  readonly ttlSeconds: number | null;
  /** How many people can use it, or null for no limit. */
  readonly maxUses: number | null;
  /** Whether an admin lets each person in. */
  readonly requiresApproval: boolean;
}

/** One link of a group. */
export interface InviteLink extends InviteLinkOptions {
  readonly id: string;
  readonly zoneId: string;
  /**
   * The secret the address carries. The server answers it for a working link only,
   * and it is never logged or stored by this app.
   */
  readonly token: string | null;
  readonly expiresAt: Date | null;
  readonly useCount: number;
  readonly joinedCount: number;
  readonly waitingCount: number;
  readonly state: InviteLinkState;
  /** When it stopped working, or null for one that works. */
  readonly endedAt: Date | null;
  readonly createdAt: Date;
  readonly createdByUsername: string;
  readonly createdByMe: boolean;
  readonly people: readonly InviteLinkPerson[];
}

/** Every link of a group that works, and every one that ended after somebody used it. */
export interface InviteLinkHistory {
  readonly working: readonly InviteLink[];
  readonly ended: readonly InviteLink[];
}

/** Seven days: the end of the usual link, and the first choice of a new one. */
export const INVITE_USUAL_TTL_SECONDS = 7 * 24 * 60 * 60;

/** What a link is when nobody chose otherwise: 7 days, no limit, nobody waits. */
export const USUAL_INVITE_OPTIONS: InviteLinkOptions = {
  ttlSeconds: INVITE_USUAL_TTL_SECONDS,
  maxUses: null,
  requiresApproval: false,
};

/**
 * The ends velista offers, in the order the select lists them. The server takes any
 * duration; these five are this app's choice (backend `0287`, point 5).
 */
export const INVITE_TTL_CHOICES: readonly (number | null)[] = [
  30 * 60,
  12 * 60 * 60,
  INVITE_USUAL_TTL_SECONDS,
  30 * 24 * 60 * 60,
  null,
];

/** The limits velista offers, no limit first. */
export const INVITE_MAX_USES_CHOICES: readonly (number | null)[] = [
  null,
  1,
  5,
  10,
  25,
];

/** Whether a link has the options of the usual one. */
export function isUsualInvite(options: InviteLinkOptions): boolean {
  return (
    options.ttlSeconds === USUAL_INVITE_OPTIONS.ttlSeconds &&
    options.maxUses === USUAL_INVITE_OPTIONS.maxUses &&
    options.requiresApproval === USUAL_INVITE_OPTIONS.requiresApproval
  );
}
