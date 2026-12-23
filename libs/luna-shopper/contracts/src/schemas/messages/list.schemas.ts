import {
  COMMENT_PATTERNS,
  LINE_ADD_CHOICE_MAX,
  LINE_BATCH_MAX_ITEMS,
  LINE_ITEM_SET_CEILING,
  LINE_ITEM_SET_MAX,
  LINE_PATTERNS,
  LINE_QUANTITY_MAX,
  LINE_QUANTITY_MIN,
  LINE_REMINDER_DAYS_MAX,
  LINE_REMINDER_DAYS_MIN,
  LIST_PATTERNS,
} from '../../lib/messages/list.messages';
import { PIECE_ESTIMATE_UNITS } from '../../lib/units/line-amount';
import {
  array,
  boolean,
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
import { CATALOG_SCHEMA_IDS } from './catalog.schemas';

export const LIST_SCHEMA_IDS = {
  listView: schemaId('list/ListView'),
  listCounts: schemaId('list/ListCounts'),
  listAccessEntry: schemaId('list/ListAccessEntry'),
  listAccessView: schemaId('list/ListAccessView'),
  lineView: schemaId('list/LineView'),
  updateLineResult: schemaId('list/UpdateLineResult'),
  extraBuyer: schemaId('list/ExtraBuyer'),
  absorbedExtra: schemaId('list/AbsorbedExtra'),
  addLineQuantityResult: schemaId('list/AddLineQuantityResult'),
  countLineExtraResult: schemaId('list/CountLineExtraResult'),
  addLineResult: schemaId('list/AddLineResult'),
  addLineResultList: schemaId('list/AddLineResultList'),
  lineClaimRef: schemaId('list/LineClaimRef'),
  lineClaimChangedEvent: schemaId('list/LineClaimChangedEvent'),
  settlementPaid: schemaId('list/SettlementPaid'),
  settlePick: schemaId('list/SettlePick'),
  lineSettlementView: schemaId('list/LineSettlementView'),
  // A settlement as a history serves it, with the name of its product (plan
  // 0202, section 4).
  lineSettlementHistoryView: schemaId('list/LineSettlementHistoryView'),
  lineSettlementResult: schemaId('list/LineSettlementResult'),
  lineSettlementPage: schemaId('list/LineSettlementPage'),
  commentView: schemaId('list/CommentView'),
  commentRecording: schemaId('list/CommentRecording'),
  commentAudioView: schemaId('list/CommentAudioView'),
  listPage: schemaId('list/ListPage'),
  linePage: schemaId('list/LinePage'),
  commentPage: schemaId('list/CommentPage'),
  createListRequest: schemaId('msg/list.create/request'),
  setAccessRequest: schemaId('msg/list.setAccess/request'),
  getAccessRequest: schemaId('msg/list.getAccess/request'),
  updateListRequest: schemaId('msg/list.update/request'),
  listIdRequest: schemaId('msg/list.listId/request'),
  listListsRequest: schemaId('msg/list.list/request'),
  addLineRequest: schemaId('msg/line.add/request'),
  addLinesItem: schemaId('list/AddLinesItem'),
  addLinesRequest: schemaId('msg/line.addMany/request'),
  addLineQuantityRequest: schemaId('msg/line.addQuantity/request'),
  countLineExtraRequest: schemaId('msg/line.countExtra/request'),
  updateLineRequest: schemaId('msg/line.update/request'),
  mergeLinesRequest: schemaId('msg/line.merge/request'),
  setApprovalRequest: schemaId('msg/line.setApproval/request'),
  settleLineRequest: schemaId('msg/line.settle/request'),
  settlePickRequest: schemaId('msg/line.settlePick/request'),
  // What one piece weighs or holds, and the size fields an add converts with
  // (plan 0299).
  pieceEstimate: schemaId('list/PieceEstimate'),
  lineReminder: schemaId('list/LineReminder'),
  productSizing: schemaId('list/ProductSizing'),
  lineSettlementsRequest: schemaId('msg/line.settlements/request'),
  itemSettlementsRequest: schemaId('msg/line.itemSettlements/request'),
  listHoldingItemView: schemaId('list/ListHoldingItemView'),
  listsHoldingItemRequest: schemaId('msg/list.holdingItem/request'),
  listsHoldingItemResult: schemaId('msg/list.holdingItem/response'),
  itemLineView: schemaId('list/ItemLineView'),
  listWithItemLinesView: schemaId('list/ListWithItemLinesView'),
  listsWithItemLinesRequest: schemaId('msg/list.linesHoldingItem/request'),
  listsWithItemLinesResult: schemaId('msg/list.linesHoldingItem/response'),
  tripView: schemaId('list/TripView'),
  tripPage: schemaId('list/TripPage'),
  tripRowView: schemaId('list/TripRowView'),
  tripRowPage: schemaId('list/TripRowPage'),
  listTripsChangedEvent: schemaId('list/ListTripsChangedEvent'),
  listTripsRequest: schemaId('msg/list.trips/request'),
  listTripRowsRequest: schemaId('msg/list.tripRows/request'),
  // Everything one trip did to one line (plan 0295).
  tripBuyShopView: schemaId('list/TripBuyShopView'),
  tripBuyView: schemaId('list/TripBuyView'),
  tripAskChangeView: schemaId('list/TripAskChangeView'),
  tripLineView: schemaId('list/TripLineView'),
  getTripLineRequest: schemaId('msg/list.tripLine/request'),
  lineSuggestionView: schemaId('list/LineSuggestionView'),
  lineSuggestionPage: schemaId('list/LineSuggestionPage'),
  listSuggestionsRequest: schemaId('msg/list.suggestions/request'),
  lineReminderView: schemaId('list/LineReminderView'),
  getLineReminderRequest: schemaId('msg/list.lineReminder/request'),
  reorderRequest: schemaId('msg/line.reorder/request'),
  deleteLineRequest: schemaId('msg/line.delete/request'),
  listLinesRequest: schemaId('msg/line.list/request'),
  addCommentRequest: schemaId('msg/comment.add/request'),
  listCommentsRequest: schemaId('msg/comment.list/request'),
  addVoiceCommentRequest: schemaId('msg/comment.addVoice/request'),
  getCommentAudioRequest: schemaId('msg/comment.getAudio/request'),
  setCommentTranscriptionRequest: schemaId(
    'msg/comment.setTranscription/request'
  ),
} as const;

/** Timestamps on every read model (plan 0017, section 7). */
const timestamps = {
  createdAt: string({ format: 'date-time' }),
  updatedAt: string({ format: 'date-time' }),
};
const timestampKeys = ['createdAt', 'updatedAt'];

const listCounts = object(
  LIST_SCHEMA_IDS.listCounts,
  {
    lineCount: integer({ minimum: 0 }),
    wantedCount: integer({ minimum: 0 }),
  },
  ['lineCount', 'wantedCount']
);

const listView = object(
  LIST_SCHEMA_IDS.listView,
  {
    id: nonEmptyString(),
    zoneId: nonEmptyString(),
    name: nonEmptyString(),
    createdByUserId: nonEmptyString(),
    counts: ref(LIST_SCHEMA_IDS.listCounts),
    autoApproveLines: boolean(),
    sharedWithZone: boolean(),
    myPermissions: array(ref(ENUM_IDS.listPermission)),
    ...timestamps,
  },
  [
    'id',
    'zoneId',
    'name',
    'createdByUserId',
    'counts',
    'autoApproveLines',
    'sharedWithZone',
    'myPermissions',
    ...timestampKeys,
  ]
);

// An empty `permissions` is no access, which `setAccess` stores as a deleted row
// (plan 0036, section 2.2). So the array is allowed to be empty on the way in and
// never comes back out of `getAccess` that way.
const listAccessEntry = object(
  LIST_SCHEMA_IDS.listAccessEntry,
  {
    membershipId: nonEmptyString(),
    permissions: array(ref(ENUM_IDS.listPermission)),
  },
  ['membershipId', 'permissions']
);

const listAccessView = object(
  LIST_SCHEMA_IDS.listAccessView,
  {
    listId: nonEmptyString(),
    entries: array(ref(LIST_SCHEMA_IDS.listAccessEntry)),
  },
  ['listId', 'entries']
);

// What one piece weighs or holds, as the shopper of a line estimates it (plan
// 0299). A weight or a volume, never a count.
const pieceEstimate = object(
  LIST_SCHEMA_IDS.pieceEstimate,
  {
    amount: integer({ minimum: 1, maximum: LINE_QUANTITY_MAX }),
    unit: { type: 'string', enum: [...PIECE_ESTIMATE_UNITS] },
  },
  ['amount', 'unit']
);

/** An estimate, or null for a line that states none (plan 0299). */
export const nullablePieceEstimate = (): JsonSchema => ({
  anyOf: [ref(LIST_SCHEMA_IDS.pieceEstimate), { type: 'null' }],
});

const lineReminderProperties: Record<string, JsonSchema> = {
  enabled: boolean(),
  days: {
    type: ['integer', 'null'],
    minimum: LINE_REMINDER_DAYS_MIN,
    maximum: LINE_REMINDER_DAYS_MAX,
  },
  amount: {
    type: ['integer', 'null'],
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
  },
};

// What a person chose about being reminded of a line (plan 0301, section 1).
const lineReminder = object(
  LIST_SCHEMA_IDS.lineReminder,
  lineReminderProperties,
  ['enabled', 'days', 'amount']
);

// The size fields of one product, as the gateway read them from catalog (plan
// 0299, section 5.2). Only messages to core carry it, never an HTTP body.
const productSizing = object(
  LIST_SCHEMA_IDS.productSizing,
  {
    defaultUnit: ref(CATALOG_SCHEMA_IDS.unitOfMeasure),
    unitSize: { type: ['number', 'null'] },
    approxWeight: { type: ['number', 'null'] },
  },
  ['defaultUnit', 'unitSize', 'approxWeight']
);

/** Size fields by item id (plan 0299, section 5.2). */
export const sizingByItem = (): JsonSchema => ({
  type: 'object',
  additionalProperties: ref(LIST_SCHEMA_IDS.productSizing),
});

// Named on their own so the update's answer can state the same fields plus one
// (plan 0112, section 6), rather than a second copy that drifts from this one.
const lineViewProperties: Record<string, JsonSchema> = {
  id: nonEmptyString(),
  listId: nonEmptyString(),
  content: string(),
  quantity: integer(),
  // What `quantity` counts, in base units (plan 0246, section 3.1). Required:
  // an absent unit would read as pieces on one client and as nothing on another.
  unit: ref(ENUM_IDS.lineUnit),
  // What one piece weighs or holds, as a shopper estimates it (plan 0299).
  // Required and null on a line that states none.
  pieceEstimate: nullablePieceEstimate(),
  // What a person chose about being reminded (plan 0301). Required: an absent
  // field would read as "never" on one client and "automatic" on another.
  reminder: ref(LIST_SCHEMA_IDS.lineReminder),
  // The product set and its digest (plan 0048, section 1.1). Both required and
  // both honest when empty: `[]` and `null` say "this is a free text line".
  itemIds: array(nonEmptyString()),
  itemSetHash: nullableString(),
  // The subscription, and the part of the set it accounts for (plan 0070,
  // section 9). Both required for the reason the indicators below are: an
  // absent `groupItemIds` would make "nothing on this line came from a group"
  // indistinguishable from "this build of the server does not say", and velista
  // `0065` draws a different row for each.
  productGroupId: nullableString(),
  groupItemIds: array(nonEmptyString()),
  // The favourite product and the chain of the line (plan 0199, section 1).
  // Both required and both null on a line that names neither, for the reason
  // the fields around them are.
  favoriteItemId: nullableString(),
  preferredSupermarketId: nullableString(),
  // The root category (backend plan 0297). Required and null when there is none.
  categoryId: nullableString(),
  // Whether a person typed the name (plan 0207, section 1.5). Required: an
  // absent flag would read as "named" on one client and "not named" on another.
  named: boolean(),
  position: integer(),
  approvalStatus: ref(ENUM_IDS.lineApprovalStatus),
  createdByUserId: nonEmptyString(),
  approvedByUserId: nullableString(),
  version: integer(),
  // The two derived indicators (plan 0047, section 5). Both required, because a
  // line with no history answers them with 0 and null rather than by leaving
  // them out: an absent field would make "never bought" indistinguishable from
  // "this build of the server does not say".
  boughtCount: integer({ minimum: 0 }),
  lastSettlementOutcome: {
    anyOf: [ref(ENUM_IDS.settlementOutcome), { type: 'null' }],
  },
  // The third indicator (plan 0052, section 4), derived on read and stored
  // nowhere. Required for the reason the two above are: an absent field would
  // make "nobody is buying this" indistinguishable from "this build of the
  // server does not say", and the two draw different rows.
  //
  // Two fields rather than one nullable one, because a claim whose owner has
  // since left the zone reports `true` with a null name (section 6).
  claimed: boolean(),
  claimedByUserId: nullableString(),
  // How many comments the line has (plan 0214, section 2). Required and
  // nullable: a number on the lines read, null on events and on the answer of
  // a write, where null means "unknown" and never "none".
  commentCount: { type: ['integer', 'null'], minimum: 0 },
  // When the line last joined its list, the list's order newest first
  // (backend plan 0296, target 8). Required, as every timestamp here is.
  joinedAt: string({ format: 'date-time' }),
  ...timestamps,
};
const lineViewRequired = [
  'id',
  'listId',
  'content',
  'quantity',
  'unit',
  'pieceEstimate',
  'reminder',
  'itemIds',
  'itemSetHash',
  'productGroupId',
  'groupItemIds',
  'favoriteItemId',
  'preferredSupermarketId',
  'categoryId',
  'named',
  'position',
  'approvalStatus',
  'createdByUserId',
  'approvedByUserId',
  'version',
  'boughtCount',
  'lastSettlementOutcome',
  'claimed',
  'claimedByUserId',
  'commentCount',
  'joinedAt',
  ...timestampKeys,
];
const lineView = object(
  LIST_SCHEMA_IDS.lineView,
  lineViewProperties,
  lineViewRequired
);

// What a raise took into the ask (plan 0276, section 6): the units above the
// ask it moved in, what "Count the extra" would take off the line, and who
// bought them, as user ids. Core serves no name, no participant and no basket
// here; a guest's buy is the owner of the basket the guest bought through.
const extraBuyer = object(
  LIST_SCHEMA_IDS.extraBuyer,
  { userId: nullableString() },
  ['userId']
);
const absorbedExtra = object(
  LIST_SCHEMA_IDS.absorbedExtra,
  {
    above: integer({ minimum: 0 }),
    countable: integer({ minimum: 0 }),
    buyers: array(ref(LIST_SCHEMA_IDS.extraBuyer)),
  },
  ['above', 'countable', 'buyers']
);

// What an edit answers: the surviving line, and the line a merge absorbed when
// there was one (plan 0112, section 6). Optional, and absent when nothing merged.
// `extra` only when the request carried `reportExtra: true` and the edit raised
// the line (plan 0276).
const updateLineResult = object(
  LIST_SCHEMA_IDS.updateLineResult,
  {
    ...lineViewProperties,
    absorbedLineId: nonEmptyString(),
    extra: ref(LIST_SCHEMA_IDS.absorbedExtra),
  },
  lineViewRequired
);

// What a delta answers: the line as it now stands, and `extra` only when the
// request carried `reportExtra: true` and raised the line (plan 0276).
// Optional, so every other caller reads the line view it always read.
const addLineQuantityResult = object(
  LIST_SCHEMA_IDS.addLineQuantityResult,
  { ...lineViewProperties, extra: ref(LIST_SCHEMA_IDS.absorbedExtra) },
  lineViewRequired
);

// What "Count the extra" answers (plan 0276, section 7): the line as it now
// stands, and the units it took off.
const countLineExtraResult = object(
  LIST_SCHEMA_IDS.countLineExtraResult,
  { ...lineViewProperties, counted: integer({ minimum: 1 }) },
  [...lineViewRequired, 'counted']
);

// What a settle cost, as the gateway read it (plan 0143, section 4.2).
//
// It appears on the two settle **messages** and on neither settle DTO. A client
// names a place, the gateway reads the price, and there is no field on either
// request body to put an amount in.
//
// `pricePaidCurrency` is three upper case letters and `pricePaidCents` a non
// negative integer, and core checks both before it writes (`paidColumns`). Here
// the currency is bounded by its length alone, as `countryCode` already is: a
// regex in a document nothing validates against is a second statement of one
// rule. That the two are null together is a check constraint in the database
// rather than a `not` here, because that is the one place it cannot be forgotten.
const settlementPaid = object(
  LIST_SCHEMA_IDS.settlementPaid,
  {
    priceScopeId: nonEmptyString(),
    supermarketLocationId: nullableString(),
    // The shop's chain (plan 0163, section 5). Optional, so a message from a
    // gateway older than that plan is still read, and absent is null.
    supermarketId: nullableString(),
    pricePaidCents: { type: ['integer', 'null'], minimum: 0 },
    pricePaidCurrency: { type: ['string', 'null'], maxLength: 3 },
    // The base units one `pricePaidCents` buys (plan 0259): 1, 1000, or a
    // pack's size. Required, because the gateway and core deploy together and
    // a price with no `paidFor` cannot say what was spent.
    paidFor: integer({ minimum: 1 }),
    // Whether the price of one is itself an estimate (plan 0259 M3). Optional,
    // and absent reads as exact.
    estimated: { type: 'boolean' },
  },
  [
    'priceScopeId',
    'supermarketLocationId',
    'pricePaidCents',
    'pricePaidCurrency',
    'paidFor',
  ]
);

// Core's answer to "which product does a settle that names none record" (plan
// 0151). The rule is core's, so the gateway prices this and never its own guess.
const settlePick = object(
  LIST_SCHEMA_IDS.settlePick,
  {
    pickedItemId: nullableString(),
    optionCount: integer({ minimum: 0 }),
    // On the answer about one line (plan 0299, section 4). Optional.
    pieceEstimate: nullablePieceEstimate(),
  },
  ['pickedItemId', 'optionCount']
);

// One origin line touched by one settling act (plan 0047, section 3).
// `basketLineId` is deliberately absent: it is stored and never served, so
// a reader learns that something was bought and not which basket it came out of
// (section 3.1). `settledByParticipantId` and `supermarketLocationId` are served
// since plan 0151 section 5, which reverses plan 0051 section 6 and plan 0143
// section 6 for these two fields: the view has to say who settled and where.
const lineSettlementProperties: Record<string, JsonSchema> = {
  id: nonEmptyString(),
  lineId: nonEmptyString(),
  listId: nonEmptyString(),
  itemId: nullableString(),
  outcome: ref(ENUM_IDS.settlementOutcome),
  // Zero for `NOT_AVAILABLE`, and unbounded above by the line's own demand:
  // buying more than was asked for is recorded as it happened (section 4.2).
  quantity: integer({ minimum: 0 }),
  // What `quantity` counts, and whether what it cost is an estimate (plan
  // 0246, section 3.5; plan 0259 M3).
  unit: ref(ENUM_IDS.lineUnit),
  // How many of `quantity` met the ask (plan 0274); the rest was bought above it.
  applied: integer({ minimum: 0 }),
  estimated: boolean(),
  settledByUserId: nonEmptyString(),
  // Exactly one of this and `settledByUserId` is set: a basket settle names
  // the participant, the list page names the account.
  settledByParticipantId: nullableString(),
  settledAt: string({ format: 'date-time' }),
  // Null while the settlement stands, and set once somebody took it back
  // (plan 0054, section 3.3). The row is kept and served either way: a
  // reverted settlement is excluded from every total and still appears in the
  // history, marked.
  revertedAt: nullableString(),
  // What one unit cost, and where the price was read: a chain's catchment and
  // never a shop (plan 0143, section 6). Null together, and null on every row
  // written before that plan.
  pricePaidCents: { type: ['integer', 'null'], minimum: 0 },
  // What one `pricePaidCents` buys, in base units of `unit` (plan 0259).
  // Spent is `pricePaidCents × quantity / paidFor`.
  paidFor: integer({ minimum: 1 }),
  pricePaidCurrency: { type: ['string', 'null'], maxLength: 3 },
  priceScopeId: nullableString(),
  // The one shop, set only by a settler who was served shops.
  supermarketLocationId: nullableString(),
};
const lineSettlementRequired = [
  'id',
  'lineId',
  'listId',
  'itemId',
  'outcome',
  'quantity',
  'unit',
  'applied',
  'estimated',
  'settledByUserId',
  'settledByParticipantId',
  'settledAt',
  'revertedAt',
  'pricePaidCents',
  'paidFor',
  'pricePaidCurrency',
  'priceScopeId',
  'supermarketLocationId',
];
const lineSettlementView = object(
  LIST_SCHEMA_IDS.lineSettlementView,
  lineSettlementProperties,
  lineSettlementRequired
);

// The same row as a history serves it (plan 0202, section 4). The settle answer
// and the `line.settled` event keep the view above, so no event changed.
const lineSettlementHistoryView = object(
  LIST_SCHEMA_IDS.lineSettlementHistoryView,
  {
    ...lineSettlementProperties,
    itemSnapshot: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.itemSnapshot), { type: 'null' }],
    },
  },
  [...lineSettlementRequired, 'itemSnapshot']
);

