import {
  MEMBERSHIP_PATTERNS,
  ZONE_PATTERNS,
} from '../../lib/messages/zone.messages';
import {
  array,
  boolean,
  freeObject,
  integer,
  JsonSchema,
  nonEmptyString,
  nullableString,
  object,
  paginated,
  ref,
  schemaId,
  string,
} from '../builders';
import { COMMON_IDS } from '../common.schemas';
import { ENUM_IDS } from '../enums.schemas';

export const ZONE_SCHEMA_IDS = {
  zoneView: schemaId('zone/ZoneView'),
  zoneByCodeView: schemaId('zone/ZoneByCodeView'),
  membershipView: schemaId('zone/MembershipView'),
  zoneCounts: schemaId('zone/ZoneCounts'),
  zoneListPreview: schemaId('zone/ZoneListPreview'),
  myZoneView: schemaId('zone/MyZoneView'),
  myZoneCounts: schemaId('zone/MyZoneCounts'),
  zonePage: schemaId('zone/ZonePage'),
  membershipPage: schemaId('zone/MembershipPage'),
  createRequest: schemaId('msg/zone.create/request'),
  joinRequest: schemaId('msg/zone.join/request'),
  getByCodeRequest: schemaId('msg/zone.getByCode/request'),
  updateRequest: schemaId('msg/zone.update/request'),
  zoneIdRequest: schemaId('msg/zone.zoneId/request'),
  setRoleRequest: schemaId('msg/zone.setRole/request'),
  membershipActionRequest: schemaId('msg/zone.membershipAction/request'),
  listMineRequest: schemaId('msg/zone.listMine/request'),
  countsMineRequest: schemaId('msg/zone.countsMine/request'),
  listMembersRequest: schemaId('msg/membership.list/request'),
  setMembershipUsernameRequest: schemaId('msg/membership.setUsername/request'),
  // Who the caller shares an approved group with (plan 0114, section 2).
  contactsRequest: schemaId('msg/zone.contacts/request'),
  contactView: schemaId('zone/ContactView'),
  contactPage: schemaId('zone/ContactPage'),
  // The invite links of a group (backend plan 0287).
  inviteLinkView: schemaId('zone/ZoneInviteLinkView'),
  inviteLinkPersonView: schemaId('zone/InviteLinkPersonView'),
  inviteLinkHistory: schemaId('zone/ZoneInviteLinkHistory'),
  createInviteLinkRequest: schemaId('msg/zone.inviteLink.create/request'),
  updateInviteLinkRequest: schemaId('msg/zone.inviteLink.update/request'),
  inviteLinkRequest: schemaId('msg/zone.inviteLink.linkId/request'),
  // Joining with a link (backend plan 0288).
  joinedMembershipView: schemaId('zone/JoinedMembershipView'),
  inviteLinkPreviewRequest: schemaId('msg/zone.inviteLink.preview/request'),
  inviteLinkPreviewView: schemaId('zone/InviteLinkPreviewView'),
} as const;

/**
 * Timestamps every read model carries (plan 0017, section 7), so a client can
 * read the field it is allowed to sort by.
 */
const timestamps = {
  createdAt: string({ format: 'date-time' }),
  updatedAt: string({ format: 'date-time' }),
};
const timestampKeys = ['createdAt', 'updatedAt'];

const zoneView = object(
  ZONE_SCHEMA_IDS.zoneView,
  {
    id: nonEmptyString(),
    name: nonEmptyString(),
    joinCode: nonEmptyString(),
    status: ref(ENUM_IDS.zoneStatus),
    ownerUserId: nullableString(),
    config: freeObject(),
    ...timestamps,
  },
  [
    'id',
    'name',
    'joinCode',
    'status',
    'ownerUserId',
    'config',
    ...timestampKeys,
  ]
);

/**
 * Exactly two fields, and `additionalProperties` is already false everywhere
 * `object` builds (plan 0024, section 1.2): nothing about the zone may leak into
 * an unauthenticated answer by being added to a neighbouring view.
 */
