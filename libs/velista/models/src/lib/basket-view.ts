import type { AddOutcome } from './add-choice';
import type { ProductOffer } from './domain';
import type {
  BasketChangeMark,
  BasketKind,
  BasketRowNote,
  BasketRowState,
  BasketStatus,
  BasketUsualState,
  ParticipantKind,
  SettlementOutcome,
} from './enums';
import { isOpenBasket } from './enums';
import type { LineAsk } from './line-products';
import type { LineUnit, PieceEstimate } from './line-unit';
import type { ProductCategory } from './product-category';
import type { AbsorbedExtra } from './requests';
import type { ShopSectionName } from './shop';
import type { LocalizedName } from './shopping-profile';

/**
 * The basket: what the person carrying it around the shop sees (plan 0044).
 *
 * Rule D4 (plan 0004, section 4.1): these are **ours**, mapped from `unknown` at
 * the boundary, never the gateway's DTOs passed through. The names are the app's
 * own — a `BasketRowView` on the wire is a {@link BasketRow} here, because the
 * screen is called the basket and nothing in the interface says "generated list".
 *
 * ## The one idea the whole file turns on
 *
 * **A basket stores none of this** (backend `0136`). It holds a header, a rule
 * saying which lists it covers and the people on it, and every number below is
 * read out of those lists on every request. So the client stores none of it
 * either: nothing here is patched, recomputed or kept in step by hand, and a
 * write answers the row it changed rather than a delta to apply to one.
 *
 * That is why {@link BasketRow.left}, {@link BasketRow.bought},
 * {@link BasketRow.asked} and {@link BasketRow.state} sit beside each other with
 * no function deriving one from another. `basketLineState` and `outstanding` were
 * exactly that arithmetic, and plan 0090 deleted them: the server counts, and a
 * second count on this side is a way for one screen to disagree with itself.
 *
 * ## A row is not a line
 *
 * One thing to buy can be asked for by two households, and it is one thing to
 * pick off one shelf. So a **row** is the covered lines that count as the same
 * product, or that share a name when they hold none (backend `0201`), each of
 * them an **entry**, and a write names the lines of the row it acts on.
 *
 * ## Redaction is a list this reader was served
 *
 * {@link Basket.lists} holds the covered lists this reader holds `WRITE` on, and
 * no others: empty for a guest, and their own for a registered co shopper. An
 * entry whose {@link BasketRowEntry.listId} is `null` belongs to a list this
 * reader was not served, so the client knows how much and never where. No flag
 * for the whole basket answers it any more, because the question is now asked per
 * entry and answered by the data itself.
 */

/**
 * One person acting on a shared basket.
 *
 * `displayName` is **unverified text typed on an unauthenticated link**, so it is
 * what the screen shows and never what anything is keyed by. Two guests can both
 * type "Dani"; {@link id} is what tells them apart, which is why every attribution
 * on a line is an id resolved against this list rather than a name copied onto the
 * row (plan 0051, section 3.5).
 */
export interface BasketParticipant {
  id: string;
  kind: ParticipantKind;
  /** Null when a guest skipped the prompt; the screen renders `Guest N`. */
  displayName: string | null;
  /**
   * The account holder's own name, as it stood when they joined (luna `0054`,
   * section 2).
   *
   * Null for a guest, who has no account to take one from. **A separate field from
   * {@link displayName} and not a value written into it**, because they are different
   * facts: one is unverified text typed on an unauthenticated link and the other is an
   * account's own name, and `0051` section 3.5 rests on being able to tell them apart.
   * A guest typing "Dani" must not be indistinguishable from an account called Dani.
   *
   * A **snapshot**, like a zone membership's: somebody who renames their account keeps
   * the old name on baskets they have already joined, because the alternative is a
   * join at read time on the one screen that is refetched every time anybody settles
   * anything.
   *
   * Null on a basket generated before that plan shipped, which is what the role word
   * fallback in `participantName` still exists to draw.
   */
  username: string | null;
  /** Monotonic per basket, so the fallback label is stable. Guests only. */
  guestNumber: number | null;
  /** Set for `OWNER` and `REGISTERED`, null for a `GUEST`. */
  userId: string | null;
  joinedAt: Date | null;
  lastSeenAt: Date | null;
  /** Null for the owner, who arrived by owning the basket rather than by a link. */
  shareLinkId: string | null;
  /**
   * The device string, present only for a reader who passes the all or nothing
   * rule (plan 0051, section 5.2). Guests do not get to inspect each other.
   */
  device?: string | null;
  /**
   * When this person's visit ends, and null when it does not (backend `0140`,
   * section 8).
   *
   * Null for the owner and for a person the owner added by name. Set, to
   * {@link LINK_VISIT_HOURS} after their own join, for everybody a link let in,
   * guest or signed in alike.
   *
   * **A moment to display and never a decision.** Whether it has passed is the
   * server's answer, read by asking again, so every comparison of this with the
   * device clock chooses a sentence and none of them grants or refuses anything.
   * Read it through {@link isNamedPerson} and {@link isLinkVisitor} rather than
   * by hand, so the two words this whole series is written in have one
   * definition.
   */
  expiresAt: Date | null;
}

/**
 * How long a link accepts joins, and how long a visit it let in lasts (backend
 * `0130`, section 11, decision 6).
 *
 * A constant rather than a `12` inside a sentence, so the day the number moves
 * it moves in one place per side. The join page's offer screen is the one
 * screen that says it before there is a participant to read an `expiresAt`
 * from.
 */
export const LINK_VISIT_HOURS = 12;

/**
 * How long before a visit ends the basket stops being quiet about it (velista
 * `0094`, section 5).
 */
export const VISIT_WARNING_MINUTES = 30;

/**
 * Somebody the owner put on this basket **by name**, who stays until they are
 * removed (backend `0130`, section 3).
 *
 * The owner is not one. They arrived by owning the basket, and no screen offers
 * to keep them on it.
 */
export function isNamedPerson(participant: BasketParticipant): boolean {
  return participant.expiresAt === null && participant.kind !== 'OWNER';
}

/**
 * Somebody a link let in, whose time on this basket runs out.
 *
 * One field tells the two apart, which is why both words are derived here
 * rather than by each screen: a guest and a signed in visitor are the same case
 * to every sentence in velista `0094`, and the owner is neither.
 *
 * A **type predicate**, so the screens that go on to print the moment get it
 * narrowed rather than asserting it back. Every caller wants the date
 * immediately after asking the question, and a cast there would be the same
 * rule written twice, once in a place nothing checks.
 */
export function isLinkVisitor(
  participant: BasketParticipant
): participant is BasketParticipant & { expiresAt: Date } {
  return participant.expiresAt !== null && participant.kind !== 'OWNER';
}

/**
 * Why this reader is no longer on a basket (velista `0094`, section 2).
 *
 * `REMOVED` is somebody taking the basket back, `EXPIRED` is a visit running
 * out, and `UNKNOWN` is a refusal that named neither. `UNKNOWN` draws what
 * `REMOVED` draws, because the ordinary sentence is the safer one to be wrong
 * with: the eviction event carries no reason at all, so a socket that was swept
 * always lands here and must not claim a cause it was not told.
 */
export const BASKET_ACCESS_ENDED_REASONS = [
  'REMOVED',
  'EXPIRED',
  'UNKNOWN',
] as const;

export type BasketAccessEnded = (typeof BASKET_ACCESS_ENDED_REASONS)[number];

export const BASKET_ACCESS_ENDED_FALLBACK: BasketAccessEnded = 'UNKNOWN';

/**
 * A moment velista `0094` prints: a clock time, and the day when that time is
 * not today's.
 *
 * Two fields rather than one string because the sentences around them differ.
 * The share sheet has a key per shape ("Works until 18:40" against "Works until
 * tomorrow, 07:15") and the notices have one key that interpolates whichever
 * applies, so the join belongs to the caller and the formatting belongs here.
 */
export interface VisitMoment {
  /** "18:40", in the reader's language. */
  readonly time: string;
  /** "tomorrow", or "3 September". Null when the moment is today. */
  readonly day: string | null;
}

/**
 * When something ends, written the way section 9 asks for it.
 *
 * The day is included whenever it is not today's, so "07:15" is never ambiguous
 * to somebody who cannot glance at a clock. Tomorrow is named rather than
 * dated, through `Intl.RelativeTimeFormat` with `numeric: 'auto'`, which is the
 * one form of it a language writes as a word; anything further out takes the
 * date, because "in 2 days" is harder to act on than "5 September".
 *
 * **`Intl` and never `DatePipe`**, for `formatGeneratedDate`'s reason: the pipe
 * needs `registerLocaleData` and a `LOCALE_ID` this app never sets, because its
 * language is runtime state rather than the shell's build time locale.
 *
 * Comparing this with the device's clock decides a sentence and nothing else.
 * Whether the visit or the link has actually ended is the server's answer.
 *
 * @param now Passed in rather than read from the clock, so "tomorrow" is
 *   testable without waiting for midnight.
 */
export function formatVisitMoment(
  at: Date,
  locale: string,
  now: Date = new Date()
): VisitMoment {
  const time = formatOrIso(at, () =>
    new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at)
  );

  const days = calendarDaysBetween(now, at);
  if (days === 0) {
    return { time, day: null };
  }

  const day =
    days === 1
      ? formatOrIso(at, () =>
          new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
            1,
            'day'
          )
        )
      : formatOrIso(at, () =>
          new Intl.DateTimeFormat(locale, {
            day: 'numeric',
            month: 'long',
          }).format(at)
        );

  return { time, day };
}

/**
 * Whole calendar days from one moment to another, in the device's own zone.
 *
 * By the calendar and not by elapsed hours, which is `isSameDay`'s reason: a
 * visit ending at one in the morning ends tomorrow even though it is four hours
 * away, and one ending at eleven tonight ends today even though it is eleven.
 */
