import type { BasketKind, BasketStatus } from '../enums/basket.enums';
import type { BasketEntryPatch } from '../messages/basket.messages';

/**
 * Domain events core publishes for the realtime fan out (plan 0006, section 9;
 * plan 0007, section 5), wired to sockets in plan 0009. One enum names every
 * event so the realtime service can subscribe by name and a consumer stays
 * idempotent by event id (plan 0004, section 9). Values are the NATS subjects.
 */
export enum RealtimeEvent {
  // Zones (plan 0006)
  /**
   * A zone was created (plan 0030, section 4.2). Addressed to the creator alone
   * and to no zone room: nobody is in the new zone's room, so routing it there
   * would send it nowhere. The payload is the {@link ZoneView} the endpoint
   * returns, which is enough for another of the creator's tabs to identify the
   * zone and ask for the rest.
   */
  ZoneCreated = 'zone.created',
  ZoneUpdated = 'zone.updated',
  /**
   * A zone was deleted. Addressed to the zone room **and** to every user whose
   * membership was still PENDING (plan 0030, section 5): an applicant is refused
   * the zone room, so the room alone would leave their open join request drawn
   * over a group that no longer exists. The payload is `{ id }`.
   */
  ZoneDeleted = 'zone.deleted',
  ZoneMarkedForDeletion = 'zone.markedForDeletion',
  ZoneOwnershipChanged = 'zone.ownershipChanged',

  // Membership (plan 0006)
  MemberJoined = 'member.joined',
  MemberApproved = 'member.approved',
  MemberRejected = 'member.rejected',
  MemberKicked = 'member.kicked',
  MemberBanned = 'member.banned',
  MemberRoleChanged = 'member.roleChanged',
  /**
   * A member's per zone username changed (plan 0018, section 7), whether they
   * renamed themselves, an admin renamed them, or a global rename propagated.
   * The payload is the existing {@link MembershipView}, emitted once per
   * affected membership into that membership's own zone room.
   */
  MemberUsernameChanged = 'member.usernameChanged',

  // Zone summary (plan 0017, section 9). Carries the counts a client cannot
  // derive from the events above, chiefly the next pending requester's name.
  ZoneCountsUpdated = 'zone.countsUpdated',
  /**
   * A link of the group, or one of its uses, changed (backend plan 0287,
   * section 11). The payload is `ZoneInviteLinksChangedPayload`, the zone
   * id alone, and it carries no token: clients read the history again.
   *
   * Core addresses it to the zone, and the realtime consumer sends it to the
   * `zone:{id}:staff` room **only**. The plain zone room is every approved
   * member, and who holds an invite is governance data.
   */
  ZoneInviteLinksChanged = 'zone.inviteLinksChanged',

  // Lists / lines / comments (plan 0007)
  ListCreated = 'list.created',
  ListUpdated = 'list.updated',
  ListDeleted = 'list.deleted',
  ListAccessChanged = 'list.accessChanged',
  /**
   * One person's own permissions on one list changed (plan 0036, section 8),
   * addressed to that person's sessions.
   *
   * The companion of {@link ListAccessChanged} and not a replacement for it. That
   * one goes to the list room and says only that the table changed, which is
   * adequate for everybody who **kept** access and useless for the two people the
   * change is actually about: it names nobody, and somebody who has just been
   * granted access was never in the room to receive it.
   *
   * The envelope names that one member's `userIds` and nothing else: no zone and
   * no list (plan 0212). On the zone room every member would receive a set that
   * is not theirs, and an empty one makes a client drop the list.
   */
  ListMyAccessChanged = 'list.myAccessChanged',
  /**
   * A basket that touches this list changed (plan 0122, section 6), on the
   * `list:{listId}` room and nowhere else.
   *
   * The payload is {@link ListTripsChangedEvent}, the list id alone. It says
   * "read the trips again", so it cannot leak a basket and cannot drift from the
   * read. Purchases need no such event: `line.settled` and `line.claimChanged`
   * already reach a client on the list page.
   */
  ListTripsChanged = 'list.tripsChanged',
  LineAdded = 'line.added',
  LineUpdated = 'line.updated',
  /**
   * A line was settled: bought, or found missing from the shop (plan 0047,
   * section 8).
   *
   * Its own event rather than a {@link LineUpdated} carrying the new quantity,
   * because the settlement is half the news. A phone at home has to learn that
   * two of the three were bought and by whom, and a bare line update says only
   * that the number moved, which a quantity edit says too. `line.updated`
   * continues to carry those ordinary edits.
   *
   * The payload is a {@link LineSettlementResult}, so a client applies the new
   * line and appends the settlement without a refetch.
   */
  LineSettled = 'line.settled',
  LineReordered = 'line.reordered',
  LineDeleted = 'line.deleted',
  CommentAdded = 'comment.added',
  /**
   * A comment changed after it was created (plan 0045, section 4).
   *
   * There is exactly one thing that can change one: a voice comment's transcript
   * arriving, or failing to. A comment is not editable and neither is its
   * recording, so this is not the general "somebody edited a comment" event and
   * should not become one without a plan saying so.
   *
   * It carries the whole comment and the client upserts, which is the same shape
   * {@link CommentAdded} already has and the reason the sheet needs no new code
   * path to receive it.
   */
  CommentUpdated = 'comment.updated',

