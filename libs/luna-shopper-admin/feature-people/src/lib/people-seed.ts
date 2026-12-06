import {
  ADMIN_NAME_SEED,
  type ZoneInviteLink,
} from '@portfolio/luna-shopper-admin/data-access';
import type { Wire } from '@portfolio/luna-shopper-admin/models';

/**
 * Rows for the people screens with nothing listening.
 *
 * Every data domain in this workspace ships an in-memory implementation, and a
 * descriptor gets one by naming a seed. What is peculiar here is that the rows
 * are the **detail** shape rather than the list shape: the memory gateway keeps
 * one table per path and serves both reads out of it, so seeding the richer
 * shape means opening a row in this mode shows its members, its lists or its
 * lines instead of an empty section. The list ignores the extra properties.
 *
 * The fixture is not neutral. It contains, on purpose:
 *
 * - **Two accounts with the same username.** `username` is the global handle and
 *   is not unique, so two identical ones are an ordinary result rather than a
 *   bug, and a screen that keyed rows by it would collapse them (plan 0007,
 *   section 2).
 * - **A zone whose owner cannot be resolved.** `ownerName` is null there, which
 *   is what the gateway answers when the second call to auth found nobody. The
 *   list renders the id and does not fail (plan 0007, section 4).
 * - **A zone with no owner at all**, which is a real state: the owner deleted
 *   their account, and transferring ownership is what rescues it.
 */

const ROSA = '11111111-1111-4111-8111-111111111111';
const MARC = '22222222-2222-4222-8222-222222222222';
const ROSA_AGAIN = '33333333-3333-4333-8333-333333333333';
const GUEST = '44444444-4444-4444-8444-444444444444';
const REAPED = '99999999-9999-4999-8999-999999999999';

const KITCHEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALLOTMENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** A user, as both the listing and the detail read describe one. */
export type UserRow = Wire.AdminUsersAdminUserDetailView;

/**
 * A zone row, carrying everything the detail read adds to the listing.
 *
 * Less the join code, which the gateway still answers until backend plan 0289
 * takes it away and which the back office no longer reads (admin plan 0076).
 * The invite links of a zone are a read of their own.
 */
export type ZoneRow = Omit<
  Wire.AdminCoreAdminZoneRowView & Wire.AdminCoreAdminZoneDetailView,
  'joinCode'
>;

/**
 * An invite link as the fixture writes one: without its zone, which the stamp
 * below writes from the zone that holds it.
 */
type InviteLinkSeedInput = Omit<ZoneInviteLink, 'zoneId'>;

export type ListRow = Wire.AdminCoreAdminListDetailView;

export type BasketRow = Wire.AdminCoreAdminBasketDetailView;

export type AdminRow = Wire.AdminAuthAdminIdentityView;

/**
 * One membership, which carries the zone it is in.
 *
 * The wire type holds `zoneId` and `zoneName` itself since plan 0017, because
 * the collection is read across zones and the row's address is the pair
 * `(zoneId, membershipId)`. The intersection this alias used to declare said
 * the same thing twice.
 */
export type MembershipRow = Wire.AdminCoreAdminZoneMemberView;

/** One list line, which carries its list, for the same reason. */
export type ListLineRow = Wire.AdminCoreAdminListLineView;

/**
 * A zone as the fixture writes one: its members without the household repeated
 * on each of them.
 *
 * The server does repeat it, and so does {@link ZONE_SEED}. What is written by
 * hand here is the part a person can get wrong, and a member carrying a zone id
 * that is not its zone's is exactly that. The stamp below is the only place the
 * two are joined, so they cannot disagree.
 */
type ZoneSeedInput = Omit<ZoneRow, 'members'> & {
  readonly members: readonly Omit<MembershipRow, 'zoneId' | 'zoneName'>[];
  /**
   * The links the memory directory answers for this zone (admin plan 0076).
   * The server reads them on a route of their own; in this mode they ride on
   * the zone's row, where the memory directory finds them.
   */
  readonly inviteLinks?: readonly InviteLinkSeedInput[];
};

/** A list as the fixture writes one, for the same reason. */
type ListSeedInput = Omit<ListRow, 'lines'> & {
  readonly lines: readonly Omit<ListLineRow, 'listId' | 'listName'>[];
};