// Both halves of what a settle did, because neither is derivable from the other
// (plan 0047, section 8). It answers the write and it is the `line.settled`
// payload, so a client applies one shape from either direction.
const lineSettlementResult = object(
  LIST_SCHEMA_IDS.lineSettlementResult,
  {
    line: ref(LIST_SCHEMA_IDS.lineView),
    settlement: ref(LIST_SCHEMA_IDS.lineSettlementView),
  },
  ['line', 'settlement']
);

// One zone line named by a claim change (plan 0052, section 2). The list rides
// per line, because one basket draws from several lists of one zone at once.
const lineClaimRef = object(
  LIST_SCHEMA_IDS.lineClaimRef,
  { lineId: nonEmptyString(), listId: nonEmptyString() },
  ['lineId', 'listId']
);

// The zone room's claim event (plan 0052, section 2), and the whole of what it
// may say: that these lines are claimed, and whose. No basket id, ever;
// an id in a payload is an invitation to fetch it, and the refusal would then be
// the only thing between a zone member and somebody else's basket.
//
// Many lines rather than one, because a run claims every line it took and a per
// line fan out into a household room is a self inflicted problem (section 3.1).
// The single line transitions send the same shape holding one entry.
const lineClaimChangedEvent = object(
  LIST_SCHEMA_IDS.lineClaimChangedEvent,
  {
    zoneId: nonEmptyString(),
    claimed: boolean(),
    claimedByUserId: nullableString(),
    lines: array(ref(LIST_SCHEMA_IDS.lineClaimRef)),
  },
  ['zoneId', 'claimed', 'claimedByUserId', 'lines']
);

