import { Injectable } from '@angular/core';
import {
  ADD_CHOICE_MAX,
  addAmount,
  basketEntryPatchOf,
  isOpenBasket,
  LINE_QUANTITY_MAX,
  LINK_VISIT_HOURS,
  renameMeets,
  rowCategoryOf,
  type AbsorbedExtra,
  type Basket,
  type BasketAddLineRequest,
  type BasketBuyForListRequest,
  type BasketChange,
  type BasketChangeActor,
  type BasketChangeKind,
  type BasketChangeMark,
  type BasketChangeOrigin,
  type BasketChangePage,
  type BasketCommentListRef,
  type BasketCountExtraRequest,
  type BasketDemandRequest,
  type BasketEntryAct,
  type BasketLinkPreview,
  type BasketListRef,
  type BasketListsEmptyReason,
  type BasketMarks,
  type BasketParticipant,
  type BasketPriceScope,
  type BasketProduct,
  type BasketProductAtShop,
  type BasketProductChangeRequest,
  type BasketProductList,
  type BasketProductLists,
  type BasketProgress,
  type BasketRenameRequest,
  type BasketRevertRequest,
  type BasketRow,
  type BasketRowEntry,
  type BasketRowNote,
  type BasketRowResult,
  type BasketRowState,
  type BasketRowTarget,
  type BasketSession,
  type BasketSettleRequest,
  type BasketShareLink,
  type CatalogSuggestion,
  type ErrorCode,
  type LineApprovalStatus,
  type LineUnit,
  type LiveBasketSummary,
  type ProductOffer,
} from '@portfolio/velista/models';
import { Subject } from 'rxjs';
import { CatalogMemory } from '../catalog/catalog-memory';
import { MEMORY_CATEGORIES, memoryCategory } from '../catalog/category-memory';
import { GatewayError } from '../errors';
import type { BasketChangeContext } from '../mapping/basket-change-mappers';
import type { RealtimeEvent } from '../realtime/realtime-events';
import { memorySectionIdsAt } from '../shops/shop-sections-memory';
import type { BasketServiceI } from './basket-service';

/** The one link this fake knows. Anything else is dead, like most links are. */
const LIVE_SECRET = '9f2k4tqvb1xz8mq7';

/**
 * The accents `normalizeContent` strips, as the range U+0300 to U+036F.
 *
 * Built from code points rather than written as a literal, because a literal
 * would hold the combining marks themselves and they are invisible: a checkout,
 * an editor or a patch that dropped one would leave a regular expression that
 * still compiles and quietly matches the wrong thing.
 */
const COMBINING_MARKS = new RegExp(
  `[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`,
  'g'
);

/**
 * A product set as one comparable string, whatever order it was given in. Empty
 * for free text. It stands in for the digest the server compares.
 */
function productSetKey(itemIds: readonly string[]): string {
  return [...new Set(itemIds)].sort().join(',');
}

/**
 * A line's words as the merge rule compares them, which is the server's
 * `normalizeContent` (backend `0091`).
 *
 * Copied rather than imported, because the only home for it is a Nest service in
 * core: importing it would put a backend edge into an Angular library. Four
 * transformations and no cleverness, so the copy is cheap to keep honest.
 */
