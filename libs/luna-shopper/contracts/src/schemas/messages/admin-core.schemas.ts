import {
  ADMIN_BASKET_PATTERNS,
  ADMIN_CATEGORY_PATTERNS,
  ADMIN_ITEM_PATTERNS,
  ADMIN_LIST_PATTERNS,
  ADMIN_MEMBERSHIP_PATTERNS,
  ADMIN_PROFILE_POSTAL_CODE_PATTERNS,
  ADMIN_ZONE_PATTERNS,
} from '../../lib/messages/admin-core.messages';
import { ITEM_USAGE_MAX_IDS } from '../../lib/messages/catalog.messages';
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
import { adminCredentialProperties, COMMON_IDS } from '../common.schemas';
import { ENUM_IDS } from '../enums.schemas';
import { BASKET_SCHEMA_IDS } from './basket.schemas';
import { LIST_SCHEMA_IDS } from './list.schemas';
import { ZONE_SCHEMA_IDS } from './zone.schemas';

/**
 * JSON Schemas for the back office's view of core (plan 0074).
 *
 * Every view here is a shape of its own rather than a reference to the user
 * facing one, and that is the design rather than duplication. `ZoneView`,
 * `ListView` and `BasketHistoryView` are all caller relative: they carry
 * what **you** may do, what **your** membership is, which lists **you** may read.
 * An operator has no membership and no permissions in somebody's household, so
 * every one of those fields would have to be filled with a lie or a null. The
 * shapes here answer the operator's question instead, and the redaction of
 * section 4 is visible in what they do not have: no list content on any zone
 * shape, and lines only on the two detail reads.
 *
 * The three action responses are the exception and reference the user facing
 * `MembershipView` and `IdResult` directly, because a kicked member is a kicked
 * member however the kick was ordered.
 */
export const ADMIN_CORE_SCHEMA_IDS = {
  zoneView: schemaId('admin-core/AdminZoneView'),
  zoneMemberView: schemaId('admin-core/AdminZoneMemberView'),
  zoneListView: schemaId('admin-core/AdminZoneListView'),
  zoneDetailView: schemaId('admin-core/AdminZoneDetailView'),
  zonePage: schemaId('admin-core/AdminZonePage'),
  zoneRowView: schemaId('admin-core/AdminZoneRowView'),
  zoneRowPage: schemaId('admin-core/AdminZoneRowPage'),
  listView: schemaId('admin-core/AdminListView'),
  listLineView: schemaId('admin-core/AdminListLineView'),
  listDetailView: schemaId('admin-core/AdminListDetailView'),
  listPage: schemaId('admin-core/AdminListPage'),
  basketView: schemaId('admin-core/AdminBasketView'),
  basketRowView: schemaId('admin-core/AdminBasketRowView'),
  basketSettlementView: schemaId('admin-core/AdminBasketSettlementView'),
  basketDetailView: schemaId('admin-core/AdminBasketDetailView'),
  basketPage: schemaId('admin-core/AdminBasketPage'),
  membershipPage: schemaId('admin-core/AdminMembershipPage'),
  listLinePage: schemaId('admin-core/AdminListLinePage'),
  listZonesRequest: schemaId('msg/adminZone.list/request'),
  zoneIdRequest: schemaId('msg/adminZone.zoneId/request'),
  updateZoneRequest: schemaId('msg/adminZone.update/request'),
  setDeletionMarkRequest: schemaId('msg/adminZone.setDeletionMark/request'),
  listMembershipsRequest: schemaId('msg/adminMembership.list/request'),
  updateMembershipRequest: schemaId('msg/adminMembership.update/request'),
  updateAdminListRequest: schemaId('msg/adminList.update/request'),
  listLinesRequest: schemaId('msg/adminList.listLines/request'),
  lineIdRequest: schemaId('msg/adminList.lineId/request'),
  updateLineRequest: schemaId('msg/adminList.updateLine/request'),
  setLineApprovalRequest: schemaId('msg/adminList.setLineApproval/request'),
  membershipActionRequest: schemaId('msg/adminZone.membershipAction/request'),
  // One invite link of one zone (backend plan 0287, section 12).
  inviteLinkRequest: schemaId('msg/adminZone.inviteLink/request'),
  listListsRequest: schemaId('msg/adminList.list/request'),
  getListRequest: schemaId('msg/adminList.get/request'),
  listBasketsRequest: schemaId('msg/adminBasket.list/request'),
  getBasketRequest: schemaId('msg/adminBasket.get/request'),
  postalCodeUsageView: schemaId('admin-core/PostalCodeUsageView'),
  postalCodeUsageListView: schemaId('admin-core/PostalCodeUsageListView'),
  postalCodeUsageRequest: schemaId('msg/adminProfilePostalCode.usage/request'),
  // Plan 0239: what names a catalog product, before a delete.
  itemUsageRequest: schemaId('msg/adminItem.usage/request'),
  itemUsageResult: schemaId('admin-core/AdminItemUsageResult'),
  categoryUsageRequest: schemaId('msg/adminCategory.usage/request'),
  categoryUsageView: schemaId('admin-core/CategoryUsageView'),
} as const;