const commentRecording = object(
  LIST_SCHEMA_IDS.commentRecording,
  {
    contentType: nonEmptyString(),
    byteLength: integer({ minimum: 1 }),
    // Nullable rather than absent: the client may genuinely not know, and a
    // number here is metadata the server never trusts (plan 0045, section 6).
    durationSeconds: { type: ['number', 'null'] },
  },
  ['contentType', 'byteLength', 'durationSeconds']
);

// `body` is `string` and not `nonEmptyString`, which is the schema change plan
// 0045 section 8 asks for: a comment whose transcription failed carries no body
// and is still a valid comment. `recording` and `transcription` are both null for
// a typed comment, so the two are either both set or both absent in practice
// without the schema having to say so.
const commentView = object(
  LIST_SCHEMA_IDS.commentView,
  {
    id: nonEmptyString(),
    lineId: nonEmptyString(),
    authorUserId: nonEmptyString(),
    body: string(),
    recording: {
      oneOf: [ref(LIST_SCHEMA_IDS.commentRecording), { type: 'null' }],
    },
    transcription: {
      oneOf: [ref(ENUM_IDS.commentTranscription), { type: 'null' }],
    },
    createdAt: string({ format: 'date-time' }),
  },
  [
    'id',
    'lineId',
    'authorUserId',
    'body',
    'recording',
    'transcription',
    'createdAt',
  ]
);