  // Account merge (plan 0008). `MergeApproved` also implies a `MemberKicked` for
  // the source membership, emitted alongside it.
  MergeRequested = 'merge.requested',
  MergeApproved = 'merge.approved',
  MergeRejected = 'merge.rejected',

  // Presence (plan 0009, section 7). Unlike the events above these are NOT
  // published by a domain service; the realtime service computes them from live
  // connections and emits them straight to the room. They are named here so the
  // client and server agree on the string, but they are deliberately excluded
  // from {@link DOMAIN_EVENT_SUBJECTS} (nothing feeds them into JetStream).
  PresenceZoneUpdated = 'presence.zoneUpdated',
  PresenceListUpdated = 'presence.listUpdated',
  /**
   * Who is on a shared basket right now (plan 0051, section 7).
   *
   * The room is `basket:{id}:presence`, following plan 0032's rule that the
   * room **is** the access control rather than a filter applied to a broadcast.
   *
   * Its entries are deliberately not `PresenceUser`, which is
   * `{ userId, username }` and can describe none of this: an entry carries
   * `participantId`, `kind`, the display name or the guest number, and `userId`
   * only when there is one. One person on a phone and a laptop is two
   * participants and appears twice, which is truthful, since it is two sessions,
   * and deduplicating by typed name would be exactly the mistake section 3.5
   * warns about.
   */
  PresenceBasketUpdated = 'presence.basketUpdated',

  /**
   * A user's global username changed (plan 0030, section 4.3), addressed to that
   * user's own sessions and to nothing else.
   *
   * It shares its string with the identity event auth publishes
   * ({@link IDENTITY_EVENTS.userUsernameChanged}) and is not the same message:
   * that one is service to service, carries its own envelope and is consumed by
   * core, which re publishes it here as a domain event for the fan out. The
   * string is shared because this value is what a client listens on, and the two
   * are kept off each other's streams by {@link domainEventSubject}.
   */
  UserUsernameChanged = 'user.usernameChanged',

  /**
   * The caller's shopping profiles changed (plan 0049, section 6), addressed to
   * that user's own sessions and to nothing else.
   *
   * Profiles are private (section 5), so this is the one audience it can have:
   * no zone room may hear it, not even one the user owns. It carries the whole
   * list rather than the one profile that moved, because every rule this event
   * exists to propagate is about the set: which one is default, how many are
   * left, and what the one that was deleted was replaced by.
   *
   * It is also the invalidation signal for the gateway's resolved scope cache
   * (section 2.1), which is why it fires on a create and a rename alike: the
   * rename is the case where nothing about the scopes changed, and paying one
   * cache miss is cheaper than deciding here which edits matter.
   */
  ProfilesChanged = 'profiles.changed',

  /**
   * A basket changed (plan 0050, section 9), addressed to its owner's own
   * sessions and to nothing else.
   *
   * A basket is private (section 8), so the owner's room is the only audience it
   * can have: not the zones it drew from, not the admins of those zones, nobody.
   * What it buys is the one thing a private resource still needs from realtime,
   * which is that the same basket stays in sync between the phone in the shop and
   * the laptop at home.
   *
   * These four are the whole surface. Settling a line reaches the zones as an
   * ordinary `line.settled` (plan 0047, section 8), which is what makes the loop
   * visible to everybody else without telling any of them which basket it came
   * from.
   */
  BasketCreated = 'basket.created',
  /**
   * A basket was deleted. Addressed to the owner's own sessions **and** to the
   * basket's room since plan 0114 (section 10), so every participant hears it
   * rather than nobody, and realtime has a basket on the envelope to sweep both
   * basket rooms by. The payload is `{ id }`.
   */
  BasketDeleted = 'basket.deleted',