const zoneByCodeView = object(
  ZONE_SCHEMA_IDS.zoneByCodeView,
  {
    name: nonEmptyString(),
    memberCount: integer({ minimum: 0 }),
  },
  ['name', 'memberCount']
);

const membershipView = object(
  ZONE_SCHEMA_IDS.membershipView,
  {
    id: nonEmptyString(),
    zoneId: nonEmptyString(),
    userId: nonEmptyString(),
    username: nonEmptyString(),
    role: ref(ENUM_IDS.zoneRole),
    status: ref(ENUM_IDS.membershipStatus),
    ...timestamps,
  },
  ['id', 'zoneId', 'userId', 'username', 'role', 'status', ...timestampKeys]
);

const zoneCounts = object(
  ZONE_SCHEMA_IDS.zoneCounts,
  {
    memberCount: integer({ minimum: 0 }),
    listCount: integer({ minimum: 0 }),
    // Null is "not your business", 0 is "nobody is waiting" (section 6).
    pendingRequestCount: { type: ['integer', 'null'], minimum: 0 },
    firstPendingRequesterName: nullableString(),
  },
  [
    'memberCount',
    'listCount',
    'pendingRequestCount',
    'firstPendingRequesterName',
  ]
);

const zoneListPreview = object(
  ZONE_SCHEMA_IDS.zoneListPreview,
  {
    id: nonEmptyString(),
    name: nonEmptyString(),
    lineCount: integer({ minimum: 0 }),
    wantedCount: integer({ minimum: 0 }),
  },
  ['id', 'name', 'lineCount', 'wantedCount']
);

const myZoneCounts = object(
  ZONE_SCHEMA_IDS.myZoneCounts,
  {
    owned: integer({ minimum: 0 }),
    joined: integer({ minimum: 0 }),
    pending: integer({ minimum: 0 }),
    total: integer({ minimum: 0 }),
  },
  ['owned', 'joined', 'pending', 'total']
);

const myZoneView = object(
  ZONE_SCHEMA_IDS.myZoneView,
  {
    id: nonEmptyString(),
    name: nonEmptyString(),
    joinCode: nonEmptyString(),
    status: ref(ENUM_IDS.zoneStatus),
    ownerUserId: nullableString(),
    config: freeObject(),
    ...timestamps,
    myRole: ref(ENUM_IDS.zoneRole),
    myStatus: ref(ENUM_IDS.membershipStatus),
    counts: ref(ZONE_SCHEMA_IDS.zoneCounts),
    lists: array(ref(ZONE_SCHEMA_IDS.zoneListPreview)),
    ownerUsername: nullableString(),
  },
  [
    'id',
    'name',
    'joinCode',
    'status',
    'ownerUserId',
    'config',
    ...timestampKeys,
    'myRole',
    'myStatus',
    'counts',
    'lists',
    'ownerUsername',
  ]
);

const zonePage = paginated(
  ZONE_SCHEMA_IDS.zonePage,
  ZONE_SCHEMA_IDS.myZoneView
);
const membershipPage = paginated(
  ZONE_SCHEMA_IDS.membershipPage,
  ZONE_SCHEMA_IDS.membershipView
);

const createRequest = object(
  ZONE_SCHEMA_IDS.createRequest,
  {
    userId: nonEmptyString(),
    name: nonEmptyString(),
    username: nonEmptyString(),
  },
  ['userId', 'name', 'username']
);

/**
 * Exactly one of `inviteToken` and `joinCode` (backend plan 0288, section 2),
 * until backend plan 0289 removes the code.
 */
const joinRequest: JsonSchema = {
  ...object(
    ZONE_SCHEMA_IDS.joinRequest,
    {
      userId: nonEmptyString(),
      joinCode: nonEmptyString(),
      inviteToken: nonEmptyString(),
      username: nonEmptyString(),
    },
    ['userId', 'username']
  ),
  oneOf: [{ required: ['joinCode'] }, { required: ['inviteToken'] }],
};