function calendarDaysBetween(from: Date, to: Date): number {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

/**
 * Format, or fall back to something ugly and true.
 *
 * `Intl` throws a `RangeError` on a tag it does not recognise, and this feeds a
 * notice drawn over a working screen: a throw here would take the screen with
 * it over a language tag.
 */
function formatOrIso(at: Date, format: () => string): string {
  try {
    return format();
  } catch {
    return at.toISOString();
  }
}

/**
 * One participant **connected to the basket right now** (backend `0051`, section 7).
 *
 * Deliberately not a {@link BasketParticipant}, and the difference is the whole point
 * of the type. A participant is somebody who *may* open this basket; an entry here is
 * somebody who has it open. Those diverge exactly when it matters, which is after a
 * trip, when everybody has gone home and the basket still has four participants.
 *
 * One person on a phone and a laptop is two participants and appears twice, which is
 * truthful: it is two sessions. Nothing here is deduplicated by name, because a typed
 * name is not an identity (section 3.5).
 *
 * It carries **no device and no join time**. Presence says somebody is here; it does
 * not say what they are holding, and no guest learns another guest's device.
 */
export interface BasketPresenceEntry {
  participantId: string;
  kind: ParticipantKind;
  displayName: string | null;
  guestNumber: number | null;
  userId: string | null;
}

/**
 * A product a line may mean: its pick, or one of the options behind it.
 *
 * ## The price, and what it is not
 *
 * {@link offer} is the cheapest price at the run's scopes, and it is **null
 * wherever nothing was harvested there**, which is every product in staging and
 * production, where the harvester is off on purpose. No layout may depend on it
 * existing: a row with a price and a row without are the same shape.
 *
 * **The pick is still the first option added and not the cheapest.** Backend
 * `0050` resolves it by insertion order and `0066` section 6 keeps it that way,
 * so nothing here marks the pick as the best buy. What the pick sheet does
 * instead is mark which option *is* the cheapest, so a shopper can see that the
 * default is not it and change it in one tap.
 */
export interface BasketProduct {
  id: string;
  /**
   * Both languages, resolved by the component with `inLocale`, not here.
   *
   * A mapper has no locale: it runs at the HTTP boundary, and the reader's
   * language can change under a rendered page without a refetch. This follows
   * `Supermarket.name`, which is the same catalog field on the same reasoning.
   */
  name: LocalizedName;
  brand: string | null;
  /**
   * The catalog's picture of the product, or null for one it has none of. Drawn
   * on the line sheet's product card, where the carton glyph takes its place.
   */
  readonly imageUrl: string | null;
  /**
   * The group this product belongs to, or null. A group is one product sold under
   * several labels, so its other members are what "change product" offers, and the
   * row marks a product that is not the cheapest of them.
   */
  readonly productGroupId: string | null;
  /** e.g. `1` with {@link BasketProduct.unit} `LITER`. Null when catalog does not know. */
  size: number | null;
  unit: string | null;
  /**
   * The approximate weight of one piece in grams, when the chain says it varies
   * (backend 0244). Null for a product with a size, and for a product sold by
   * the kilo with no stated weight.
   */
  readonly approxWeight: number | null;
  /**
   * The step a curator set, in base units (backend `0261`), or null for the
   * default. Required, so a conversion to another product shape cannot drop it
   * unseen.
   */
  readonly quantityStep: number | null;
  /**
   * How many units the pack holds, a whole number from 2, or null for a product
   * that is not a pack (backend `0162`). The size is the whole pack.
   */
  readonly packCount: number | null;
  /**
   * How many pieces the whole product holds, across its pack, a whole number
   * from 2, or null (backend `0278`). Only beside a size in grams or millilitres.
   */
  readonly pieceCount: number | null;
  /** The cheapest price at the run's scopes, or null where there is none. */
  readonly offer: ProductOffer | null;
  /**
   * One offer per scope that lists this product, cheapest first (velista `0078`,
   * section 2; backend `0109`).
   *
   * What {@link offer} cannot answer. That one is a `DISTINCT ON (itemId)`, so it
   * says which scope is cheapest and never which scopes carry the product at all,
   * and a view of one shop's prices needs the second question answered: standing in
   * a Mercadona, what this chain charges and whether it stocks the line are two
   * different things and the cheapest price anywhere says neither.
   *
   * **Empty means unlisted everywhere**, and it means that for exactly the reason a
   * row with `available = false` never reaches here: the server excludes it, so
   * absent is the only way a product can fail to be listed and there is no third
   * state to draw. Empty is also what an older backend answers, which draws as a
   * basket nobody has priced and is the same screen staging and production already
   * show.
   */
  readonly offers: readonly ProductOffer[];
  /**
   * What the shop the basket was read at says about this product (velista `0102`;
   * backend `0163`, section 2), or null when the read named no shop.
   *
   * **The server decides the price at a shop**, from that shop's own stack of
   * scopes, so nothing here picks a scope out of {@link offers} for a shop: a row
   * with a shop chosen draws this and nothing else.
   */
  readonly atShop: BasketProductAtShop | null;
  /**
   * What aisles this product belongs to, for the category grouping (velista
   * `0077`, section 2).
   *
   * A list since `0077`, for the day the wire carried several, which is backend
   * `0166`: rows of the catalog's tree in the catalog's order (velista `0118`).
   * Empty when none was readable, and the grouping then puts the row in its last
   * section, as it does a row with no product.
   */
  readonly categories: readonly ProductCategory[];
  /**
   * Which of the read's shop's sections hold this product (velista `0120`; backend
   * `0167`, section 4), or null when the read named no shop, or the server could
   * not read that shop's sections.
   *
   * **Empty is an answer**: no section of this shop holds it, so the aisle grouping
   * draws it under its own categories after the aisles. Null is no answer at all,
   * and draws exactly as a shop nobody has configured.
   */
  readonly sectionIds: readonly string[] | null;
}

/**
 * One price scope the basket was priced against, described for a person
 * (velista `0062`, section 3; `BasketPriceScopeView` on the wire).
 *
 * A scope is the set of stores a chain charges the same in: the right key for a
 * price and not something to show anybody, so a row resolves the id here and
 * draws the chain, and the pick sheet draws the shop too when there is one.
 */
export interface BasketPriceScope {
  readonly priceScopeId: string;
  /**
   * The chain's id (`PriceScopeChainView.supermarketId`), which is what the shop
   * picker groups a basket's shops by (velista `0124`). Null only from a server
   * that did not send it.
   */
  readonly supermarketId: string | null;
  /** The chain's logo, or null for none yet, which draws its initial. */
  readonly logoUrl: string | null;
  /** Both locales, resolved with `inLocale` where drawn. Never flattened in the mapper. */
  readonly supermarketName: LocalizedName;
  /**
   * The shops. **Empty for a reader the server withheld them from**, per
   * backend `0066` section 5, and empty for a scope whose stores catalog cannot
   * place. Both draw the chain and no address, and no control anywhere is
   * offered over the distinction, which is why this is an empty array and not
   * an optional field like `origins`: a second representable state would exist
   * only to be collapsed at every call site.
   */
  readonly locations: readonly ScopeLocation[];
  /**
   * Whether this scope quotes at least one product of the basket (backend
   * `0213`). False for a scope of the profile that prices nothing here, which
   * the shop picker still lists so that its chain stays choosable, and draws
   * with a line that says so (velista `0153`). True from a server that did not
   * send it, which only named the scopes that quote something.
   */
  readonly quotesBasket: boolean;
}

/**
 * One product at one shop (velista `0102`; `BasketProductAtShopView` on the wire).
 *
 * Every field can be null on its own, and each null means something different. A
 * null {@link price} is a shop that has no price for the product, which is what
 * sinks a row as "not listed" (`0078`). A null {@link available} is a shop nobody
 * has said anything about, which is most shops today and is never drawn.
 */
export interface BasketProductAtShop {
  /**
   * The scope whose price won at this shop, which is what a settle made here sends
   * as its `priceScopeId`. Null exactly when {@link price} is.
   */
  readonly priceScopeId: string | null;
  readonly price: number | null;
  readonly currency: string | null;
  /**
   * What catalog has stored about this product at this shop: true, false, or null
   * for nothing stored. **Read and never inferred**, so a chain that stocks the
   * product says nothing about this door.
   */
  readonly available: boolean | null;
}

/**
 * A shop, named for a person (velista `0102`; `BasketShopView` on the wire).
 *
 * The one model for "where somebody is buying", whichever read named it: the
 * basket's own shop, or a shop picked from the basket's scopes on this device.
 * The chain and the shop's own name stay {@link LocalizedName}s, for the reason
 * `BasketProduct.name` gives: the reader's language can change under an open page.
 */
export interface BasketShop {
  /** The `supermarket_locations` id, which is what a read and a settle send. */
  readonly id: string;
  /** The chain's id, or null where the read named the chain and not its id. */
  readonly supermarketId: string | null;
  readonly chain: LocalizedName;
  /** The shop's own name, which most shops of a chain do not have. */
  readonly label: LocalizedName | null;
  readonly address: string | null;
  readonly city: string | null;
  readonly postalCode: string | null;
  /**
   * Whether the shop's postal code is one of the basket owner's areas (backend
   * `0163`, section 3), or null where no read said.
   *
   * False draws "Outside your areas" wherever the shop is named. Null draws
   * nothing: a shop picked from the basket's own scopes is one of the profile's
   * shops, and the server states the fact only for a shop it was asked about.
   */
  readonly inProfile: boolean | null;
  /**
   * The chain's logo, or null for none yet (backend `0170`), which draws the
   * chain's initial wherever the shop is drawn.
   */
  readonly logoUrl: string | null;
  /** The shop's sections in its own order, empty when the chain has none. */
  readonly sections: readonly ShopSectionName[];
}

/** One shop of a scope, as much of it as the pick sheet draws. */
export interface ScopeLocation {
  readonly id: string;
  /** The shop's own name, both locales. Null where catalog has none. */
  readonly label: LocalizedName | null;
  readonly address: string | null;
  readonly city: string | null;
  readonly postalCode: string | null;
  /** The shop's sections in its own order, empty when the chain has none. */
  readonly sections: readonly ShopSectionName[];
}

/**
 * One covered list line inside a row (backend `0130`, section 3).
 *
 * The line a household actually wrote, seen through the basket that covers it.
 * A row's entries are its whole demand: two households asking for milk are two
 * entries of one row, and the numbers here are that one household's.
 *
 * ## Why an entry carries a state of its own
 *
 * A row under a list's heading is drawn for one entry (velista `0077`,
 * section 4), and whether **that** list's share is done is a different question
 * from whether the row is. The server answers both, so neither is worked out
 * here.
 */
export interface BasketRowEntry {
  readonly lineId: string;
  /**
   * The list this entry is on, or null for a list this reader was not served.
   *
   * Null rather than absent, unlike the optional fields the old line model
   * redacted by omission: there is one question here and it is "may I name this
   * list", so one representable answer. The mapper drops a list id that
   * {@link Basket.lists} has no ref for to null as well, so the rest of the
   * client has a single test for "served" and cannot disagree with itself.
   */
  readonly listId: string | null;
  /**
   * The name of the line on its own list (backend `0201`, section 3). The sheet
   * of a row draws it under the list, and the search of the page matches it.
   */
  readonly content: string;
  /** The products of the line, in the order the line holds them. */
  readonly itemIds: readonly string[];
  /** The favourite of the line, or null. */
  readonly favoriteItemId: string | null;
  /**
   * Whether the reader may edit this line, by the server: they hold `WRITE` on
   * its list themselves. False for a guest.
   */
  readonly canWrite: boolean;
  /**
   * The product of the latest standing buy of this line through this basket in
   * its trip, or null (backend `0201`, section 1). While it is set the line
   * counts as that product, so a value that differs from the row's
   * {@link BasketRow.productId} means the line belongs to another row now, and
   * only a read can say which.
   */
  readonly tripItemId: string | null;
  /** A standing skip of this basket on the line (backend `0137`). */
  readonly skipped: boolean;
  /** The newest act of this basket on the line is "they had none", and it holds. */
  readonly closed: boolean;
  /**
   * The newest standing act of this basket on the line, or null (backend
   * `0204`). Read so that a row rebuilt from the entries of a write answer names
   * who touched it last, as the read does. `at` orders two acts and is never
   * compared with this device's clock.
   */
  readonly act: BasketEntryAct | null;
  /**
   * `list_lines.version` as the server last stated it (backend `0204`, section
   * 5). Kept to drop a patch older than the entry (velista `0143`, section 2). It
   * does not rise on a skip or on "they had none", so two states of one entry
   * can carry one version.
   */
  readonly version: number;
  /**
   * What `left`, `bought` and `asked` count (velista `0182`): the row's unit,
   * since a row is one unit (backend `0246` M6).
   */
  readonly unit: LineUnit;
  /**
   * The line's own estimate of one piece (velista `0227`, backend `0299`), or
   * null. Two lines of one row can state two, so a row is priced line by line.
   */
  readonly pieceEstimate: PieceEstimate | null;
  readonly left: number;
  readonly bought: number;
  readonly asked: number;
  /**
   * Units of this line bought lately through **another** basket, or through none
   * (velista `0131`; backend `0188`). Zero when there are none.
   *
   * A count and nothing else: it names no person and no basket. It is in neither
   * {@link bought} nor {@link asked}, which count this basket alone, and no count
   * or sum of the page reads it (velista `0142`, section 3).
   */
  readonly boughtElsewhere: number;
  /** This entry's own state, by the server. Never `REMOVED` (backend `0136`). */
  readonly state: BasketRowState;
  /**
   * The line awaits the household's approval, mapped from the wire's
   * `approvalStatus`.
   *
   * A boolean because the client asks one thing of it: whether to draw the
   * caption saying the list has not agreed yet. `REJECTED` never arrives, since
   * a rejected line is not covered and so is never a row.
   */
  readonly awaitingApproval: boolean;
  /**
   * Whether this entry's demand can be changed, **by the server**.
   *
   * It asks the rule of the basket's owner rather than of the reader, and no
   * client rule can replace it: a reader never learns the owner's permissions,
   * and a guest has none of their own to ask about. Velista `0092` draws the
   * control this gates; until then it is carried and not read.
   */
  readonly demandEditable: boolean;
  /**
   * How many comments the line has, all of them (backend `0281`), or null when
   * the reader cannot read the line's list: every entry of a guest, and every
   * entry of an older server. Per reader, so a room patch never carries it and
   * both fold paths keep the last value a read or a write answered.
   */
  readonly commentCount: number | null;
  /**
   * The line's list when the reader reads it and does not write it (backend
   * `0281`), named in {@link Basket.commentLists}, or null. Null on a served
   * entry, whose list is {@link listId}, and on an entry the reader cannot read.
   */
  readonly commentListId: string | null;
  /**
   * The chain the line prefers (velista `0135`; backend `0283`), or null for any.
   * It names a chain and never a person, so every reader gets it, a guest too.
   */
  readonly preferredSupermarketId: string | null;
  /**
   * Whether this reader may set the chain of this line from the basket (backend
   * `0283`): they write its list, the edit would not send the line back for
   * approval, and the basket is open. False for a guest and for an older server.
   */
  readonly canChooseSupermarket: boolean;
  /**
   * The category the line stores, or null (backend `0298`): a root of the catalog's
   * tree. The row says the same one, see {@link BasketRow.categoryId}, except that a
   * line with a product can store one that its row does not count.
   */
  readonly categoryId: string | null;
}

/**
 * The newest thing a basket did to one line: a purchase, "they had none", or a
 * skip (backend `0204`, section 2).
 *
 * `outcome` is a plain string, because the one question the rules ask of it is
 * whether it was a skip. `at` is the server's instant, as it was sent.
 */
export interface BasketEntryAct {
  readonly participantId: string | null;
  readonly at: string;
  readonly outcome: string;
}

/**
 * One thing to buy, however many households asked for it.
 *
 * ## The key is a line id, and that is not an accident
 *
 * A row is recomputed on every read, so the group has no identity of its own.
 * Its anchor's line id is the closest thing to a stable name, and **any** entry's
 * id addresses the row on a write, which is what stops the next tap on a row
 * whose anchor was just bought to zero from being a not found.
 *
 * It follows that the key can change under an open sheet: somebody adds an
 * earlier "Milk" on another list, a rename merges two lines, the anchor is
 * deleted. `BasketStore.rowFor` is how a sheet finds its row again, by key and
 * then by any entry's line id (velista `0090`, section 7.3).
 */
export interface BasketRow {
  /** The anchor's list line id. The key on the wire and in a sheet's URL. */
  readonly rowKey: string;
  /**
   * The anchor's name. A row with a product is named by the product, and this
   * is what it draws when the catalog cannot name that product.
   */
  readonly content: string;
  /**
   * The product every entry of this row counts as, or null for a row whose
   * lines hold no product (backend `0201`, section 2).
   *
   * One product or none, never a set: the server decides which product each
   * line counts as (its buy in this trip, its favourite, its cheapest, its
   * first), and merges the lines that agree.
   */
  readonly productId: string | null;
  /**
   * The category every line of this row stores, or null (backend `0298`): beside the name,
   * what a row with no product is. Always null on a row with a product. Its name is
   * in {@link Basket.categories}. The rule is in `basket-row-category.ts`.
   */
  readonly categoryId: string | null;
  /**
   * What `left`, `bought` and `asked` count (velista `0182`, backend `0246`
   * section 3.4). A row is one unit, so two lines of one product in two units
   * are two rows.
   */
  readonly unit: LineUnit;
  readonly left: number;
  readonly bought: number;
  readonly asked: number;
  /**
   * The sum of the entries' `boughtElsewhere` (velista `0131`; backend `0188`):
   * units somebody bought lately through another basket, or through none.
   *
   * The server keeps such a row for six hours, by its own clock, and the row
   * leaves when a read no longer holds it. Nothing on this side counts the hours,
   * and no count or sum of the page reads the number (velista `0142`, section 3):
   * a buy made outside this shopping list counts toward nothing in it.
   */
  readonly boughtElsewhere: number;
  readonly state: BasketRowState;
  /** A fact about the row's past worth a caption, or null. */
  readonly note: BasketRowNote | null;
  /** When the fact behind {@link note} happened. Null exactly when `note` is. */
  readonly noteAt: Date | null;
  /**
   * What changed about this row since this viewer last looked.
   *
   * Carried by the model here and drawn by velista `0093`, so the mapper and the
   * store are written once. Null on every row until backend `0138` produces it.
   */
  readonly mark: BasketChangeMark | null;
  /**
   * True while any entry awaits its household's approval.
   *
   * **Never named `pending`**: that word is the count on {@link Basket.pending},
   * and one word for two facts is how a screen comes to say the wrong number.
   */
  readonly awaitingApproval: boolean;
  /**
   * The participant behind the newest standing act on this row, or null.
   *
   * An id and never a name, for {@link BasketParticipant.displayName}'s reason:
   * a typed name is not an identity, so every attribution is resolved against
   * {@link Basket.participants}.
   */
  readonly touchedBy: string | null;
  readonly touchedAt: Date | null;
  /** Oldest first, the anchor at index 0. */
  readonly entries: readonly BasketRowEntry[];
  /**
   * How often this row's lines were bought at the chain of the shop the read was
   * made at, or null (backend `0165`; velista `0104`).
   *
   * Null on a read with no shop, and on the row a write answers, which carries
   * none: `BasketStore` keeps the value of its last read for such a row. The
   * numbers are the server's and **never recounted here**.
   */
  readonly usual: BasketRowUsual | null;
}

/**
 * Whether and how often a row was bought at the read's chain (backend `0165`,
 * section 2).
 *
 * `bought` and `of` are averages over the row's lines, rounded by the server, so
 * a row merging three lines still says a number from 0 to 6. "Here" is the
 * **chain**: a purchase at any shop of it counts, so nothing about this names a
 * street.
 */
export interface BasketRowUsual {
  readonly state: BasketUsualState;
  /** Purchases at the read's chain, 0 to 6. Never 0 on `HERE`. */
  readonly bought: number;
  /** Purchases counted, 0 to 6. 0 only on `NEVER_BOUGHT`. */
  readonly of: number;
}

/**
 * A covered list this **reader** holds `WRITE` on (backend `0130`, section 6).
 *
 * The whole of the client's redaction rule, and it is a list rather than a flag:
 * a guest is served an empty array, a registered co shopper is served the lists
 * they write themselves, and the owner is served all of them. An entry naming a
 * list that is not here is an entry this reader may not place.
 *
 * The name is reused on purpose. Today's `BasketListRef` described the send
 * picker of velista `0068`, which has nothing left to pick: a line is on a list
 * or it does not exist.
 */
export interface BasketListRef {
  readonly listId: string;
  readonly name: string;
  readonly zoneId: string;
  readonly zoneName: string;
}

/**
 * A covered list this reader reads and does not write (backend `0281`), named
 * for the comments of its lines alone. Never one of {@link Basket.lists}, which
 * keeps meaning "served".
 */
export interface BasketCommentListRef extends BasketListRef {
  /** The reader holds `DECIDE` on the list, which lets them comment. */
  readonly canComment: boolean;
}

/**
 * What one scope charges for a product, or null when that scope does not list it
 * (velista `0078`, section 2).
 *
 * The one place the lookup lives, so the row that draws a price and the pipeline
 * that decides a line has sunk cannot answer the question differently. A product
 * this basket has no entry for at all answers null too, which is the same null: to
 * the reader, a pick the catalog cannot resolve and a pick this chain does not
 * stock are both "no price from here".
 *
 * Null rather than the cheapest offer as a fallback. Quoting Dia's price under a
 * heading that says Mercadona is the defect this whole plan exists to remove.
 */
/**
 * The product a row is, or undefined for a row that is none.
 *
 * {@link BasketRow.productId}, named by the products the read carried (backend
 * `0201`). One function so the search, the price mark, the total and the row
 * itself all resolve the same product. Undefined for a row whose lines hold no
 * product, and undefined for a product the catalog could not name this time,
 * which are the same nothing to draw.
 */
export function basketRowPick(
  row: Pick<BasketRow, 'productId'>,
  products: ReadonlyMap<string, BasketProduct>
): BasketProduct | undefined {
  return row.productId === null ? undefined : products.get(row.productId);
}

/**
 * Whether a row or an entry is drawn crossed out: a thing nobody needs to buy
 * from this shopping list any more (velista `0142`, section 1).
 *
 * Two states, one look. `REMOVED` is a row whose lines all left the coverage
 * (velista `0093`, section 4). `BOUGHT_ELSEWHERE` is a row nothing is left of,
 * which this shopping list bought none of, because somebody bought it through
 * another shopping list or on the list page (backend `0203`, section 3). Neither
 * is a thing to buy, so every count, every filter and the order of the page ask
 * this one question, and the two cannot drift apart.
 */
export function isCrossedOutRow(unit: Pick<BasketRow, 'state'>): boolean {
  return unit.state === 'REMOVED' || unit.state === 'BOUGHT_ELSEWHERE';
}

/**
 * The rows every count on the basket page is over: every row that is not
 * crossed out ({@link isCrossedOutRow}).
 *
 * **One selector, read by every count**, which is the whole of it (velista
 * `0093`, section 4). A crossed out row is information about the basket rather
 * than a thing to buy, so the tools bar's total, its shown, the chip row's pair,
 * "all done" and the total of plan `0132` each leave it out; before this each of
 * them counted array elements, and an arriving `REMOVED` row made an unfiltered
 * basket report more rows than it holds. A buy made outside this shopping list
 * counts toward nothing in it (velista `0142`, section 3).
 *
 * It does **not** touch the progress numbers. Those are the server's
 * {@link Basket.progress}, which already excludes these rows, and this side
 * never recounts them (velista `0060`, section 4).
 *
 * By identity when nothing is dropped, which is the ordinary case, so a page
 * that asks this on every render re-renders nothing.
 */
export function countableBasketRows(
  rows: readonly BasketRow[]
): readonly BasketRow[] {
  return rows.some(isCrossedOutRow)
    ? rows.filter((row) => !isCrossedOutRow(row))
    : rows;
}

export function offerAt(
  product: BasketProduct | undefined,
  priceScopeId: string
): ProductOffer | null {
  if (product === undefined) {
    return null;
  }
  return (
    product.offers.find((offer) => offer.priceScopeId === priceScopeId) ?? null
  );
}

/**
 * The product a basket row prices: what is in the trolley.
 *
 * The row's own product since backend `0201`: a row is one product, so there is
 * nothing left to choose between. One function, so the row that draws a price, the
 * total and the settle that names its product resolve the same one.
 */
export function basketRowProduct(
  row: Pick<BasketRow, 'productId'>,
  products: ReadonlyMap<string, BasketProduct>
): BasketProduct | null {
  return basketRowPick(row, products) ?? null;
}

/**
 * A price a row draws, and the scope it was read at.
 *
 * Narrower than {@link ProductOffer} because it has two sources: the cheapest offer
 * anywhere, and a product's price at one shop, which carries a number and a scope and
 * nothing else. The row draws the number and a settle sends the scope.
 */
export interface ShownPrice {
  readonly price: number;
  readonly currency: string | null;
  readonly priceScopeId: string;
  /**
   * The server's price of one piece of a kilo piece (backend 0244), or null.
   * See {@link ProductOffer.piecePrice}.
   */
  readonly piecePrice: number | null;
}

/**
 * The price a basket row draws for its product (velista `0078`, section 5; `0102`).
 *
 * **The shop's**, when the rows are read at one: the product's `atShop`, which the
 * server decided from that shop's stack, or null when the shop has no price for
 * it, also at a shop that prices nothing on the basket (velista `0153`). The
 * cheapest at the run's scopes otherwise. Null when there is no price, which draws
 * the same blank either way.
 *
 * **The piece price at a shop is read off {@link BasketProduct.offers}** (velista
 * `0179`, section 2): the wire's at shop view carries no piece price, and the
 * server's figure is on the offer of the scope `atShop` names. A kilo piece with
 * no such offer is unpriced there, because velista never derives a piece price.
 *
 * @param atShop Whether the rows are read at a chosen shop, which is
 *   `basketReadAtShop` and never a test of this product alone.
 */
export function shownOffer(
  product: BasketProduct | null | undefined,
  atShop: boolean,
  chain?: RowChain
): ShownPrice | null {
  return rowPrice(
    product,
    chain?.entries ?? [],
    chain?.scopes,
    atShop,
    chain?.shopChosen ?? false
  ).shown;
}

/**
 * What the price rule needs beyond the product to read a row's preferred chain
 * (velista `0211`, target state 2): the row's entries, whose
 * `preferredSupermarketId` say which chain the lines prefer, the read's
 * scopes, which name each offer's chain, and whether a shop is chosen.
 */
export interface RowChain {
  readonly entries: readonly Pick<BasketRowEntry, 'preferredSupermarketId'>[];
  readonly scopes: ReadonlyMap<string, BasketPriceScope> | undefined;
  /**
   * Whether a shop is chosen, also while the read at it has not answered. The
   * preferred chain is read only with no shop chosen (velista `0211`, D4).
   */
  readonly shopChosen: boolean;
}

/** Where a row's price comes from (velista `0211`, target state 2). */
export type RowPriceSource = 'shop' | 'preferred' | 'cheapest';

/** A row's price, where it comes from, and the chain it is at. */
export interface RowPrice {
  /** The price, or null for none, which draws the row's words for no price. */
  readonly shown: ShownPrice | null;
  readonly source: RowPriceSource;
  /**
   * The chain of the price, or of the preferred chain that has no price for it;
   * null when the source has no chain the scopes name.
   */
  readonly supermarketId: string | null;
}

/**
 * The chain every entry of a row prefers, or null when they disagree or none
 * names one (velista `0211`, question O3).
 */
export function rowPreferredChain(
  entries: readonly Pick<BasketRowEntry, 'preferredSupermarketId'>[]
): string | null {
  const first = entries[0]?.preferredSupermarketId ?? null;
  if (first === null) {
    return null;
  }
  return entries.every(
    (entry) => (entry.preferredSupermarketId ?? null) === first
  )
    ? first
    : null;
}

/**
 * **The one price rule** (velista `0211`, target state 2): the price a row draws,
 * the total sums and a buy records, in this order of choice.
 *
 * 1. The shop the basket is read at (`atShop`): the product's `atShop`, which the
 *    server decided from that shop's stack, or no price when it has none.
 * 2. Else, **with no shop chosen**, the preferred chain of the row's lines, when
 *    every line names the same one and one of its scopes lists the product: the
 *    lowest price among those scopes, or no price when it lists it without one
 *    ("No price at Deza").
 * 3. Else the cheapest at the run's scopes, the product's `offer`. Lines that
 *    disagree, lines that name none, a preferred chain that does not list the
 *    product, and a chosen shop whose read has not answered (still loading, failed,
 *    or a shop the read cannot name) all land here, as before velista `0211`.
 *
 * **The piece price at a shop is read off {@link BasketProduct.offers}** (velista
 * `0179`, section 2): the wire's at shop view carries no piece price, and the
 * server's figure is on the offer of the scope `atShop` names. A kilo piece with
 * no such offer is unpriced there, because velista never derives a piece price.
 *
 * @param entries The row's entries, every one of them also under a list heading:
 *   a choice is written on every line of the row.
 * @param scopes The read's scopes by id, which name each offer's chain. Without
 *   them no preferred chain can be found, and the rule falls to the cheapest.
 * @param atShop Whether the rows are read at a chosen shop, which is
 *   `basketReadAtShop` and never a test of this product alone.
 * @param shopChosen Whether a shop is chosen at all, read or not. True skips the
 *   preferred chain, so the window before the read at the shop answers draws the
 *   cheapest, which is what a buy records there.
 */
export function rowPrice(
  product: BasketProduct | null | undefined,
  entries: readonly Pick<BasketRowEntry, 'preferredSupermarketId'>[],
  scopes: ReadonlyMap<string, BasketPriceScope> | undefined,
  atShop: boolean,
  shopChosen: boolean
): RowPrice {
  if (product === null || product === undefined) {
    return {
      shown: null,
      source: atShop ? 'shop' : 'cheapest',
      supermarketId: null,
    };
  }
  if (atShop) {
    const here = product.atShop;
    const shown =
      here === null || here.price === null || here.priceScopeId === null
        ? null
        : {
            price: here.price,
            currency: here.currency,
            priceScopeId: here.priceScopeId,
            piecePrice:
              product.offers.find(
                (offer) => offer.priceScopeId === here.priceScopeId
              )?.piecePrice ?? null,
          };
    return {
      shown,
      source: 'shop',
      supermarketId:
        shown === null
          ? null
          : (scopes?.get(shown.priceScopeId)?.supermarketId ?? null),
    };
  }

  const preferred = shopChosen ? null : rowPreferredChain(entries);
  if (preferred !== null && scopes !== undefined) {
    const listed = product.offers.filter(
      (offer) => scopes.get(offer.priceScopeId)?.supermarketId === preferred
    );
    if (listed.length > 0) {
      const priced = listed
        .filter((offer) => offer.price !== null)
        .sort((a, b) => (a.price ?? 0) - (b.price ?? 0))[0];
      return {
        shown:
          priced === undefined || priced.price === null
            ? null
            : {
                price: priced.price,
                currency: priced.currency,
                priceScopeId: priced.priceScopeId,
                piecePrice: priced.piecePrice,
              },
        source: 'preferred',
        supermarketId: preferred,
      };
    }
  }

  const offer = product.offer;
  return {
    shown:
      offer === null || offer.price === null
        ? null
        : {
            price: offer.price,
            currency: offer.currency,
            priceScopeId: offer.priceScopeId,
            piecePrice: offer.piecePrice,
          },
    source: 'cheapest',
    supermarketId:
      offer === null
        ? null
        : (scopes?.get(offer.priceScopeId)?.supermarketId ?? null),
  };
}

/**
 * The price scope a settle names (velista `0095`, section 6): exactly the scope of the
 * price the row drew, or undefined when it drew no price.
 *
 * Read through {@link rowPrice}, which the row draws from, so what is sent is what
 * was drawn by construction (velista `0211`, D4).
 */
export function shownPriceScope(
  product: BasketProduct | null | undefined,
  atShop: boolean,
  chain?: RowChain
): string | undefined {
  return shownOffer(product, atShop, chain)?.priceScopeId ?? undefined;
}

/**
 * Where a settle says it happened, as a body fragment to spread (velista `0102`).
 *
 * **The one place a settle body learns about a shop**, used by the row and
 * the settle sheet alike, so the two cannot disagree.
 *
 * - With a shop chosen, the shop and the scope of the price the row drew, which is
 *   the product's `atShop.priceScopeId`. The server copies the chain beside them.
 * - In "any of your shops" mode, **no shop, ever**: the scope of the cheapest price
 *   is not where the person stood, and a guess here would be counted by `0104` as a
 *   place something was bought. The scope of the price shown still travels, which
 *   is `0095`.
 *
 * @param shop The chosen shop's id, the basket's own on a basket started at one, or
 *   null for any of your shops.
 * @param atShop Whether the rows are read at that shop (`basketReadAtShop`).
 * @param chain The row's entries, the read's scopes and whether a shop is chosen,
 *   the same the row draws from, so a buy records the scope of the price the row
 *   shows (velista `0211`, D4): the preferred chain's only with no shop chosen.
 */
export function basketSettleShop(
  product: BasketProduct | null | undefined,
  shop: string | null,
  atShop: boolean,
  chain?: RowChain
): { readonly priceScopeId?: string; readonly supermarketLocationId?: string } {
  const priceScopeId = shownPriceScope(product, shop !== null && atShop, chain);
  return {
    ...(priceScopeId === undefined ? {} : { priceScopeId }),
    ...(shop === null ? {} : { supermarketLocationId: shop }),
  };
}

/**
 * What a row says about the shelf at the chosen shop (velista `0102`), or nothing.
 *
 * `unavailable`: the row's product is known missing at this shop. There is no
 * second kind any more: velista `0102` offered another option of the row in place
 * of a missing default, and a row has one product since backend `0201`. Taking
 * another product is plan `0140`'s Change.
 *
 * A mark and never a move: the row keeps its place and its controls, because the
 * shelf may be restocked and the person is the one looking at it.
 */
export type BasketShelfMark = { readonly kind: 'unavailable' };

/**
 * The shelf mark for one row, from its product's `atShop.available` (velista `0102`).
 *
 * **Only a stored false counts.** Unknown is never marked, because availability is
 * read and never inferred, and most shops have no record at all yet.
 *
 * @param atShop Whether the products' `atShop` describes the chosen shop. False
 *   answers null for every row, which is "any of your shops" and a read in flight.
 */
export function basketShelfMark(
  row: Pick<BasketRow, 'productId'>,
  products: ReadonlyMap<string, BasketProduct>,
  atShop: boolean
): BasketShelfMark | null {
  if (!atShop) {
    return null;
  }
  return basketRowPick(row, products)?.atShop?.available === false
    ? { kind: 'unavailable' }
    : null;
}

/**
 * The lists that ask for a row, as the caption of the row names them (velista
 * `0139`, section 1).
 *
 * `names` are the lists this reader was served, once each, in the order of the
 * entries, which is oldest first. `others` counts the entries on lists the reader
 * was not served, which a guest sees for every entry: those are counted in words
 * ("and 1 more list") and never named. An entry is one line, so two lines of one
 * unserved list count twice; the reader cannot tell them apart, and neither can
 * this.
 */
export interface BasketRowLists {
  readonly names: readonly string[];
  readonly others: number;
}

export function basketRowLists(
  row: Pick<BasketRow, 'entries'>,
  lists: ReadonlyMap<string, BasketListRef>
): BasketRowLists {
  const names: string[] = [];
  let others = 0;
  for (const entry of row.entries) {
    const name =
      entry.listId === null ? undefined : lists.get(entry.listId)?.name;
    if (name === undefined || name === '') {
      others += 1;
    } else if (!names.includes(name)) {
      names.push(name);
    }
  }
  return { names, others };
}

/** How a run of lines is progressing: got, had none, and how many there are. */
export interface BasketProgress {
  readonly done: number;
  readonly unavailable: number;
  readonly total: number;
}

/**
 * A basket, everybody on it, and what this reader may see of it.
 *
 * `participants` and `rows` arrive together because the screen cannot draw a
 * single row without both: an attribution is a participant id, so the people are
 * this screen's vocabulary rather than a second screen's data.
 *
 * Named `Basket` and not `BasketView` since plan 0090, because there is nothing
 * left for the word "view" to distinguish it from: the server stores no basket
 * rows at all, so every basket anybody holds is a view of the lists it covers.
 */
export interface Basket {
  readonly id: string;
  /** What this basket is (backend `0133`, section 2). */
  readonly kind: BasketKind;
  /** Null on a `LIVE` basket, and on a `GENERATED` one shown as its date. */
  readonly name: string | null;
  readonly status: BasketStatus;
  readonly createdAt: Date | null;
  readonly rows: readonly BasketRow[];
  /**
   * The covered lists this reader writes themselves, and no others.
   *
   * What replaced the old all or nothing flag, `sources` and `listNames` at once.
   * "May this reader be offered the grouping by list" is `lists.length > 0`; "may
   * this entry be named" is `entry.listId !== null`; and the heading's words are
   * this ref's `name`. One collection answers all three, so they cannot disagree.
   */
  readonly lists: readonly BasketListRef[];
  /**
   * The covered lists this reader reads and does not write (backend `0281`), for
   * the comments of their lines. Empty for a guest and for an older server.
   */
  readonly commentLists: readonly BasketCommentListRef[];
  /**
   * The name of the category of each row, by id, in the language of the read
   * (backend `0298`). For every reader, so a row is named without the category
   * tree. A category the catalog does not know is absent, and the map is empty for
   * an older server and when the catalog did not answer.
   */
  readonly categories: ReadonlyMap<string, string>;
  readonly participants: readonly BasketParticipant[];
  /** The reader's own row, so the screen can tell "you" from everybody else. */
  readonly me: BasketParticipant;
  /** Every product any row names, by id. Empty when catalog was unreachable. */
  readonly products: ReadonlyMap<string, BasketProduct>;
  /**
   * The scopes the products' offers name, by scope id (velista `0062`).
   *
   * A map for the same reason {@link products} is one: a row resolves an id and
   * should not scan an array. Empty when nothing is priced, and empty too when
   * the gateway priced the read but could not name the scopes; an offer whose
   * scope is not here resolves to no place and is still a price.
   */
  readonly scopes: ReadonlyMap<string, BasketPriceScope>;
  /**
   * Whether {@link scopes} may be missing scopes or shops of the profile this
   * time (backend `0213`). It may still hold some. The shop picker then says
   * the shops could not all be listed and offers to read again (velista
   * `0153`). False from a server that did not send it.
   */
  readonly scopesIncomplete: boolean;
  /**
   * The shop this basket was started at, or null (velista `0102`; backend `0163`,
   * section 1).
   *
   * **The lock is the server's fact.** It is {@link lockedShopId}, which core
   * always answers; this is that shop named, and null when catalog could not name
   * it this time. Never set on a `LIVE` basket, whose shop is a choice of the
   * device.
   */
  readonly shop: BasketShop | null;
  /**
   * The id of the shop this basket was started at, or null for a basket nobody
   * started anywhere. Set only by the request that created it, and never changed
   * by anybody after, the owner included.
   */
  readonly lockedShopId: string | null;
  /**
   * The shop this read was made at, which is the shop every product's `atShop`
   * describes, or null for a read at no shop.
   *
   * The mapper cannot know the request, so it answers {@link lockedShopId} (the
   * server always reads a started basket at its own shop), and `BasketStore`
   * stamps the device's choice on an answer it asked for with one. A view that
   * compares this with the shop it wants is how a row avoids quoting the last
   * shop's prices while the read at the next one is still out.
   */
  readonly readAt: string | null;
  /**
   * Over the rows that are not `REMOVED`. **The server's, never recounted.**
   *
   * `basketLinesProgress` used to compute it here, and computing it here is what
   * let the heading of a section and the sentence above it answer the same
   * question differently. `basketRowsProgress` counts a **section**, over states
   * the server wrote, and a spec asserts the two agree over a whole basket.
   */
  readonly progress: BasketProgress;
  /**
   * `total - done - unavailable`, by the server. A `SKIPPED` row is pending.
   *
   * It arrives inside `progress` on the wire and is lifted here because the
   * finish sheet and the home card read it on its own, and reading
   * `progress.pending` at one call site and subtracting at another is exactly
   * the drift this plan removed.
   */
  readonly pending: number;
  /**
   * How many changes to the covered lists this **viewer** has not seen
   * (velista `0093`, section 5; backend `0138`, section 7).
   *
   * The banner's whole input, and the server's number: capped at 99 by the
   * gateway, where it means "this many or more", and never counting a change
   * this reader made themselves. Zero draws no banner, and it reaches zero
   * because a read said so and never because the client decremented it.
   */
  readonly unseenChangeCount: number;
  /**
   * The newest unseen change's id, which is what an acknowledgement sends as
   * `through`. Null when there is nothing unseen.
   *
   * An **id** and never a time, which is the whole of velista `0093` section 7:
   * a change that arrives between the render and the request stays unseen,
   * because the request names what was drawn rather than when it was drawn.
   */
  readonly newestUnseenChangeId: string | null;
}

/**
 * What the join screen may know **before** anybody joins (plan 0051, section 4).
 *
 * The whole of it, and it is deliberately almost nothing: no lines, no zone
 * names, no list names, no members. Somebody who finds a link in a chat log
 * learns that a shopping list exists and nothing else.
 *
 * A link that never existed, one that was revoked, one that expired and one whose
 * basket is finished all answer `joinable: false` and nothing else, so the screen
 * gets an honest sentence while the four cases stay indistinguishable. The screen
 * must therefore **not** try to say which it was.
 */
export interface BasketLinkPreview {
  joinable: boolean;
  /** The basket's name, or null when unnamed. Only when joinable. */
  name?: string | null;
  /** How many people are already on it. Only when joinable. */
  participantCount?: number;
}

/**
 * The credential a participant holds, and the only thing that gets them back in.
 *
 * Stored per basket in this browser, because it is per person: two people sharing
 * a phone are two participants, and the same URL opened in another browser is
 * somebody else. `secret` is null for a registered participant and for the owner,
 * who authenticate with their account token instead and need no second credential.
 */
export interface BasketSession {
  basketId: string;
  participantId: string;
  /** Returned exactly once, at join. Null when an account token stands in for it. */
  secret: string | null;
  socketToken: string;
  socketTokenExpiresAt: Date | null;
}

/**
 * The live share link, as the owner's share sheet reads it.
 *
 * **A basket has zero links or one.** It starts with zero, pressing share mints
 * one, revoking returns it to zero, and sharing again mints a fresh one. The one
 * link can be copied again at any time and handed to any number of people.
 */
export interface BasketShareLink {
  id: string;
  /** The invitation itself, served on every read so it can be copied tomorrow. */
  secret: string;
  createdAt: Date | null;
  /**
   * When the link stops accepting people: {@link LINK_VISIT_HOURS} after
   * {@link createdAt} (backend `0140`, section 4).
   *
   * **Required**, unlike every other moment on this type, because the server no
   * longer mints a link without one. A link carrying no date is malformed
   * rather than open ended, and the mapper refuses it, so the share sheet can
   * never draw a URL whose end it cannot say.
   */
  expiresAt: Date;
  /** How many people arrived through it, so the sheet can say so. */
  participantCount: number;
}

/**
 * What one settling act asked for (velista `0090`, section 3.5).
 *
 * ## `from` is on every write on a row
 *
 * Two phones in one shop moving one row is the ordinary case, and a gesture
 * whose meaning depends on where it started must be refused rather than
 * reinterpreted. A mismatch answers `stale_quantity`, and the screen reads the
 * basket again and says so (velista `0054`, section 4.1).
 *
 * ## Every `BOUGHT` carries its quantity
 *
 * The server used to cap an absent quantity at what the row still asked for,
 * which is what made a double tap safe. It does not any more: buying three of a
 * row that says two records three, because the extra unit is real. So the
 * quantity is explicit and {@link from} is what catches the second tap.
 */
export interface BasketSettleRequest {
  readonly outcome: SettlementOutcome;
  /** Required for `BOUGHT`. Absent for `NOT_AVAILABLE`, which buys nothing. */
  readonly quantity?: number;
  /** The `left` of the lines the write names, as the person was looking at it. */
  readonly from: number;
  /** The unit {@link quantity} and {@link from} are in: the row's (velista `0182`). */
  readonly unit: LineUnit;
  /**
   * On a `NOT_AVAILABLE` only: the units the person saw bought on the row, to say
   * they had none on a row they bought (backend `0282`). The server takes the buy
   * back and writes the close in one write, whoever made the buy, or answers
   * `stale_quantity` when the number moved.
   */
  readonly bought?: number;
  /**
   * The product of the row as it was drawn (backend `0201`, section 4). Absent for
   * a row with no product, and on every `NOT_AVAILABLE`.
   */
  readonly itemId?: string;
  /**
   * Units per entry, for a reader who named them. Served entries only.
   *
   * Absent is not "none": the server divides the units oldest entry first, which
   * is what a settle from the row itself means. This is what the entries pane
   * sends when somebody says which household got what.
   */
  readonly allocations?: readonly { lineId: string; quantity: number }[];
  /**
   * The price scope of the offer the row was drawing (velista `0095`, section 6).
   * Absent when it drew no price, and on every `NOT_AVAILABLE`.
   *
   * **Never an amount.** No settle body carries money: the gateway reads the price
   * itself, as the basket's owner, at this scope (backend `0143`).
   */
  readonly priceScopeId?: string;
  /**
   * The shop the person is standing in (velista `0102`; backend `0163`, section 5).
   *
   * Sent on every settle made while a shop is chosen, and absent in "any of your
   * shops" mode, always. On a basket started at a shop it is that shop, and the
   * server records it when this is absent too.
   */
  readonly supermarketLocationId?: string;
}

/**
 * What a write on a row addresses (backend `0201`, section 4): the row's key for
 * the path, and the lines the write acts on.
 *
 * `BasketStore` builds it from the row it holds, so the page and the sheet
 * cannot name different lines for one row. The key is one of the lines.
 */
export interface BasketRowTarget {
  readonly rowKey: string;
  /** 1 to 100 line ids, each an entry of the row. */
  readonly lineIds: readonly string[];
}

/**
 * Taking part of a row back (velista `0090`; backend `0136`, section 5.2).
 *
 * Two targets rather than two requests, because they are one gesture with two
 * things it can be aimed at: the units somebody said they bought, or the close
 * somebody said the shop could not supply. A close holds no units, so that
 * branch has no number to take back and no `from` to check it against.
 */
export type BasketRevertRequest =
  | {
      readonly target: 'UNITS';
      readonly units: number;
      /** The `bought` of the lines the write names, as the person saw it. */
      readonly from: number;
    }
  | { readonly target: 'CLOSE' };

/**
 * A settle as a screen asks for it: the store adds the unit of the row it names
 * (velista `0182`), so no screen can send a unit the row does not count in.
 */
export type BasketSettleInput = Omit<BasketSettleRequest, 'unit'>;

/**
 * A buy of the row's product for a covered list that did not ask for it (backend
 * `0273`; velista `0201`, target state 7), on
 * `POST /v1/baskets/:id/rows/:rowKey/buy-for-list`.
 *
 * The product is the row's, which the server reads from the key: the body names
 * none, because this write can make a line on another household's list. The
 * list's line is made at quantity 0 when it has none, so what it asks for does
 * not move, and the buy is recorded against that line.
 *
 * Refused with 409 `basket_line_already_in_row` for a line that is already an
 * entry of the row, `basket_row_has_no_product`, `basket_product_has_no_name`,
 * or `conflict` when the row's product changed under the request; 503
 * `catalog_unavailable` when a line must be made and the catalog did not answer.
 */
export interface BasketBuyForListRequest {
  /** The covered list the buy is for, which the reader may write. */
  readonly targetListId: string;
  /**
   * That list's line of the product, from `productLists`, or null when it has
   * none, which is then found or made by the server.
   */
  readonly lineId: string | null;
  /** Units bought, 1 or more. */
  readonly quantity: number;
  /** The unit {@link quantity} is in: the row's (velista `0182`). */
  readonly unit: LineUnit;
  /** The shop the person is standing in, as on a settle (velista `0102`). */
  readonly supermarketLocationId?: string;
}

/**
 * A buy for another list as a screen asks for it: the store adds the row's unit,
 * as it does for a settle.
 */
export type BasketBuyForListInput = Omit<BasketBuyForListRequest, 'unit'>;

/**
 * Changing what one list asks for, from the basket (velista `0092`, section 6).
 *
 * **It writes to a household's list and not to this basket**, which is what
 * separates it from every other write on this screen. A settle records what the
 * shopper put in the trolley; this one says the household wants a different
 * number from now on, for everybody, on every screen the list appears on.
 *
 * So the permission behind it is the list's, asked of the **basket's owner**
 * rather than of whoever is holding the phone, and the client cannot compute it:
 * see {@link BasketRowEntry.demandEditable}.
 *
 * **Zero is allowed and is not a removal.** The line stays on its list asking
 * for nothing, which is backend `0047`'s "stocked".
 */
export interface BasketDemandRequest {
  /**
   * Which household's ask to move, and the key the request is sent under
   * (backend `0201`, section 4).
   *
   * It need not be a row of the basket: a line on a covered list that holds the
   * product at zero is raised this way, which is "Add it to another list"
   * (velista `0139`, section 3).
   */
  readonly lineId: string;
  /**
   * What that list asks for from now on, as a **whole** (backend `0274`): what
   * the line holds plus what this basket's buys already met of it, the entry's
   * `asked`, never its `left`. An ask below what the buys met leaves the line at
   * 0. Zero is allowed.
   */
  readonly quantity: number;
  /**
   * The entry's `left` the person was looking at: what the line itself held,
   * not the ask (backend `0274`). A line that moved since is refused with
   * `stale_quantity`.
   */
  readonly from: number;
  /**
   * The unit {@link quantity} and {@link from} are in, the line's (velista
   * `0182`). Refused with `line_unit_mismatch` when it is not.
   */
  readonly unit: LineUnit;
  /**
   * Ask the answer what a rising ask took into the ask (backend `0276`, velista
   * `0208` target state 17): the result's `extra`. Sent only as `true`, and only
   * for an ask that rises.
   */
  readonly reportExtra?: true;
}

/**
 * "Count the extra" on a basket row (`POST /v1/baskets/:id/rows/:rowKey/extra`,
 * backend `0276`, velista `0208` target state 17): take `amount` off the line's
 * ask. The line must still hold `expect` as its entry's `left`, or the server
 * refuses with `stale_quantity` and writes nothing.
 */
export interface BasketCountExtraRequest {
  readonly lineId: string;
  /** The line's unit, as on the demand. */
  readonly unit: LineUnit;
  /** The `countable` the demand or the add answered. */
  readonly amount: number;
  /** The entry's `left` the demand or the add answered. */
  readonly expect: number;
}

/**
 * A demand as a screen asks for it (velista `0182`): the store adds the unit of
 * the entry that holds the line, and reads `unit` here only for a line the
 * basket does not hold yet.
 */
export type BasketDemandInput = Omit<BasketDemandRequest, 'unit'> & {
  readonly unit?: LineUnit;
};

/**
 * Take another product on these lines (`POST /v1/baskets/:id/lines/product`,
 * backend `0202` section 3; velista `0140`, section 4).
 *
 * The server rewrites the buys of this trip of every named line, so a buy already
 * made takes the new product. With `keep` it also adds the product to each line
 * and makes it the favourite. With no buy and no `keep` it writes nothing, which
 * is why the page holds that choice on the device instead of sending it.
 */
export interface BasketProductChangeRequest {
  readonly lineIds: readonly string[];
  readonly itemId: string;
  /** "Keep it for next time": the product becomes the favourite of each line. */
  readonly keep: boolean;
}

/**
 * A new line, added from the basket onto one of its covered lists (velista
 * `0092`, section 7).
 *
 * **`targetListId` is required, and that is the whole change from velista
 * `0053`.** A line added from the basket used to live in the basket alone, which
 * is what let a guest add one: it changed nothing shared. Every line has a list
 * now, so the add goes through that list's ordinary rules — its approval rule,
 * its audit and its merge — and the answer is whichever row it landed on, which
 * may be a row the list already held.
 */
export interface BasketAddLineRequest {
  /** A list from {@link Basket.lists}, which is one this reader holds `WRITE` on. */
  readonly targetListId: string;
  readonly content: string;
  /**
   * One step of the product's unit for a product add (velista `0185`). Absent for
   * typed text, which states no amount: the server then makes a line of one piece,
   * or shows the line of that name as it stands.
   */
  readonly quantity?: number;
  /**
   * What {@link quantity} counts (velista `0182`): the unit of the product added.
   * Absent for typed text. Sent only when it is not `UNIT`.
   */
  readonly unit?: LineUnit;
  /** The product set a suggestion carried, as the list's own add takes it. */
  readonly itemIds?: readonly string[];
  /**
   * `false` for a line made from a product card: its `content` is the product's
   * name and nobody typed it (backend `0207`). Absent for typed text.
   */
  readonly named?: false;
  /**
   * What a free text add says about a name the list already holds (backend `0228`,
   * velista `0170`). Absent on an add that carries products.
   */
  readonly askIfAmbiguous?: true;
  readonly intoLineId?: string;
  readonly newLine?: true;
  /**
   * The root category of the new line, or null for none (velista `0230`). Read only
   * beside {@link newLine}, as `AddLineOptions.categoryId` is.
   */
  readonly categoryId?: string | null;
  /**
   * Ask the answer what an add that raised a line took into the ask (backend
   * `0276`, velista `0208` target state 19): the result's `extra`.
   */
  readonly reportExtra?: true;
}

/**
 * What every write on a row answers (backend `0201`, section 4).
 *
 * **The lines, and no row.** A row is a group the server makes with the prices of
 * a read, which a write does not have, so the answer is the lines the write named
 * or touched, as they are now. `BasketStore` puts each back into the row that
 * holds it, rebuilds that row's numbers with the rules core uses
 * (`@portfolio/luna-shopper/basket-rules`), and reads the basket again, which is
 * where the row as the server groups it comes from.
 *
 * There is no progress here. The write's own progress is counted by core with no
 * picks, and can be one off the read's (backend `0201`, "What the build decided",
 * point 1), so the page counts its header itself over the rows it holds.
 */
export interface BasketRowResult {
  /**
   * The lines of the write as they now stand. **A line that is absent left the
   * basket**: a demand taken to zero with no buy that keeps it, a line merged
   * away, deleted or rejected.
   */
  readonly entries: readonly BasketRowEntry[];
  /** Set by a revert: entries whose line was deleted since, so no units went back. */
  readonly skippedCount: number;
  /**
   * What a line add did (backend `0260`, section 2), set by the add only. With
   * `alreadyOnList` the entries are the lines the add met, unchanged, so the page
   * finds their rows and shows them. Absent on every other write, and on an add
   * answered by a gateway of before backend `0260`.
   */
  readonly addOutcome?: AddOutcome;
  /**
   * What a demand or an add sent with `reportExtra` took into the ask when it
   * raised the line (backend `0276`). Absent when it raised nothing, when the
   * write did not ask, and when this build cannot read it.
   */
  readonly extra?: AbsorbedExtra;
  /** What a count took off the line (backend `0276`), set by the count alone. */
  readonly counted?: number;
}

/**
 * A covered list that does not ask for a product yet, and could (backend `0201`,
 * section 5; velista `0139`, section 3).
 *
 * Every covered list the reader may write that has no line counting as that
 * product. When the list holds a line with the product among its products, the
 * line is named, and it can be at zero: raising it is the demand route. Otherwise
 * the three line fields are null, and setting a quantity adds a line.
 */
export interface BasketProductList {
  readonly listId: string;
  readonly listName: string;
  readonly zoneId: string;
  readonly zoneName: string;
  readonly lineId: string | null;
  readonly lineName: string | null;
  readonly quantity: number | null;
}

/**
 * Why a read of the lists that could take a row names none (backend `0280`;
 * velista `0210`, target state 4).
 *
 * - `NO_OTHER_LIST`: every covered list is already one of the row's lists.
 * - `NO_WRITABLE_LIST`: other covered lists exist, and the reader may write none.
 * - `ON_EVERY_LIST`: the reader may write other covered lists, and each has it.
 */
export const BASKET_LISTS_EMPTY_REASONS = [
  'NO_OTHER_LIST',
  'NO_WRITABLE_LIST',
  'ON_EVERY_LIST',
] as const;

export type BasketListsEmptyReason =
  (typeof BASKET_LISTS_EMPTY_REASONS)[number];

/**
 * The answer of a read of the lists that could take a row: the product read
 * (backend `0201`) or the read of a row with no product (backend `0280`).
 *
 * `reason` is the server's account of an empty `lists`, absent when the read
 * names a list, when the server is older than backend `0280`, and when this build
 * cannot read it.
 */
export interface BasketProductLists {
  readonly lists: readonly BasketProductList[];
  readonly reason?: BasketListsEmptyReason;
}

/**
 * A new name for a basket row (velista `0084`, backend `0113`).
 *
 * The server renames every entry of the row on its own list in the same write, so
 * this is the one basket write that changes what a household's own list says.
 */
export interface BasketRenameRequest {
  content: string;
  /**
   * Whether a name already taken may merge. Absent or false asks first: the server
   * refuses with `line_merge_required` and writes nothing.
   */
  confirmMerge?: boolean;
}

/**
 * Every place a rename's new name is already taken, from a `line_merge_required`
 * refusal (backend `0113`, section 4).
 *
 * One confirmation covers all of them, so the sheet draws one row per place rather
 * than one question per place.
 */
export interface BasketMergeRequired {
  readonly lists: readonly BasketMergeRequiredList[];
  /** The basket's own line with that name, or null when only lists collide. */
  readonly basket: BasketMergeRequiredBasket | null;
}

/** One list whose own line already carries the new name. */
export interface BasketMergeRequiredList {
  readonly listId: string;
  readonly listName: string;
  readonly zoneName: string;
  /** What that other line asks for. */
  readonly otherQuantity: number;
}

/** The basket row that already carries the new name. */
export interface BasketMergeRequiredBasket {
  readonly otherRowKey: string;
  /** The other line's whole quantity, as the refusal states it. */
  readonly otherQuantity: number;
}

/** How the basket screen's one read has got on. */
export type BasketLoad =
  | 'loading'
  /**
   * Refused, with no credential and no account behind the request (velista
   * `0154`). Signing in is the way forward, and it comes back here.
   */
  | 'needsSignIn'
  /**
   * Refused for a signed in reader this device has never seen on the basket
   * (velista `0154`). A stranger, or a member removed on another device: the
   * gateway answers both with one code.
   */
  | 'notYours'
  | 'ready'
  | 'failed'
  /** The participant was revoked, or the link they held was cascaded. */
  | 'revoked';

// --- The two surfaces one basket page draws (velista `0091`) ---------------

/**
 * Which basket a URL names: the caller's own `LIVE` one, or one by id.
 *
 * It lives in `models` rather than beside the paths that build from it, because
 * `BasketStore` holds the address of the basket it opened and a store in
 * `data-access` cannot import a feature library. The segments themselves stay in
 * `feature-shopping-lists`, where the route table's paths are written down.
 *
 * `'live'` is not an id and never becomes one. Every **request** uses
 * {@link Basket.id}, which the server hands back on the first read; this type is
 * about URLs and nothing else.
 */
export type BasketAddress = 'live' | { readonly basketId: string };

/**
 * What to put in the basket page's heading.
 *
 * Two shapes rather than a resolved string, because one of them cannot be
 * resolved without a locale: a `GENERATED` basket with no name is titled by its
 * date, which `Intl` formats in the reader's language, and this file is pure so
 * that it needs neither a translator nor a clock.
 */
export type BasketTitle =
  /** The basket's own name, and its date where it has none. */
  | { readonly kind: 'basket' }
  /** Words this app owns, with whatever they interpolate. */
  | {
      readonly kind: 'key';
      readonly key: string;
      readonly args?: Record<string, string>;
    };

/**
 * The sentence above the rows, as a key and its arguments.
 *
 * `unavailable` is carried beside them rather than folded in, because it is a
 * different claim from a purchase and the template appends it as its own clause:
 * a sentence that merged the two would report a shop that had none of something
 * as shopping done. Zero draws no clause.
 */
export interface BasketProgressSentence {
  readonly key: string;
  readonly args: Record<string, number>;
  readonly unavailable: number;
}

/** Where the back chevron goes when there is nothing to pop. */
export type BasketBackFallback = 'history' | 'home';

/**
 * Everything the basket page draws differently for a `LIVE` basket (velista
 * `0091`, section 3).
 *
 * **One computed, read by the template**, and never a `kind` check scattered
 * through it. There is one basket page and there will be one: the two kinds
 * differ in a heading, four absent controls and two words of an
 * empty state, which is a view model rather than a second screen.
 */
export interface BasketSurface {
  readonly title: BasketTitle;
  readonly progress: BasketProgressSentence;
  /** Whether to offer ending the trip. Never on a basket that is never finished. */
  readonly finish: boolean;
  /** Whether to ask "all done?", which is all the last settle does. */
  readonly allDone: boolean;
  /** Whether to draw the finished banner and, for the owner, Reopen. */
  readonly finishedBanner: boolean;
  /** Whether faces and the people glyph are drawn at all. */
  readonly presence: boolean;
  /** Whether the share and people entries are offered. The owner's, on both. */
  readonly share: boolean;
  readonly emptyTitleKey: string;
  readonly emptyBodyKey: string;
  readonly back: BasketBackFallback;
}

/**
 * The sentence above the rows, for either kind (section 4).
 *
 * A `GENERATED` basket counts a trip that has an end, so "3 of 12 got" is the
 * progress through it. A `LIVE` basket has no end: its `done` runs over the
 * current shopping session alone (backend `0130`, section 4), so "3 of 40 got"
 * would be true and would read as a failure. It says what is **left** first,
 * because that is the question the screen exists to answer.
 *
 * Every number is the server's. "This trip" is the session the server computed,
 * by the six hour gap and by its own clock, and nothing here decides where one
 * session ends.
 *
 * The fourth case, nothing left and nothing got, is a basket whose every row the
 * shop had none of. It says "0 to buy" beside the unavailable clause, which is
 * the honest pair: "nothing got this trip" would be a sentence about a trip that
 * did happen.
 */
export function basketProgressSentence(
  kind: BasketKind,
  progress: BasketProgress,
  pending: number
): BasketProgressSentence {
  const unavailable = progress.unavailable;

  if (kind === 'GENERATED') {
    return {
      key: 'basket.progress',
      args: { done: progress.done, total: progress.total },
      unavailable,
    };
  }

  const done = progress.done;

  if (pending > 0) {
    return done > 0
      ? { key: 'basket.live.leftAndGot', args: { pending, done }, unavailable }
      : { key: 'basket.live.left', args: { pending }, unavailable };
  }

  return done > 0
    ? { key: 'basket.live.allGot', args: { done }, unavailable }
    : { key: 'basket.live.left', args: { pending }, unavailable };
}

/**
 * The page, by the kind of basket it is drawing (section 3).
 *
 * `me` is the reader's own participant row, which decides the three things that
 * are the owner's: finishing, the prompt that offers it, and sharing.
 *
 * **A kind this build does not recognise is drawn as `LIVE`**, with the
 * `GENERATED` title. That is rule D4's least capable surface: everything it
 * withholds is a control that would change a basket, and a heading falling back
 * to a name the basket may not have is a heading rather than a write.
 */
export function selectBasketSurface(
  basket: Basket,
  me: BasketParticipant
): BasketSurface {
  const generated = basket.kind === 'GENERATED';
  const owner = me.kind === 'OWNER';
  const open = isOpenBasket(basket.status);

  return {
    // The one column an unrecognised kind does **not** take from `LIVE`: a
    // heading is not a control, and a basket's own name is the more useful of
    // the two whenever the basket has one.
    title:
      basket.kind === 'LIVE' ? liveTitle(basket, owner) : { kind: 'basket' },
    progress: basketProgressSentence(
      basket.kind,
      basket.progress,
      basket.pending
    ),
    finish: generated && owner && open,
    allDone:
      generated &&
      owner &&
      open &&
      // The rows somebody is working through, which is what "all done" is
      // about: a basket holding nothing but rows that left its coverage has
      // nothing to congratulate anybody for (velista `0093`, section 4).
      countableBasketRows(basket.rows).length > 0 &&
      // The server's count, never a subtraction here: a `SKIPPED` row is
      // pending, and this side has no way to know that.
      basket.pending === 0,
    finishedBanner: generated && !open,
    presence: generated,
    share: owner,
    emptyTitleKey: generated ? 'basket.empty' : 'basket.live.empty',
    emptyBodyKey: generated ? 'basket.emptyHint' : 'basket.live.emptyHint',
    back: generated && owner ? 'history' : 'home',
  };
}

/**
 * "Everything to buy", or whose everything it is.
 *
 * The owner's name comes from their **participant row**, which is the only place
 * this screen has one, and a basket whose owner has neither a display name nor a
 * username is titled as though the reader owned it: a heading reading
 * "undefined: everything to buy" is worse than one that is merely less specific.
 */
function liveTitle(basket: Basket, owner: boolean): BasketTitle {
  if (owner) {
    return { kind: 'key', key: 'basket.live.title' };
  }

  const holder = basket.participants.find((person) => person.kind === 'OWNER');
  const name = holder?.displayName ?? holder?.username ?? '';

  return name === ''
    ? { kind: 'key', key: 'basket.live.title' }
    : { kind: 'key', key: 'basket.live.titleOf', args: { name } };
}

/**
 * The three numbers the dashboard card draws, with no rows behind them
 * (`GET /v1/baskets/live/summary`).
 *
 * Its own read rather than the whole basket with its rows dropped, because the
 * card must not pay for a thousand rows and a catalog composition to draw one
 * sentence.
 */
export interface LiveBasketSummary {
  readonly id: string;
  readonly progress: BasketProgress;
  /** `total - done - unavailable`, by the server, as {@link Basket.pending} is. */
  readonly pending: number;
}

/** The numbers a row and each of its entries both carry. */
type BasketCounts = Pick<BasketRowEntry, 'left' | 'bought' | 'asked'>;

/**
 * What a row asks for, line by line (velista `0227`, target state 8; backend
 * `0299` F7), for the amount rule and the comparisons that read it. `amountOf`
 * says which of the counts is meant: what is left, what was bought, or the ask.
 */
export function basketRowAsk(
  row: Pick<BasketRow, 'unit' | 'entries'> & BasketCounts,
  amountOf: (counts: BasketCounts) => number
): LineAsk {
  return {
    quantity: amountOf(row),
    unit: row.unit,
    pieceEstimate: null,
    lines: (row.entries ?? []).map((entry) => ({
      quantity: amountOf(entry),
      pieceEstimate: entry.pieceEstimate ?? null,
    })),
  };
}