  /**
   * Somebody joined or left a shared basket (plan 0051, section 3), on the
   * basket's own room.
   *
   * `participantLeft` is a **loss of access**, not a disconnection: a removal, a
   * revoked link, or since plan 0114 somebody leaving. Who is connected right now
   * is presence, and these two are about who is allowed to be. A guest closing
   * their browser emits neither. Since plan 0114 `participantLeft` also asks
   * realtime to sweep both basket rooms, so the socket goes at once.
   */
  BasketParticipantJoined = 'basket.participantJoined',
  BasketParticipantLeft = 'basket.participantLeft',

  /**
   * A basket is now shared with this person (plan 0114, section 10), addressed
   * to their own sessions and to nothing else.
   *
   * Sent when a registered person's row becomes live: the owner adding them, or
   * the link letting them in or back. The payload is
   * {@link BasketAccessEvent}, ids only, because the person is in no room
   * that may read more, and the shared baskets read is where the rest comes from.
   */
  BasketShared = 'basket.shared',
  /**
   * The mirror of {@link BasketShared}: this person is no longer on the
   * basket, because the owner removed them, the link they came by was revoked
   * with its people, they left, or the basket was deleted. Ids only, to their
   * own sessions.
   */
  BasketUnshared = 'basket.unshared',

  /**
   * A zone line is, or is no longer, in somebody's active basket (plan 0051,
   * section 5.3), on the **zone** room.
   *
   * Plan 0050 section 8 said baskets never emit zone events. They emit
   * exactly this one, so that a zone line can show that somebody is out buying
   * it, which is the third indicator plan 0047 section 5 lists and explicitly
   * hands to this plan to decide.
   *
   * The payload says **that** a line is in an active basket and **whose**, and
   * nothing else: not what else is in the basket, not where they are shopping,
   * not what it costs. That is precisely the leak plan 0050 section 8 already
   * declared acceptable when it noted that an admin can see a line was marked
   * bought but not what basket it came from.
   */
  LineClaimChanged = 'line.claimChanged',

  /**
   * Rows of a basket moved, because somebody settled, reverted, changed a
   * demand, added a line, renamed a row or skipped one (plan 0136, section 8;
   * plan 0139, section 3).
   *
   * One event for every one of those writes, and since plan 0139 for every write
   * to a **list** line as well. A client that receives it reads the basket again,
   * debounced, rather than patching a row out of the payload.
   *
   * ## Why a list write reaches a basket at all
   *
   * Since plan 0136 a basket stores no lines. It reads the lines of the lists it
   * covers, so a line added at home is a row in the basket of whoever is in the
   * shop, and until plan 0139 no basket heard about it. Core works out which
   * baskets cover the list a write touched and names them all on one envelope.
   *
   * ## What it carries
   *
   * A basket room holds guests, and a broadcast cannot be projected per socket,
   * so it carries the least privileged view there is (plan 0130, section 6).
   * That view is the ids of the list lines that moved and, since plan 0204, the
   * numbers of each of them: a guest reads `left`, `bought` and the state of
   * every entry on every read. What a guest is never told is **where**, so a
   * payload names no list, no zone, no household and no account.
   *
   * ## Why the basket is on the envelope and not in the payload
   *
   * One envelope addresses several rooms, and a `basketId` in the payload could
   * name only one of them. The list is absent for the same reason the quantities
   * are: a guest is in the room, and plan 0130 section 6 lets a guest know how
   * much moved and never where.
   */
  BasketLinesChanged = 'basket.linesChanged',

  /**
   * A basket's own header moved: a rename, a finish, a reopen, or the sweep
   * finishing it for its owner (plan 0139, section 4).
   *
   * It replaces `basket.updated`, which went to the owner's own sessions
   * alone and carried a whole `BasketHeaderView`. Two things were wrong with
   * that. A guest in the shop never heard their basket being renamed or
   * finished, and the view named the basket's sources, which a guest must not
   * see. This one is addressed to the owner **and** to the basket's room, and
   * carries the four fields a guest already reads on the basket itself.
   *
   * The owner who is in both hears it twice, on two sockets, and the client
   * merges by id.
   */
  BasketUpdated = 'basket.updated',
}