const commentAudioView = object(
  LIST_SCHEMA_IDS.commentAudioView,
  {
    commentId: nonEmptyString(),
    contentType: nonEmptyString(),
    audio: nonEmptyString(),
  },
  ['commentId', 'contentType', 'audio']
);

// What an add did: the line as it now stands, whether it landed on a line that
// was already there (plan 0091, section 4), which of the three things happened
// and every line it met and left as it was (plan 0260, section 2), of which
// `line` is the one it landed on (plan 0300, rule 9).
const addLineResult = object(
  LIST_SCHEMA_IDS.addLineResult,
  {
    line: ref(LIST_SCHEMA_IDS.lineView),
    merged: boolean(),
    outcome: ref(ENUM_IDS.addLineOutcome),
    alreadyOnList: {
      ...array(ref(LIST_SCHEMA_IDS.lineView)),
      maxItems: LINE_ADD_CHOICE_MAX,
    },
    // What the raise took into the ask (plan 0276), on a `RAISED` answer to a
    // request that carried `reportExtra: true`.
    extra: ref(LIST_SCHEMA_IDS.absorbedExtra),
  },
  ['line', 'merged', 'outcome', 'alreadyOnList']
);

/**
 * The batch add's answer: one result per item, in request order (plan 0040,
 * 6.1; plan 0091, section 6).
 *
 * A bare array rather than a page, because it is neither paginated nor open
 * ended: it is exactly as long as the request was, and `reorder` set the
 * precedent that a batch write on this resource answers in a shape every client
 * already knows how to read. Two items naming one thing therefore answer twice
 * with the same line, which is what folding them into one line means.
 */
const addLineResultList: JsonSchema = {
  $id: LIST_SCHEMA_IDS.addLineResultList,
  type: 'array',
  items: ref(LIST_SCHEMA_IDS.addLineResult),
};

const listPage = paginated(LIST_SCHEMA_IDS.listPage, LIST_SCHEMA_IDS.listView);
const lineSettlementPage = paginated(
  LIST_SCHEMA_IDS.lineSettlementPage,
  LIST_SCHEMA_IDS.lineSettlementHistoryView
);
const linePage = paginated(LIST_SCHEMA_IDS.linePage, LIST_SCHEMA_IDS.lineView);
const commentPage = paginated(
  LIST_SCHEMA_IDS.commentPage,
  LIST_SCHEMA_IDS.commentView
);