const timestamps = {
  createdAt: string({ format: 'date-time' }),
  updatedAt: string({ format: 'date-time' }),
};
const timestampKeys = ['createdAt', 'updatedAt'];

const zoneFields = {
  id: nonEmptyString(),
  name: nonEmptyString(),
  status: ref(ENUM_IDS.zoneStatus),
  ownerUserId: nullableString(),
  memberCount: integer({ minimum: 0 }),
  listCount: integer({ minimum: 0 }),
  pendingCount: integer({ minimum: 0 }),
  markedForDeletionAt: nullableString(),
  ...timestamps,
};
const zoneKeys = [
  'id',
  'name',
  'status',
  'ownerUserId',
  'memberCount',
  'listCount',
  'pendingCount',
  'markedForDeletionAt',
  ...timestampKeys,
];

const zoneView = object(ADMIN_CORE_SCHEMA_IDS.zoneView, zoneFields, zoneKeys);

const zoneMemberView = object(
  ADMIN_CORE_SCHEMA_IDS.zoneMemberView,
  {
    membershipId: nonEmptyString(),
    zoneId: nonEmptyString(),
    zoneName: nonEmptyString(),
    userId: nonEmptyString(),
    username: nonEmptyString(),
    role: ref(ENUM_IDS.zoneRole),
    status: ref(ENUM_IDS.membershipStatus),
    createdAt: string({ format: 'date-time' }),
  },
  [
    'membershipId',
    'zoneId',
    'zoneName',
    'userId',
    'username',
    'role',
    'status',
    'createdAt',
  ]
);

const zoneListView = object(
  ADMIN_CORE_SCHEMA_IDS.zoneListView,
  {
    id: nonEmptyString(),
    name: nonEmptyString(),
    lineCount: integer({ minimum: 0 }),
  },
  ['id', 'name', 'lineCount']
);

const zoneDetailView = object(
  ADMIN_CORE_SCHEMA_IDS.zoneDetailView,
  {
    ...zoneFields,
    config: freeObject(),
    members: array(ref(ADMIN_CORE_SCHEMA_IDS.zoneMemberView)),
    lists: array(ref(ADMIN_CORE_SCHEMA_IDS.zoneListView)),
  },
  [...zoneKeys, 'config', 'members', 'lists']
);

const zonePage = paginated(
  ADMIN_CORE_SCHEMA_IDS.zonePage,
  ADMIN_CORE_SCHEMA_IDS.zoneView
);

// Composed by the gateway from core's page plus one batched call to auth, so it
// belongs to no request/reply pair and is documented with `ApiComposedResponse`.
// `ownerName` is nullable only for an ownerless zone: an id auth could not
// resolve arrives here as the id, never as null (plan 0074, section 3).
const zoneRowView = object(
  ADMIN_CORE_SCHEMA_IDS.zoneRowView,
  { ...zoneFields, ownerName: nullableString() },
  [...zoneKeys, 'ownerName']
);

const zoneRowPage = paginated(
  ADMIN_CORE_SCHEMA_IDS.zoneRowPage,
  ADMIN_CORE_SCHEMA_IDS.zoneRowView
);

const listFields = {
  id: nonEmptyString(),
  zoneId: nonEmptyString(),
  zoneName: nonEmptyString(),
  name: nonEmptyString(),
  createdByUserId: nonEmptyString(),
  autoApproveLines: boolean(),
  sharedWithZone: boolean(),
  lineCount: integer({ minimum: 0 }),
  ...timestamps,
};
const listKeys = [
  'id',
  'zoneId',
  'zoneName',
  'name',
  'createdByUserId',
  'autoApproveLines',
  'sharedWithZone',
  'lineCount',
  ...timestampKeys,
];