/**
 * The membership a join answers, with why the person waits (backend plan
 * 0288, section 4). `waitReason` is null when they are in, and absent on a
 * join with a code.
 */
const joinedMembershipView = object(
  ZONE_SCHEMA_IDS.joinedMembershipView,
  {
    id: nonEmptyString(),
    zoneId: nonEmptyString(),
    userId: nonEmptyString(),
    username: nonEmptyString(),
    role: ref(ENUM_IDS.zoneRole),
    status: ref(ENUM_IDS.membershipStatus),
    ...timestamps,
    waitReason: { anyOf: [ref(ENUM_IDS.joinWaitReason), { type: 'null' }] },
  },
  ['id', 'zoneId', 'userId', 'username', 'role', 'status', ...timestampKeys]
);

const getByCodeRequest = object(
  ZONE_SCHEMA_IDS.getByCodeRequest,
  { joinCode: nonEmptyString() },
  ['joinCode']
);

const updateRequest = object(
  ZONE_SCHEMA_IDS.updateRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    name: string(),
    config: freeObject(),
  },
  ['userId', 'zoneId']
);

const zoneIdRequest = object(
  ZONE_SCHEMA_IDS.zoneIdRequest,
  { userId: nonEmptyString(), zoneId: nonEmptyString() },
  ['userId', 'zoneId']
);

const setRoleRequest = object(
  ZONE_SCHEMA_IDS.setRoleRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    membershipId: nonEmptyString(),
    role: ref(ENUM_IDS.zoneRole),
  },
  ['userId', 'zoneId', 'membershipId', 'role']
);

const membershipActionRequest = object(
  ZONE_SCHEMA_IDS.membershipActionRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    membershipId: nonEmptyString(),
  },
  ['userId', 'zoneId', 'membershipId']
);

const listMineRequest = object(
  ZONE_SCHEMA_IDS.listMineRequest,
  {
    userId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

const countsMineRequest = object(
  ZONE_SCHEMA_IDS.countsMineRequest,
  { userId: nonEmptyString() },
  ['userId']
);

const listMembersRequest = object(
  ZONE_SCHEMA_IDS.listMembersRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    statuses: array(ref(ENUM_IDS.membershipStatus)),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId', 'zoneId']
);

const setMembershipUsernameRequest = object(
  ZONE_SCHEMA_IDS.setMembershipUsernameRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    membershipId: nonEmptyString(),
    username: nonEmptyString(),
  },
  ['userId', 'zoneId', 'membershipId', 'username']
);

const contactsRequest = object(
  ZONE_SCHEMA_IDS.contactsRequest,
  {
    userId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
  },
  ['userId']
);

// One membership per row, so a person in two of the caller's groups is two rows,
// each under that group's name for them (plan 0114, section 2).
const contactView = object(
  ZONE_SCHEMA_IDS.contactView,
  { userId: nonEmptyString(), zoneId: nonEmptyString(), username: string() },
  ['userId', 'zoneId', 'username']
);

const contactPage = paginated(
  ZONE_SCHEMA_IDS.contactPage,
  ZONE_SCHEMA_IDS.contactView
);

/** A positive whole number, or null (backend plan 0287, section 5). */
const positiveOrNull = (): JsonSchema => ({
  type: ['integer', 'null'],
  minimum: 1,
});
const nullableDateTime = (): JsonSchema => ({
  type: ['string', 'null'],
  format: 'date-time',
});

const inviteLinkPersonView = object(
  ZONE_SCHEMA_IDS.inviteLinkPersonView,
  {
    username: string(),
    outcome: ref(ENUM_IDS.inviteLinkUseOutcome),
    joinedAt: nullableDateTime(),
  },
  ['username', 'outcome', 'joinedAt']
);

const inviteLinkView = object(
  ZONE_SCHEMA_IDS.inviteLinkView,
  {
    id: nonEmptyString(),
    zoneId: nonEmptyString(),
    // A working link only; null on every other (section 10).
    token: nullableString(),
    ttlSeconds: positiveOrNull(),
    expiresAt: nullableDateTime(),
    maxUses: positiveOrNull(),
    requiresApproval: boolean(),
    useCount: integer({ minimum: 0 }),
    joinedCount: integer({ minimum: 0 }),
    waitingCount: integer({ minimum: 0 }),
    state: ref(ENUM_IDS.inviteLinkState),
    endedAt: nullableDateTime(),
    createdAt: string({ format: 'date-time' }),
    createdByUsername: string(),
    createdByMe: boolean(),
    people: array(ref(ZONE_SCHEMA_IDS.inviteLinkPersonView)),
  },
  [
    'id',
    'zoneId',
    'token',
    'ttlSeconds',
    'expiresAt',
    'maxUses',
    'requiresApproval',
    'useCount',
    'joinedCount',
    'waitingCount',
    'state',
    'endedAt',
    'createdAt',
    'createdByUsername',
    'createdByMe',
    'people',
  ]
);

const inviteLinkHistory = object(
  ZONE_SCHEMA_IDS.inviteLinkHistory,
  {
    working: array(ref(ZONE_SCHEMA_IDS.inviteLinkView)),
    ended: array(ref(ZONE_SCHEMA_IDS.inviteLinkView)),
  },
  ['working', 'ended']
);

const inviteLinkOptionProperties = {
  ttlSeconds: positiveOrNull(),
  maxUses: positiveOrNull(),
  requiresApproval: boolean(),
};

const createInviteLinkRequest = object(
  ZONE_SCHEMA_IDS.createInviteLinkRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    ...inviteLinkOptionProperties,
  },
  ['userId', 'zoneId']
);