const createListRequest = object(
  LIST_SCHEMA_IDS.createListRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    name: nonEmptyString(),
  },
  ['userId', 'zoneId', 'name']
);
const setAccessRequest = object(
  LIST_SCHEMA_IDS.setAccessRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    entries: array(ref(LIST_SCHEMA_IDS.listAccessEntry)),
  },
  ['userId', 'listId', 'entries']
);
const getAccessRequest = object(
  LIST_SCHEMA_IDS.getAccessRequest,
  { userId: nonEmptyString(), listId: nonEmptyString() },
  ['userId', 'listId']
);
const updateListRequest = object(
  LIST_SCHEMA_IDS.updateListRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    name: string(),
    autoApproveLines: boolean(),
    sharedWithZone: boolean(),
  },
  ['userId', 'listId']
);
const listIdRequest = object(
  LIST_SCHEMA_IDS.listIdRequest,
  { userId: nonEmptyString(), listId: nonEmptyString() },
  ['userId', 'listId']
);
const listListsRequest = object(
  LIST_SCHEMA_IDS.listListsRequest,
  {
    userId: nonEmptyString(),
    zoneId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId', 'zoneId']
);
const addLineRequest = object(
  LIST_SCHEMA_IDS.addLineRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    content: string(),
    quantity: integer({
      minimum: LINE_QUANTITY_MIN,
      maximum: LINE_QUANTITY_MAX,
    }),
    // What `quantity` counts (plan 0246, section 3.2). Absent is `UNIT`.
    unit: ref(ENUM_IDS.lineUnit),
    // The line's product set (plan 0048, section 1.1). Absent or empty is a free
    // text line, which is deliberately still the ordinary case.
    //
    // The cap is the right one here and stays: a new line starts empty, so
    // `max(LINE_ITEM_SET_MAX, 0)` is the cap itself (plan 0070, section 7.2).
    itemIds: { ...array(nonEmptyString()), maxItems: LINE_ITEM_SET_MAX },
    // The size fields of those products by id (plan 0299, section 5.2).
    // Written by the gateway. A client body has no field for it.
    sizing: sizingByItem(),
    // Which group the set came from, subscribing the new line to it (plan 0070,
    // section 9). The set is taken as sent and never re-derived from the group.
    productGroupId: nonEmptyString(),
    // Whether a person typed the name (plan 0207, section 1.3). Absent is true.
    named: boolean(),
    // The root category (backend plan 0297). Beside `newLine: true` an absent
    // one and a null one are two requests (plan 0300, rules 6 and 7), so a hop
    // may not turn one into the other.
    categoryId: nullableString(),
    // The question an add can raise, and its two answers (plan 0228; plan
    // 0300). `newLine` is an answer for a typed name alone.
    askIfAmbiguous: boolean(),
    intoLineId: nonEmptyString(),
    newLine: boolean(),
    // Ask for the report of what a `RAISED` add took into the ask (plan 0276).
    reportExtra: boolean(),
  },
  ['userId', 'listId', 'content']
);
const addLinesItem = object(
  LIST_SCHEMA_IDS.addLinesItem,
  {
    content: nonEmptyString(),
    quantity: integer({
      minimum: LINE_QUANTITY_MIN,
      maximum: LINE_QUANTITY_MAX,
    }),
    // Absent is `UNIT`, and two items fold only in one unit (plan 0246).
    unit: ref(ENUM_IDS.lineUnit),
    itemIds: { ...array(nonEmptyString()), maxItems: LINE_ITEM_SET_MAX },
    // As on the single add (plan 0299): written by the gateway.
    sizing: sizingByItem(),
    named: boolean(),
    categoryId: nullableString(),
  },
  ['content']
);
const addLinesRequest = object(
  LIST_SCHEMA_IDS.addLinesRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    items: {
      ...array(ref(LIST_SCHEMA_IDS.addLinesItem)),
      minItems: 1,
      maxItems: LINE_BATCH_MAX_ITEMS,
    },
  },
  ['userId', 'listId', 'items']
);
const addLineQuantityRequest = object(
  LIST_SCHEMA_IDS.addLineQuantityRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    // Signed, and bounded in both directions so neither can be used to write a
    // number nobody meant. Zero is refused in the DTO rather than here: JSON
    // Schema states "not zero" only as a `not`, which reads far worse than the
    // one decorator that says it (plan 0040, section 3.7).
    delta: integer({ minimum: -LINE_QUANTITY_MAX, maximum: LINE_QUANTITY_MAX }),
    // Required (plan 0246 M8): a delta in a unit that is not the line's is
    // refused with `line_unit_mismatch`, and an absent one cannot be checked.
    unit: ref(ENUM_IDS.lineUnit),
    // Optional: a delta needs no starting point, and the basket sends one so a
    // settle that landed in between refuses the gesture (plan 0136, section 5.3).
    // What the line holds, and not a write, so it has no ceiling: a line stored
    // above the ceiling is still stepped down (plan 0262, 2026-11-17).
    expect: integer({ minimum: 0 }),
    // Ask for the report of what the raise took into the ask (plan 0276). The
    // raise takes it in either way. A JSON boolean only.
    reportExtra: boolean(),
  },
  ['userId', 'lineId', 'delta', 'unit']
);
// "Count the extra" (plan 0276, section 7). `expect` is what the line holds,
// so it has no ceiling, as on the delta; `amount` is a lowering bounded by it.
const countLineExtraRequest = object(
  LIST_SCHEMA_IDS.countLineExtraRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    unit: ref(ENUM_IDS.lineUnit),
    amount: integer({ minimum: 1, maximum: LINE_QUANTITY_MAX }),
    expect: integer({ minimum: 0 }),
  },
  ['userId', 'lineId', 'unit', 'amount', 'expect']
);
const updateLineRequest = object(
  LIST_SCHEMA_IDS.updateLineRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    content: string(),
    quantity: integer({
      minimum: LINE_QUANTITY_MIN,
      maximum: LINE_QUANTITY_MAX,
    }),
    // A change of what `quantity` counts (plan 0246, section 3.2). It must name
    // `quantity` too. That rule is stated by the DTO and by core and not here,
    // for the reason the settle's `quantity` rule is not (plan 0047, section 4).
    unit: ref(ENUM_IDS.lineUnit),
    // What one piece weighs or holds (plan 0299 E4). Null clears it, and an
    // absent key leaves it alone.
    pieceEstimate: nullablePieceEstimate(),
    // What a person chooses about being reminded (plan 0301). An absent key is
    // left as it is, so none is required.
    reminder: {
      type: 'object',
      properties: lineReminderProperties,
      additionalProperties: false,
    },
    // The quantity the client saw (plan 0209, section 2.2). Optional: absent,
    // the edit writes what it was given. What the line holds, and not a write,
    // so it has no ceiling, as the basket's `from` has none: a line stored
    // above the ceiling is still edited down (plan 0262, 2026-11-17).
    from: integer({ minimum: LINE_QUANTITY_MIN }),
    // Replace the line's product set (plan 0048, section 1.1); `[]` clears it.
    //
    // The **ceiling** and not the cap (plan 0070, section 7.2). A subscribed line
    // can pass the cap as its group grows, and stating the cap here would 400 the
    // request that shrinks it back: the real rule is
    // `max(LINE_ITEM_SET_MAX, current.length)` and only core can see the second
    // half of it.
    itemIds: { ...array(nonEmptyString()), maxItems: LINE_ITEM_SET_CEILING },
    // The adoption gesture (plan 0070, section 9): move these from `GROUP` to
    // `USER` without otherwise changing the set. Bounded by the ceiling for the
    // same reason, because adopting a whole over cap line is one request.
    adoptItemIds: {
      ...array(nonEmptyString()),
      maxItems: LINE_ITEM_SET_CEILING,
    },
    // The favourite product and the chain (plan 0199, section 2). Null clears
    // the field and an absent key leaves it alone, so both are nullable and
    // neither is required.
    favoriteItemId: nullableString(),
    preferredSupermarketId: nullableString(),
    // The root category (backend plan 0297), nullable for the same reason.
    categoryId: nullableString(),
    // Whether a person typed the name (plan 0207, section 1.3). Absent with a
    // `content` names the line, and absent with none leaves the flag alone.
    named: boolean(),
    // Merge onto the line that already holds the new name (plan 0112, section
    // 2). Anything but `true` refuses such a rename and writes nothing. Between
    // two lines with no product, only a line of the same category holds it
    // (plan 0297, D7).
    confirmMerge: boolean(),
    // Keep both lines on a rename onto a taken name (backend plan 0293).
    // Only `true` counts, and beside `confirmMerge: true` it is refused.
    allowSameName: boolean(),
    // Ask for the report of what a raise of the quantity took into the ask
    // (plan 0276).
    reportExtra: boolean(),
  },
  ['userId', 'lineId']
);
// Merge two lines of one list by their ids (backend plan 0293, target 5).
const mergeLinesRequest = object(
  LIST_SCHEMA_IDS.mergeLinesRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    otherLineId: nonEmptyString(),
  },
  ['userId', 'lineId', 'otherLineId']
);
const setApprovalRequest = object(
  LIST_SCHEMA_IDS.setApprovalRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    approvalStatus: ref(ENUM_IDS.lineApprovalStatus),
  },
  ['userId', 'lineId', 'approvalStatus']
);
// `quantity` is optional here and conditional in the service: required for
// `BOUGHT`, refused for `NOT_AVAILABLE`. A JSON Schema `if`/`then` pair could say
// it, and it would say it to nobody: the refusal a caller reads comes from the
// DTO and from core, and a third statement of the rule is a third place for it to
// drift (plan 0047, section 4).
const settleLineRequest = object(
  LIST_SCHEMA_IDS.settleLineRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    outcome: ref(ENUM_IDS.settlementOutcome),
    quantity: integer({ minimum: 1, maximum: LINE_QUANTITY_MAX }),
    // Required (plan 0246, section 3.5), and refused like a delta's when it is
    // not the line's.
    unit: ref(ENUM_IDS.lineUnit),
    itemId: nonEmptyString(),
    // Written by the gateway (plan 0143). A client body has no field for it.
    paid: ref(LIST_SCHEMA_IDS.settlementPaid),
    // Written by the gateway too: what the product is called (plan 0202).
    itemSnapshot: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.itemSnapshot), { type: 'null' }],
    },
  },
  ['userId', 'lineId', 'outcome', 'unit']
);
const settlePickRequest = object(
  LIST_SCHEMA_IDS.settlePickRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
  },
  ['userId', 'lineId']
);
const lineSettlementsRequest = object(
  LIST_SCHEMA_IDS.lineSettlementsRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
  },
  ['userId', 'lineId']
);
const itemSettlementsRequest = object(
  LIST_SCHEMA_IDS.itemSettlementsRequest,
  {
    userId: nonEmptyString(),
    itemId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
  },
  ['userId', 'itemId']
);

