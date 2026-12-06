import {
  INVITE_LINK_OUTCOMES,
  INVITE_LINK_STATES,
  type InviteLink,
  type InviteLinkHistory,
  type InviteLinkPerson,
} from '@portfolio/velista/models';
import {
  date,
  isRecord,
  mapArray,
  nullableStr,
  oneOfOrNull,
  positiveNum,
  str,
  strOr,
} from './primitives';

/**
 * The gateway's invite link shapes, read into the app's own (velista `0215`, rule D4).
 *
 * **A state or an outcome this build does not know is dropped, not drawn.** A link
 * whose state is new to this build could mean anything about whether it lets people
 * in, so it is not listed; a person whose outcome is new is left out of the row
 * rather than given a word that may be false.
 */

/** One person of a link, from `InviteLinkPersonView`, or null. */
export function toInviteLinkPerson(raw: unknown): InviteLinkPerson | null {
  if (!isRecord(raw)) {
    return null;
  }

  const outcome = oneOfOrNull(raw['outcome'], INVITE_LINK_OUTCOMES);
  if (outcome === null) {
    return null;
  }

  return {
    username: strOr(raw['username'], ''),
    outcome,
    joinedAt: date(raw['joinedAt']),
  };
}

/** One link, from `ZoneInviteLinkView`, or null when it cannot be drawn. */
export function toInviteLink(raw: unknown): InviteLink | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const zoneId = str(raw['zoneId']);
  const state = oneOfOrNull(raw['state'], INVITE_LINK_STATES);
  const createdAt = date(raw['createdAt']);
  if (id === null || zoneId === null || state === null || createdAt === null) {
    return null;
  }

  const ttlSeconds = positiveNum(raw['ttlSeconds']);
  const expiresAt = date(raw['expiresAt']);

  return {
    id,
    zoneId,
    // A working link carries its secret and an ended one does not. An empty string is
    // read as none, so no address is ever built around nothing.
    token: nullableStr(raw['token']) || null,
    ttlSeconds,
    expiresAt,
    maxUses: positiveNum(raw['maxUses']),
    requiresApproval: raw['requiresApproval'] === true,
    useCount: wholeCount(raw['useCount']),
    joinedCount: wholeCount(raw['joinedCount']),
    waitingCount: wholeCount(raw['waitingCount']),
    state,
    endedAt: date(raw['endedAt']),
    createdAt,
    createdByUsername: strOr(raw['createdByUsername'], ''),
    createdByMe: raw['createdByMe'] === true,
    people: mapArray(raw['people'], toInviteLinkPerson),
  };
}

/** The history, from `ZoneInviteLinkHistory`, or null when it is not one. */
export function toInviteLinkHistory(raw: unknown): InviteLinkHistory | null {
  if (!isRecord(raw)) {
    return null;
  }

  return {
    // Filtered by state as well as read, so a list can only hold what its heading
    // says: a link the server listed as working that reads as ended is not drawn
    // under "Links that work".
    working: mapArray(raw['working'], toInviteLink).filter(
      (link) => link.state === 'WORKING'
    ),
    ended: mapArray(raw['ended'], toInviteLink).filter(
      (link) => link.state !== 'WORKING'
    ),
  };
}

/** A count of people: a whole number from zero, and zero for anything else. */
function wholeCount(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}