const listView = object(ADMIN_CORE_SCHEMA_IDS.listView, listFields, listKeys);

const listLineView = object(
  ADMIN_CORE_SCHEMA_IDS.listLineView,
  {
    id: nonEmptyString(),
    listId: nonEmptyString(),
    listName: nonEmptyString(),
    content: string(),
    quantity: integer(),
    // What `quantity` counts (plan 0246, section 6).
    unit: ref(ENUM_IDS.lineUnit),
    approvalStatus: ref(ENUM_IDS.lineApprovalStatus),
    createdByUserId: nonEmptyString(),
    ...timestamps,
  },
  [
    'id',
    'listId',
    'listName',
    'content',
    'quantity',
    'unit',
    'approvalStatus',
    'createdByUserId',
    ...timestampKeys,
  ]
);

const listDetailView = object(
  ADMIN_CORE_SCHEMA_IDS.listDetailView,
  { ...listFields, lines: array(ref(ADMIN_CORE_SCHEMA_IDS.listLineView)) },
  [...listKeys, 'lines']
);

const listPage = paginated(
  ADMIN_CORE_SCHEMA_IDS.listPage,
  ADMIN_CORE_SCHEMA_IDS.listView
);

const basketFields = {
  id: nonEmptyString(),
  ownerUserId: nonEmptyString(),
  kind: ref(BASKET_SCHEMA_IDS.basketKind),
  name: nullableString(),
  status: ref(BASKET_SCHEMA_IDS.basketStatus),
  zoneIds: array(nonEmptyString()),
  lineCount: integer({ minimum: 0 }),
  generatedAt: string({ format: 'date-time' }),
  ...timestamps,
};
const basketKeys = [
  'id',
  'ownerUserId',
  'kind',
  'name',
  'status',
  'zoneIds',
  'lineCount',
  'generatedAt',
  ...timestampKeys,
];

const basketView = object(
  ADMIN_CORE_SCHEMA_IDS.basketView,
  basketFields,
  basketKeys
);

const basketRowView = object(
  ADMIN_CORE_SCHEMA_IDS.basketRowView,
  {
    rowKey: nonEmptyString(),
    content: string(),
    // What the three numbers count: a row is one unit (plan 0246 M6).
    unit: ref(ENUM_IDS.lineUnit),
    left: integer({ minimum: 0 }),
    bought: integer({ minimum: 0 }),
    asked: integer({ minimum: 0 }),
    // Plan 0160: what the row was bought for, reverted ones included.
    settlements: array(ref(ADMIN_CORE_SCHEMA_IDS.basketSettlementView)),
  },
  ['rowKey', 'content', 'unit', 'left', 'bought', 'asked', 'settlements']
);

const basketSettlementView = object(
  ADMIN_CORE_SCHEMA_IDS.basketSettlementView,
  {
    id: nonEmptyString(),
    lineId: nonEmptyString(),
    itemId: nullableString(),
    outcome: ref(ENUM_IDS.settlementOutcome),
    quantity: integer({ minimum: 0 }),
    // What `quantity` counts, and so what `pricePaidCents` is one of (plan
    // 0246 M7).
    unit: ref(ENUM_IDS.lineUnit),
    pricePaidCents: { type: ['integer', 'null'], minimum: 0 },
    pricePaidCurrency: nullableString(),
    priceScopeId: nullableString(),
    supermarketLocationId: nullableString(),
    settledByUserId: nullableString(),
    settledByParticipantId: nullableString(),
    settledAt: string({ format: 'date-time' }),
    revertedAt: nullableString(),
  },
  [
    'id',
    'lineId',
    'itemId',
    'outcome',
    'quantity',
    'unit',
    'pricePaidCents',
    'pricePaidCurrency',
    'priceScopeId',
    'supermarketLocationId',
    'settledByUserId',
    'settledByParticipantId',
    'settledAt',
    'revertedAt',
  ]
);

const basketDetailView = object(
  ADMIN_CORE_SCHEMA_IDS.basketDetailView,
  { ...basketFields, lines: array(ref(ADMIN_CORE_SCHEMA_IDS.basketRowView)) },
  [...basketKeys, 'lines']
);