/**
 * Which lists still want a product (plan 0053, section 3).
 *
 * `excludeListId` is nullable rather than merely optional: a basket line belongs
 * to no one list and says so by sending null, which is a different statement from
 * a client that forgot the field.
 */
const listsHoldingItemRequest = object(
  LIST_SCHEMA_IDS.listsHoldingItemRequest,
  {
    userId: nonEmptyString(),
    itemId: nonEmptyString(),
    excludeListId: nullableString(),
  },
  ['userId', 'itemId']
);

const listHoldingItemView = object(
  LIST_SCHEMA_IDS.listHoldingItemView,
  {
    listId: nonEmptyString(),
    name: string(),
    zoneId: nonEmptyString(),
    zoneName: string(),
    quantity: integer({ minimum: 0 }),
  },
  ['listId', 'name', 'zoneId', 'zoneName', 'quantity']
);

/**
 * Capped rather than paginated, so the response says whether the cap bit rather
 * than offering a cursor into a listing this read refuses to be.
 */
const listsHoldingItemResult = object(
  LIST_SCHEMA_IDS.listsHoldingItemResult,
  {
    lists: array(ref(LIST_SCHEMA_IDS.listHoldingItemView)),
    hasMore: boolean(),
  },
  ['lists', 'hasMore']
);

// Every readable list with its lines that hold one product (plan 0196,
// section 3). `lines` is required and can be empty: a list that does not hold
// the product is still in the answer.
const listsWithItemLinesRequest = object(
  LIST_SCHEMA_IDS.listsWithItemLinesRequest,
  {
    userId: nonEmptyString(),
    itemId: nonEmptyString(),
  },
  ['userId', 'itemId']
);
const itemLineView = object(
  LIST_SCHEMA_IDS.itemLineView,
  {
    id: nonEmptyString(),
    content: string(),
    quantity: integer({ minimum: 0 }),
    unit: ref(ENUM_IDS.lineUnit),
    approvalStatus: ref(ENUM_IDS.lineApprovalStatus),
  },
  ['id', 'content', 'quantity', 'unit', 'approvalStatus']
);
const listWithItemLinesView = object(
  LIST_SCHEMA_IDS.listWithItemLinesView,
  {
    listId: nonEmptyString(),
    name: string(),
    zoneId: nonEmptyString(),
    zoneName: string(),
    autoApproveLines: boolean(),
    myPermissions: array(ref(ENUM_IDS.listPermission)),
    lines: array(ref(LIST_SCHEMA_IDS.itemLineView)),
  },
  [
    'listId',
    'name',
    'zoneId',
    'zoneName',
    'autoApproveLines',
    'myPermissions',
    'lines',
  ]
);
const listsWithItemLinesResult = object(
  LIST_SCHEMA_IDS.listsWithItemLinesResult,
  {
    lists: array(ref(LIST_SCHEMA_IDS.listWithItemLinesView)),
    hasMore: boolean(),
  },
  ['lists', 'hasMore']
);
// One trip that touched a list (plan 0122, section 3). The name and id of a
// basket are served here on purpose, which is section 5's narrow reversal of plan
// 0052: these reads and the list room only, behind the list's `READ` check.
const tripView = object(
  LIST_SCHEMA_IDS.tripView,
  {
    id: nonEmptyString(),
    kind: ref(ENUM_IDS.tripKind),
    name: nullableString(),
    live: boolean(),
    startedAt: string({ format: 'date-time' }),
    lineCount: integer({ minimum: 0 }),
    fullyBoughtLineCount: integer({ minimum: 0 }),
    // The old name, with the same value, for one release (plan 0159).
    boughtLineCount: integer({
      minimum: 0,
      deprecated: true,
      description: 'The same value as `fullyBoughtLineCount`. Read that.',
    }),
  },
  [
    'id',
    'kind',
    'name',
    'live',
    'startedAt',
    'lineCount',
    'fullyBoughtLineCount',
    'boughtLineCount',
  ]
);

// Not `paginated`, because it has two parts: live trips whole on the first
// response, ended trips a page at a time (section 2).
const tripPage = object(
  LIST_SCHEMA_IDS.tripPage,
  {
    live: array(ref(LIST_SCHEMA_IDS.tripView)),
    items: array(ref(LIST_SCHEMA_IDS.tripView)),
    nextCursor: nullableString(),
  },
  ['live', 'items', 'nextCursor']
);

// What one trip did to one zone line (section 4). On a session `asked` and
// `left` are worked out from the line's changes (plan 0295, target 13), and
// null when those cannot say.
const tripRowView = object(
  LIST_SCHEMA_IDS.tripRowView,
  {
    lineId: nonEmptyString(),
    asked: { type: ['integer', 'null'], minimum: 0 },
    bought: integer({ minimum: 0 }),
    left: { type: ['integer', 'null'], minimum: 0 },
    outcome: ref(ENUM_IDS.tripRowOutcome),
    settledByUserId: nullableString(),
  },
  ['lineId', 'asked', 'bought', 'left', 'outcome', 'settledByUserId']
);

const tripRowPage = paginated(
  LIST_SCHEMA_IDS.tripRowPage,
  LIST_SCHEMA_IDS.tripRowView
);

// Everything one trip did to one line (plan 0295). The shop's names are the
// gateway's, read from catalog, and null when catalog did not answer.
const tripBuyShopView = object(
  LIST_SCHEMA_IDS.tripBuyShopView,
  {
    id: nonEmptyString(),
    name: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.localizedText), { type: 'null' }],
    },
    address: nullableString(),
    supermarketName: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.localizedText), { type: 'null' }],
    },
    supermarketLogoUrl: nullableString(),
  },
  ['id', 'name', 'address', 'supermarketName', 'supermarketLogoUrl']
);

// One standing settlement of the line on the trip. A taken back buy is not
// here; a `NOT_AVAILABLE` is, with no amount.
const tripBuyView = object(
  LIST_SCHEMA_IDS.tripBuyView,
  {
    id: nonEmptyString(),
    outcome: ref(ENUM_IDS.settlementOutcome),
    quantity: integer({ minimum: 0 }),
    unit: ref(ENUM_IDS.lineUnit),
    settledAt: string({ format: 'date-time' }),
    buyerUserId: nullableString(),
    itemId: nullableString(),
    itemSnapshot: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.itemSnapshot), { type: 'null' }],
    },
    imageUrl: nullableString(),
    pricePaidCents: { type: ['integer', 'null'], minimum: 0 },
    paidFor: integer({ minimum: 1 }),
    pricePaidCurrency: { type: ['string', 'null'], maxLength: 3 },
    priceScopeId: nullableString(),
    estimated: boolean(),
    shop: {
      anyOf: [ref(LIST_SCHEMA_IDS.tripBuyShopView), { type: 'null' }],
    },
  },
  [
    'id',
    'outcome',
    'quantity',
    'unit',
    'settledAt',
    'buyerUserId',
    'itemId',
    'itemSnapshot',
    'imageUrl',
    'pricePaidCents',
    'paidFor',
    'pricePaidCurrency',
    'priceScopeId',
    'estimated',
    'shop',
  ]
);