export const USER_SEED: readonly UserRow[] = [
  {
    userId: ROSA,
    kind: 'REGISTERED',
    username: 'rosa',
    displayName: 'Rosa Iglesias',
    email: 'rosa@example.com',
    emailVerifiedAt: '2026-01-14T09:12:00.000Z',
    // Backend plan 0175 put roles on the wire. Admin plan 0038 draws them.
    roles: [],
    createdAt: '2026-01-12T18:40:00.000Z',
    updatedAt: '2026-06-02T11:05:00.000Z',
    hasPassword: true,
    providers: ['EMAIL'],
  },
  {
    userId: MARC,
    kind: 'REGISTERED',
    username: 'marc',
    displayName: 'Marc Oliver',
    email: 'marc@example.com',
    emailVerifiedAt: null,
    // The one account holding a role, so the column, the filter and the
    // switches each have something to show in this mode (admin plan 0038).
    roles: ['admin'],
    createdAt: '2026-03-03T08:00:00.000Z',
    updatedAt: '2026-03-03T08:00:00.000Z',
    hasPassword: false,
    providers: ['GOOGLE'],
  },
  // The same handle as the first row, and a different person. Nothing about
  // this is an error state.
  {
    userId: ROSA_AGAIN,
    kind: 'REGISTERED',
    username: 'rosa',
    displayName: null,
    email: 'rosa.b@example.com',
    emailVerifiedAt: '2026-05-20T16:30:00.000Z',
    roles: [],
    createdAt: '2026-05-20T16:22:00.000Z',
    updatedAt: '2026-05-20T16:30:00.000Z',
    hasPassword: true,
    providers: ['EMAIL'],
  },
  {
    userId: GUEST,
    kind: 'TEMPORARY',
    username: 'guest-4f2a',
    displayName: null,
    email: null,
    emailVerifiedAt: null,
    roles: [],
    createdAt: '2026-08-30T20:15:00.000Z',
    updatedAt: '2026-08-30T20:15:00.000Z',
    hasPassword: false,
    providers: [],
  },
];

const ZONE_ROWS: readonly ZoneSeedInput[] = [
  {
    id: KITCHEN,
    name: 'Kitchen',
    status: 'ACTIVE',
    ownerUserId: ROSA,
    ownerName: 'rosa',
    // Rosa and Marc are in it, and the guest waits to be let in.
    memberCount: 2,
    listCount: 2,
    pendingCount: 1,
    markedForDeletionAt: null,
    createdAt: '2026-01-12T19:02:00.000Z',
    updatedAt: '2026-08-28T07:44:00.000Z',
    config: {},
    members: [
      {
        membershipId: 'm-kitchen-rosa',
        userId: ROSA,
        username: 'rosa',
        role: 'OWNER',
        status: 'APPROVED',
        createdAt: '2026-01-12T19:02:00.000Z',
      },
      {
        membershipId: 'm-kitchen-marc',
        userId: MARC,
        username: 'marc',
        role: 'MEMBER',
        status: 'APPROVED',
        createdAt: '2026-03-03T09:10:00.000Z',
      },
      {
        membershipId: 'm-kitchen-guest',
        userId: GUEST,
        username: 'guest-4f2a',
        role: 'MEMBER',
        status: 'PENDING',
        createdAt: '2026-08-30T20:16:00.000Z',
      },
    ],
    lists: [
      { id: 'l-kitchen-weekly', name: 'Weekly shop', lineCount: 12 },
      { id: 'l-kitchen-party', name: 'Party', lineCount: 4 },
    ],
    // One link that works, which Marc came through, and one that was
    // revoked after the guest asked through it. A third ended with nobody
    // through it, so no list shows it.
    inviteLinks: [
      {
        id: 'il-kitchen-working',
        token: 'k1tchenW0rk1ngT0kenAbCdEfGhIjKlMn',
        ttlSeconds: 604800,
        expiresAt: '2026-12-09T09:00:00.000Z',
        maxUses: 5,
        requiresApproval: false,
        useCount: 1,
        joinedCount: 1,
        waitingCount: 0,
        state: 'WORKING',
        endedAt: null,
        createdAt: '2026-12-02T09:00:00.000Z',
        createdByUsername: 'rosa',
        createdByMe: false,
        people: [
          {
            username: 'marc',
            outcome: 'JOINED',
            joinedAt: '2026-12-02T09:30:00.000Z',
          },
        ],
      },
      {
        id: 'il-kitchen-revoked',
        token: null,
        ttlSeconds: null,
        expiresAt: null,
        maxUses: null,
        requiresApproval: true,
        useCount: 1,
        joinedCount: 0,
        waitingCount: 1,
        state: 'REVOKED',
        endedAt: '2026-09-01T08:00:00.000Z',
        createdAt: '2026-08-29T18:00:00.000Z',
        createdByUsername: 'rosa',
        createdByMe: false,
        people: [
          { username: 'guest-4f2a', outcome: 'WAITING', joinedAt: null },
        ],
      },
      {
        id: 'il-kitchen-unused',
        token: null,
        ttlSeconds: 86400,
        expiresAt: '2026-06-02T10:00:00.000Z',
        maxUses: null,
        requiresApproval: false,
        useCount: 0,
        joinedCount: 0,
        waitingCount: 0,
        state: 'EXPIRED',
        endedAt: '2026-06-02T10:00:00.000Z',
        createdAt: '2026-06-01T10:00:00.000Z',
        createdByUsername: 'rosa',
        createdByMe: false,
        people: [],
      },
    ],
  },
  // Ownerless, and its owner id resolves to nobody: the account was deleted and
  // the zone outlived it. Both halves of that are what the screen has to draw.
  {
    id: ALLOTMENT,
    name: 'Allotment',
    status: 'MARKED_FOR_DELETION',
    ownerUserId: REAPED,
    ownerName: null,
    memberCount: 1,
    listCount: 1,
    pendingCount: 0,
    markedForDeletionAt: '2026-08-31T10:00:00.000Z',
    createdAt: '2026-02-01T12:00:00.000Z',
    updatedAt: '2026-08-31T10:00:00.000Z',
    config: {},
    members: [
      {
        membershipId: 'm-allotment-marc',
        userId: MARC,
        username: 'marc',
        role: 'ADMIN',
        status: 'APPROVED',
        createdAt: '2026-02-01T12:04:00.000Z',
      },
    ],
    lists: [{ id: 'l-allotment-seeds', name: 'Seeds', lineCount: 3 }],
  },
];