function normalizeContent(content: string): string {
  return content
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLocaleLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

/** The basket every read here is about. */
const BASKET_ID = 'basket-saturday';

/**
 * The caller's own permanent basket (velista `0091`).
 *
 * A second id rather than the same one, because the two are two baskets on the
 * server and a fake that answered one id for both would let a screen pass while
 * addressing the wrong one.
 */
const LIVE_BASKET_ID = 'basket-live';

/**
 * The two scopes the mock prices against, which are two chains.
 *
 * Two rather than one since velista `0078`: a screen that shows one shop's prices
 * and says where a product is cheaper cannot be looked at against a basket priced
 * at a single shop. Mercadona carries two locations and Dia one, which is also
 * what makes the shop picker worth opening in this mode.
 */
const SCOPE_MERCADONA = 'scope-mercadona-cordoba';
const SCOPE_DIA = 'scope-dia-cordoba';

/**
 * A price on a product, for the row and the price mark to have something to
 * compare.
 *
 * The first option on the milk row is Hacendado, which is **not** the cheapest
 * here on purpose: the row's whole point is showing that the default was chosen
 * by insertion order and a cheaper option exists (velista `0062`, section 5.2).
 * The third milk carries no price, which is the mix section 5.3 draws, and the
 * eggs are priced so the row caption has a number on it.
 */
const offer = (
  price: number,
  unitPrice: number | null,
  unitPriceLabel: string | null,
  priceScopeId: string = SCOPE_MERCADONA
): ProductOffer => ({
  price,
  currency: 'EUR',
  unitPrice,
  unitPriceLabel,
  comparablePrice: null,
  comparableBasis: null,
  piecePrice: null,
  observedAt: new Date('2026-09-01T06:00:00.000Z'),
  sourceKind: 'OFFICIAL_WEB',
  stale: false,
  priceScopeId,
});

/**
 * Every scope's offer, cheapest first, and the cheapest of them again.
 *
 * The pair backend `0109` answers with, built here out of one list so the two
 * cannot disagree: `offer` is the first entry by construction rather than a
 * second literal somebody has to keep in step with the first.
 */
const priced = (
  ...offers: readonly ProductOffer[]
): Pick<BasketProduct, 'offer' | 'offers'> => {
  const sorted = [...offers].sort(
    (left, right) => (left.price ?? Infinity) - (right.price ?? Infinity)
  );
  return { offer: sorted[0] ?? null, offers: sorted };
};

const PRODUCTS: readonly BasketProduct[] = [
  {
    id: 'item-milk-hacendado',
    quantityStep: null,
    name: {
      en: 'Hacendado whole milk, 1 L',
      es: 'Leche entera Hacendado, 1 L',
    },
    brand: 'Hacendado',
    productGroupId: 'group-milk',
    size: 1,
    unit: 'LITER',
    // Dearer at Dia, so the Mercadona view draws no mark and the Dia view does.
    ...priced(
      offer(0.95, 0.95, 'EUR/L'),
      offer(1.05, 1.05, 'EUR/L', SCOPE_DIA)
    ),
    atShop: null,
    imageUrl: null,
    categories: [memoryCategory('milk')],
    sectionIds: null,
    approxWeight: null,
    packCount: null,
    pieceCount: null,
  },
  {
    id: 'item-milk-pascual',
    quantityStep: null,
    name: { en: 'Pascual whole milk, 1 L', es: 'Leche entera Pascual, 1 L' },
    brand: 'Pascual',
    productGroupId: 'group-milk',
    size: 1,
    unit: 'LITER',
    // Cheaper at Dia, which is the "cheaper elsewhere" mark on the Mercadona view.
    ...priced(
      offer(0.89, 0.89, 'EUR/L'),
      offer(0.79, 0.79, 'EUR/L', SCOPE_DIA)
    ),
    atShop: null,
    imageUrl: null,
    categories: [memoryCategory('milk')],
    sectionIds: null,
    approxWeight: null,
    packCount: null,
    pieceCount: null,
  },
  {
    id: 'item-milk-central',
    quantityStep: null,
    name: {
      en: 'Central Lechera whole milk, 1 L',
      es: 'Leche entera Central Lechera, 1 L',
    },
    brand: 'Central Lechera Asturiana',
    productGroupId: 'group-milk',
    size: 1,
    unit: 'LITER',
    // Priced nowhere, which is `0062` section 5.3's unpriced option among priced ones.
    ...priced(),
    atShop: null,
    imageUrl: null,
    categories: [memoryCategory('milk')],
    sectionIds: null,
    approxWeight: null,
    packCount: null,
    pieceCount: null,
  },
  {
    id: 'item-eggs',
    quantityStep: null,
    name: { en: 'Free range eggs, 12', es: 'Huevos camperos, 12' },
    brand: 'Hacendado',
    productGroupId: 'group-eggs',
    size: 12,
    unit: 'UNIT',
    // Mercadona alone, so the Dia view sinks this row and says where it is sold.
    ...priced(offer(2.85, 0.24, 'EUR/ud')),
    atShop: null,
    imageUrl: null,
    categories: [memoryCategory('eggs')],
    sectionIds: null,
    approxWeight: null,
    packCount: null,
    pieceCount: null,
  },
];

/**
 * One product at the scope a shop is priced at (velista `0102`).
 *
 * The price that scope quotes and nothing about availability: this fake stores no
 * shop's shelf, and unknown is what most real shops answer too.
 */
function atShopOf(
  product: BasketProduct,
  scope: BasketPriceScope
): BasketProductAtShop {
  const here = product.offers.find(
    (candidate) => candidate.priceScopeId === scope.priceScopeId
  );
  const price = here?.price ?? null;
  return {
    priceScopeId: price === null ? null : scope.priceScopeId,
    price,
    currency: price === null ? null : (here?.currency ?? null),
    available: null,
  };
}

/** The scopes those offers name, with their shops for a reader served them. */
const SCOPES: readonly BasketPriceScope[] = [
  {
    priceScopeId: SCOPE_MERCADONA,
    quotesBasket: true,
    supermarketId: 'chain-mercadona',
    logoUrl: null,
    supermarketName: { en: 'Mercadona', es: 'Mercadona' },
    locations: [
      {
        id: 'loc-tejares',
        label: null,
        address: 'Ronda de los Tejares 32',
        city: 'Córdoba',
        postalCode: '14008',
        sections: [],
      },
      {
        id: 'loc-barcelona',
        label: null,
        address: 'Avenida de Barcelona 4',
        city: 'Córdoba',
        postalCode: '14001',
        sections: [],
      },
    ],
  },
  {
    priceScopeId: SCOPE_DIA,
    quotesBasket: true,
    supermarketId: 'chain-dia',
    logoUrl: null,
    supermarketName: { en: 'Dia', es: 'Dia' },
    locations: [
      {
        id: 'loc-dia-victoria',
        label: null,
        address: 'Paseo de la Victoria 21',
        city: 'Córdoba',
        postalCode: '14004',
        sections: [],
      },
    ],
  },
];

/**
 * The lists this fake holds, named.
 *
 * One table rather than names repeated wherever a list appears, because the
 * heading of a section and the caption on an entry have to agree about what a
 * list is called.
 */
const LISTS: readonly BasketListRef[] = [
  {
    listId: 'list-weekly',
    name: 'Weekly shop',
    zoneId: 'zone-flat',
    zoneName: 'Flat 3B',
  },
  {
    listId: 'list-groceries',
    name: 'Groceries',
    zoneId: 'zone-parents',
    zoneName: 'Parents’ house',
  },
];

/**
 * The lists this basket covers but the reader is **not** served.
 *
 * It exists so the "Other lists" heading and the unplaceable entry are reachable
 * without a second fake: a basket whose every entry could be named would let a
 * screen ship that has never drawn the one caption it cannot put a name on.
 */
const UNSERVED_LIST_ID = 'list-office';

/**
 * The unserved list, as a list the reader reads and does not write (backend
 * `0281`), for {@link BasketMemory.readsUnservedList}.
 */
const READ_ONLY_LIST: BasketCommentListRef = {
  listId: UNSERVED_LIST_ID,
  name: 'Office',
  zoneId: 'zone-office',
  zoneName: 'Office',
  canComment: false,
};

/**
 * How long a skip stands before the row is ordinary again (backend `0137`).
 *
 * Twelve hours, by the **server's** clock. It is here because this class stands
 * in for the server; nothing above it counts hours, and the note the row carries
 * afterwards is a field the server sets rather than a deadline a screen watches.
 */
const SKIP_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * How long a link accepts joins, and how long a visit it let in lasts (backend
 * `0140`).
 *
 * By the **server's** clock, like {@link SKIP_WINDOW_MS}, which is why this
 * class holds the number and multiplies it out rather than a screen doing so.
 * The same count of hours as {@link LINK_VISIT_HOURS}, expressed in the units
 * this file works in.
 */
const LINK_VISIT_MS = LINK_VISIT_HOURS * 60 * 60 * 1000;

/**
 * How long a purchase made through another basket keeps its row here (backend
 * `0188`): six hours, which is the server's `PURCHASE_SESSION_GAP_MS`.
 *
 * By the **server's** clock, like {@link SKIP_WINDOW_MS}. This class holds the
 * number because it stands in for the server, and nothing above it counts hours:
 * the row leaves when a read no longer holds it.
 */
const ELSEWHERE_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * The account that owns the other basket a buy goes through by default. On no
 * participant row of this basket, so the changes sheet names them from the
 * zone's members, or says "someone".
 */
const OTHER_OWNER_USER_ID = 'u-lucia';

/** A moment {@link LINK_VISIT_MS} after another, which is every expiry here. */
function visitEnd(from: Date): Date {
  return new Date(from.getTime() + LINK_VISIT_MS);
}

const OWNER: BasketParticipant = {
  id: 'p-owner',
  kind: 'OWNER',
  displayName: 'Ana',
  username: 'ana',
  guestNumber: null,
  userId: 'u-ana',
  joinedAt: new Date('2026-09-01T08:00:00.000Z'),
  lastSeenAt: new Date('2026-09-01T10:30:00.000Z'),
  shareLinkId: null,
  // The owner's visit never ends: they arrived by owning the basket rather than
  // by a link (backend `0140`, section 4).
  expiresAt: null,
};

const REGISTERED: BasketParticipant = {
  id: 'p-marc',
  kind: 'REGISTERED',
  displayName: 'Marc',
  username: 'marc',
  guestNumber: null,
  userId: 'u-marc',
  joinedAt: new Date('2026-09-01T10:05:00.000Z'),
  lastSeenAt: new Date('2026-09-01T10:31:00.000Z'),
  shareLinkId: 'link-1',
  // A signed in person a link let in, so their time runs out like a guest's.
  // Seeded rather than null on purpose: this is the row the owner is offered
  // "Keep on this list" over, and a fake with no visitor in it would ship a
  // control nobody had seen drawn.
  expiresAt: visitEnd(new Date('2026-09-01T10:05:00.000Z')),
};

const GUEST: BasketParticipant = {
  id: 'p-guest-2',
  kind: 'GUEST',
  displayName: null,
  // No account, so no username. `Guest 2` is what the screen calls them.
  username: null,
  guestNumber: 2,
  userId: null,
  joinedAt: new Date('2026-09-01T10:41:00.000Z'),
  lastSeenAt: new Date('2026-09-01T10:42:00.000Z'),
  shareLinkId: 'link-1',
  expiresAt: visitEnd(new Date('2026-09-01T10:41:00.000Z')),
};

/**
 * One covered list line, which is what this fake actually stores.
 *
 * The whole point of the rewrite: backend `0136` deleted the basket's own line
 * table, so a basket is a rule saying which lists it covers and the rows are read
 * out of those lists on every request. A fake that stored rows would let a screen
 * ship against a shape the server no longer serves.
 */
interface StoredLine {
  readonly id: string;
  readonly listId: string;
  content: string;
  /** What the household asks for now, which is the entry's `left`. */
  quantity: number;
  /** What `quantity` counts (velista `0182`). Absent is a count. */
  unit?: LineUnit;
  /** The products this line names, first one first. */
  itemIds: readonly string[];
  /**
   * Where the line stands on its list. Absent is where it was made: the array is
   * oldest first and a new line goes last, as on a list.
   */
  position?: number;
  /** The favourite of the line (backend `0199`), or null. */
  favoriteItemId?: string | null;
  /** Whether the household has agreed to it yet. */
  approved: boolean;
  /** Whether the basket's owner may change what this list asks for. */
  demandEditable: boolean;
  /** The line's preferred chain (velista `0135`). Absent is any. */
  preferredSupermarketId?: string | null;
  /** How many comments the line has (backend `0281`). Absent is none. */
  comments?: number;
  /** The category the line stores (backend `0298`). Absent is none. */
  categoryId?: string | null;
  /** Set when the line leaves the coverage, which is what makes a row `REMOVED`. */
  deleted: boolean;
  /**
   * When this basket last put the line off for now, or null (backend `0137`).
   *
   * On the line and not on the row, because the server keeps it per line and a
   * row is a group read out of lines on every request. Within the window the row
   * is `SKIPPED`; past it the row is ordinary again and carries the note.
   */
  skippedAt: Date | null;
}

/**
 * One change to a covered list, as backend `0138` records it.
 *
 * Keyed by the **line** and never by the basket, exactly as the server's table
 * is: one write to a list serves every basket that covers it. What a basket
 * contributes is the coverage the change is read through, which is why the read
 * below resolves a line id into a row key and the record does not store one.
 */
interface StoredChange {
  readonly id: string;
  readonly kind: BasketChangeKind;
  /** The line it is about. Resolved to a row key on every read. */
  readonly lineId: string;
  readonly contentBefore: string | null;
  readonly contentAfter: string | null;
  readonly quantityBefore: number | null;
  readonly quantityAfter: number | null;
  readonly approvalBefore: LineApprovalStatus | null;
  readonly approvalAfter: LineApprovalStatus | null;
  /** Absent for a change that moved no category, which the read answers as null. */
  readonly categoryIdBefore?: string | null;
  readonly categoryIdAfter?: string | null;
  /** Served only where the reader holds `WRITE`, which {@link servesLists} decides. */
  readonly listId: string | null;
  /** A participant of this basket, or null for somebody this reader may not know. */
  readonly actorParticipantId: string | null;
  /**
   * The account behind a buy made outside this basket (backend `0203`), served
   * only beside a list the reader was served, as the gateway serves it.
   */
  readonly actorUserId?: string | null;
  /** Where a buy came from, for the two kinds of a buy. */
  readonly origin?: ElsewhereOrigin;
  /**
   * A `MERGED`: the line that stayed, whether the one that went was in the basket, and
   * what the line that stayed was just before it (backend `0297`, D9): its side, whether
   * it held a product, and whether the merge gave it its first one.
   */
  readonly merge?: {
    readonly into: string;
    readonly wasInBasket: boolean;
    readonly stood: LineSide;
    readonly heldProduct: boolean;
    readonly gaveProduct: boolean;
  };
  readonly at: Date;
}

/** Whether a line holds no product and counts in this unit. */
function isTypedIn(line: StoredLine, unit: LineUnit): boolean {
  return line.itemIds.length === 0 && (line.unit ?? 'UNIT') === unit;
}

/** What the merge key of a line with no product is made of. */
type LineIdentity = Pick<StoredLine, 'content' | 'categoryId'>;

/** Whether a change moved the category. Null is also "no category". */
function movedCategory(change: StoredChange): boolean {
  return (change.categoryIdBefore ?? null) !== (change.categoryIdAfter ?? null);
}

/**
 * Whether a change renamed its line or moved its category (backend `0298`). Asked of
 * what it recorded and not of its kind, which names only the strongest thing that
 * moved: a category edit that also moves the amount is a `QUANTITY_CHANGED`.
 */
function editsIdentity(change: StoredChange): boolean {
  return (
    change.kind !== 'ADDED' &&
    change.kind !== 'DELETED' &&
    change.kind !== 'MERGED' &&
    (change.contentBefore !== null || movedCategory(change))
  );
}

/** What a line was on one side of a change. */
interface LineSide extends LineIdentity {
  readonly inBasket: boolean;
}

/**
 * One standing act of this basket on one line.
 *
 * A settlement and not a number on the line, because that is what the server
 * keeps: `bought` is a **sum** over the standing `BOUGHT` rows, and a close is a
 * row of its own that holds no units. Modelling it any other way would make a
 * revert impossible to write honestly.
 */
interface Settlement {
  readonly id: number;
  readonly lineId: string;
  readonly outcome: 'BOUGHT' | 'NOT_AVAILABLE';
  /** Zero on a close, which buys nothing. */
  readonly quantity: number;
  /**
   * How many of {@link quantity} lowered the line (backend `0274`): the units
   * that met what the list asked. Absent is all of them, as the migration made
   * every buy before that plan.
   */
  applied?: number;
  readonly by: string;
  readonly at: Date;
  /**
   * The scope the settle named (velista `0095`, section 6). The real gateway reads a
   * price there; this twin keeps the scope so a spec can see what was sent.
   */
  readonly priceScopeId?: string;
  /**
   * The product the buy names (backend `0201`, section 4). The newest standing
   * buy of a line with one is what the line counts as for the rest of the trip.
   */
  readonly itemId?: string;
  reverted: boolean;
}

/**
 * Where a buy made outside this basket came from (backend `0203`, section 5):
 * another basket, and the account that owns it, or the zone's list page. The
 * buyer is the account that bought, or null for a guest.
 */
export type ElsewhereOrigin =
  | {
      readonly kind: 'ANOTHER_BASKET';
      readonly ownerUserId: string | null;
      readonly buyerUserId: string | null;
    }
  | { readonly kind: 'LIST'; readonly buyerUserId: string | null };

/**
 * A purchase of one covered line made through **another** basket, or through
 * none (backend `0188`).
 *
 * It names no basket, because the server serves none. Whether it went through a
 * basket at all is the note of the row (backend `0203`, section 3), and who made
 * it is told by the change the buy wrote, never by the row.
 */
interface ElsewherePurchase {
  readonly lineId: string;
  quantity: number;
  readonly through: ElsewhereOrigin['kind'];
  readonly at: Date;
}

/**
 * A shared basket, in memory, for development and for specs (rule D5's fixture
 * half).
 *
 * ## What it models that a kinder fake would not
 *
 * A fake that is more permissive than the server lets a bug through, so this one
 * keeps the rules the screen's correctness actually rests on:
 *
 * - **A basket stores no rows.** It holds lists with lines and the settlements
 *   this basket wrote, and {@link _rows} derives the rows on every read by the
 *   table of backend `0130` section 4, in that order. It is the one place in this
 *   scope allowed to do that arithmetic, because it stands in for the server.
 * - **The reader decides what comes back.** {@link servesLists} is a knob, and
 *   when it is false the answer genuinely carries no list refs, so every entry is
 *   unplaceable. A page that named a list anyway would render correctly against a
 *   kinder fake and leak on the real one.
 * - **Every write names the number it started from.** A `from` that no longer
 *   matches is refused with `stale_quantity` rather than applied to a number that
 *   moved underneath it.
 * - **A settle is not capped at what the row asks for.** Buying three of a row
 *   that says two records three, which is what backend `0136` does and what the
 *   explicit quantity on every `BOUGHT` exists for.
 *
 * ## What it does not model
 *
 * Revocation, which needs a second actor, and the participant credential, which
 * is `BasketApi`'s business and not this interface's: no method here takes one.
 */
@Injectable()
export class BasketMemory implements BasketServiceI {
  /**
   * Whether the reader is served the covered lists' names.
   *
   * Public and mutable so a spec, or a developer poking at the screen, can look at
   * the guest's view and the owner's without a second fake. It replaced the old
   * all or nothing flag, one for the whole basket, for a question that is now per
   * entry.
   */
  servesLists = true;

  /** Who this fake answers as. */
  me: BasketParticipant = OWNER;

  /**
   * Where this basket has got to, so a developer can look at a finished one.
   *
   * Public and mutable for {@link servesLists}'s reason: the screen draws no
   * controls over a finished basket, and that branch is otherwise unreachable
   * without a second fake.
   */
  status = 'OPEN';

  /**
   * Whether the reader holds `DECIDE` or `MANAGE` on the served lists (backend
   * `0283`). True for the owner. False makes the reader a plain writer, whose
   * choice of a chain on an approved line would send it back for approval, so the
   * basket refuses it and the prices popover is read only.
   */
  managesLists = true;

  /**
   * Whether the reader reads the unserved list without writing it (backend
   * `0281`). False by default, which is the reader who cannot read it at all.
   */
  readsUnservedList = false;

  /**
   * What this fake believes the time is.
   *
   * A knob rather than `Date.now`, because the one thing a skip does that no
   * other write does is **expire**: twelve hours later the row is ordinary again
   * and carries a note saying when it was put off. A spec that could not move
   * the clock could only test the half of the feature that happens immediately.
   *
   * It is the server's clock and not the browser's, which is the rule the screen
   * follows too: nothing above this class counts hours.
   */
  now: () => Date = () => new Date();

  /** The catalog behind the composer's dropdown. See {@link suggest}. */
  private readonly _catalog = new CatalogMemory();

  /** How many settlements this fake has written, for their ids. */
  private _settlementId = 0;

  /**
   * The covered lines, oldest first.
   *
   * The order is the anchor rule: a row's anchor is its oldest entry, so the
   * first line of a merge key is the one whose id keys the row.
   */
  private _lines: StoredLine[] = [
    {
      id: 'zl-1',
      listId: 'list-weekly',
      content: 'Milk',
      quantity: 2,
      itemIds: [
        'item-milk-hacendado',
        'item-milk-pascual',
        'item-milk-central',
      ],
      approved: true,
      demandEditable: true,
      // So the comments part of the row draws a number (backend `0281`).
      comments: 2,
      deleted: false,
      skippedAt: null,
    },
    {
      id: 'zl-2',
      listId: 'list-groceries',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-hacendado'],
      // Waiting for the household to agree, so the row draws the caption and
      // stays buyable (backend `0130`, section 3).
      approved: false,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    },
    {
      id: 'zl-3',
      listId: 'list-weekly',
      content: 'Eggs',
      quantity: 10,
      itemIds: ['item-eggs'],
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    },
    {
      id: 'zl-4',
      listId: 'list-weekly',
      content: 'Sourdough loaf',
      quantity: 1,
      itemIds: [],
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    },
    {
      // A list the reader is not served, so this entry can be named by nobody and
      // lands under "Other lists". Its row is one the search and the filter both
      // have to keep.
      id: 'zl-5',
      listId: UNSERVED_LIST_ID,
      content: 'Eggs',
      quantity: 2,
      itemIds: ['item-eggs'],
      approved: true,
      // The owner of this basket cannot change what a list they do not write asks
      // for, which is the one field no client can compute.
      demandEditable: false,
      deleted: false,
      skippedAt: null,
    },
    {
      // A line that left its list while somebody was shopping, which is the one
      // way to get a `REMOVED` row (velista `0093`, section 4). Seeded rather
      // than left to a write, because no write on this surface deletes a list
      // line: it happens on the list page or on somebody else's phone, so the
      // screen could otherwise ship having never drawn the row.
      //
      // It counts toward no number. `_progress` already excludes the state, and
      // `countableBasketRows` is what keeps it out of the tools bar.
      id: 'zl-6',
      listId: 'list-weekly',
      content: 'Olive oil',
      quantity: 1,
      itemIds: [],
      approved: true,
      demandEditable: true,
      deleted: true,
      skippedAt: null,
    },
    {
      // A line somebody bought to zero through another basket (velista `0131`).
      // It asks for nothing and this basket bought none of it, and it is still a
      // row: `_elsewhere` below holds the purchase that keeps it. Seeded for the
      // reason the `REMOVED` row above is, because no write on this surface can
      // make one. It takes a second basket.
      id: 'zl-7',
      listId: 'list-weekly',
      content: 'Butter',
      quantity: 0,
      itemIds: [],
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    },
    {
      // A list that holds the eggs and asks for none (velista `0139`, section
      // 3). Not covered, so it is no entry of any row: a line at zero with no
      // buy is not a thing to buy. "Add it to another list" raises it.
      id: 'zl-8',
      listId: 'list-groceries',
      content: 'Huevos',
      quantity: 0,
      itemIds: ['item-eggs'],
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    },
  ];

  /**
   * What other baskets bought of the covered lines (backend `0188`).
   *
   * The butter is stamped when this fake is made rather than at a fixed date, so
   * the row is on screen whenever a developer opens the app: a fixed date would
   * be outside the six hours on every day but one.
   */
  private _elsewhere: ElsewherePurchase[] = [
    { lineId: 'zl-7', quantity: 1, through: 'ANOTHER_BASKET', at: new Date() },
  ];

  /**
   * Somebody buys units of one line outside this basket (velista `0131`, `0142`):
   * through another basket, or on the list page.
   *
   * A knob and not a part of `BasketServiceI`, for {@link servesLists}'s reason:
   * no route of this basket can do it, so a spec that needs the row calls this.
   * The list asks for that many fewer, never below zero, as it does after any
   * purchase, and the buy is a `BOUGHT` change of the line (backend `0203`,
   * section 1). A buy that moves no quantity writes no change.
   */
  buyElsewhere(
    lineId: string,
    quantity: number,
    origin: ElsewhereOrigin = {
      kind: 'ANOTHER_BASKET',
      ownerUserId: OTHER_OWNER_USER_ID,
      buyerUserId: OTHER_OWNER_USER_ID,
    }
  ): void {
    const line = this._lines.find((held) => held.id === lineId);
    if (line === undefined) {
      return;
    }
    const before = line.quantity;
    this._elsewhere.push({
      lineId,
      quantity,
      through: origin.kind,
      at: this.now(),
    });
    line.quantity = Math.max(0, line.quantity - quantity);
    this._moved(lineId);
    this._recordBuy('BOUGHT', line, before, origin);
    this._announce([lineId], true);
  }

  /**
   * The other basket takes back units it bought of one line (backend `0203`,
   * section 1): the list asks for them again, and the revert is a
   * `BUY_REVERTED` change. A knob for {@link buyElsewhere}'s reason.
   *
   * Only a buy through another basket can be taken back, because no route takes
   * back a buy made on the list page (backend `0203`, "What the build decided",
   * point 10).
   */
  revertElsewhere(
    lineId: string,
    quantity: number,
    origin: Extract<ElsewhereOrigin, { kind: 'ANOTHER_BASKET' }> = {
      kind: 'ANOTHER_BASKET',
      ownerUserId: OTHER_OWNER_USER_ID,
      buyerUserId: OTHER_OWNER_USER_ID,
    }
  ): void {
    const line = this._lines.find((held) => held.id === lineId);
    const purchase = [...this._elsewhere]
      .reverse()
      .find(
        (held) => held.lineId === lineId && held.through === 'ANOTHER_BASKET'
      );
    if (line === undefined || purchase === undefined) {
      return;
    }
    const units = Math.min(quantity, purchase.quantity);
    const before = line.quantity;
    purchase.quantity -= units;
    this._elsewhere = this._elsewhere.filter((held) => held.quantity > 0);
    line.quantity += units;
    this._moved(lineId);
    this._recordBuy('BUY_REVERTED', line, before, origin);
    this._announce([lineId], true);
  }

  /**
   * Somebody puts one line in a category on its line page, or takes it out (backend
   * `0297`), and with `quantity` sets what it asks for in the same edit. A knob for
   * {@link buyElsewhere}'s reason: it writes the `CATEGORY_CHANGED` change, or the
   * `QUANTITY_CHANGED` that carries both. The room hears the ids alone, because a
   * patch carries no category.
   */
  categorize(
    lineId: string,
    categoryId: string | null,
    quantity?: number
  ): void {
    const line = this._lines.find((held) => held.id === lineId);
    if (line === undefined) {
      return;
    }
    const before = line.categoryId ?? null;
    if (before === categoryId) {
      return;
    }
    const asked = line.quantity;
    const raised = quantity !== undefined && quantity !== asked;
    line.categoryId = categoryId;
    line.quantity = quantity ?? asked;
    this._moved(lineId);
    this._changes.unshift({
      id: `chg-category-${this._changes.length + 1}`,
      kind: raised ? 'QUANTITY_CHANGED' : 'CATEGORY_CHANGED',
      lineId,
      contentBefore: null,
      contentAfter: null,
      quantityBefore: raised ? asked : null,
      quantityAfter: raised ? line.quantity : null,
      approvalBefore: null,
      approvalAfter: null,
      categoryIdBefore: before,
      categoryIdAfter: categoryId,
      listId: line.listId,
      actorParticipantId: null,
      at: this.now(),
    });
    this._announce([lineId], true, false);
  }

  /**
   * One list gains a line with no product, in a category or in none, and answers its
   * id. A knob, because a typed add raises the line of its name, and a household gets
   * to two of one name on a list by other ways: an add that names a category, a
   * product taken off a line.
   */
  holdTyped(
    listId: string,
    content: string,
    categoryId: string | null
  ): string {
    const id = `typed-${this._lines.length + 1}`;
    this._lines.push({
      id,
      listId,
      content,
      quantity: 1,
      itemIds: [],
      categoryId,
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    });
    this._moved(id);
    this._announce([id], true, false);
    return id;
  }

  /** The names of the categories of the rows, as the gateway fills them. */
  private _categoryNames(
    rows: readonly BasketRow[]
  ): ReadonlyMap<string, string> {
    const names = new Map<string, string>();
    for (const { categoryId } of rows) {
      const name = MEMORY_CATEGORIES.find(
        (category) => category.id === categoryId
      )?.name.en;
      if (categoryId !== null && name !== undefined) {
        names.set(categoryId, name);
      }
    }
    return names;
  }

  /**
   * Somebody renames one line on its list page, and with `quantity` sets what it
   * asks for in the same edit. A knob for {@link buyElsewhere}'s reason: it writes
   * the `RENAMED` change, and a rename through this basket is the reader's own and
   * writes none.
   *
   * Onto the name of another line of the same list, category and unit it
   * merges the two, as a confirmed rename does, and the change is a `MERGED`.
   */
  renameOnList(lineId: string, content: string, quantity?: number): void {
    const line = this._lines.find((held) => held.id === lineId);
    if (line === undefined) {
      return;
    }
    const before = { content: line.content, quantity: line.quantity };
    const name = normalizeContent(content);
    const other =
      name === normalizeContent(before.content)
        ? undefined
        : this._lines.find(
            (held) =>
              held.id !== lineId &&
              !held.deleted &&
              held.listId === line.listId &&
              normalizeContent(held.content) === name &&
              (held.categoryId ?? null) === (line.categoryId ?? null) &&
              (held.unit ?? 'UNIT') === (line.unit ?? 'UNIT')
          );
    line.content = content;
    line.quantity = quantity ?? line.quantity;
    if (other !== undefined) {
      this._mergeRenamed(line, other, before);
      return;
    }
    this._moved(lineId);
    this._changes.unshift({
      id: `chg-rename-${this._changes.length + 1}`,
      kind: 'RENAMED',
      lineId,
      contentBefore: before.content,
      contentAfter: content,
      quantityBefore: quantity === undefined ? null : before.quantity,
      quantityAfter: quantity ?? null,
      approvalBefore: null,
      approvalAfter: null,
      listId: line.listId,
      actorParticipantId: null,
      at: this.now(),
    });
    this._announce([lineId], true, false);
  }

  /**
   * Fold a renamed line and the line that had its name into one (backend `0112`).
   *
   * The line that joined the list last stays, and an amount given to a line at zero
   * is a join. The change names the line that went, as it was before the edit,
   * and holds what the line that stays was then, which can be the renamed one.
   */
  private _mergeRenamed(
    renamed: StoredLine,
    other: StoredLine,
    before: { readonly content: string; readonly quantity: number }
  ): void {
    const joinedLast =
      (before.quantity === 0 && renamed.quantity > 0) ||
      this._lines.indexOf(renamed) > this._lines.indexOf(other);
    const [stays, goes] = joinedLast ? [renamed, other] : [other, renamed];
    const went = goes === renamed ? before : { ...other };
    const approvedBefore = goes.approved;
    const at = this.now();
    const wasInBasket = went.quantity > 0 || this._netBought(goes.id, at) > 0;
    const held = stays === renamed ? before : stays;
    const stood: LineSide = {
      content: held.content,
      // Only lines of one category meet here, so the merge never moves it.
      categoryId: stays.categoryId,
      inBasket: held.quantity > 0 || this._netBought(stays.id, at) > 0,
    };

    const heldProduct = stays.itemIds.length > 0;
    const gaveProduct = !heldProduct && goes.itemIds.length > 0;

    stays.quantity += goes.quantity;
    stays.approved = stays.approved || goes.approved;
    stays.itemIds = [...new Set([...stays.itemIds, ...goes.itemIds])];
    this._settlements = this._settlements.map((act) =>
      act.lineId === goes.id ? { ...act, lineId: stays.id } : act
    );
    this._elsewhere = this._elsewhere.map((buy) =>
      buy.lineId === goes.id ? { ...buy, lineId: stays.id } : buy
    );
    this._lines = this._lines.filter((held) => held !== goes);
    this._moved(stays.id);
    this._changes.unshift({
      id: `chg-merge-${this._changes.length + 1}`,
      kind: 'MERGED',
      lineId: goes.id,
      contentBefore: went.content,
      contentAfter: stays.content,
      quantityBefore: went.quantity,
      quantityAfter: stays.quantity,
      approvalBefore: approvedBefore ? 'APPROVED' : 'PENDING',
      approvalAfter: stays.approved ? 'APPROVED' : 'PENDING',
      categoryIdBefore: goes.categoryId ?? null,
      categoryIdAfter: stays.categoryId ?? null,
      merge: { into: stays.id, wasInBasket, stood, heldProduct, gaveProduct },
      listId: stays.listId,
      actorParticipantId: null,
      at,
    });
    this._announce([goes.id, stays.id], true, false);
  }

  /**
   * The buys of a line in the six hours up to a moment, less the ones taken back.
   * This basket's own buys write no change here, so they are read from its acts.
   */
  private _netBought(lineId: string, at: Date): number {
    const recent = (one: { readonly at: Date }) =>
      at.getTime() - one.at.getTime() <= ELSEWHERE_WINDOW_MS;
    const changes = this._changes.filter(
      (change) => change.lineId === lineId && recent(change)
    );
    const own = this._standing().filter(
      (act) => act.lineId === lineId && act.outcome === 'BOUGHT' && recent(act)
    );
    return (
      own.length +
      changes.filter((change) => change.kind === 'BOUGHT').length -
      changes.filter((change) => change.kind === 'BUY_REVERTED').length
    );
  }

  // --- The basket's room -----------------------------------------------------

  /**
   * What the server announces to this basket's room after a write (backend
   * `0204`; velista `0143`, section 7): `basket.linesChanged`, with the state of
   * each line for the writes that only move numbers, and the ids alone for the
   * rest. Nothing subscribes in the running app, where the room is a socket. A
   * spec hands these to the store as its socket would.
   */
  readonly events = new Subject<
    Extract<RealtimeEvent, { type: 'basket.linesChanged' }>
  >();

  /**
   * The patch of each named line as this basket reads it now, or the ids alone.
   * A line no row holds any more has no patch, which the client reads as a line
   * that left the basket.
   */
  private _announce(
    lineIds: readonly string[],
    marksMoved: boolean,
    withEntries = true
  ): void {
    const held = new Map(
      this._rows()
        .flatMap((row) => row.entries)
        .map((entry) => [entry.lineId, entry])
    );
    const entries = withEntries
      ? lineIds.flatMap((lineId) => {
          const entry = held.get(lineId);
          return entry === undefined ? [] : [basketEntryPatchOf(entry)];
        })
      : null;
    this.events.next({
      type: 'basket.linesChanged',
      lineIds: [...lineIds],
      entries,
      marksMoved,
    });
  }

  /** `list_lines.version` rises: the line itself was written. */
  private _moved(lineId: string): void {
    this._versions.set(lineId, (this._versions.get(lineId) ?? 1) + 1);
  }

  /** The version of each line, from 1. See {@link _moved}. */
  private readonly _versions = new Map<string, number>();

  /** A buy or a revert made outside this basket, newest first in the log. */
  private _recordBuy(
    kind: 'BOUGHT' | 'BUY_REVERTED',
    line: StoredLine,
    before: number,
    origin: ElsewhereOrigin
  ): void {
    if (line.quantity === before) {
      return;
    }
    this._changes.unshift({
      id: `chg-buy-${this._changes.length + 1}`,
      kind,
      lineId: line.id,
      contentBefore: null,
      contentAfter: null,
      quantityBefore: before,
      quantityAfter: line.quantity,
      approvalBefore: null,
      approvalAfter: null,
      listId: line.listId,
      actorParticipantId: null,
      actorUserId: origin.buyerUserId,
      origin,
      at: this.now(),
    });
  }

  /**
   * What this basket has said about those lines.
   *
   * Two of the eggs are bought, so that row starts `PARTLY`, and the bread was
   * closed by a shop that had none, which is `NOT_AVAILABLE` with nothing bought.
   * Both are states a screen cannot be developed against without arranging a
   * purchase first.
   */
  private _settlements: Settlement[] = [
    {
      id: 0,
      lineId: 'zl-3',
      outcome: 'BOUGHT',
      quantity: 2,
      by: REGISTERED.id,
      at: new Date('2026-09-01T10:20:00.000Z'),
      reverted: false,
    },
    {
      id: 1,
      lineId: 'zl-4',
      outcome: 'NOT_AVAILABLE',
      quantity: 0,
      by: GUEST.id,
      at: new Date('2026-09-01T10:45:00.000Z'),
      reverted: false,
    },
  ];

  private _link: BasketShareLink | null = {
    id: 'link-1',
    secret: LIVE_SECRET,
    createdAt: new Date('2026-09-01T09:00:00.000Z'),
    // Seeded **live** rather than at the fixed date above plus twelve hours,
    // which is long past. The share sheet has three link states and the ended
    // one is reached by pressing Revoke and then Make a new link; a seed that
    // opened on the ended state would hide the one this sheet is mostly about.
    expiresAt: visitEnd(new Date()),
    participantCount: 2,
  };

  /**
   * What changed on the covered lists, **newest first** (backend `0138`).
   *
   * Seeded rather than empty, for the reason the settlements above are: the
   * marks, the banner and the changes sheet are otherwise unreachable without
   * arranging an edit on another phone first, and a screen nobody can see is a
   * screen that ships wrong.
   *
   * One of each kind the sentences of velista `0093` section 6 cover, so a
   * developer scrolling the sheet reads every branch of the table.
   */
  private _changes: StoredChange[] = [
    {
      id: 'chg-5',
      kind: 'ADDED',
      lineId: 'zl-4',
      contentBefore: null,
      contentAfter: 'Sourdough loaf',
      quantityBefore: null,
      quantityAfter: 1,
      approvalBefore: null,
      approvalAfter: 'APPROVED',
      listId: 'list-weekly',
      actorParticipantId: REGISTERED.id,
      at: new Date('2026-09-01T09:40:00.000Z'),
    },
    {
      id: 'chg-4',
      kind: 'QUANTITY_CHANGED',
      lineId: 'zl-3',
      contentBefore: 'Eggs',
      contentAfter: 'Eggs',
      quantityBefore: 6,
      quantityAfter: 10,
      approvalBefore: null,
      approvalAfter: null,
      listId: 'list-weekly',
      actorParticipantId: OWNER.id,
      at: new Date('2026-09-01T09:30:00.000Z'),
    },
    {
      id: 'chg-3',
      kind: 'DELETED',
      lineId: 'zl-6',
      contentBefore: 'Olive oil',
      contentAfter: null,
      quantityBefore: 1,
      quantityAfter: null,
      approvalBefore: null,
      approvalAfter: null,
      listId: 'list-weekly',
      actorParticipantId: REGISTERED.id,
      at: new Date('2026-09-01T09:20:00.000Z'),
    },
    {
      // Somebody this reader cannot name, which is the case the sheet draws as
      // "Someone": the actor is on no participant row of this basket.
      id: 'chg-2',
      kind: 'RENAMED',
      lineId: 'zl-2',
      contentBefore: 'Leche',
      contentAfter: 'Milk',
      quantityBefore: 1,
      quantityAfter: 1,
      approvalBefore: null,
      approvalAfter: null,
      listId: 'list-groceries',
      actorParticipantId: null,
      at: new Date('2026-09-01T09:10:00.000Z'),
    },
    {
      id: 'chg-1',
      kind: 'APPROVAL_CHANGED',
      lineId: 'zl-2',
      contentBefore: 'Leche',
      contentAfter: 'Leche',
      quantityBefore: 1,
      quantityAfter: 1,
      approvalBefore: 'APPROVED',
      approvalAfter: 'PENDING',
      listId: 'list-groceries',
      actorParticipantId: GUEST.id,
      at: new Date('2026-09-01T09:00:00.000Z'),
    },
    {
      id: 'chg-0',
      kind: 'CATEGORY_CHANGED',
      lineId: 'zl-4',
      contentBefore: null,
      contentAfter: null,
      quantityBefore: null,
      quantityAfter: null,
      approvalBefore: null,
      approvalAfter: null,
      categoryIdBefore: null,
      categoryIdAfter: 'cat-bakery',
      listId: 'list-weekly',
      actorParticipantId: OWNER.id,
      at: new Date('2026-09-01T08:50:00.000Z'),
    },
  ];

  /**
   * The newest change this viewer has acknowledged, or null for none.
   *
   * A **cursor over the log** and not a time, which is the whole shape of the
   * real thing: the acknowledgement names the newest change the client drew, so
   * everything above it in the list stays unseen however long ago it happened.
   *
   * Public and mutable for {@link servesLists}'s reason, so a spec can put a
   * viewer at any point in the log without replaying the acknowledgement.
   */
  seenThrough: string | null = null;

  private _participants: BasketParticipant[] = [OWNER, REGISTERED, GUEST];

  // --- What a link reaches ---------------------------------------------------

  async previewLink(secret: string): Promise<BasketLinkPreview> {
    // Every dead link answers identically, which is the rule rather than a
    // shortcut: a link that never existed and one that was revoked must not be
    // distinguishable (backend `0051`, section 3.1).
    if (secret !== LIVE_SECRET || this._link === null) {
      return { joinable: false };
    }
    return {
      joinable: true,
      name: 'Saturday big shop',
      participantCount: this._participants.length,
    };
  }

  async join(secret: string, displayName?: string): Promise<BasketSession> {
    if (secret !== LIVE_SECRET || this._link === null) {
      throw new GatewayError({
        code: 'not_found',
        status: 404,
        correlationId: 'memory',
        detail: 'This link is no longer accepting people',
      });
    }

    const guestNumber =
      this._participants.filter((person) => person.kind === 'GUEST').length + 1;
    const joined: BasketParticipant = {
      id: `p-guest-${guestNumber}`,
      kind: 'GUEST',
      // Absent and empty both mean "they skipped it", which is a first class
      // outcome: they become Guest N and nothing about their view is degraded.
      displayName: displayName?.trim() ? displayName.trim() : null,
      // This fake joins everybody as a guest, and a guest has no account to take a
      // username from. The signed in join, which is where luna `0054` fills it, is
      // not modelled here.
      username: null,
      guestNumber,
      userId: null,
      joinedAt: new Date(),
      lastSeenAt: new Date(),
      shareLinkId: this._link.id,
      // Twelve hours from **their own** join and not from the link's making
      // (backend `0140`, section 4): the last person through a link that is
      // nearly over still gets a whole visit.
      expiresAt: visitEnd(new Date()),
    };
    this._participants = [...this._participants, joined];

    return {
      basketId: BASKET_ID,
      participantId: joined.id,
      secret: `secret-${joined.id}`,
      socketToken: 'socket-token',
      socketTokenExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
    };
  }

  // --- The participant surface ----------------------------------------------

  async getBasket(_basketId?: string, locationId?: string): Promise<Basket> {
    const rows = this._rows();
    // The scope the chosen shop is priced at (velista `0102`), as the gateway
    // answers it: this fake's shops each belong to one scope, so its stack is
    // one deep. A shop it does not know reads at no shop, as a gateway that
    // could not name the shop does.
    const at =
      locationId === undefined
        ? undefined
        : SCOPES.find((scope) =>
            scope.locations.some((location) => location.id === locationId)
          );
    return {
      id: BASKET_ID,
      kind: 'GENERATED',
      name: 'Saturday big shop',
      status: isOpenBasket(this.status) ? 'OPEN' : 'FINISHED',
      createdAt: new Date('2026-09-01T08:00:00.000Z'),
      rows,
      // Empty for a reader served none, which is what makes every entry
      // unplaceable rather than what hides a caption behind a flag.
      lists: this.servesLists ? LISTS : [],
      commentLists: this._readsUnserved() ? [READ_ONLY_LIST] : [],
      categories: this._categoryNames(rows),
      participants: this._participants.map((person) =>
        this.servesLists ? person : this._withoutDevice(person)
      ),
      me: this.me,
      products: new Map(
        PRODUCTS.map((product) => [
          product.id,
          at === undefined
            ? product
            : {
                ...product,
                atShop: atShopOf(product, at),
                // Which of the shop's aisles hold it (velista `0120`).
                sectionIds: memorySectionIdsAt(
                  locationId,
                  product.categories.map((category) => category.id)
                ),
              },
        ])
      ),
      // The chain and its shops reach every participant, a guest included,
      // since backend `0163` section 4: a guest picks the shop they are
      // standing in from the same list the owner sees.
      scopes: new Map(SCOPES.map((scope) => [scope.priceScopeId, scope])),
      scopesIncomplete: false,
      // Nobody started this basket at a shop, so nothing is locked here.
      shop: null,
      lockedShopId: null,
      readAt: null,
      progress: this._progress(rows),
      pending: this._pending(rows),
      // The server's count and the server's id, both read off the log this
      // fake keeps. Capped at 99 like the gateway's, where the cap means
      // "this many or more".
      unseenChangeCount: Math.min(this._told().length, 99),
      newestUnseenChangeId: this._told()[0]?.id ?? null,
    };
  }

  /**
   * The caller's own permanent basket (velista `0091`).
   *
   * The same lines and the same people as {@link getBasket}, because it stands
   * in for a server that reads both from the same lists. What differs is the
   * header, and it differs in exactly the three ways backend `0130` says: no
   * name, a `LIVE` kind, and a status that is always open. A developer who wants
   * the other surface opens a basket by id, which is what the app does.
   */
  async getLiveBasket(locationId?: string): Promise<Basket> {
    const basket = await this.getBasket(undefined, locationId);
    return {
      ...basket,
      id: LIVE_BASKET_ID,
      kind: 'LIVE',
      name: null,
      status: 'OPEN',
    };
  }

  /** The full read without the catalog half, as backend `0205` answers it. */
  async getBasketRows(basketId: string, locationId?: string): Promise<Basket> {
    const basket = await this.getBasket(basketId, locationId);
    return { ...basket, products: new Map(), scopes: new Map(), shop: null };
  }

  /**
   * The marks of each covered line and the banner's numbers (backend `0204`,
   * section 6). A line takes the mark of its row, so a row that lost a line is
   * marked on the lines it still has. A removed line is not here.
   */
  async getMarks(): Promise<BasketMarks> {
    const unseen = this._told();
    const lines = new Map<string, BasketChangeMark>();
    for (const row of this._rows()) {
      if (row.mark !== null) {
        for (const entry of row.entries) {
          lines.set(entry.lineId, row.mark);
        }
      }
    }
    return {
      unseenChangeCount: Math.min(unseen.length, 99),
      newestUnseenChangeId: unseen[0]?.id ?? null,
      lines,
    };
  }

  async getLiveSummary(): Promise<LiveBasketSummary> {
    const rows = this._rows();
    return {
      id: LIVE_BASKET_ID,
      progress: this._progress(rows),
      pending: this._pending(rows),
    };
  }

  async settle(
    _basketId: string,
    target: BasketRowTarget,
    body: BasketSettleRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    const row = this._requireLines(target);
    this._requireUnit(body.unit, row.unit);
    this._requireFrom(body.from, row.left);

    if (body.outcome === 'NOT_AVAILABLE') {
      // They had none over a buy (backend `0282`): the buy goes back first, in
      // the same write.
      if (body.bought !== undefined) {
        this._takeBuyBack(row, body.bought);
      }
      // A close holds no units and names no entry: the shop had none of it, for
      // everybody who asked.
      this._write(row.entries[0]?.lineId ?? target.rowKey, 'NOT_AVAILABLE', 0);
      this._announce(target.lineIds, true);
      return this._result(target.lineIds);
    }

    const quantity = body.quantity ?? row.left;
    if (quantity <= 0) {
      throw this._refuse('validation_failed', 400, 'Nothing to buy');
    }

    const allocations =
      body.allocations !== undefined && body.allocations.length > 0
        ? body.allocations
        : this._divide(row, quantity);

    // The product the lines agree on when the settle names none (backend `0201`,
    // "What the build decided", point 12).
    const agreed = new Set(row.entries.map((entry) => this._productOf(entry)));
    const itemId =
      body.itemId ?? (agreed.size === 1 ? [...agreed][0] : undefined);

    for (const allocation of allocations) {
      if (allocation.quantity > 0) {
        this._write(
          allocation.lineId,
          'BOUGHT',
          allocation.quantity,
          body.priceScopeId,
          itemId ?? undefined
        );
      }
    }

    this._announce(target.lineIds, true);
    return this._result(target.lineIds);
  }

  async revert(
    _basketId: string,
    target: BasketRowTarget,
    body: BasketRevertRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    const row = this._requireLines(target);
    const lineIds = new Set(target.lineIds);

    if (body.target === 'CLOSE') {
      const close = this._standing()
        .filter(
          (act) => lineIds.has(act.lineId) && act.outcome === 'NOT_AVAILABLE'
        )
        .pop();
      if (close === undefined) {
        throw this._refuse('validation_failed', 400, 'Nothing to take back');
      }
      close.reverted = true;
      this._announce(target.lineIds, true);
      return this._result(target.lineIds);
    }

    this._requireFrom(body.from, row.bought);
    if (row.bought === 0) {
      // Nothing of this basket's to take back. A purchase another basket made is
      // not this basket's to revert (backend `0188`, target 8).
      throw this._refuse('validation_failed', 400, 'Nothing to take back');
    }

    // Newest first, which is the order a person takes a purchase back in: the
    // one they just made is the one they meant.
    let left = body.units;
    const bought = this._standing()
      .filter((act) => lineIds.has(act.lineId) && act.outcome === 'BOUGHT')
      .reverse();
    for (const act of bought) {
      if (left <= 0) {
        break;
      }
      this._moved(act.lineId);
      // Within a buy, its units above the ask go first, and only the applied
      // units taken go back onto the line (backend `0274`, section 4).
      const applied = this._appliedOf(act);
      const taken = Math.min(act.quantity, left);
      const appliedTaken = Math.max(0, taken - (act.quantity - applied));
      const line = this._lines.find((held) => held.id === act.lineId);
      if (line !== undefined) {
        line.quantity += appliedTaken;
      }
      left -= taken;
      act.reverted = true;
      if (taken === act.quantity) {
        continue;
      }
      // Part of one settlement comes back, which the server does by splitting it.
      this._settlements.push({
        id: (this._settlementId += 1),
        lineId: act.lineId,
        outcome: 'BOUGHT',
        quantity: act.quantity - taken,
        applied: applied - appliedTaken,
        by: this.me.id,
        at: act.at,
        ...(act.itemId === undefined ? {} : { itemId: act.itemId }),
        reverted: false,
      });
    }

    this._announce(target.lineIds, true);
    return this._result(target.lineIds);
  }

  /**
   * Put a row off for now (backend `0137`).
   *
   * Stamped on every live entry of the row, because a skip covers the row: a
   * shopper walking past the bread is walking past both households' bread.
   *
   * **Refused on a row with nothing left to get**, which is what stands in for
   * the `from` every other write carries: a row already bought or already closed
   * is not one anybody is walking past.
   */
  async skip(
    _basketId: string,
    target: BasketRowTarget,
    bought?: number
  ): Promise<BasketRowResult> {
    this._requireLive();
    let row = this._requireLines(target);
    // Not today over a buy (backend `0282`): the buy goes back, which leaves the
    // row something to skip.
    if (bought !== undefined) {
      this._takeBuyBack(row, bought);
      row = this._requireLines(target);
    }
    if (row.left === 0) {
      throw this._refuse(
        'conflict',
        409,
        'There is nothing left to get on this row'
      );
    }

    const at = this.now();
    for (const line of this._livesOf(row)) {
      line.skippedAt = at;
    }

    // A skip moves no version (backend `0204`, review point 1). A buy taken back
    // with it does.
    this._announce(target.lineIds, bought !== undefined);
    return this._result(target.lineIds);
  }

  /**
   * Take a row's buy off a row with nothing left (backend `0282`), for not
   * today and they had none over it. Whoever made the buy, as on the server
   * since the owner's change of 2026-12-03. Refused as the server refuses: a row
   * with units left, or a `bought` that is not the row's, is `stale_quantity`,
   * and nothing is written.
   */
  private _takeBuyBack(row: BasketRow, bought: number): void {
    if (row.left !== 0 || bought !== row.bought || bought <= 0) {
      throw this._refuse(
        'stale_quantity',
        409,
        'Somebody else changed this line'
      );
    }
    const lineIds = new Set(row.entries.map((entry) => entry.lineId));
    const buys = this._standing().filter(
      (act) => lineIds.has(act.lineId) && act.outcome === 'BOUGHT'
    );
    for (const act of buys) {
      const line = this._lines.find((held) => held.id === act.lineId);
      if (line !== undefined) {
        line.quantity += this._appliedOf(act);
      }
      act.reverted = true;
      this._moved(act.lineId);
    }
  }

  /**
   * Set or clear the chain of every named line (backend `0283`).
   *
   * Refused as the server refuses, before anything is written: a guest, or a
   * line on a list the reader does not write, is `forbidden`; a line whose edit
   * would send it back for approval is `basket_row_supermarket_locked`; a chain
   * none of this fake's scopes names is `validation_failed`. A line that already
   * holds the value is not written, and a write that changes nothing announces
   * nothing. The room hears the ids alone, as after a change of product.
   */
  async setRowSupermarket(
    _basketId: string,
    target: BasketRowTarget,
    supermarketId: string | null
  ): Promise<BasketRowResult> {
    this._requireLive();
    if (this.me.kind === 'GUEST') {
      throw this._refuse('forbidden', 403, 'A guest cannot choose this');
    }
    const row = this._requireLines(target);
    if (row.entries.some((entry) => entry.listId === null)) {
      throw this._refuse('forbidden', 403, 'You do not write this list');
    }
    const lines = this._livesOf(row);
    if (lines.some((line) => !this._mayChooseChain(line))) {
      throw this._refuse(
        'basket_row_supermarket_locked',
        409,
        'This line needs approval again if it changes'
      );
    }
    if (
      supermarketId !== null &&
      !SCOPES.some((scope) => scope.supermarketId === supermarketId)
    ) {
      throw this._refuse('validation_failed', 400, 'No such supermarket');
    }

    const changed: string[] = [];
    for (const line of lines) {
      if ((line.preferredSupermarketId ?? null) !== supermarketId) {
        line.preferredSupermarketId = supermarketId;
        this._moved(line.id);
        changed.push(line.id);
      }
    }
    if (changed.length > 0) {
      this._announce(changed, true, false);
    }
    return this._result(target.lineIds);
  }

  /** Take the skip back. The same fact, unset. */
  async unskip(
    _basketId: string,
    target: BasketRowTarget
  ): Promise<BasketRowResult> {
    this._requireLive();
    const row = this._requireLines(target);
    for (const line of this._livesOf(row)) {
      line.skippedAt = null;
    }

    this._announce(target.lineIds, false);
    return this._result(target.lineIds);
  }

  /**
   * Change what one list asks for (backend `0131`, velista `0092` section 6).
   *
   * Three refusals, and each stands for a rule the screen rests on: a `from`
   * that moved is `stale_quantity`, an entry the owner may not change is
   * `forbidden`, and a quantity that is not a whole number is a validation
   * failure. A kinder fake would let a screen ship that never drew any of them.
   *
   * A line that asks for nothing, and which nothing was bought of, **leaves the
   * basket**: it is absent from the answer. And a line at zero that the basket
   * does not draw is raised here (backend `0201`, "What the build decided", point
   * 2), which is how "Add it to another list" asks a list for a product it holds.
   *
   * `quantity` is the list's **whole** ask, and `from` the entry's `left`
   * (backend `0274`): the line keeps what the ask is above this basket's buys of
   * it, and an ask below them leaves the line at 0.
   */
  async setDemand(
    _basketId: string,
    body: BasketDemandRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    const line = this._lines.find(
      (held) => held.id === body.lineId && !held.deleted
    );
    if (line === undefined) {
      throw this._refuse('not_found', 404, 'No such row on this basket');
    }
    const entry = this._entry(line);
    this._requireUnit(body.unit, entry.unit);
    if (!entry.demandEditable) {
      throw this._refuse(
        'forbidden',
        403,
        'This list does not allow its quantity to be changed from here'
      );
    }
    if (!Number.isInteger(body.quantity) || body.quantity < 0) {
      throw this._refuse(
        'validation_failed',
        400,
        'quantity must be a whole number'
      );
    }
    this._requireFrom(body.from, entry.left);

    // What this basket's buys met of the ask stays met; an ask below it lowers
    // `applied` on the newest buys first, which become units above the ask
    // (backend `0274`, section 5).
    const applied = entry.asked - entry.left;
    const before = line.quantity;
    line.quantity = Math.max(0, body.quantity - applied);
    if (line.quantity > before) {
      // A raise takes this basket's units above the ask into the ask, and the line
      // keeps the amount set (backend `0276`). Only this basket's buys are held
      // here, so they are the extra this twin knows of.
      const extra = this._absorb(line, line.quantity - before);
      this._moved(line.id);
      this._announce([line.id], true);
      const result = await this._result([line.id]);
      return body.reportExtra === true && extra !== null
        ? { ...result, extra }
        : result;
    }
    let over = applied - body.quantity;
    for (const act of this._standing().reverse()) {
      if (over <= 0) {
        break;
      }
      if (act.lineId !== line.id || act.outcome !== 'BOUGHT') {
        continue;
      }
      const lowered = Math.min(over, this._appliedOf(act));
      act.applied = this._appliedOf(act) - lowered;
      over -= lowered;
    }
    this._moved(line.id);
    this._announce([line.id], true);
    return this._result([line.id]);
  }

  /**
   * "Count the extra" on one line (backend `0276`): the line's ask goes down by
   * `amount`, which the buys already met. Refused with `stale_quantity` when the
   * line no longer holds `expect`, and with a validation failure for an amount
   * that is not a positive whole number or is above `expect`.
   */
  async countExtra(
    _basketId: string,
    body: BasketCountExtraRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    const line = this._lines.find(
      (held) => held.id === body.lineId && !held.deleted
    );
    if (line === undefined) {
      throw this._refuse('not_found', 404, 'No such row on this basket');
    }
    const entry = this._entry(line);
    this._requireUnit(body.unit, entry.unit);
    if (!entry.demandEditable) {
      throw this._refuse(
        'forbidden',
        403,
        'This list does not allow its quantity to be changed from here'
      );
    }
    if (
      !Number.isInteger(body.amount) ||
      body.amount < 1 ||
      body.amount > body.expect
    ) {
      throw this._refuse(
        'validation_failed',
        400,
        'amount must be a whole number from 1 to expect'
      );
    }
    this._requireFrom(body.expect, entry.left);
    line.quantity -= body.amount;
    this._moved(line.id);
    this._announce([line.id], true);
    return { ...(await this._result([line.id])), counted: body.amount };
  }

  /**
   * Take this basket's units above the ask of a line into the ask, after a raise
   * of `raise` (backend `0276`): every standing buy of the line counts whole
   * toward the ask from now on, so `left` stays what was set and `asked` grows by
   * the extra. Null when nothing was above the ask. `countable` is what "Count the
   * extra" may take off: the extra, at most the raise.
   */
  private _absorb(line: StoredLine, raise: number): AbsorbedExtra | null {
    const buys = this._standing().filter(
      (act) =>
        act.lineId === line.id &&
        act.outcome === 'BOUGHT' &&
        act.quantity > this._appliedOf(act)
    );
    const above = buys.reduce(
      (sum, act) => sum + act.quantity - this._appliedOf(act),
      0
    );
    if (above === 0) {
      return null;
    }
    const buyers: { readonly userId: string | null }[] = [];
    for (const act of buys) {
      act.applied = act.quantity;
      const person = this._participants.find((held) => held.id === act.by);
      // A guest's buy is named as the basket's owner (backend `0275`).
      const userId =
        person === undefined
          ? null
          : person.kind === 'GUEST'
            ? (OWNER.userId ?? null)
            : (person.userId ?? null);
      if (!buyers.some((held) => held.userId === userId)) {
        buyers.push({ userId });
      }
    }
    return { above, countable: Math.min(above, raise), buyers };
  }

  /**
   * Take another product on these lines (backend `0202`, section 3).
   *
   * Every standing buy of a named line with another product is replaced by one of
   * the new product, at the same moment and for the same quantity, so the line
   * counts as the new product for the rest of the trip. With `keep` the product
   * joins each line and becomes its favourite. A guest is refused, as the gateway
   * refuses one, and so is a `keep` on a line the reader may not write.
   */
  async changeProduct(
    _basketId: string,
    body: BasketProductChangeRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    if (this.me.kind === 'GUEST') {
      throw this._refuse('forbidden', 403, 'Guests cannot change a product');
    }
    const lines = body.lineIds.map((lineId) =>
      this._lines.find((held) => held.id === lineId && !held.deleted)
    );
    if (lines.some((line) => line === undefined)) {
      throw this._refuse('not_found', 404, 'Row not found');
    }
    const held = lines as StoredLine[];
    if (body.keep && held.some((line) => !this._entry(line).canWrite)) {
      throw this._refuse('forbidden', 403, 'This list cannot be edited');
    }

    for (const line of held) {
      for (const act of this._standing()) {
        if (
          act.lineId !== line.id ||
          act.outcome !== 'BOUGHT' ||
          act.itemId === body.itemId
        ) {
          continue;
        }
        act.reverted = true;
        this._settlements.push({
          ...act,
          id: (this._settlementId += 1),
          itemId: body.itemId,
          reverted: false,
        });
      }
      if (body.keep) {
        line.itemIds = line.itemIds.includes(body.itemId)
          ? line.itemIds
          : [...line.itemIds, body.itemId];
        line.favoriteItemId = body.itemId;
        this._moved(line.id);
      }
    }

    // A change of product moves a line between rows, so it sends the ids alone.
    this._announce(body.lineIds, true, false);
    return this._result(body.lineIds);
  }

  /**
   * The covered lists that could take a product (backend `0201`, section 5).
   *
   * Every served list with no covered line counting as that product. A list
   * holding a line with the product among its products names it, at zero or
   * not. A guest is refused, as the gateway refuses one. An empty answer says
   * why, by the rules of backend `0280`.
   */
  async productLists(
    _basketId: string,
    itemId: string
  ): Promise<BasketProductLists> {
    if (this.me.kind === 'GUEST') {
      throw this._refuse('forbidden', 403, 'Guests cannot add to a list');
    }
    const others = this._otherLists(
      this._rows().filter((row) => row.productId === itemId)
    );
    const empty = this._emptyReason(others);
    if (empty !== null) {
      return { lists: [], reason: empty };
    }
    return {
      lists: others.map((ref) => {
        const line = this._lines.find(
          (held) =>
            !held.deleted &&
            held.listId === ref.listId &&
            held.itemIds.includes(itemId)
        );
        return this._productList(ref, line);
      }),
    };
  }

  /**
   * The covered lists that could take a row with no product (backend `0280`,
   * target states 1 to 3).
   *
   * Each served list that is not one of the row's: with its line of the row's
   * name and unit with no product, else with no line when the list's own typed add
   * would meet no line of the name there. A list holding the name in another unit,
   * or a product line under it, is left out. One that holds it only in another
   * category takes the row on a new line (backend `0298`). A guest is refused 403, and a row
   * that holds a product answers 409 `conflict`.
   */
  async rowLists(
    _basketId: string,
    rowKey: string
  ): Promise<BasketProductLists> {
    if (this.me.kind === 'GUEST') {
      throw this._refuse('forbidden', 403, 'Guests cannot add to a list');
    }
    const row = this._rowOf(rowKey);
    if (row.productId !== null) {
      throw this._refuse('conflict', 409, 'This row holds a product');
    }
    const others = this._otherLists([row]);
    const empty = this._emptyReason(others);
    if (empty !== null) {
      return { lists: [], reason: empty };
    }
    const lists = others.flatMap((ref) => {
      const target = this._typedRowTarget(row, ref.listId);
      return target === 'other'
        ? []
        : [this._productList(ref, target ?? undefined)];
    });
    return lists.length === 0
      ? { lists: [], reason: 'ON_EVERY_LIST' }
      : { lists };
  }

  /** The covered lists that are not one of these rows' lists. */
  private _otherLists(rows: readonly BasketRow[]): readonly BasketListRef[] {
    const asking = new Set(
      rows.flatMap((row) =>
        row.entries.flatMap((entry) => {
          const line = this._lines.find((held) => held.id === entry.lineId);
          return line === undefined ? [] : [line.listId];
        })
      )
    );
    return LISTS.filter((ref) => !asking.has(ref.listId));
  }

  /**
   * Why a read names no list before any list is looked at (backend `0280`,
   * target state 3), or null when it may name some.
   */
  private _emptyReason(
    others: readonly BasketListRef[]
  ): BasketListsEmptyReason | null {
    if (others.length === 0) {
      return 'NO_OTHER_LIST';
    }
    // A reader served no list is one who may write none of them.
    return this.servesLists ? null : 'NO_WRITABLE_LIST';
  }

  private _productList(
    ref: BasketListRef,
    line: StoredLine | undefined
  ): BasketProductList {
    return {
      listId: ref.listId,
      listName: ref.name,
      zoneId: ref.zoneId,
      zoneName: ref.zoneName,
      lineId: line?.id ?? null,
      lineName: line?.content ?? null,
      quantity: line?.quantity ?? null,
    };
  }

  /** The row whose entry is the line `rowKey`, or a 404. */
  private _rowOf(rowKey: string): BasketRow {
    const row = this._rows().find((held) =>
      held.entries.some((entry) => entry.lineId === rowKey)
    );
    if (row === undefined) {
      throw this._refuse('not_found', 404, 'No such row on this basket');
    }
    return row;
  }

  /**
   * Where a buy of a row with no product lands on one list (backend `0280`,
   * target state 2; backend `0298`): its line of the row's name, unit and category
   * with no product, null when the list has none, and `other` when the name is there
   * in another unit or on a line with a product. A line of another category is
   * another thing and is passed over, in any unit.
   */
  private _typedRowTarget(
    row: BasketRow,
    listId: string
  ): StoredLine | null | 'other' {
    const key = normalizeContent(row.content);
    const named = this._inPositionOrder(
      this._lines.filter(
        (line) =>
          !line.deleted &&
          line.listId === listId &&
          normalizeContent(line.content) === key
      )
    );
    const same = named.filter(
      (line) =>
        line.itemIds.length > 0 || (line.categoryId ?? null) === row.categoryId
    );
    return (
      same.find((line) => isTypedIn(line, row.unit)) ??
      (same.length === 0 ? null : 'other')
    );
  }

  /**
   * Add a line onto one of the covered lists (backend `0136`, velista `0092`
   * section 7).
   *
   * **It merges**, because the list's own add does (backend `0091`): a line
   * whose normalized content **and products** match one the target list already
   * holds raises that line rather than making a second. So the answer can be a
   * row that was already on the screen, under a key the caller never named, which
   * is exactly what the store has to fold correctly.
   *
   * The name alone is not a match. Two products of one name that differ in brand
   * or in format are two lines.
   *
   * Where an add lands follows backend `0260` since the owner's ruling of
   * 2026-11-16, as `LineMemory.addLineResult` does: the matches (for typed text the
   * free text line of that name and the lines that hold a product under it, minus
   * the product lines on `newLine`), the chosen one of them on `intoLineId`, and
   * then none makes a line, one is shown or raised, and two or more are a question
   * when the add can ask, or shown as they stand when it cannot.
   *
   * A list this reader was not served is refused, which is the redaction being a
   * rule rather than a caption: a target you were not told about is one you may
   * not write.
   */
  async addLine(
    _basketId: string,
    body: BasketAddLineRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    const content = body.content.trim();
    if (content === '') {
      throw this._refuse('validation_failed', 400, 'A line needs a name');
    }
    if (!LISTS.some((ref) => ref.listId === body.targetListId)) {
      throw this._refuse('forbidden', 403, 'You cannot write that list');
    }

    const unit = body.unit ?? 'UNIT';
    // One step of its unit when the add states no amount (backend `0260`, A2).
    const quantity =
      body.quantity === undefined
        ? addAmount(unit)
        : Math.max(1, Math.trunc(body.quantity));
    const key = normalizeContent(content);
    const products = (body.itemIds ?? []).length > 0;
    if (products && body.newLine === true) {
      // An answer for typed words alone (backend `0260`, rule 7).
      throw this._refuse(
        'validation_failed',
        400,
        'newLine true is an answer for a typed name alone'
      );
    }
    const matches = products
      ? this._productAddTargets(body, key, unit)
      : this._typedAddTargets(body, key);

    // What the add raises a line at zero by: its own amount when the units agree,
    // one step of the line's unit otherwise (backend `0260`, rule 4). Capped as
    // `raiseForAdd` caps it.
    const raiseOf = (held: StoredLine) =>
      Math.min(
        LINE_QUANTITY_MAX,
        held.quantity +
          (body.quantity !== undefined && unit === (held.unit ?? 'UNIT')
            ? quantity
            : addAmount(held.unit ?? 'UNIT'))
      );

    let met = matches;
    if (body.intoLineId !== undefined) {
      const chosen = matches.find((held) => held.id === body.intoLineId);
      if (chosen === undefined) {
        throw this._refuse('not_found', 404, 'That line is not on the list');
      }
      met = [chosen];
    }

    if (met.length > 1) {
      const shown = met.slice(0, ADD_CHOICE_MAX);
      if (body.askIfAmbiguous === true) {
        throw new GatewayError({
          code: 'line_add_needs_choice',
          status: 409,
          correlationId: 'memory',
          detail: 'That add meets more than one line of the list',
          details: {
            lines: shown.map((held) => ({
              lineId: held.id,
              content: held.content,
              named: held.itemIds.length === 0,
              quantity: held.quantity,
              unit: held.unit ?? 'UNIT',
              itemIds: [...held.itemIds],
              categoryId: held.categoryId ?? null,
              productGroupId: null,
              approvalStatus: held.approved ? 'APPROVED' : 'PENDING',
              outcome: held.quantity > 0 ? 'ALREADY_ON_LIST' : 'RAISED',
              resultingQuantity:
                held.quantity > 0 ? held.quantity : raiseOf(held),
            })),
            // Backend `0298`: a new line leaves out the product lines, and with two
            // others of the name it would only be asked about again.
            newLineOffered:
              !products &&
              matches.filter((held) => held.itemIds.length === 0).length < 2,
          },
        });
      }
      // Nothing is written (rule 5). The entries are the matches that are rows,
      // which `_result` reads off the rows: a line at zero with no buy has none,
      // and an answer whose every match is such a line has no entry at all.
      return {
        ...(await this._result(shown.map((h) => h.id))),
        addOutcome: 'alreadyOnList',
      };
    }

    const held = met[0];
    if (held !== undefined && held.quantity > 0) {
      // A line already asked for takes nothing (backend `0260`, A1).
      return {
        ...(await this._result([held.id])),
        addOutcome: 'alreadyOnList',
      };
    }
    if (held !== undefined) {
      // Kept at zero: raised (rule 4), taking this basket's units above the ask
      // into the ask (backend `0276`).
      const before = held.quantity;
      held.quantity = raiseOf(held);
      const extra =
        held.quantity > before
          ? this._absorb(held, held.quantity - before)
          : null;
      this._moved(held.id);
      this._announce([held.id], true, false);
      return {
        ...(await this._result([held.id])),
        addOutcome: 'raised',
        ...(body.reportExtra === true && extra !== null ? { extra } : {}),
      };
    }

    const line: StoredLine = {
      id: `zl-${this._lines.length + 1}-${key.replace(/\s+/g, '-')}`,
      listId: body.targetListId,
      content,
      quantity,
      unit,
      itemIds: body.itemIds === undefined ? [] : [...body.itemIds],
      // Every list this fake serves auto approves, which is the ordinary case.
      // The `zl-2` fixture is where a screen meets a line waiting for one.
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    };
    this._lines.push(line);
    this._announce([line.id], true, false);
    return { ...(await this._result([line.id])), addOutcome: 'created' };
  }

  /**
   * Buy the row's product for a list that did not ask for it (backend `0273`).
   *
   * The list's line of the product is the one named, else the one it holds, else
   * one made at quantity 0. The buy is recorded on it with `applied` 0, so the
   * line keeps asking for nothing. The refusals are the server's: a guest is 403,
   * a list the basket does not cover is 404, and a line that is already an entry
   * of the row is 409. A made line takes the row's words, where the server takes
   * the catalog's name: this fake names products in one language only.
   *
   * A row with no product is bought too (backend `0280`), by
   * {@link _typedRowTarget}'s rule: see {@link _buyTypedRow}.
   */
  async buyForList(
    _basketId: string,
    rowKey: string,
    body: BasketBuyForListRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    if (this.me.kind === 'GUEST') {
      throw this._refuse('forbidden', 403, 'Guests cannot add to a list');
    }
    if (!LISTS.some((ref) => ref.listId === body.targetListId)) {
      // A list the basket does not cover is not found, as the server answers.
      throw this._refuse('not_found', 404, 'List not found');
    }
    const row = this._rowOf(rowKey);
    this._requireUnit(body.unit, row.unit);
    if (!Number.isInteger(body.quantity) || body.quantity < 1) {
      throw this._refuse(
        'validation_failed',
        400,
        'quantity must be a whole number of 1 or more'
      );
    }
    const productId = row.productId;
    if (productId === null) {
      return this._buyTypedRow(row, body);
    }

    const onList = (held: StoredLine) =>
      !held.deleted &&
      held.listId === body.targetListId &&
      held.itemIds.includes(productId);
    const found =
      body.lineId === null
        ? this._lines.find(onList)
        : this._lines.find((held) => held.id === body.lineId);
    if (body.lineId !== null && (found === undefined || !onList(found))) {
      throw this._refuse('not_found', 404, 'That line is not on the list');
    }
    if (
      found !== undefined &&
      row.entries.some((entry) => entry.lineId === found.id)
    ) {
      throw this._refuse(
        'basket_line_already_in_row',
        409,
        'That list already has this product in the basket'
      );
    }

    const line: StoredLine = found ?? {
      id: `zl-${this._lines.length + 1}-buy`,
      listId: body.targetListId,
      content: row.content,
      quantity: 0,
      unit: row.unit,
      itemIds: [productId],
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    };
    if (found === undefined) {
      this._lines.push(line);
    }
    // At quantity 0, the whole buy is above the ask: `applied` 0.
    this._write(line.id, 'BOUGHT', body.quantity, undefined, productId);

    const lineIds = [...row.entries.map((entry) => entry.lineId), line.id];
    this._announce(lineIds, true);
    return this._result(lineIds);
  }

  /**
   * A buy of a row with no product for another list (backend `0280`, target
   * state 4). A named line must be a line of that list with the row's name and unit
   * and no product, else 404. One of another category is 409 `conflict` (backend
   * `0298`), and an entry of the row is 409 `basket_line_already_in_row`. No line
   * that exists gets a category from a buy. With none named, that line is used, a list whose
   * typed add would meet another line is 409 `conflict`, and otherwise a line is
   * made with the row's name and category and nothing else, asking 0.
   */
  private async _buyTypedRow(
    row: BasketRow,
    body: BasketBuyForListRequest
  ): Promise<BasketRowResult> {
    const isEntry = (held: StoredLine) =>
      row.entries.some((entry) => entry.lineId === held.id);
    let found: StoredLine | null;
    if (body.lineId !== null) {
      const named = this._lines.find((held) => held.id === body.lineId);
      if (named !== undefined && isEntry(named)) {
        throw this._refuse(
          'basket_line_already_in_row',
          409,
          'That list already has this row in the basket'
        );
      }
      if (
        named === undefined ||
        named.deleted ||
        named.listId !== body.targetListId ||
        normalizeContent(named.content) !== normalizeContent(row.content) ||
        !isTypedIn(named, row.unit)
      ) {
        throw this._refuse('not_found', 404, 'Line not found');
      }
      if ((named.categoryId ?? null) !== row.categoryId) {
        throw this._refuse('conflict', 409, 'The list changed since the read');
      }
      found = named;
    } else {
      const target = this._typedRowTarget(row, body.targetListId);
      if (target === 'other') {
        throw this._refuse('conflict', 409, 'The list changed since the read');
      }
      if (target !== null && isEntry(target)) {
        throw this._refuse(
          'basket_line_already_in_row',
          409,
          'That list already has this row in the basket'
        );
      }
      found = target;
    }

    const line: StoredLine = found ?? {
      id: `zl-${this._lines.length + 1}-buy`,
      listId: body.targetListId,
      content: row.content,
      quantity: 0,
      unit: row.unit,
      itemIds: [],
      // The made line is of the row that was bought (backend `0298`).
      categoryId: row.categoryId,
      approved: true,
      demandEditable: true,
      deleted: false,
      skippedAt: null,
    };
    if (found === null) {
      this._lines.push(line);
    }
    // At quantity 0, the whole buy is above the ask: `applied` 0.
    this._write(line.id, 'BOUGHT', body.quantity);

    const lineIds = [...row.entries.map((entry) => entry.lineId), line.id];
    this._announce(lineIds, true);
    return this._result(lineIds);
  }

  /**
   * The lines a product add meets in its own unit (backend `0260`, section 1): the
   * same name and products, or a line whose products hold every product of the add.
   * Throws `line_unit_differs` when only lines of another unit hold it.
   */
  private _productAddTargets(
    body: BasketAddLineRequest,
    key: string,
    unit: LineUnit
  ): readonly StoredLine[] {
    const wanted = productSetKey(body.itemIds ?? []);
    const itemIds = body.itemIds ?? [];
    const met = this._inPositionOrder(
      this._lines.filter(
        (line) =>
          !line.deleted &&
          line.listId === body.targetListId &&
          ((normalizeContent(line.content) === key &&
            productSetKey(line.itemIds) === wanted) ||
            itemIds.every((id) => line.itemIds.includes(id)))
      )
    );
    const own = met.filter((line) => (line.unit ?? 'UNIT') === unit);
    if (own.length === 0 && met.length > 0) {
      const other = met[0];
      throw new GatewayError({
        code: 'line_unit_differs',
        status: 409,
        correlationId: 'memory',
        detail: 'The list counts that product in another unit',
        details: {
          line: {
            lineId: other.id,
            content: other.content,
            unit: other.unit ?? 'UNIT',
            quantity: other.quantity,
          },
          unit,
          index: null,
        },
      });
    }
    return own;
  }

  /**
   * The lines a typed add meets on its list, in position order (backend `0260`): the
   * free text line of that name and the lines that hold a product under it.
   * `newLine` leaves out the product lines only.
   */
  private _typedAddTargets(
    body: BasketAddLineRequest,
    key: string
  ): readonly StoredLine[] {
    return this._inPositionOrder(
      this._lines.filter(
        (line) =>
          !line.deleted &&
          line.listId === body.targetListId &&
          normalizeContent(line.content) === key &&
          (line.itemIds.length === 0 || body.newLine !== true)
      )
    );
  }

  /**
   * Lines in the order their list draws them (backend `0260`, `isEarlierLine`): by
   * {@link StoredLine.position}, and a line with none where it was made.
   */
  private _inPositionOrder(
    lines: readonly StoredLine[]
  ): readonly StoredLine[] {
    const at = (line: StoredLine) => line.position ?? this._lines.indexOf(line);
    return [...lines].sort((a, b) => at(a) - at(b));
  }

  /**
   * Rename the named lines (backend `0113`), refused for a line that holds a
   * product: a row with a product is named by the catalog (backend `0201`).
   */
  async renameRow(
    _basketId: string,
    target: BasketRowTarget,
    body: BasketRenameRequest
  ): Promise<BasketRowResult> {
    this._requireLive();
    const row = this._requireLines(target);
    const content = body.content.trim();
    if (content === '') {
      throw this._refuse('validation_failed', 400, 'A line needs a name');
    }
    if (row.entries.some((entry) => entry.itemIds.length > 0)) {
      throw this._refuse(
        'validation_failed',
        400,
        'A line with a product is named by the catalog'
      );
    }

    const name = normalizeContent(content);
    const named = new Set(target.lineIds);
    const typed = this._lines.filter((line) => named.has(line.id));
    const met = new Map(
      typed.flatMap((line) => {
        const held = this._renameTarget(line, name, named);
        return held === null ? [] : [[line.id, held] as const];
      })
    );

    if (met.size > 0 && body.confirmMerge !== true) {
      throw this._refuse(
        'line_merge_required',
        409,
        'That name is already on a list of this row'
      );
    }

    // Core merges each pair into one line. This twin keeps both, and puts them in one
    // row: a line that meets a product takes it, and two typed lines share a category.
    for (const line of typed) {
      const held = met.get(line.id);
      if (held !== undefined && held.itemIds.length > 0) {
        line.itemIds = held.itemIds;
        line.favoriteItemId = held.favoriteItemId;
      }
    }
    for (const line of this._lines) {
      if (named.has(line.id)) {
        line.content = content;
        this._moved(line.id);
      }
    }

    // A rename can merge rows, so it sends the ids alone.
    this._announce(target.lineIds, true, false);
    return this._result(target.lineIds);
  }

  /**
   * The line that a rename of this one meets on its own list, or null: core's
   * `planListRename` (backend `0298`), with the rule of `renameMeets`. A line of
   * another list is never one, because two rows of one name and one category are one
   * row on the next read with nothing to merge.
   */
  private _renameTarget(
    line: StoredLine,
    name: string,
    named: ReadonlySet<string>
  ): StoredLine | null {
    if (normalizeContent(line.content) === name) {
      return null;
    }
    const side = (held: StoredLine) => ({
      itemIds: held.itemIds,
      productGroupId: null,
      categoryId: held.categoryId ?? null,
    });
    return (
      this._inPositionOrder(this._lines).find(
        (held) =>
          !held.deleted &&
          !named.has(held.id) &&
          held.listId === line.listId &&
          normalizeContent(held.content) === name &&
          renameMeets(side(line), side(held))
      ) ?? null
    );
  }

  async suggest(
    _basketId: string,
    query: string
  ): Promise<readonly CatalogSuggestion[]> {
    return this._catalog.suggest(query);
  }

  // --- Presence and the socket ----------------------------------------------

  /**
   * What changed on the covered lists, newest first (velista `0093`).
   *
   * Resolved through the same {@link BasketChangeContext} the real client
   * resolves through, so the fake cannot be kinder than the gateway: a name, a
   * list and a merge survivor's text all come from the basket the caller holds,
   * and a reader served no list refs is genuinely served no list here.
   *
   * One page of five, which is every change this fake knows, so `nextCursor` is
   * always null. Paging is the server's arithmetic and there is nothing here to
   * learn from a second page of a five row log.
   */
  async changes(
    _basketId: string,
    context: BasketChangeContext,
    _cursor?: string
  ): Promise<BasketChangePage> {
    const unseen = new Set(this._unseen().map((change) => change.id));
    // Once, and handed down: resolving a line id into a row key is a walk of
    // the groups, and doing it per change would be that walk five times.
    const rows = this._rows();

    return {
      items: this._changes.map((change) =>
        this._toChange(change, context, unseen, rows)
      ),
      nextCursor: null,
    };
  }

  /**
   * Move this viewer's cursor to the change they drew (velista `0093`).
   *
   * **Forward only.** A `through` at or before the cursor writes nothing, which
   * is why the route is a `POST` rather than a `PUT`: it moves a cursor rather
   * than stating where one is, and a cursor that could move backwards would
   * make a slow request un-see what a fast one had seen.
   */
  async acknowledgeChanges(_basketId: string, through: string): Promise<void> {
    const asked = this._changes.findIndex((change) => change.id === through);
    if (asked === -1) {
      // A change this log does not know. Nothing to move to, and nothing to
      // refuse over: the cursor stays where it is.
      return;
    }

    const held = this._changes.findIndex(
      (change) => change.id === this.seenThrough
    );
    // Newest first, so a **lower** index is newer. A cursor already at or past
    // the change asked for does not move.
    if (held === -1 || asked < held) {
      this.seenThrough = through;
    }
  }

  async listParticipants(): Promise<readonly BasketParticipant[]> {
    return this._participants.map((person) =>
      this.servesLists ? person : this._withoutDevice(person)
    );
  }

  async refreshSocketToken(): Promise<BasketSession> {
    return {
      basketId: BASKET_ID,
      participantId: this.me.id,
      secret: null,
      socketToken: `socket-token-${Date.now()}`,
      socketTokenExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
    };
  }

  // --- The owner's share sheet ----------------------------------------------

  /**
   * Hand back the working link, or mint one (backend `0140`, section 4).
   *
   * A link whose time is up is replaced rather than returned, which is what
   * makes "Make a new link" one press on the sheet: the client never revokes
   * first, so an ended link has to be swept aside here.
   */
  async ensureShareLink(): Promise<BasketShareLink> {
    const now = new Date();
    if (this._link !== null && this._link.expiresAt > now) {
      return this._link;
    }

    this._link = {
      id: 'link-1',
      secret: LIVE_SECRET,
      createdAt: now,
      expiresAt: visitEnd(now),
      participantCount: 0,
    };
    return this._link;
  }

  async getShareLink(): Promise<BasketShareLink | null> {
    return this._link;
  }

  async revokeShareLink(
    _basketId: string,
    cascade = false
  ): Promise<{ revoked: number }> {
    this._link = null;
    if (!cascade) {
      // Nobody new can join and everybody already shopping keeps working, which
      // is the default and the reason the flag is explicit.
      return { revoked: 0 };
    }

    const thrownOut = this._participants.filter(
      (person) => person.shareLinkId !== null
    );
    this._participants = this._participants.filter(
      (person) => person.shareLinkId === null
    );
    return { revoked: thrownOut.length };
  }

  async revokeParticipant(
    _basketId: string,
    participantId: string
  ): Promise<void> {
    this._participants = this._participants.filter(
      (person) => person.id !== participantId
    );
  }

  /**
   * Put somebody on the basket by name, or **keep** somebody a link let in
   * (backend `0140`, section 6).
   *
   * The promotion is the second half and is the same call: a row that is
   * already here keeps its id, loses its link and loses its expiry, which is
   * what makes the person's past attributions survive being kept. A row that is
   * already a named person is left exactly as it is.
   */
  async addParticipant(
    _basketId: string,
    userId: string
  ): Promise<BasketParticipant> {
    const held = this._participants.find((person) => person.userId === userId);
    if (held !== undefined) {
      const kept: BasketParticipant = {
        ...held,
        shareLinkId: null,
        expiresAt: null,
      };
      this._participants = this._participants.map((person) =>
        person.id === held.id ? kept : person
      );
      return kept;
    }

    const added: BasketParticipant = {
      id: `p-${userId}`,
      kind: 'REGISTERED',
      displayName: null,
      username: userId,
      guestNumber: null,
      userId,
      joinedAt: new Date(),
      lastSeenAt: null,
      shareLinkId: null,
      expiresAt: null,
    };
    this._participants = [...this._participants, added];
    return added;
  }

  async leaveBasket(): Promise<void> {
    this._participants = this._participants.filter(
      (person) => person.id !== this.me.id
    );
  }

  // --- Deriving the rows -----------------------------------------------------

  /**
   * The rows, read out of the lines on every call (backend `0130`, section 4).
   *
   * Grouped by merge key, anchored by the oldest line, and stated in the order
   * the plan's table states them. It is the one arithmetic this scope is allowed,
   * because this class stands in for the server.
   *
   * The merge key is the product a line counts as, or its normalized content
   * with its unit and its category when it holds none, which is what the server
   * groups by (backend `0201`, section 2; backend `0298`). This twin reads no
   * price, so a line counts as its buy in this trip, its favourite or its first
   * product, which is what core does alone.
   * A deleted line still forms a row, because a row every entry has left is
   * `REMOVED` and that is information about the basket rather than nothing.
   */
  private _rows(): readonly BasketRow[] {
    const groups = new Map<string, StoredLine[]>();
    for (const line of this._lines) {
      if (!line.deleted && !this._covered(line)) {
        // A line at zero with no buy is not covered (backend `0130`), so it is
        // no entry of any row. A list raised from zero brings it back.
        continue;
      }
      const key = this._mergeKey(line);
      const held = groups.get(key);
      if (held === undefined) {
        groups.set(key, [line]);
      } else {
        held.push(line);
      }
    }

    const rows: BasketRow[] = [];
    const byKey = new Map<string, BasketRow>();
    for (const [key, lines] of groups) {
      const live = lines.filter((line) => !line.deleted);
      const anchor = live[0] ?? lines[0];
      const entries = live.map((line) => this._entry(line));
      const bought = entries.reduce((sum, entry) => sum + entry.bought, 0);
      const left = entries.reduce((sum, entry) => sum + entry.left, 0);
      const boughtElsewhere = entries.reduce(
        (sum, entry) => sum + entry.boughtElsewhere,
        0
      );
      const newest = this._newestOn(lines);
      // `SKIPPED_EARLIER` wins when both apply, which is the server's order
      // (backend `0188`, target 4).
      const skipNote = this._note(lines, bought);
      const note: BasketRowNote | null =
        skipNote ?? (boughtElsewhere > 0 ? this._elsewhereNote(live) : null);

      // **A row nothing asks for and nothing was bought of is not a thing to
      // buy**, so it leaves the view (backend `0136`). That is what a demand
      // taken to zero produces, and it is the one way a write empties a basket
      // of a row: a row bought to zero has `bought`, so it stays as `DONE`.
      //
      // A `REMOVED` row is the other way round and stays: its lines left the
      // coverage, which is information about the basket rather than nothing.
      //
      // A purchase another basket made lately keeps the row too (backend
      // `0188`): the line asks for nothing because somebody bought it.
      if (
        live.length > 0 &&
        left === 0 &&
        bought === 0 &&
        boughtElsewhere === 0
      ) {
        continue;
      }

      rows.push({
        rowKey: anchor.id,
        content: anchor.content,
        productId: live.length === 0 ? null : this._lineProduct(anchor),
        categoryId: rowCategoryOf(anchor, this._lineProduct(anchor)),
        unit: anchor.unit ?? 'UNIT',
        left,
        bought,
        asked: entries.reduce((sum, entry) => sum + entry.asked, 0),
        boughtElsewhere,
        state: this._state(lines, left, bought, boughtElsewhere),
        // What a skip leaves behind once its window has passed (backend `0137`).
        // Inside the window the state says it and there is no note; outside it
        // the row is ordinary again and the note is the only trace. A purchase
        // made through another basket is the other note (backend `0188`), dated
        // by the newest such purchase.
        note,
        noteAt:
          note === null
            ? null
            : skipNote !== null
              ? this._skippedAt(lines)
              : this._newestElsewhereAt(live),
        // Filled below, once every row exists: a mark is decided by the
        // unseen changes that resolve to this row, and resolving one needs
        // the row it names to have been built.
        mark: null,
        awaitingApproval: entries.some((entry) => entry.awaitingApproval),
        touchedBy: newest?.by ?? null,
        touchedAt: newest?.at ?? null,
        entries,
        // Nothing here knows which chain a purchase was made at, so no row says
        // where it is usually bought, which the usual filter keeps (velista 0104).
        usual: null,
      });
      byKey.set(key, rows[rows.length - 1]);
    }

    return this._marked(rows, byKey);
  }

  /** What a line groups by. `as` is what a change says the line was. */
  private _mergeKey(line: StoredLine, as: LineIdentity = line): string {
    const product = this._lineProduct(line);
    return product === null ? this._textKey(line, as) : `item:${product}`;
  }

  /** The merge key of a line that counts as no product. */
  private _textKey(line: StoredLine, as: LineIdentity): string {
    return `text:${normalizeContent(as.content)}:${line.unit ?? 'UNIT'}:${rowCategoryOf(as, null) ?? ''}`;
  }

  /**
   * Put this viewer's marks on the rows the unseen changes touched.
   *
   * A second pass rather than a field written while the rows are built, because
   * a change names a **line** and a row is a group: the row a line is in is not
   * known until every group exists.
   *
   * A row whose lines all left the coverage is `REMOVED`, whatever the change
   * said, because that is what the reader has to be told about it. Otherwise an
   * `ADDED` change makes an `ADDED` row whatever else happened to it, and
   * everything else makes a `CHANGED` one. A row with no change keeps its null and
   * draws no tag.
   *
   * A change marks the row that holds its line, or the row the line would be in.
   * One that moved its line to another row also marks the row the line left as
   * `CHANGED`, when that row is still there (the owner, 2026-12-23).
   *
   * A merge is about two lines: it marks the row of the line that stayed, and the rows
   * the two of them left. The one that went is keyed by the product the line that stayed
   * counts as today, so in a merge into a line with a product its row is not marked.
   */
  private _marked(
    rows: readonly BasketRow[],
    byKey: ReadonlyMap<string, BasketRow>
  ): readonly BasketRow[] {
    const marks = new Map<string, BasketChangeMark>();
    const mark = (row: BasketRow | undefined, value: BasketChangeMark) => {
      if (row === undefined) {
        return;
      }
      if (row.state === 'REMOVED') {
        marks.set(row.rowKey, 'REMOVED');
      } else if (value === 'ADDED' || !marks.has(row.rowKey)) {
        marks.set(row.rowKey, value);
      }
    };
    for (const change of this._told()) {
      const lineId = change.merge?.into ?? change.lineId;
      const line = this._lines.find((held) => held.id === lineId);
      if (line === undefined) {
        continue;
      }
      const sides = this._sidesOf(change, line);
      const left =
        sides?.before.inBasket === true
          ? this._mergeKey(line, sides.before)
          : null;
      for (const key of [
        sides && left !== this._mergeKey(line, sides.after) ? left : null,
        this._survivorLeft(change, line),
      ]) {
        const row = key === null ? undefined : byKey.get(key);
        if (row?.state !== 'REMOVED') {
          mark(row, 'CHANGED');
        }
      }
      const covered = !line.deleted && this._covered(line);
      if (
        !covered &&
        (change.origin !== undefined || change.merge !== undefined)
      ) {
        // A buy never takes a line off the basket, and a line that stayed in a merge
        // and left the basket since has no row of its own.
        continue;
      }
      mark(
        byKey.get(this._mergeKey(line)),
        covered && change.kind === 'ADDED' ? 'ADDED' : 'CHANGED'
      );
    }

    return rows.map((row) => {
      const mark = marks.get(row.rowKey) ?? null;
      return mark === row.mark ? row : { ...row, mark };
    });
  }

  /**
   * The key of the row that the line a merge kept left, or null when it stayed in its
   * row or was in none (backend `0297`, D9).
   *
   * A line that held no product was in the row of its name and its category. A line that held one was in
   * the row of that product, whatever the merge called it. One bought as a product in
   * this trip is in the row of that product on both sides.
   */
  private _survivorLeft(change: StoredChange, line: StoredLine): string | null {
    const { merge } = change;
    if (
      merge === undefined ||
      !merge.stood.inBasket ||
      merge.heldProduct ||
      this._tripItemOf(line.id) !== null
    ) {
      return null;
    }
    const left = this._textKey(line, merge.stood);
    const after = this._sidesOf(change, line)?.after ?? merge.stood;
    return merge.gaveProduct || left !== this._textKey(line, after)
      ? left
      : null;
  }

  /** The row one line ended up in, or null when it is gone. */
  private _rowKeyOf(lineId: string, rows: readonly BasketRow[]): string | null {
    const line = this._lines.find((held) => held.id === lineId);
    if (line === undefined) {
      return null;
    }

    const held = rows.find((candidate) =>
      candidate.entries.some((entry) => entry.lineId === lineId)
    );
    if (held !== undefined) {
      return held.rowKey;
    }
    // A line that left the coverage, which only a `REMOVED` row still names.
    const key = normalizeContent(line.content);
    const row = rows.find(
      (candidate) =>
        candidate.state === 'REMOVED' &&
        normalizeContent(candidate.content) === key
    );
    return row?.rowKey ?? null;
  }

  /**
   * The product a line counts as with no prices (backend `0201`, section 1,
   * steps 1, 2, 4 and 5): its buy in this trip, its favourite, its first.
   */
  private _lineProduct(line: StoredLine): string | null {
    const trip = this._tripItemOf(line.id);
    if (trip !== null) {
      return trip;
    }
    const favorite = line.favoriteItemId ?? null;
    if (favorite !== null && line.itemIds.includes(favorite)) {
      return favorite;
    }
    return line.itemIds[0] ?? null;
  }

  /** The product of the newest standing buy of a line that names one, or null. */
  private _tripItemOf(lineId: string): string | null {
    const buy = this._standing()
      .filter(
        (act) =>
          act.lineId === lineId &&
          act.outcome === 'BOUGHT' &&
          act.itemId !== undefined
      )
      .pop();
    return buy?.itemId ?? null;
  }

  /** The product an entry counts as, for a settle that names none. */
  private _productOf(entry: BasketRowEntry): string | null {
    const line = this._lines.find((held) => held.id === entry.lineId);
    return line === undefined ? null : this._lineProduct(line);
  }

  /**
   * Whether the basket covers a live line: it asks for something, or this basket
   * or another bought some of it in scope (backend `0130`, section 4).
   */
  private _covered(line: StoredLine): boolean {
    if (line.quantity > 0) {
      return true;
    }
    const bought = this._standing().some(
      (act) => act.lineId === line.id && act.outcome === 'BOUGHT'
    );
    return (
      bought ||
      this._recentElsewhere().some((purchase) => purchase.lineId === line.id)
    );
  }

  /**
   * The changes this viewer has not acknowledged, newest first.
   *
   * Everything above the cursor in the log. A cursor naming a change the log
   * does not hold counts everything as unseen, which is the safe direction: a
   * mark too many costs a tag, and a mark too few loses the one thing the
   * reader opened the screen to find out.
   */
  private _unseen(): readonly StoredChange[] {
    const held = this._changes.findIndex(
      (change) => change.id === this.seenThrough
    );
    return held === -1 ? this._changes : this._changes.slice(0, held);
  }

  /**
   * The unseen changes this basket is told about: its marks and the numbers of
   * the banner (backend `0297` and `0298`; the owner, 2026-12-23).
   *
   * A rename or a category edit of a line that is outside the basket now, and was
   * outside it on both sides of the change, moved no row, so it is left out. A merge
   * is left out when the line that went was outside the basket, brought no units and
   * had another name: then it moved no row either. With one name it is left out when
   * the line that stays has no amount and is outside the basket now. The changes page
   * lists all of them.
   */
  private _told(): readonly StoredChange[] {
    return this._unseen().filter((change) => {
      if (change.merge !== undefined) {
        const { into, wasInBasket } = change.merge;
        const stayed = this._lines.find((held) => held.id === into);
        const left = stayed ? this._survivorLeft(change, stayed) : null;
        const staysCovered =
          stayed !== undefined && !stayed.deleted && this._covered(stayed);
        return (
          wasInBasket ||
          (change.quantityBefore ?? 1) > 0 ||
          // One of the two rows must be there to mark.
          (left !== null &&
            (staysCovered ||
              this._lines.some(
                (held) =>
                  !held.deleted &&
                  this._covered(held) &&
                  this._mergeKey(held) === left
              ))) ||
          (normalizeContent(change.contentBefore ?? '') ===
            normalizeContent(change.contentAfter ?? '') &&
            ((change.quantityAfter ?? 1) > 0 || staysCovered))
        );
      }
      if (!editsIdentity(change)) {
        return true;
      }
      // None when a later merge took the line away.
      const line = this._lines.find((held) => held.id === change.lineId);
      const sides = this._sidesOf(change, line);
      return (
        (line !== undefined && !line.deleted && this._covered(line)) ||
        sides?.before.inBasket === true ||
        sides?.after.inBasket === true
      );
    });
  }

  /**
   * What the line of a rename or a category edit, or the line a merge took away,
   * was just before and just after it, or null for another kind.
   *
   * What the change did not move is the `before` of the first later change that
   * moved it, else the line's own. This twin holds no rejected line and does not
   * date a revert, so neither is asked about.
   */
  private _sidesOf(
    change: StoredChange,
    line: StoredLine | undefined
  ): { before: LineSide; after: LineSide } | null {
    if (change.merge !== undefined) {
      const inBasket = change.merge.wasInBasket;
      return {
        before: {
          content: change.contentBefore ?? '',
          categoryId: change.categoryIdBefore,
          inBasket,
        },
        after: {
          content: change.contentAfter ?? '',
          categoryId: change.categoryIdAfter,
          inBasket,
        },
      };
    }
    if (!editsIdentity(change)) {
      return null;
    }
    // Newest first in the log, so the first later change is the last one here.
    const later = this._changes
      .slice(0, this._changes.indexOf(change))
      .filter((held) => held.lineId === change.lineId)
      .reverse();
    const content =
      later.find((held) => held.contentBefore !== null)?.contentBefore ??
      line?.content ??
      '';
    const quantity =
      later.find((held) => held.quantityBefore !== null)?.quantityBefore ??
      line?.quantity ??
      0;
    const laterCategory = later.find(movedCategory);
    const categoryId =
      (laterCategory === undefined
        ? line?.categoryId
        : laterCategory.categoryIdBefore) ?? null;
    const moved = movedCategory(change);
    const lately = this._boughtLately(change.lineId, change.at);
    return {
      before: {
        content: change.contentBefore ?? content,
        categoryId: moved ? change.categoryIdBefore : categoryId,
        inBasket: (change.quantityBefore ?? quantity) > 0 || lately,
      },
      after: {
        content: change.contentAfter ?? content,
        categoryId: moved ? change.categoryIdAfter : categoryId,
        inBasket: (change.quantityAfter ?? quantity) > 0 || lately,
      },
    };
  }

  /** Whether some of a line was bought in the six hours before a moment. */
  private _boughtLately(lineId: string, at: Date): boolean {
    return [
      ...this._standing().filter((act) => act.outcome === 'BOUGHT'),
      ...this._elsewhere,
    ].some((buy) => {
      const age = at.getTime() - buy.at.getTime();
      return buy.lineId === lineId && age >= 0 && age <= ELSEWHERE_WINDOW_MS;
    });
  }

  /** One stored change, resolved against the basket the caller holds. */
  private _toChange(
    change: StoredChange,
    context: BasketChangeContext,
    unseen: ReadonlySet<string>,
    rows: readonly BasketRow[]
  ): BasketChange {
    const rowKey = this._rowKeyOf(change.merge?.into ?? change.lineId, rows);
    // Redacted here rather than by the caller, exactly as the gateway redacts
    // it: a reader served no refs is served no list id at all, so there is
    // nothing for the sheet to resolve and nothing for it to leak.
    const listId = this.servesLists ? change.listId : null;

    return {
      id: change.id,
      kind: change.kind,
      rowKey,
      contentBefore: change.contentBefore,
      contentAfter: change.contentAfter,
      quantityBefore: change.quantityBefore,
      quantityAfter: change.quantityAfter,
      approvalBefore: change.approvalBefore,
      approvalAfter: change.approvalAfter,
      categoryIdBefore: change.categoryIdBefore ?? null,
      categoryIdAfter: change.categoryIdAfter ?? null,
      rowContent: rowKey === null ? null : context.contentFor(rowKey),
      actor: this._actorOf(change, listId, context),
      origin: this._originOf(change, listId, context),
      list: listId === null ? null : context.listFor(listId),
      at: change.at,
      unseen: unseen.has(change.id),
    };
  }

  /**
   * Who made a change: a participant of this basket, or an account served only
   * beside a list the reader was served (backend `0138`, section 8).
   */
  private _actorOf(
    change: StoredChange,
    listId: string | null,
    context: BasketChangeContext
  ): BasketChangeActor | null {
    if (change.actorParticipantId !== null) {
      return {
        participantId: change.actorParticipantId,
        userId: null,
        name: context.nameFor(change.actorParticipantId, null),
      };
    }
    const userId = change.actorUserId ?? null;
    return userId === null || listId === null
      ? null
      : { participantId: null, userId, name: context.nameFor(null, userId) };
  }

  /**
   * Where a buy came from (backend `0203`, section 5). The owner of the other
   * basket is served by the rule of an account, so a reader served no list, which
   * is a guest, is told nobody.
   */
  private _originOf(
    change: StoredChange,
    listId: string | null,
    context: BasketChangeContext
  ): BasketChangeOrigin | null {
    const origin = change.origin;
    if (origin === undefined) {
      return null;
    }
    if (origin.kind === 'LIST') {
      return { kind: 'LIST' };
    }
    const owner = origin.ownerUserId;
    return {
      kind: 'ANOTHER_BASKET',
      owner:
        owner === null || listId === null
          ? null
          : {
              participantId: null,
              userId: owner,
              name: context.nameFor(null, owner),
            },
    };
  }

  /** One entry, with the numbers read off the line and the settlements. */
  private _entry(line: StoredLine): BasketRowEntry {
    const buys = this._standing().filter(
      (act) => act.lineId === line.id && act.outcome === 'BOUGHT'
    );
    const bought = buys.reduce((sum, act) => sum + act.quantity, 0);
    // `left` plus the units of this basket's buys that met the ask (backend
    // `0274`), so a buy above the ask leaves the ask where it was.
    const applied = buys.reduce((sum, act) => sum + this._appliedOf(act), 0);
    const boughtElsewhere = this._recentElsewhere()
      .filter((purchase) => purchase.lineId === line.id)
      .reduce((sum, purchase) => sum + purchase.quantity, 0);

    // Null for a list this reader was not served, which is the whole of the
    // redaction: the client knows how much and never where.
    const listId =
      this.servesLists && LISTS.some((ref) => ref.listId === line.listId)
        ? line.listId
        : null;
    const newest = this._newestOn([line]);
    const skipStands = this._skipStands([line]);

    return {
      lineId: line.id,
      listId,
      content: line.content,
      itemIds: line.itemIds,
      favoriteItemId: line.favoriteItemId ?? null,
      // The reader writes the lists they are served, and only those (backend
      // `0201`, "What the build decided", point 8).
      canWrite: listId !== null && this.me.kind !== 'GUEST',
      tripItemId: this._tripItemOf(line.id),
      skipped: skipStands && line.quantity > 0,
      closed: newest?.outcome === 'NOT_AVAILABLE',
      act: this._actOf(line, newest),
      version: this._versions.get(line.id) ?? 1,
      unit: line.unit ?? 'UNIT',
      left: line.quantity,
      bought,
      asked: applied + line.quantity,
      boughtElsewhere,
      state: this._entryState(line, bought, boughtElsewhere),
      awaitingApproval: !line.approved,
      demandEditable: line.demandEditable,
      ...this._commentsOf(line, listId),
      // A chain, never a person, so every reader gets it (backend `0283`).
      preferredSupermarketId: line.preferredSupermarketId ?? null,
      canChooseSupermarket: listId !== null && this._mayChooseChain(line),
      categoryId: line.categoryId ?? null,
    };
  }

  /**
   * The count and the read only list of one line (backend `0281`): a count for
   * a reader who reads the list, which is a served list or the unserved one when
   * {@link readsUnservedList}, and null for anybody else, a guest always.
   */
  private _commentsOf(
    line: StoredLine,
    listId: string | null
  ): Pick<BasketRowEntry, 'commentCount' | 'commentListId'> {
    if (listId !== null && this.me.kind !== 'GUEST') {
      return { commentCount: line.comments ?? 0, commentListId: null };
    }
    if (line.listId === UNSERVED_LIST_ID && this._readsUnserved()) {
      return {
        commentCount: line.comments ?? 0,
        commentListId: UNSERVED_LIST_ID,
      };
    }
    return { commentCount: null, commentListId: null };
  }

  /** Whether the reader is served the unserved list as read only. */
  private _readsUnserved(): boolean {
    return this.readsUnservedList && this.me.kind !== 'GUEST';
  }

  /**
   * Whether the reader may set the chain of a line they write (backend `0283`):
   * an account, on an open basket, whose edit would not send the line back for
   * approval. This fake's line is pending or approved, and an approved one
   * reopens unless the reader holds `DECIDE` or `MANAGE`.
   */
  private _mayChooseChain(line: StoredLine): boolean {
    return (
      this.me.kind !== 'GUEST' &&
      isOpenBasket(this.status) &&
      (!line.approved || this.managesLists)
    );
  }

  /** The newest act of this basket on a line: a skip, or a settlement. */
  private _actOf(
    line: StoredLine,
    newest: Settlement | undefined
  ): BasketEntryAct | null {
    const skipped = line.skippedAt;
    if (
      skipped !== null &&
      (newest === undefined || skipped.getTime() > newest.at.getTime())
    ) {
      return {
        participantId: this.me.id,
        at: skipped.toISOString(),
        outcome: 'SKIPPED',
      };
    }
    return newest === undefined
      ? null
      : {
          participantId: newest.by,
          at: newest.at.toISOString(),
          outcome: newest.outcome,
        };
  }

  /**
   * A row's state, by the table of backend `0130` section 4, in its order.
   *
   * `SKIPPED` is absent because backend `0137` produces it and this fake does not
   * model a skip. Its place in the order is kept by the comment, so the day it
   * arrives it goes where the table says rather than wherever it fits.
   */
  private _state(
    lines: readonly StoredLine[],
    left: number,
    bought: number,
    boughtElsewhere: number
  ): BasketRowState {
    if (lines.every((line) => line.deleted)) {
      return 'REMOVED';
    }
    // Above `NOT_AVAILABLE` and above the two bought states, which is where the
    // table puts it: a skip is the newest thing said about a row that still has
    // something left to get, and it covers the row.
    if (this._skipStands(lines) && left > 0) {
      return 'SKIPPED';
    }
    const newest = this._newestOn(lines);
    if (newest?.outcome === 'NOT_AVAILABLE') {
      return 'NOT_AVAILABLE';
    }
    // Nothing left, and this basket bought some of it.
    if (left === 0 && bought > 0) {
      return 'DONE';
    }
    // Nothing left, none of it bought here, and somebody bought it lately
    // through another basket or on the list page (backend `0203`, section 3).
    if (left === 0 && boughtElsewhere > 0) {
      return 'BOUGHT_ELSEWHERE';
    }
    if (left > 0 && bought > 0) {
      return 'PARTLY';
    }
    return 'WANTED';
  }

  /**
   * The purchases other baskets made that are still inside the window.
   *
   * By {@link now}, which is the server's clock here. A purchase past the six
   * hours gives no row and no number, with no event: the next read simply does
   * not hold it.
   */
  private _recentElsewhere(): readonly ElsewherePurchase[] {
    const now = this.now().getTime();
    return this._elsewhere.filter(
      (purchase) => now - purchase.at.getTime() < ELSEWHERE_WINDOW_MS
    );
  }

  /**
   * Which kind of outside buy the newest one on these lines was (backend `0203`,
   * section 3): through another basket, or on the list page.
   */
  private _elsewhereNote(lines: readonly StoredLine[]): BasketRowNote {
    const ids = new Set(lines.map((line) => line.id));
    const newest = this._recentElsewhere()
      .filter((purchase) => ids.has(purchase.lineId))
      .reduce<ElsewherePurchase | null>(
        (held, purchase) =>
          held === null || purchase.at.getTime() >= held.at.getTime()
            ? purchase
            : held,
        null
      );
    return newest?.through === 'LIST'
      ? 'BOUGHT_ON_THE_LIST'
      : 'BOUGHT_ON_ANOTHER_BASKET';
  }

  /** The newest purchase another basket made on these lines, or null. */
  private _newestElsewhereAt(lines: readonly StoredLine[]): Date | null {
    const ids = new Set(lines.map((line) => line.id));
    const times = this._recentElsewhere()
      .filter((purchase) => ids.has(purchase.lineId))
      .map((purchase) => purchase.at.getTime());
    return times.length === 0 ? null : new Date(Math.max(...times));
  }

  /** One entry's own state, by the same table over that line alone. */
  private _entryState(
    line: StoredLine,
    bought: number,
    boughtElsewhere: number
  ): BasketRowState {
    const newest = this._newestOn([line]);
    if (newest?.outcome === 'NOT_AVAILABLE') {
      return 'NOT_AVAILABLE';
    }
    if (line.quantity === 0 && bought > 0) {
      return 'DONE';
    }
    if (line.quantity === 0 && boughtElsewhere > 0) {
      return 'BOUGHT_ELSEWHERE';
    }
    if (line.quantity > 0 && bought > 0) {
      return 'PARTLY';
    }
    return 'WANTED';
  }

  /**
   * Whether a skip on these lines is still inside its window.
   *
   * The newest skip across the group, because a skip covers the row: a second
   * one on either entry starts the window again.
   */
  private _skipStands(lines: readonly StoredLine[]): boolean {
    const at = this._skippedAt(lines);
    return at !== null && this.now().getTime() - at.getTime() < SKIP_WINDOW_MS;
  }

  /** The newest skip across these lines, or null if none was skipped. */
  private _skippedAt(lines: readonly StoredLine[]): Date | null {
    const times = lines
      .filter((line) => !line.deleted && line.skippedAt !== null)
      .map((line) => (line.skippedAt as Date).getTime());
    return times.length === 0 ? null : new Date(Math.max(...times));
  }

  /**
   * The note a row carries, which is `SKIPPED_EARLIER` and nothing else.
   *
   * Set once the window has passed and while nothing has been bought since: the
   * purchase is what ends a skip, so the note goes with it (backend `0137`).
   * The fake reads `bought` rather than comparing timestamps, which is the same
   * answer here because every fixture purchase predates every skip a spec makes.
   */
  private _note(
    lines: readonly StoredLine[],
    bought: number
  ): BasketRowNote | null {
    const at = this._skippedAt(lines);
    if (at === null || bought > 0) {
      return null;
    }
    return this.now().getTime() - at.getTime() < SKIP_WINDOW_MS
      ? null
      : 'SKIPPED_EARLIER';
  }

  /** The newest standing act of this basket on any of these lines. */
  private _newestOn(lines: readonly StoredLine[]): Settlement | undefined {
    const ids = new Set(lines.map((line) => line.id));
    return this._standing()
      .filter((act) => ids.has(act.lineId))
      .pop();
  }

  /** Every act that has not been taken back, oldest first. */
  private _standing(): Settlement[] {
    return this._settlements
      .filter((act) => !act.reverted)
      .sort(
        (left, right) =>
          left.at.getTime() - right.at.getTime() || left.id - right.id
      );
  }

  /**
   * Counted over rows that are not `REMOVED`, which is the server's rule.
   *
   * Here rather than by `basketRowsProgress`, although the two agree by
   * construction: that function is the client's, and this class answers as the
   * server. A fake that called the client's counter could not catch the day they
   * disagree, which is the one thing a spec over this is for.
   */
  private _progress(rows: readonly BasketRow[]): BasketProgress {
    // A buy made outside the basket counts for nothing in it (backend `0203`).
    const counted = rows.filter(
      (row) => row.state !== 'REMOVED' && row.state !== 'BOUGHT_ELSEWHERE'
    );
    return {
      done: counted.filter((row) => row.state === 'DONE').length,
      unavailable: counted.filter((row) => row.state === 'NOT_AVAILABLE')
        .length,
      total: counted.length,
    };
  }

  /** `total - done - unavailable`. A `SKIPPED` row is pending. */
  private _pending(rows: readonly BasketRow[]): number {
    const progress = this._progress(rows);
    return progress.total - progress.done - progress.unavailable;
  }

  // --- Writing ---------------------------------------------------------------

  /** Append one act of this basket on one line. */
  private _write(
    lineId: string,
    outcome: 'BOUGHT' | 'NOT_AVAILABLE',
    quantity: number,
    priceScopeId?: string,
    itemId?: string
  ): void {
    const line =
      outcome === 'BOUGHT'
        ? this._lines.find((held) => held.id === lineId)
        : undefined;
    // The units that met the ask (backend `0274`): what the line still asked for,
    // at most. The rest are above it, recorded and never subtracted.
    const applied =
      outcome === 'BOUGHT' ? Math.min(quantity, line?.quantity ?? 0) : 0;
    this._settlements.push({
      id: (this._settlementId += 1),
      lineId,
      outcome,
      quantity,
      applied,
      by: this.me.id,
      at: new Date(),
      ...(priceScopeId === undefined ? {} : { priceScopeId }),
      ...(itemId === undefined ? {} : { itemId }),
      reverted: false,
    });

    if (line !== undefined) {
      // What the household still asks for goes down by what was bought for it,
      // never below zero: buying three of a line that says two is allowed, and
      // the extra unit is recorded rather than subtracted twice.
      line.quantity -= applied;
      this._moved(lineId);
    }
  }

  /** The units of a buy that met the ask: all of it for a buy made before `0274`. */
  private _appliedOf(act: Settlement): number {
    return act.outcome === 'BOUGHT' ? (act.applied ?? act.quantity) : 0;
  }

  /**
   * Which entry gets what, when the caller did not say.
   *
   * Oldest entry first, up to what it still asks for, which is what the server
   * does with an absent `allocations`. Anything over the row's whole demand lands
   * on the anchor, because the extra unit is real and has to be recorded
   * somewhere.
   */
  private _divide(
    row: BasketRow,
    quantity: number
  ): readonly { lineId: string; quantity: number }[] {
    const shares: { lineId: string; quantity: number }[] = [];
    let left = quantity;

    for (const entry of row.entries) {
      if (left <= 0) {
        break;
      }
      const share = Math.min(entry.left, left);
      if (share > 0) {
        shares.push({ lineId: entry.lineId, quantity: share });
        left -= share;
      }
    }

    if (left > 0) {
      const anchor = row.entries[0];
      if (anchor !== undefined) {
        const held = shares.find((share) => share.lineId === anchor.lineId);
        if (held === undefined) {
          shares.push({ lineId: anchor.lineId, quantity: left });
        } else {
          held.quantity += left;
        }
      }
    }

    return shares;
  }

  /** The stored lines behind a row's live entries. */
  private _livesOf(row: BasketRow): StoredLine[] {
    const ids = new Set(row.entries.map((entry) => entry.lineId));
    return this._lines.filter((line) => ids.has(line.id));
  }

  /**
   * What every write answers: the named lines as they now stand (backend `0201`,
   * section 4).
   *
   * **A line that left the basket is absent**, which is a demand taken to zero
   * on a line nothing was bought of. That is the write succeeding: the list now
   * asks for nothing, which is what was asked for.
   */
  private async _result(lineIds: readonly string[]): Promise<BasketRowResult> {
    const wanted = new Set(lineIds);
    const entries = this._rows()
      .flatMap((row) => row.entries)
      .filter((entry) => wanted.has(entry.lineId));
    return { entries, skippedCount: 0 };
  }

  // --- Internals -------------------------------------------------------------

  /**
   * The named lines, as one row, or a refusal (backend `0201`, section 4).
   *
   * Every named line must be an entry of a row of this basket, else the whole
   * write is the one "Row not found" of the server, and the key must be one of
   * them. The numbers a write checks `from` against are the sums over the named
   * lines, so the answer is a row of exactly those entries.
   */
  private _requireLines(target: BasketRowTarget): BasketRow {
    const rows = this._rows();
    const named = new Set(target.lineIds);
    const entries = rows
      .flatMap((row) => row.entries)
      .filter((entry) => named.has(entry.lineId));
    const host = rows.find((row) =>
      row.entries.some((entry) => entry.lineId === target.rowKey)
    );

    if (
      host === undefined ||
      entries.length !== named.size ||
      !named.has(target.rowKey)
    ) {
      throw this._refuse('not_found', 404, 'No such row on this basket');
    }
    const left = entries.reduce((sum, entry) => sum + entry.left, 0);
    const bought = entries.reduce((sum, entry) => sum + entry.bought, 0);
    const asked = entries.reduce((sum, entry) => sum + entry.asked, 0);
    return { ...host, entries, left, bought, asked };
  }

  /**
   * Refuse a write whose starting number has moved.
   *
   * Two phones in one shop moving one row is the ordinary case, and a gesture
   * whose meaning depends on where it started must be refused rather than
   * reinterpreted (velista `0054`).
   */
  /**
   * Refuse a write made in another unit than the row's or the line's (velista
   * `0182`, backend `0246` section 3.2), as the server does.
   */
  private _requireUnit(
    unit: LineUnit | undefined,
    actual: LineUnit | undefined
  ): void {
    // Absent is a count on both sides, as a caller from before velista `0182` reads.
    if ((unit ?? 'UNIT') !== (actual ?? 'UNIT')) {
      throw this._refuse(
        'line_unit_mismatch',
        409,
        'This line counts in another unit'
      );
    }
  }

  private _requireFrom(from: number, actual: number): void {
    if (from !== actual) {
      throw this._refuse(
        'stale_quantity',
        409,
        'Somebody else changed this line'
      );
    }
  }

  private _requireLive(): void {
    if (!isOpenBasket(this.status)) {
      throw this._refuse('basket_finished', 409, 'This basket is finished');
    }
  }

  private _refuse(
    code: ErrorCode,
    status: number,
    detail: string
  ): GatewayError {
    return new GatewayError({
      code,
      status,
      correlationId: 'memory',
      detail,
    });
  }

  /** Guests do not inspect each other (plan 0051, section 5.2). */
  private _withoutDevice(person: BasketParticipant): BasketParticipant {
    const { device: _device, ...rest } = person;
    return rest;
  }
}
