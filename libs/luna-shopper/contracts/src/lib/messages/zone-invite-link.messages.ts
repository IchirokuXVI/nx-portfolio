import type {
  InviteLinkState,
  InviteLinkUseOutcome,
  InviteLinkViewer,
} from '../enums/zone.enums';

/**
 * The invite links of a group (backend plan 0287). The subjects are in
 * `ZONE_PATTERNS` (`zone.inviteLink.*`) and, for an operator, in
 * `ADMIN_ZONE_PATTERNS`.
 *
 * A link belongs to the admin who made it, outlives that admin's role, and is
 * revoked by any staff member. Whether it works is read on the database clock
 * on every read and write.
 */

/** Seven days, the end of a link nobody chose one for (section 7). */
export const INVITE_LINK_DEFAULT_TTL_SECONDS = 604_800;

/**
 * The options of a link (section 5). The server takes a duration and never a
 * date, so a phone with a wrong clock cannot make a dead link.
 */
export interface InviteLinkOptions {
  /** Seconds from now until the link ends, or null for a link with no end. */
  ttlSeconds: number | null;
  /** The limit of people, or null for no limit. */
  maxUses: number | null;
  requiresApproval: boolean;
}

/** One person who used a link (section 10). */
export interface InviteLinkPersonView {
  /** Their name in the group at the moment they used it. */
  username: string;
  outcome: InviteLinkUseOutcome;
  /** ISO 8601 UTC, or null until the person is in the group. */
  joinedAt: string | null;
}

/** One link as staff and an operator read it (section 10). */
export interface ZoneInviteLinkView extends InviteLinkOptions {
  id: string;
  zoneId: string;
  /** The secret of the link, answered for a working link only. */
  token: string | null;
  /** ISO 8601 UTC, or null for a link with no end. */
  expiresAt: string | null;
  /** How many people used it. */
  useCount: number;
  /** How many of them are in the group. */
  joinedCount: number;
  /** How many of them wait for an answer. */
  waitingCount: number;
  state: InviteLinkState;
  /** ISO 8601 UTC, when it stopped working, or null while it works. */
  endedAt: string | null;
  /** ISO 8601 UTC. */
  createdAt: string;
  /** The maker's name in the group at the moment they made it. */
  createdByUsername: string;
  /** The caller made it. Always false for an operator. */
  createdByMe: boolean;
  /** Oldest use first. */
  people: InviteLinkPersonView[];
}

/**
 * The history of a group's links (section 10). `working` is every link that
 * works, of every admin. `ended` is every other link through which at least
 * one person asked or joined. Both newest first.
 */
export interface ZoneInviteLinkHistory {
  working: ZoneInviteLinkView[];
  ended: ZoneInviteLinkView[];
}

/**
 * Make another link (section 6). An option left out is copied from the
 * caller's newest link of the group (section 7). A null `ttlSeconds` or
 * `maxUses` is a choice: no end, or no limit.
 */
export interface CreateZoneInviteLinkRequest {
  userId: string;
  zoneId: string;
  ttlSeconds?: number | null;
  maxUses?: number | null;
  requiresApproval?: boolean;
}

/** Change the options of a working link (section 9). An option left out stays. */
export interface UpdateZoneInviteLinkRequest {
  userId: string;
  zoneId: string;
  linkId: string;
  ttlSeconds?: number | null;
  maxUses?: number | null;
  requiresApproval?: boolean;
}

/** One link of one group, for a revoke. */
export interface ZoneInviteLinkRequest {
  userId: string;
  zoneId: string;
  linkId: string;
}

/** Payload of `RealtimeEvent.ZoneInviteLinksChanged` (section 11). No token. */
export interface ZoneInviteLinksChangedPayload {
  zoneId: string;
}

/** Read the preview of a link (backend plan 0288, section 1). */
export interface InviteLinkPreviewRequest {
  token: string;
  /** The caller, only with a session. */
  userId?: string;
}

/**
 * What a link says before anybody uses it (backend plan 0288, section 1): the
 * group's name and one username, nothing more about the group. A link that
 * does not work is a 404 `invite_link_not_found` instead, whatever the reason.
 */
export interface InviteLinkPreviewView {
  zoneName: string;
  /** The name of the link's maker in the group when they made it. */
  invitedBy: string;
  requiresApproval: boolean;
  /** Null with no session, else the caller's standing in the group. */
  viewer: InviteLinkViewer | null;
  /** Present only for a `MEMBER` or a `WAITING` viewer. */
  zoneId?: string;
}