const LIST_ROWS: readonly ListSeedInput[] = [
  {
    id: 'l-kitchen-weekly',
    zoneId: KITCHEN,
    zoneName: 'Kitchen',
    name: 'Weekly shop',
    createdByUserId: ROSA,
    autoApproveLines: true,
    sharedWithZone: true,
    lineCount: 3,
    createdAt: '2026-01-13T08:00:00.000Z',
    updatedAt: '2026-08-28T07:44:00.000Z',
    lines: [
      {
        id: 'line-milk',
        content: 'Milk, two litres',
        quantity: 2,
        unit: 'UNIT',
        approvalStatus: 'APPROVED',
        createdByUserId: ROSA,
        createdAt: '2026-08-27T18:00:00.000Z',
        updatedAt: '2026-08-27T18:00:00.000Z',
      },
      {
        id: 'line-bread',
        content: 'Bread',
        quantity: 1,
        unit: 'UNIT',
        approvalStatus: 'APPROVED',
        createdByUserId: MARC,
        createdAt: '2026-08-27T18:02:00.000Z',
        updatedAt: '2026-08-27T18:02:00.000Z',
      },
      {
        id: 'line-olives',
        content: 'Olives',
        quantity: 1,
        unit: 'UNIT',
        approvalStatus: 'PENDING',
        createdByUserId: GUEST,
        createdAt: '2026-08-30T20:20:00.000Z',
        updatedAt: '2026-08-30T20:20:00.000Z',
      },
    ],
  },
  {
    id: 'l-allotment-seeds',
    zoneId: ALLOTMENT,
    zoneName: 'Allotment',
    name: 'Seeds',
    createdByUserId: MARC,
    autoApproveLines: false,
    sharedWithZone: false,
    lineCount: 1,
    createdAt: '2026-02-01T12:10:00.000Z',
    updatedAt: '2026-02-01T12:10:00.000Z',
    lines: [
      {
        id: 'line-tomato',
        content: 'Tomato seeds',
        quantity: 3,
        unit: 'UNIT',
        approvalStatus: 'APPROVED',
        createdByUserId: MARC,
        createdAt: '2026-02-01T12:10:00.000Z',
        updatedAt: '2026-02-01T12:10:00.000Z',
      },
    ],
  },
];