// One change that led to the amount asked for. `before` is null for a line
// that was added, and `unitBefore` is the unit it is counted in (null with
// it); `after` counts in `unit`. `merged` marks another line folded into this
// one, and `absorbed` a change made on that other line before the merge.
const tripAskChangeView = object(
  LIST_SCHEMA_IDS.tripAskChangeView,
  {
    at: string({ format: 'date-time' }),
    byUserId: nullableString(),
    before: { type: ['integer', 'null'], minimum: 0 },
    unitBefore: { anyOf: [ref(ENUM_IDS.lineUnit), { type: 'null' }] },
    after: integer({ minimum: 0 }),
    unit: ref(ENUM_IDS.lineUnit),
    merged: boolean(),
    absorbed: boolean(),
  },
  [
    'at',
    'byUserId',
    'before',
    'unitBefore',
    'after',
    'unit',
    'merged',
    'absorbed',
  ]
);

const tripLineView = object(
  LIST_SCHEMA_IDS.tripLineView,
  {
    tripId: nonEmptyString(),
    kind: ref(ENUM_IDS.tripKind),
    startedAt: string({ format: 'date-time' }),
    live: boolean(),
    row: ref(LIST_SCHEMA_IDS.tripRowView),
    unit: ref(ENUM_IDS.lineUnit),
    buys: array(ref(LIST_SCHEMA_IDS.tripBuyView)),
    askChanges: array(ref(LIST_SCHEMA_IDS.tripAskChangeView)),
    askChangesTruncated: boolean(),
  },
  [
    'tripId',
    'kind',
    'startedAt',
    'live',
    'row',
    'unit',
    'buys',
    'askChanges',
    'askChangesTruncated',
  ]
);

const getTripLineRequest = object(
  LIST_SCHEMA_IDS.getTripLineRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    kind: ref(ENUM_IDS.tripKind),
    tripId: nonEmptyString(),
    lineId: nonEmptyString(),
  },
  ['userId', 'listId', 'kind', 'tripId', 'lineId']
);

// The list room's "read the trips again" (section 6). One field, so it cannot
// leak a basket and cannot drift from the read.
const listTripsChangedEvent = object(
  LIST_SCHEMA_IDS.listTripsChangedEvent,
  { listId: nonEmptyString() },
  ['listId']
);

const listTripsRequest = object(
  LIST_SCHEMA_IDS.listTripsRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
  },
  ['userId', 'listId']
);
const listTripRowsRequest = object(
  LIST_SCHEMA_IDS.listTripRowsRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    kind: ref(ENUM_IDS.tripKind),
    tripId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
  },
  ['userId', 'listId', 'kind', 'tripId']
);

// A line at zero offering to come back (plan 0123, section 5). The trip counts
// are always null since plan 0301, and stay for older clients.
const lineSuggestionView = object(
  LIST_SCHEMA_IDS.lineSuggestionView,
  {
    lineId: nonEmptyString(),
    reason: ref(ENUM_IDS.lineSuggestionReason),
    periodDays: { type: ['integer', 'null'], minimum: 1 },
    chosen: boolean(),
    daysSinceBought: integer(),
    tripsWith: { type: ['integer', 'null'], minimum: 0 },
    tripsSeen: { type: ['integer', 'null'], minimum: 0 },
    quantity: integer({ minimum: 1 }),
  },
  [
    'lineId',
    'reason',
    'periodDays',
    'chosen',
    'daysSinceBought',
    'tripsWith',
    'tripsSeen',
    'quantity',
  ]
);

// Not `paginated`: no cursor and no ceiling, every due line (plan 0125).
const lineSuggestionPage = object(
  LIST_SCHEMA_IDS.lineSuggestionPage,
  {
    items: array(ref(LIST_SCHEMA_IDS.lineSuggestionView)),
  },
  ['items']
);

const listSuggestionsRequest = object(
  LIST_SCHEMA_IDS.listSuggestionsRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
  },
  ['userId', 'listId']
);

// What the app calculated for one line (plan 0301, section 4).
const lineReminderView = object(
  LIST_SCHEMA_IDS.lineReminderView,
  {
    lineId: nonEmptyString(),
    calculatedDays: { type: ['integer', 'null'], minimum: 1 },
    calculatedAmount: { type: ['integer', 'null'], minimum: 1 },
    purchases: integer({ minimum: 0 }),
    daysSinceBought: { type: ['integer', 'null'] },
    stopped: boolean(),
  },
  [
    'lineId',
    'calculatedDays',
    'calculatedAmount',
    'purchases',
    'daysSinceBought',
    'stopped',
  ]
);

const getLineReminderRequest = object(
  LIST_SCHEMA_IDS.getLineReminderRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    lineId: nonEmptyString(),
  },
  ['userId', 'listId', 'lineId']
);

const reorderRequest = object(
  LIST_SCHEMA_IDS.reorderRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    orderedLineIds: array(nonEmptyString()),
  },
  ['userId', 'listId', 'orderedLineIds']
);
const deleteLineRequest = object(
  LIST_SCHEMA_IDS.deleteLineRequest,
  { userId: nonEmptyString(), lineId: nonEmptyString() },
  ['userId', 'lineId']
);
const listLinesRequest = object(
  LIST_SCHEMA_IDS.listLinesRequest,
  {
    userId: nonEmptyString(),
    listId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId', 'listId']
);
const addCommentRequest = object(
  LIST_SCHEMA_IDS.addCommentRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    body: nonEmptyString(),
  },
  ['userId', 'lineId', 'body']
);
const listCommentsRequest = object(
  LIST_SCHEMA_IDS.listCommentsRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId', 'lineId']
);

// No `body`: the transcript arrives later, through `comment.setTranscription`,
// and a comment with no body is a valid comment in the meantime (plan 0045,
// section 4).
const addVoiceCommentRequest = object(
  LIST_SCHEMA_IDS.addVoiceCommentRequest,
  {
    userId: nonEmptyString(),
    lineId: nonEmptyString(),
    audio: nonEmptyString(),
    contentType: nonEmptyString(),
    durationSeconds: { type: ['number', 'null'] },
  },
  ['userId', 'lineId', 'audio', 'contentType']
);
const getCommentAudioRequest = object(
  LIST_SCHEMA_IDS.getCommentAudioRequest,
  { userId: nonEmptyString(), commentId: nonEmptyString() },
  ['userId', 'commentId']
);
const setCommentTranscriptionRequest = object(
  LIST_SCHEMA_IDS.setCommentTranscriptionRequest,
  {
    userId: nonEmptyString(),
    commentId: nonEmptyString(),
    body: string(),
    transcription: ref(ENUM_IDS.commentTranscription),
  },
  ['userId', 'commentId', 'body', 'transcription']
);