const updateInviteLinkRequest = object(
  ZONE_SCHEMA_IDS.updateInviteLinkRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    linkId: nonEmptyString(),
    ...inviteLinkOptionProperties,
  },
  ['userId', 'zoneId', 'linkId']
);

const inviteLinkRequest = object(
  ZONE_SCHEMA_IDS.inviteLinkRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    linkId: nonEmptyString(),
  },
  ['userId', 'zoneId', 'linkId']
);

const inviteLinkPreviewRequest = object(
  ZONE_SCHEMA_IDS.inviteLinkPreviewRequest,
  { token: nonEmptyString(), userId: nonEmptyString() },
  ['token']
);

/**
 * The public preview of a link (backend plan 0288, section 1). Nothing about
 * the group beyond its name and one username, and `additionalProperties` is
 * false, so a field added to a neighbouring view cannot leak into it.
 */
const inviteLinkPreviewView = object(
  ZONE_SCHEMA_IDS.inviteLinkPreviewView,
  {
    zoneName: nonEmptyString(),
    invitedBy: string(),
    requiresApproval: boolean(),
    viewer: { anyOf: [ref(ENUM_IDS.inviteLinkViewer), { type: 'null' }] },
    // A member or a person who waits only.
    zoneId: nonEmptyString(),
  },
  ['zoneName', 'invitedBy', 'requiresApproval', 'viewer']
);

export const zoneSchemas: JsonSchema[] = [
  joinedMembershipView,
  inviteLinkPreviewRequest,
  inviteLinkPreviewView,
  inviteLinkPersonView,
  inviteLinkView,
  inviteLinkHistory,
  createInviteLinkRequest,
  updateInviteLinkRequest,
  inviteLinkRequest,
  contactsRequest,
  contactView,
  contactPage,
  zoneView,
  zoneByCodeView,
  membershipView,
  zoneCounts,
  zoneListPreview,
  myZoneView,
  myZoneCounts,
  zonePage,
  membershipPage,
  createRequest,
  joinRequest,
  getByCodeRequest,
  updateRequest,
  zoneIdRequest,
  setRoleRequest,
  membershipActionRequest,
  listMineRequest,
  countsMineRequest,
  listMembersRequest,
  setMembershipUsernameRequest,
];