export const BASKET_SEED: readonly BasketRow[] = [
  {
    id: 'b-saturday',
    ownerUserId: ROSA,
    kind: 'GENERATED',
    name: 'Saturday',
    status: 'OPEN',
    zoneIds: [KITCHEN],
    lineCount: 2,
    generatedAt: '2026-08-29T09:00:00.000Z',
    createdAt: '2026-08-29T09:00:00.000Z',
    updatedAt: '2026-08-29T09:30:00.000Z',
    // A row rather than a basket line since plan 0136: the basket stores none,
    // and what the back office reads is the anchor's list line id, the three
    // numbers and nothing else. `asked` is `bought + left`, always.
    lines: [
      {
        rowKey: 'line-milk',
        content: 'Milk, two litres',
        left: 2,
        bought: 0,
        asked: 2,
        unit: 'UNIT',
        // A shop that had none, said so by a guest, and nothing paid.
        settlements: [
          {
            id: 'set-milk-none',
            lineId: 'line-milk',
            itemId: null,
            outcome: 'NOT_AVAILABLE',
            quantity: 2,
            unit: 'UNIT',
            pricePaidCents: null,
            pricePaidCurrency: null,
            priceScopeId: null,
            supermarketLocationId: 'loc_cordoba_centro',
            settledByUserId: null,
            settledByParticipantId: 'participant-guest-1',
            settledAt: '2026-08-29T09:20:00.000Z',
            revertedAt: null,
          },
        ],
      },
      {
        rowKey: 'line-bread',
        content: 'Bread',
        left: 0,
        bought: 1,
        asked: 1,
        unit: 'UNIT',
        // Bought, with what was paid (admin plan 0033; backend plan 0160).
        // The one before it was taken back, and stays listed as such.
        settlements: [
          {
            id: 'set-bread-bought',
            lineId: 'line-bread',
            itemId: null,
            outcome: 'BOUGHT',
            quantity: 1,
            unit: 'UNIT',
            pricePaidCents: 129,
            pricePaidCurrency: 'EUR',
            priceScopeId: 'ps_mercadona_4661',
            supermarketLocationId: 'loc_cordoba_centro',
            settledByUserId: ROSA,
            settledByParticipantId: null,
            settledAt: '2026-08-29T09:25:00.000Z',
            revertedAt: null,
          },
          {
            id: 'set-bread-reverted',
            lineId: 'line-bread',
            itemId: null,
            outcome: 'BOUGHT',
            quantity: 1,
            unit: 'UNIT',
            pricePaidCents: null,
            pricePaidCurrency: null,
            priceScopeId: null,
            supermarketLocationId: null,
            settledByUserId: ROSA,
            settledByParticipantId: null,
            settledAt: '2026-08-29T09:22:00.000Z',
            revertedAt: '2026-08-29T09:24:00.000Z',
          },
        ],
      },
    ],
  },
  {
    id: 'b-allotment',
    ownerUserId: MARC,
    kind: 'GENERATED',
    name: null,
    status: 'FINISHED',
    zoneIds: [ALLOTMENT],
    lineCount: 1,
    generatedAt: '2026-02-02T10:00:00.000Z',
    createdAt: '2026-02-02T10:00:00.000Z',
    updatedAt: '2026-02-02T11:20:00.000Z',
    // A finished trip, so the row comes from `basket_trip_rows` and its numbers
    // have stopped moving (plan 0135).
    lines: [
      {
        rowKey: 'line-tomato',
        content: 'Tomato seeds',
        left: 0,
        bought: 3,
        asked: 3,
        unit: 'UNIT',
        settlements: [
          {
            id: 'set-tomato-bought',
            lineId: 'line-tomato',
            itemId: null,
            outcome: 'BOUGHT',
            quantity: 3,
            unit: 'UNIT',
            pricePaidCents: null,
            pricePaidCurrency: null,
            priceScopeId: null,
            supermarketLocationId: null,
            settledByUserId: MARC,
            settledByParticipantId: null,
            settledAt: '2026-02-02T11:10:00.000Z',
            revertedAt: null,
          },
        ],
      },
    ],
  },
];

/**
 * The zones, with the household stamped onto each of their members.
 *
 * The server sends it there too: the zone detail read and the membership
 * collection both answer `AdminZoneMemberView`, and since plan 0017 that view
 * carries `zoneId` and `zoneName`, because a membership read across zones is
 * addressed by the pair and read by the household's name.
 */
export const ZONE_SEED: readonly ZoneRow[] = ZONE_ROWS.map((zone) => ({
  ...zone,
  members: zone.members.map((member) => ({
    ...member,
    zoneId: zone.id,
    zoneName: zone.name,
  })),
  inviteLinks: (zone.inviteLinks ?? []).map((link) => ({
    ...link,
    zoneId: zone.id,
  })),
}));

/** The lists, with the list stamped onto each of their lines. */
export const LIST_SEED: readonly ListRow[] = LIST_ROWS.map((list) => ({
  ...list,
  lines: list.lines.map((line) => ({
    ...line,
    listId: list.id,
    listName: list.name,
  })),
}));

/**
 * The same memberships as the zones above, as the collection serves them.
 *
 * Derived rather than typed out again, so the two cannot drift: a zone's detail
 * screen and the membership screen would otherwise disagree about who is in a
 * household, in a fixture whose whole job is to be believable.
 */
export const MEMBERSHIP_SEED: readonly MembershipRow[] = ZONE_SEED.flatMap(
  (zone) => zone.members
);

/** The same lines as the lists above, as the collection serves them. */
export const LIST_LINE_SEED: readonly ListLineRow[] = LIST_SEED.flatMap(
  (list) => list.lines
);

/**
 * The admins, read from data access and not typed out again. The run page
 * names who reverted a run from the same path, and the memory gateway seeds
 * that path's table from whichever source asks first, so a second copy that
 * drifted would let the screen opened first decide what the other shows.
 */
export const ADMIN_SEED: readonly AdminRow[] = ADMIN_NAME_SEED;