export const listSchemas: JsonSchema[] = [
  listCounts,
  listView,
  listAccessEntry,
  listAccessView,
  lineView,
  updateLineResult,
  extraBuyer,
  absorbedExtra,
  addLineQuantityResult,
  countLineExtraResult,
  addLineResult,
  addLineResultList,
  lineClaimRef,
  lineClaimChangedEvent,
  settlementPaid,
  settlePick,
  lineSettlementView,
  lineSettlementHistoryView,
  lineSettlementResult,
  commentRecording,
  commentView,
  commentAudioView,
  listPage,
  linePage,
  lineSettlementPage,
  commentPage,
  createListRequest,
  setAccessRequest,
  getAccessRequest,
  updateListRequest,
  listIdRequest,
  listListsRequest,
  addLineRequest,
  addLinesItem,
  addLinesRequest,
  addLineQuantityRequest,
  countLineExtraRequest,
  updateLineRequest,
  mergeLinesRequest,
  setApprovalRequest,
  settleLineRequest,
  settlePickRequest,
  pieceEstimate,
  lineReminder,
  productSizing,
  lineSettlementsRequest,
  itemSettlementsRequest,
  listHoldingItemView,
  listsHoldingItemRequest,
  listsHoldingItemResult,
  itemLineView,
  listWithItemLinesView,
  listsWithItemLinesRequest,
  listsWithItemLinesResult,
  tripView,
  tripPage,
  tripRowView,
  tripRowPage,
  listTripsChangedEvent,
  listTripsRequest,
  listTripRowsRequest,
  tripBuyShopView,
  tripBuyView,
  tripAskChangeView,
  tripLineView,
  getTripLineRequest,
  lineSuggestionView,
  lineSuggestionPage,
  listSuggestionsRequest,
  lineReminderView,
  getLineReminderRequest,
  reorderRequest,
  deleteLineRequest,
  listLinesRequest,
  addCommentRequest,
  listCommentsRequest,
  addVoiceCommentRequest,
  getCommentAudioRequest,
  setCommentTranscriptionRequest,
];

export const listMessageContracts: Record<
  string,
  { request: string; response: string }
> = {
  [LIST_PATTERNS.create]: {
    request: LIST_SCHEMA_IDS.createListRequest,
    response: LIST_SCHEMA_IDS.listView,
  },
  [LIST_PATTERNS.setAccess]: {
    request: LIST_SCHEMA_IDS.setAccessRequest,
    response: COMMON_IDS.listIdResult,
  },
  [LIST_PATTERNS.getAccess]: {
    request: LIST_SCHEMA_IDS.getAccessRequest,
    response: LIST_SCHEMA_IDS.listAccessView,
  },
  [LIST_PATTERNS.update]: {
    request: LIST_SCHEMA_IDS.updateListRequest,
    response: LIST_SCHEMA_IDS.listView,
  },
  [LIST_PATTERNS.delete]: {
    request: LIST_SCHEMA_IDS.listIdRequest,
    response: COMMON_IDS.idResult,
  },
  [LIST_PATTERNS.list]: {
    request: LIST_SCHEMA_IDS.listListsRequest,
    response: LIST_SCHEMA_IDS.listPage,
  },
  [LIST_PATTERNS.holdingItem]: {
    request: LIST_SCHEMA_IDS.listsHoldingItemRequest,
    response: LIST_SCHEMA_IDS.listsHoldingItemResult,
  },
  [LIST_PATTERNS.linesHoldingItem]: {
    request: LIST_SCHEMA_IDS.listsWithItemLinesRequest,
    response: LIST_SCHEMA_IDS.listsWithItemLinesResult,
  },
  [LIST_PATTERNS.trips]: {
    request: LIST_SCHEMA_IDS.listTripsRequest,
    response: LIST_SCHEMA_IDS.tripPage,
  },
  [LIST_PATTERNS.tripRows]: {
    request: LIST_SCHEMA_IDS.listTripRowsRequest,
    response: LIST_SCHEMA_IDS.tripRowPage,
  },
  [LIST_PATTERNS.tripLine]: {
    request: LIST_SCHEMA_IDS.getTripLineRequest,
    response: LIST_SCHEMA_IDS.tripLineView,
  },
  [LIST_PATTERNS.suggestions]: {
    request: LIST_SCHEMA_IDS.listSuggestionsRequest,
    response: LIST_SCHEMA_IDS.lineSuggestionPage,
  },
  [LIST_PATTERNS.lineReminder]: {
    request: LIST_SCHEMA_IDS.getLineReminderRequest,
    response: LIST_SCHEMA_IDS.lineReminderView,
  },
  [LINE_PATTERNS.add]: {
    request: LIST_SCHEMA_IDS.addLineRequest,
    response: LIST_SCHEMA_IDS.addLineResult,
  },
  [LINE_PATTERNS.addMany]: {
    request: LIST_SCHEMA_IDS.addLinesRequest,
    response: LIST_SCHEMA_IDS.addLineResultList,
  },
  [LINE_PATTERNS.update]: {
    request: LIST_SCHEMA_IDS.updateLineRequest,
    response: LIST_SCHEMA_IDS.updateLineResult,
  },
  [LINE_PATTERNS.merge]: {
    request: LIST_SCHEMA_IDS.mergeLinesRequest,
    response: LIST_SCHEMA_IDS.updateLineResult,
  },
  [LINE_PATTERNS.addQuantity]: {
    request: LIST_SCHEMA_IDS.addLineQuantityRequest,
    response: LIST_SCHEMA_IDS.addLineQuantityResult,
  },
  [LINE_PATTERNS.countExtra]: {
    request: LIST_SCHEMA_IDS.countLineExtraRequest,
    response: LIST_SCHEMA_IDS.countLineExtraResult,
  },
  [LINE_PATTERNS.setApproval]: {
    request: LIST_SCHEMA_IDS.setApprovalRequest,
    response: LIST_SCHEMA_IDS.lineView,
  },
  [LINE_PATTERNS.settle]: {
    request: LIST_SCHEMA_IDS.settleLineRequest,
    response: LIST_SCHEMA_IDS.lineSettlementResult,
  },
  [LINE_PATTERNS.settlePick]: {
    request: LIST_SCHEMA_IDS.settlePickRequest,
    response: LIST_SCHEMA_IDS.settlePick,
  },
  [LINE_PATTERNS.settlements]: {
    request: LIST_SCHEMA_IDS.lineSettlementsRequest,
    response: LIST_SCHEMA_IDS.lineSettlementPage,
  },
  [LINE_PATTERNS.itemSettlements]: {
    request: LIST_SCHEMA_IDS.itemSettlementsRequest,
    response: LIST_SCHEMA_IDS.lineSettlementPage,
  },
  [LINE_PATTERNS.reorder]: {
    request: LIST_SCHEMA_IDS.reorderRequest,
    response: COMMON_IDS.listIdResult,
  },
  [LINE_PATTERNS.delete]: {
    request: LIST_SCHEMA_IDS.deleteLineRequest,
    response: COMMON_IDS.idResult,
  },
  [LINE_PATTERNS.list]: {
    request: LIST_SCHEMA_IDS.listLinesRequest,
    response: LIST_SCHEMA_IDS.linePage,
  },
  [COMMENT_PATTERNS.add]: {
    request: LIST_SCHEMA_IDS.addCommentRequest,
    response: LIST_SCHEMA_IDS.commentView,
  },
  [COMMENT_PATTERNS.list]: {
    request: LIST_SCHEMA_IDS.listCommentsRequest,
    response: LIST_SCHEMA_IDS.commentPage,
  },
  [COMMENT_PATTERNS.addVoice]: {
    request: LIST_SCHEMA_IDS.addVoiceCommentRequest,
    response: LIST_SCHEMA_IDS.commentView,
  },
  [COMMENT_PATTERNS.getAudio]: {
    request: LIST_SCHEMA_IDS.getCommentAudioRequest,
    response: LIST_SCHEMA_IDS.commentAudioView,
  },
  [COMMENT_PATTERNS.setTranscription]: {
    request: LIST_SCHEMA_IDS.setCommentTranscriptionRequest,
    response: LIST_SCHEMA_IDS.commentView,
  },
};
