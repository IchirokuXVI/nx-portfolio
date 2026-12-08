/**
 * Zone and membership enums (plan 0006, section 1). Cross service because the
 * gateway and realtime read them too; string values are the wire format and must
 * stay stable.
 */

/** A zone's lifecycle. A zone with no owner is marked for deletion (plan 0011). */
export enum ZoneStatus {
  ACTIVE = 'ACTIVE',
  MARKED_FOR_DELETION = 'MARKED_FOR_DELETION',
}

/**
 * A member's role in a zone. At most one OWNER (may be absent); any number of
 * ADMIN; everyone else is MEMBER (plan 0006, section 2).
 */
export enum ZoneRole {
  OWNER = 'OWNER',
  ADMIN = 'ADMIN',
  MEMBER = 'MEMBER',
}

/**
 * A membership's status. A new join is PENDING until approved; KICKED may
 * re-request; BANNED is blocked from rejoining (plan 0006, section 4).
 */
export enum MembershipStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  KICKED = 'KICKED',
  BANNED = 'BANNED',
  /**
   * Asked to join and an admin said no: never was a member, may ask again
   * (backend plan 0286). Gives no access and is in no list a member reads.
   */
  REJECTED = 'REJECTED',
}

/**
 * Where an invite link of a group stands (backend plan 0287, section 10).
 * Read on the database clock every time and never stored: a link becomes
 * `EXPIRED` when its end passes, with no write.
 */
export enum InviteLinkState {
  WORKING = 'WORKING',
  EXPIRED = 'EXPIRED',
  REVOKED = 'REVOKED',
  /** Its limit of people is reached. */
  USED_UP = 'USED_UP',
}

/**
 * What became of one person who used an invite link (backend plan 0287,
 * section 2). Backend plan 0288 writes it.
 */
export enum InviteLinkUseOutcome {
  /** Asked through a link that needs approval, and nobody answered yet. */
  WAITING = 'WAITING',
  JOINED = 'JOINED',
  REJECTED = 'REJECTED',
  KICKED = 'KICKED',
  BANNED = 'BANNED',
  LEFT = 'LEFT',
}

/**
 * Why a person who joined with an invite link waits for an admin (backend plan
 * 0288, section 4). `LINK` when the link asks for approval, which wins over the
 * other two; else `KICKED` or `REJECTED` from the person's own row.
 */
export enum JoinWaitReason {
  LINK = 'LINK',
  KICKED = 'KICKED',
  REJECTED = 'REJECTED',
}

/**
 * Who opens the preview of an invite link, from their membership in its group
 * (backend plan 0288, section 1). `NONE` is a session with no row there.
 */
export enum InviteLinkViewer {
  NONE = 'NONE',
  MEMBER = 'MEMBER',
  WAITING = 'WAITING',
  KICKED = 'KICKED',
  REJECTED = 'REJECTED',
  BANNED = 'BANNED',
}