export const zoneMessageContracts: Record<
  string,
  { request: string; response: string }
> = {
  [ZONE_PATTERNS.create]: {
    request: ZONE_SCHEMA_IDS.createRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ZONE_PATTERNS.join]: {
    request: ZONE_SCHEMA_IDS.joinRequest,
    response: ZONE_SCHEMA_IDS.joinedMembershipView,
  },
  [ZONE_PATTERNS.getByCode]: {
    request: ZONE_SCHEMA_IDS.getByCodeRequest,
    response: ZONE_SCHEMA_IDS.zoneByCodeView,
  },
  [ZONE_PATTERNS.update]: {
    request: ZONE_SCHEMA_IDS.updateRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ZONE_PATTERNS.delete]: {
    request: ZONE_SCHEMA_IDS.zoneIdRequest,
    response: COMMON_IDS.idResult,
  },
  [ZONE_PATTERNS.regenerateJoinCode]: {
    request: ZONE_SCHEMA_IDS.zoneIdRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ZONE_PATTERNS.setRole]: {
    request: ZONE_SCHEMA_IDS.setRoleRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [ZONE_PATTERNS.transferOwnership]: {
    request: ZONE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ZONE_PATTERNS.claimOwnership]: {
    request: ZONE_SCHEMA_IDS.zoneIdRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ZONE_PATTERNS.listMine]: {
    request: ZONE_SCHEMA_IDS.listMineRequest,
    response: ZONE_SCHEMA_IDS.zonePage,
  },
  [ZONE_PATTERNS.get]: {
    request: ZONE_SCHEMA_IDS.zoneIdRequest,
    response: ZONE_SCHEMA_IDS.myZoneView,
  },
  [ZONE_PATTERNS.countsMine]: {
    request: ZONE_SCHEMA_IDS.countsMineRequest,
    response: ZONE_SCHEMA_IDS.myZoneCounts,
  },
  [MEMBERSHIP_PATTERNS.approve]: {
    request: ZONE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [MEMBERSHIP_PATTERNS.reject]: {
    request: ZONE_SCHEMA_IDS.membershipActionRequest,
    response: COMMON_IDS.idResult,
  },
  [MEMBERSHIP_PATTERNS.kick]: {
    request: ZONE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [MEMBERSHIP_PATTERNS.ban]: {
    request: ZONE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [MEMBERSHIP_PATTERNS.list]: {
    request: ZONE_SCHEMA_IDS.listMembersRequest,
    response: ZONE_SCHEMA_IDS.membershipPage,
  },
  [MEMBERSHIP_PATTERNS.setUsername]: {
    request: ZONE_SCHEMA_IDS.setMembershipUsernameRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [ZONE_PATTERNS.contacts]: {
    request: ZONE_SCHEMA_IDS.contactsRequest,
    response: ZONE_SCHEMA_IDS.contactPage,
  },
  [ZONE_PATTERNS.inviteLinkCurrent]: {
    request: ZONE_SCHEMA_IDS.zoneIdRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkView,
  },
  [ZONE_PATTERNS.inviteLinkCreate]: {
    request: ZONE_SCHEMA_IDS.createInviteLinkRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkView,
  },
  [ZONE_PATTERNS.inviteLinkUpdate]: {
    request: ZONE_SCHEMA_IDS.updateInviteLinkRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkView,
  },
  [ZONE_PATTERNS.inviteLinkRevoke]: {
    request: ZONE_SCHEMA_IDS.inviteLinkRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkView,
  },
  [ZONE_PATTERNS.inviteLinkHistory]: {
    request: ZONE_SCHEMA_IDS.zoneIdRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkHistory,
  },
  [ZONE_PATTERNS.inviteLinkPreview]: {
    request: ZONE_SCHEMA_IDS.inviteLinkPreviewRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkPreviewView,
  },
};