const basketPage = paginated(
  ADMIN_CORE_SCHEMA_IDS.basketPage,
  ADMIN_CORE_SCHEMA_IDS.basketView
);

// `targetUserId` is optional, so a request with only the credential is every
// zone. That is not a general zone search: it has no name filter, no usage
// statistics and no ordering choice, which section 2 puts outside this plan.
const listZonesRequest = object(
  ADMIN_CORE_SCHEMA_IDS.listZonesRequest,
  {
    ...adminCredentialProperties,
    targetUserId: string(),
    hasPending: boolean(),
    createdAfter: string({ format: 'date-time' }),
    createdBefore: string({ format: 'date-time' }),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

const zoneIdRequest = object(
  ADMIN_CORE_SCHEMA_IDS.zoneIdRequest,
  { ...adminCredentialProperties, zoneId: nonEmptyString() },
  ['userId', 'zoneId']
);

const membershipActionRequest = object(
  ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
  {
    ...adminCredentialProperties,
    zoneId: nonEmptyString(),
    membershipId: nonEmptyString(),
  },
  ['userId', 'zoneId', 'membershipId']
);

const inviteLinkRequest = object(
  ADMIN_CORE_SCHEMA_IDS.inviteLinkRequest,
  {
    ...adminCredentialProperties,
    zoneId: nonEmptyString(),
    linkId: nonEmptyString(),
  },
  ['userId', 'zoneId', 'linkId']
);

const listListsRequest = object(
  ADMIN_CORE_SCHEMA_IDS.listListsRequest,
  {
    ...adminCredentialProperties,
    zoneId: string(),
    createdByUserId: string(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

const getListRequest = object(
  ADMIN_CORE_SCHEMA_IDS.getListRequest,
  { ...adminCredentialProperties, listId: nonEmptyString() },
  ['userId', 'listId']
);

const listBasketsRequest = object(
  ADMIN_CORE_SCHEMA_IDS.listBasketsRequest,
  {
    ...adminCredentialProperties,
    ownerUserId: string(),
    zoneId: string(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

const getBasketRequest = object(
  ADMIN_CORE_SCHEMA_IDS.getBasketRequest,
  { ...adminCredentialProperties, basketId: nonEmptyString() },
  ['userId', 'basketId']
);

/**
 * A page of memberships and a page of lines (plan 0077, section 9).
 *
 * The row shapes are the ones the zone and list detail reads already embed, so a
 * membership rendered in a collection and the same membership rendered inside its
 * zone are one shape rather than two that agree today.
 */
const membershipPage = paginated(
  ADMIN_CORE_SCHEMA_IDS.membershipPage,
  ADMIN_CORE_SCHEMA_IDS.zoneMemberView
);

const listLinePage = paginated(
  ADMIN_CORE_SCHEMA_IDS.listLinePage,
  ADMIN_CORE_SCHEMA_IDS.listLineView
);

// Name and config, and no third field. The join code, the owner, the status and
// the deletion marker are each excluded for a reason plan 0077 section 4.1
// states, and `admin-core-immutable-fields.spec.ts` asserts their absence here.
const updateZoneRequest = object(
  ADMIN_CORE_SCHEMA_IDS.updateZoneRequest,
  {
    ...adminCredentialProperties,
    zoneId: nonEmptyString(),
    name: nonEmptyString(),
    config: freeObject(),
  },
  ['userId', 'zoneId']
);

// One boolean, because the two columns behind it are one decision (section 4.2).
const setDeletionMarkRequest = object(
  ADMIN_CORE_SCHEMA_IDS.setDeletionMarkRequest,
  {
    ...adminCredentialProperties,
    zoneId: nonEmptyString(),
    marked: boolean(),
  },
  ['userId', 'zoneId', 'marked']
);

// `zoneId` is a filter here and not an address (admin plan 0017): a read with
// none lists every zone's memberships, grouped by the zone they are in.
const listMembershipsRequest = object(
  ADMIN_CORE_SCHEMA_IDS.listMembershipsRequest,
  {
    ...adminCredentialProperties,
    zoneId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

// Role and per zone name. `status` is deliberately absent: it moves along a
// state machine with a service method per edge (section 4.4), so it is the four
// verbs beside this subject rather than a value on it.
const updateMembershipRequest = object(
  ADMIN_CORE_SCHEMA_IDS.updateMembershipRequest,
  {
    ...adminCredentialProperties,
    zoneId: nonEmptyString(),
    membershipId: nonEmptyString(),
    role: ref(ENUM_IDS.zoneRole),
    username: nonEmptyString(),
  },
  ['userId', 'zoneId', 'membershipId']
);

const updateAdminListRequest = object(
  ADMIN_CORE_SCHEMA_IDS.updateAdminListRequest,
  {
    ...adminCredentialProperties,
    listId: nonEmptyString(),
    name: nonEmptyString(),
    autoApproveLines: boolean(),
    sharedWithZone: boolean(),
  },
  ['userId', 'listId']
);

// `listId` is a filter here and not an address, for the reason `zoneId` is one
// above.
const listLinesRequest = object(
  ADMIN_CORE_SCHEMA_IDS.listLinesRequest,
  {
    ...adminCredentialProperties,
    listId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

const lineIdRequest = object(
  ADMIN_CORE_SCHEMA_IDS.lineIdRequest,
  {
    ...adminCredentialProperties,
    listId: nonEmptyString(),
    lineId: nonEmptyString(),
  },
  ['userId', 'listId', 'lineId']
);

// Content, quantity and the product set. The schema states the wire ceiling on
// the set and not the real bound, for the reason `UpdateLineRequest` gives: only
// core knows how many products the line holds right now, and a schema stating
// the cap alone would leave an over cap line unable to shrink.
const updateLineRequest = object(
  ADMIN_CORE_SCHEMA_IDS.updateLineRequest,
  {
    ...adminCredentialProperties,
    listId: nonEmptyString(),
    lineId: nonEmptyString(),
    content: nonEmptyString(),
    quantity: integer({ minimum: 0 }),
    // What the quantity counts (plan 0246, section 6). Core refuses it
    // without a quantity beside it, as on a member's edit.
    unit: ref(ENUM_IDS.lineUnit),
    itemIds: array(nonEmptyString()),
  },
  ['userId', 'listId', 'lineId']
);

const setLineApprovalRequest = object(
  ADMIN_CORE_SCHEMA_IDS.setLineApprovalRequest,
  {
    ...adminCredentialProperties,
    listId: nonEmptyString(),
    lineId: nonEmptyString(),
    status: ref(ENUM_IDS.lineApprovalStatus),
  },
  ['userId', 'listId', 'lineId', 'status']
);

/**
 * One postal code and who is waiting on it (plan 0097, section 5).
 *
 * Six counts and no identities. The screen prioritises a queue with them, and
 * the codes come from the harvester's rows, so nothing here names a profile, a
 * user or an account.
 */
const postalCodeUsageView = object(
  ADMIN_CORE_SCHEMA_IDS.postalCodeUsageView,
  {
    postalCode: nonEmptyString(),
    mainProfiles: integer({ minimum: 0 }),
    nearbyProfiles: integer({ minimum: 0 }),
    suppressedProfiles: integer({ minimum: 0 }),
    mainUsers: integer({ minimum: 0 }),
    nearbyUsers: integer({ minimum: 0 }),
  },
  [
    'postalCode',
    'mainProfiles',
    'nearbyProfiles',
    'suppressedProfiles',
    'mainUsers',
    'nearbyUsers',
  ]
);

const postalCodeUsageListView = object(
  ADMIN_CORE_SCHEMA_IDS.postalCodeUsageListView,
  {
    country: nonEmptyString(),
    usage: array(ref(ADMIN_CORE_SCHEMA_IDS.postalCodeUsageView)),
  },
  ['country', 'usage']
);

const postalCodeUsageRequest = object(
  ADMIN_CORE_SCHEMA_IDS.postalCodeUsageRequest,
  {
    ...adminCredentialProperties,
    country: nonEmptyString(),
    postalCodes: array(nonEmptyString()),
  },
  ['userId', 'country', 'postalCodes']
);

/** What names these catalog products in core (plan 0239, section 4). */
const itemUsageRequest = object(
  ADMIN_CORE_SCHEMA_IDS.itemUsageRequest,
  {
    ...adminCredentialProperties,
    itemIds: {
      ...array(nonEmptyString()),
      minItems: 1,
      maxItems: ITEM_USAGE_MAX_IDS,
    },
  },
  ['userId', 'itemIds']
);

const itemUsageResult = object(
  ADMIN_CORE_SCHEMA_IDS.itemUsageResult,
  {
    usage: array({
      type: 'object',
      properties: {
        itemId: nonEmptyString(),
        listLineCount: integer({ minimum: 0 }),
      },
      required: ['itemId', 'listLineCount'],
      additionalProperties: false,
    }),
  },
  ['usage']
);

/** How many lines draw this category (plan 0297, D8). */
const categoryUsageRequest = object(
  ADMIN_CORE_SCHEMA_IDS.categoryUsageRequest,
  { ...adminCredentialProperties, categoryId: nonEmptyString() },
  ['userId', 'categoryId']
);

const categoryUsageView = object(
  ADMIN_CORE_SCHEMA_IDS.categoryUsageView,
  {
    categoryId: nonEmptyString(),
    listLineCount: integer({
      minimum: 0,
      description:
        'Lines of shopping lists with no product that store this category, in every household. A line with a product hides the category it stores, and a deleted line is drawn nowhere, so neither is counted.',
    }),
  },
  ['categoryId', 'listLineCount']
);

export const adminCoreSchemas: JsonSchema[] = [
  categoryUsageRequest,
  categoryUsageView,
  itemUsageRequest,
  itemUsageResult,
  zoneView,
  zoneMemberView,
  zoneListView,
  zoneDetailView,
  zonePage,
  zoneRowView,
  zoneRowPage,
  listView,
  listLineView,
  listDetailView,
  listPage,
  basketView,
  basketRowView,
  basketSettlementView,
  basketDetailView,
  basketPage,
  listZonesRequest,
  zoneIdRequest,
  membershipActionRequest,
  inviteLinkRequest,
  listListsRequest,
  getListRequest,
  listBasketsRequest,
  getBasketRequest,
  membershipPage,
  listLinePage,
  updateZoneRequest,
  setDeletionMarkRequest,
  listMembershipsRequest,
  updateMembershipRequest,
  updateAdminListRequest,
  listLinesRequest,
  lineIdRequest,
  updateLineRequest,
  setLineApprovalRequest,
  postalCodeUsageView,
  postalCodeUsageListView,
  postalCodeUsageRequest,
];

export const adminCoreMessageContracts: Record<
  string,
  { request: string; response: string }
> = {
  [ADMIN_ZONE_PATTERNS.list]: {
    request: ADMIN_CORE_SCHEMA_IDS.listZonesRequest,
    response: ADMIN_CORE_SCHEMA_IDS.zonePage,
  },
  [ADMIN_ZONE_PATTERNS.get]: {
    request: ADMIN_CORE_SCHEMA_IDS.zoneIdRequest,
    response: ADMIN_CORE_SCHEMA_IDS.zoneDetailView,
  },
  [ADMIN_ZONE_PATTERNS.delete]: {
    request: ADMIN_CORE_SCHEMA_IDS.zoneIdRequest,
    response: COMMON_IDS.idResult,
  },
  [ADMIN_ZONE_PATTERNS.inviteLinkHistory]: {
    request: ADMIN_CORE_SCHEMA_IDS.zoneIdRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkHistory,
  },
  [ADMIN_ZONE_PATTERNS.revokeInviteLink]: {
    request: ADMIN_CORE_SCHEMA_IDS.inviteLinkRequest,
    response: ZONE_SCHEMA_IDS.inviteLinkView,
  },
  [ADMIN_ZONE_PATTERNS.transferOwnership]: {
    request: ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ADMIN_MEMBERSHIP_PATTERNS.kick]: {
    request: ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [ADMIN_MEMBERSHIP_PATTERNS.ban]: {
    request: ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [ADMIN_LIST_PATTERNS.list]: {
    request: ADMIN_CORE_SCHEMA_IDS.listListsRequest,
    response: ADMIN_CORE_SCHEMA_IDS.listPage,
  },
  [ADMIN_LIST_PATTERNS.get]: {
    request: ADMIN_CORE_SCHEMA_IDS.getListRequest,
    response: ADMIN_CORE_SCHEMA_IDS.listDetailView,
  },
  [ADMIN_BASKET_PATTERNS.list]: {
    request: ADMIN_CORE_SCHEMA_IDS.listBasketsRequest,
    response: ADMIN_CORE_SCHEMA_IDS.basketPage,
  },
  [ADMIN_BASKET_PATTERNS.get]: {
    request: ADMIN_CORE_SCHEMA_IDS.getBasketRequest,
    response: ADMIN_CORE_SCHEMA_IDS.basketDetailView,
  },
  // Every write below answers with the **user facing** view its member facing
  // twin answers with, because the row after an operator edit is the row after
  // any other edit. Only the reads answer with an admin shape, and they do so
  // because those shapes are not caller relative (plan 0077, section 1).
  [ADMIN_ZONE_PATTERNS.update]: {
    request: ADMIN_CORE_SCHEMA_IDS.updateZoneRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ADMIN_ZONE_PATTERNS.setDeletionMark]: {
    request: ADMIN_CORE_SCHEMA_IDS.setDeletionMarkRequest,
    response: ZONE_SCHEMA_IDS.zoneView,
  },
  [ADMIN_MEMBERSHIP_PATTERNS.list]: {
    request: ADMIN_CORE_SCHEMA_IDS.listMembershipsRequest,
    response: ADMIN_CORE_SCHEMA_IDS.membershipPage,
  },
  [ADMIN_MEMBERSHIP_PATTERNS.get]: {
    request: ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
    response: ADMIN_CORE_SCHEMA_IDS.zoneMemberView,
  },
  [ADMIN_MEMBERSHIP_PATTERNS.update]: {
    request: ADMIN_CORE_SCHEMA_IDS.updateMembershipRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  [ADMIN_MEMBERSHIP_PATTERNS.approve]: {
    request: ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
    response: ZONE_SCHEMA_IDS.membershipView,
  },
  // A rejection removes the pending row, so it answers with the id that is gone
  // rather than with a membership that no longer exists.
  [ADMIN_MEMBERSHIP_PATTERNS.reject]: {
    request: ADMIN_CORE_SCHEMA_IDS.membershipActionRequest,
    response: COMMON_IDS.idResult,
  },
  [ADMIN_LIST_PATTERNS.update]: {
    request: ADMIN_CORE_SCHEMA_IDS.updateAdminListRequest,
    response: LIST_SCHEMA_IDS.listView,
  },
  [ADMIN_LIST_PATTERNS.delete]: {
    request: ADMIN_CORE_SCHEMA_IDS.getListRequest,
    response: COMMON_IDS.idResult,
  },
  [ADMIN_LIST_PATTERNS.listLines]: {
    request: ADMIN_CORE_SCHEMA_IDS.listLinesRequest,
    response: ADMIN_CORE_SCHEMA_IDS.listLinePage,
  },
  [ADMIN_LIST_PATTERNS.getLine]: {
    request: ADMIN_CORE_SCHEMA_IDS.lineIdRequest,
    response: ADMIN_CORE_SCHEMA_IDS.listLineView,
  },
  [ADMIN_LIST_PATTERNS.updateLine]: {
    request: ADMIN_CORE_SCHEMA_IDS.updateLineRequest,
    response: LIST_SCHEMA_IDS.lineView,
  },
  [ADMIN_LIST_PATTERNS.setLineApproval]: {
    request: ADMIN_CORE_SCHEMA_IDS.setLineApprovalRequest,
    response: LIST_SCHEMA_IDS.lineView,
  },
  [ADMIN_LIST_PATTERNS.deleteLine]: {
    request: ADMIN_CORE_SCHEMA_IDS.lineIdRequest,
    response: COMMON_IDS.idResult,
  },
  [ADMIN_PROFILE_POSTAL_CODE_PATTERNS.usage]: {
    request: ADMIN_CORE_SCHEMA_IDS.postalCodeUsageRequest,
    response: ADMIN_CORE_SCHEMA_IDS.postalCodeUsageListView,
  },
  [ADMIN_ITEM_PATTERNS.usage]: {
    request: ADMIN_CORE_SCHEMA_IDS.itemUsageRequest,
    response: ADMIN_CORE_SCHEMA_IDS.itemUsageResult,
  },
  [ADMIN_CATEGORY_PATTERNS.usage]: {
    request: ADMIN_CORE_SCHEMA_IDS.categoryUsageRequest,
    response: ADMIN_CORE_SCHEMA_IDS.categoryUsageView,
  },
};