/**
 * What {@link RealtimeEvent.BasketLinesChanged} carries (plan 0136, section 8;
 * plan 0204, section 2).
 *
 * See the event's own comment for why a basket room may not be told more than
 * this.
 */
export interface BasketLinesChangedEvent {
  /**
   * The list lines that moved.
   *
   * Empty means the **coverage** moved rather than a line (plan 0139, section
   * 5): a list was created, deleted or had its access changed, or somebody's
   * standing in the zone did. Which lists a basket reads is a rule evaluated on
   * every read, so the client's answer is the same either way, which is to read
   * the basket again.
   */
  lineIds: string[];
  /**
   * The state of each line, as the **addressed basket** reads it now (plan
   * 0204).
   *
   * Sent by a write that only moves numbers, in an envelope addressed to one
   * basket. Present only when every line of `lineIds` has a patch or left the
   * basket: a line with no patch is at zero with no purchase that keeps it a
   * row, and a client removes its entry.
   *
   * **Absent means: read the basket again.** That is every other write, a write
   * over more lines than `BASKET_LIMITS.patchMaxLines`, a patch that could not
   * be computed, and every envelope written before this field existed.
   *
   * The envelope also reaches the `user:` room of the basket's owner, where
   * nothing names the basket. So only a socket that joined one basket's room
   * may apply these entries.
   */
  entries?: BasketEntryPatch[];
  /**
   * The write recorded a change that this basket is shown (plan 0138), so its
   * marks moved. A client reads `GET /v1/baskets/:id/changes/marks`.
   */
  marksMoved?: boolean;
}

/**
 * What {@link RealtimeEvent.BasketUpdated} carries (plan 0139, section 4).
 *
 * The four fields a guest already reads on the basket itself, and not the
 * `BasketHeaderView` its predecessor carried: that view names the basket's
 * sources, and since plan 0136 it carries no lines anyway.
 */
export interface BasketUpdatedEvent {
  basketId: string;
  kind: BasketKind;
  name: string | null;
  /** {@link BasketStatus}, the name plan 0144 gave the enum. */
  status: BasketStatus;
}

/**
 * The subjects the realtime service captures in JetStream and fans out (plan
 * 0009, section 4). It is the explicit set of events the domain services publish,
 * so a durable stream configured with exactly these subjects never picks up the
 * request/reply command subjects that share a prefix (`zone.update` the command
 * versus `zone.updated` the event) nor the presence events, which have no
 * publisher. Keep in sync when a new domain event is added above.
 */
export const DOMAIN_EVENT_SUBJECTS: readonly RealtimeEvent[] = [
  RealtimeEvent.ZoneCreated,
  RealtimeEvent.ZoneUpdated,
  RealtimeEvent.ZoneDeleted,
  RealtimeEvent.ZoneMarkedForDeletion,
  RealtimeEvent.ZoneOwnershipChanged,
  RealtimeEvent.MemberJoined,
  RealtimeEvent.MemberApproved,
  RealtimeEvent.MemberRejected,
  RealtimeEvent.MemberKicked,
  RealtimeEvent.MemberBanned,
  RealtimeEvent.MemberRoleChanged,
  RealtimeEvent.MemberUsernameChanged,
  RealtimeEvent.ZoneCountsUpdated,
  RealtimeEvent.ZoneInviteLinksChanged,
  RealtimeEvent.ListCreated,
  RealtimeEvent.ListUpdated,
  RealtimeEvent.ListDeleted,
  RealtimeEvent.ListAccessChanged,
  RealtimeEvent.ListMyAccessChanged,
  RealtimeEvent.ListTripsChanged,
  RealtimeEvent.LineAdded,
  RealtimeEvent.LineUpdated,
  RealtimeEvent.LineSettled,
  RealtimeEvent.LineReordered,
  RealtimeEvent.LineDeleted,
  RealtimeEvent.CommentAdded,
  RealtimeEvent.CommentUpdated,
  RealtimeEvent.MergeRequested,
  RealtimeEvent.MergeApproved,
  RealtimeEvent.MergeRejected,
  RealtimeEvent.UserUsernameChanged,
  RealtimeEvent.ProfilesChanged,
  RealtimeEvent.BasketCreated,
  RealtimeEvent.BasketDeleted,
  RealtimeEvent.BasketParticipantJoined,
  RealtimeEvent.BasketParticipantLeft,
  RealtimeEvent.BasketShared,
  RealtimeEvent.BasketUnshared,
  RealtimeEvent.LineClaimChanged,
  RealtimeEvent.BasketLinesChanged,
  RealtimeEvent.BasketUpdated,
] as const;

/**
 * The NATS subject a domain event is published on and captured under, which is
 * the event's own name for all but one of them.
 *
 * The exception is {@link RealtimeEvent.UserUsernameChanged}, and plan 0030
 * section 4.3 asks for the choice to be made here and written down. It is
 * `user.usernameChanged.broadcast`, because auth already publishes an identity
 * event on the bare `user.usernameChanged`: capturing that subject into the
 * realtime stream would pull auth's service to service message into the fan out
 * consumer, which would decode it as a {@link DomainEvent}, find no audience on
 * it and log a fault on every rename. The client facing name is untouched, since
 * the socket emits {@link DomainEvent.event} and not the subject.
 */
export function domainEventSubject(event: RealtimeEvent): string {
  return event === RealtimeEvent.UserUsernameChanged
    ? `${event}.broadcast`
    : event;
}

/** {@link DOMAIN_EVENT_SUBJECTS} as the stream captures them. */
export const DOMAIN_EVENT_STREAM_SUBJECTS: readonly string[] =
  DOMAIN_EVENT_SUBJECTS.map(domainEventSubject);

/**
 * The envelope every domain event shares: an id for idempotent consumers, and
 * the **audience** the producer states so the consumer can route without knowing
 * a single payload shape (plan 0009, section 6; plan 0030, section 3).
 *
 * Every field of that audience is optional and at least one must be set. An
 * envelope naming none of them reaches nobody, and the consumer drops it as a
 * fault rather than fanning it out to an empty room list: it is the one mistake
 * an optional `zoneId` makes possible, and a silent no-op is how it would be
 * found six months later by somebody wondering why one event never arrives.
 */
export interface DomainEvent<T = unknown> {
  event: RealtimeEvent;
  /** Unique id for dedupe on the consumer (at-least-once delivery). */
  eventId: string;
  /** The `zone:{zoneId}` room, when the event belongs to a zone. */
  zoneId?: string;
  /** Present on list-scoped events (list/line/comment) for `list:` room routing. */
  listId?: string;
  /**
   * Users whose own sessions must hear this whatever rooms they hold (plan 0030,
   * section 3.1). Stated by the producer, which built the payload and knows
   * whose membership it is; a consumer that reached into a payload for a
   * `userId` would be right for six membership events and wrong the first time a
   * payload named a user for some other reason.
   */
  userIds?: readonly string[];
  /**
   * The baskets whose rooms hear it (plan 0139, section 1).
   *
   * The fourth audience, and the first whose members are **participants** rather
   * than users. It exists because a guest has no user id: plan 0050 addressed
   * every basket event to `userIds: [ownerUserId]`, which reaches exactly the one
   * person who may read an unshared basket and cannot reach anybody who arrived
   * by a link.
   *
   * It names **several** baskets rather than one, because since plan 0136 a
   * basket stores no lines: it reads the lines of the lists it covers, so one
   * write to a list line is a write to every basket that covers the list. One
   * envelope addresses all of them, and socket.io resolves the rooms of one emit
   * to the union of their sockets, so a socket in two of them receives the event
   * once.
   *
   * At most {@link BASKET_FAN_OUT_MAX} ids, which is the publisher's business
   * rather than a consumer's: a larger audience arrives as several envelopes,
   * each with its own `eventId`.
   */
  basketIds?: readonly string[];
  payload: T;
}

/**
 * How many baskets one envelope may name (plan 0139, section 1).
 *
 * Past this the publisher sends several envelopes of this size, each with its own
 * `eventId`, and logs a warning: a list with this many open baskets over it is a
 * number somebody wants to know about.
 */
export const BASKET_FAN_OUT_MAX = 200;
