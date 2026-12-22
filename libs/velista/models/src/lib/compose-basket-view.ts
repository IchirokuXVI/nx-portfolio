import { basketCategoryName } from './basket-row-category';
import { foldForSearch, matchesBasketRow } from './basket-search';
import type {
  BasketListRef,
  BasketPriceScope,
  BasketProduct,
  BasketProgress,
  BasketRow,
  BasketRowEntry,
  BasketRowUsual,
  BasketShelfMark,
  BasketShop,
} from './basket-view';
import { basketRowPick, basketShelfMark, isCrossedOutRow } from './basket-view';
import { catalogName } from './catalog-browse';
import type { BasketRowState } from './enums';
import { aisleOfCategory, type ShopSection } from './shop-section';
import { inLocale, type LocalizedName } from './shopping-profile';

/**
 * How the basket's lines are ordered (velista `0075`, section 2).
 *
 * `shop` is the order the server wrote, which backend `0110` makes the order the
 * shopper walks: it needs no client work at all, because it is the order
 * `BasketStore.rows` already arrives in. `alpha` is the only order this app
 * computes, and it is here because a shopper who does not recognise the first one
 * needs a second they can predict.
 */
export type BasketOrder = 'shop' | 'alpha';

/** What the lines are cut into. `category` and `list` are velista `0077`'s. */
export type BasketGrouping = 'none' | 'category' | 'list';

/** One of the five things the filter sheet sets, for the chip that removes it. */
export type BasketViewProperty =
  | 'order'
  | 'grouping'
  | 'shop'
  | 'lists'
  | 'usual';

/**
 * Everything the filter sheet decides about the screen (velista `0075`,
 * section 2).
 *
 * The search is **not** here. It is a string somebody is typing, it is never
 * remembered (`0076`), and it has no chip, so it travels beside this state as part
 * of {@link BasketViewContext} rather than inside it.
 */
export interface BasketViewState {
  readonly order: BasketOrder;
  readonly grouping: BasketGrouping;
  /**
   * The shop the person is buying at, a supermarket location id, or null for any
   * of their shops (velista `0102`).
   *
   * A shop and not a price scope since that plan: the answer does three jobs, and
   * pricing the rows is only one of them. On a basket started at a shop it is that
   * shop, whatever this device chose.
   */
  readonly shop: string | null;
  /**
   * The source lists kept, or null for all of them. Never remembered.
   *
   * Null rather than a set holding every list, which is the same view: the
   * difference is that null is the **default**, so nothing is chipped and the
   * sheet's count is not drawn. A toggle that ends up keeping everything collapses
   * back to null for that reason.
   */
  readonly lists: ReadonlySet<string> | null;
  /**
   * Only what the household usually buys at the chosen shop's chain (velista
   * `0104`). Off by default and **never remembered**, like {@link lists}.
   *
   * It means nothing without a shop, and it does nothing until the read at that
   * shop has answered: the rows' `usual` is counted against the read's chain, and a
   * read still out at a newly chosen shop describes the last one. See
   * {@link basketUsualApplies}.
   */
  readonly usual: boolean;
}

/**
 * Below how many purchases here a kept row says how many it was (velista `0104`).
 *
 * A row bought here five or six times of its last six is simply what is bought
 * here, and a sentence under it would say nothing the filter has not already
 * said. Under five, the number is worth reading: "2 of the last 6" is a line the
 * household buys here sometimes, and elsewhere as often.
 */
export const BASKET_USUAL_MESSAGE_BELOW = 5;

/** The view every basket opens on, and what {@link basketViewChips} measures against. */
export const DEFAULT_BASKET_VIEW_STATE: BasketViewState = {
  order: 'shop',
  grouping: 'none',
  shop: null,
  lists: null,
  usual: false,
};

/**
 * What the pipeline needs about the basket that is not a decision somebody made.
 *
 * The locale is here because `alpha` collates in it, and the products because the
 * search looks in a pick's name and brand (`0074`, section 4.2).
 */
export interface BasketViewContext {
  /** The search, exactly as typed. Empty matches every row. */
  readonly query: string;
  readonly products: ReadonlyMap<string, BasketProduct>;
  readonly locale: string;
  /**
   * The covered lists this reader was served, by list id (velista `0090`).
   *
   * Empty for a reader who may not name any list, which is what keeps the list
   * grouping out of their view without a branch on a flag in here. A ref the
   * basket did not serve is simply absent, and an entry naming an absent list is
   * one this reader cannot place, so **one collection answers both questions**:
   * which lists there are, and whether this entry belongs to one of them.
   *
   * It replaced a `listNames` map of ids to strings. A ref carries the group's
   * name too, which the entries pane draws beside the list's own, and a name that
   * is empty is no longer representable separately from a list that was not
   * served.
   */
  readonly lists: ReadonlyMap<string, BasketListRef>;
  /**
   * The scopes the basket was priced at, by scope id (velista `0078`, section 5).
   *
   * Read for one thing only, the **chain's name**, which every mark this pipeline
   * writes has to say: "1.99 € at Dia" is a sentence and "1.99 € at
   * 7f3c…" is not. Empty for a basket the gateway could not name the scopes of,
   * which draws no marks at all rather than marks naming nobody.
   */
  readonly scopes: ReadonlyMap<string, BasketPriceScope>;
  /**
   * The chosen shop, named, **when the read the products came from was made at
   * it**, and null otherwise (velista `0102`).
   *
   * Null while a read at a newly chosen shop is still out, which keeps every row
   * from quoting the last shop's `atShop` under the new shop's name. The pipeline
   * marks and prices nothing until this names {@link BasketViewState.shop}.
   */
  readonly shop: BasketShop | null;
  /**
   * The sections of {@link shop}, in the order it is walked, or null while they have
   * not been read (velista `0120`).
   *
   * They arrive here like the products do, so the pipeline stays a function of what
   * it is handed: `ShopSectionsStore` reads them once per shop per session and the
   * view store passes the chosen shop's. Null, and an empty list, both draw the
   * category grouping exactly as it was before. See {@link basketGroupsByAisle}.
   */
  readonly sections: readonly ShopSection[] | null;
  /**
   * The name of every root of the category tree, by the root's id, or null while the
   * tree has not been read (velista `0138`).
   *
   * The headings of the category grouping are these roots: a product carries its
   * leaves, each with the `ProductCategory.parentId` of its root and no name
   * for it, so the names arrive here like the sections do and the pipeline reads no
   * store. Null makes the category grouping draw the rows ungrouped until the tree
   * lands, so a page never draws leaf headings first and parent headings after.
   */
  readonly parents: ReadonlyMap<string, LocalizedName> | null;
  /**
   * The root of every leaf of the tree, by the leaf's id, empty while the tree has not
   * been read (velista `0226`). It says which aisles cover the root that a line with
   * no product stores.
   */
  readonly roots: ReadonlyMap<string, string>;
  /**
   * The name of the category of each row, as the read answered it (backend
   * `0298`; velista `0226`). What heads a category that {@link parents} does not
   * know.
   */
  readonly categories: ReadonlyMap<string, string>;
}

/**
 * What one row says about the chosen shop's price, beside the price itself
 * (velista `0078`, section 5).
 *
 * Null on most rows, which is the ordinary case: the shop lists the product and
 * nowhere else is cheaper, so the caption is a name and a number exactly as `0062`
 * drew it.
 *
 * The type `0075` declined to invent. It is a union rather than a record of
 * nullable halves because the two marks are two different sentences and a row draws
 * one of them: an "unlisted" that also carried a "cheaper elsewhere" would be a
 * state nothing can render.
 *
 * Named a **price** mark since velista `0090`. Backend `0130` gave a row a change
 * mark of its own, a row can carry both, and two marks on one row need two names.
 *
 * The strings are **resolved**, not keys with data hanging off them: the chain's
 * name is server data in the reader's language, and `inLocale` needs a locale the
 * page has no business re-deriving per row. What is left to the page is the
 * sentence around them, which is a translation key.
 */
export type BasketPriceMark =
  /**
   * The chosen shop lists it, and another of the basket's shops is cheaper.
   *
   * A decision the shopper faces rather than a fault, which is why it is drawn in
   * the attention role (`0002`, section 4.4) and never in a danger one.
   */
  | {
      readonly kind: 'cheaper';
      readonly price: number;
      readonly currency: string | null;
      /** The chain quoting it. The shop is not named: `0062`, section 5.1. */
      readonly chain: string;
    }
  /**
   * The chosen shop does not list it: "Not sold here" (velista `0139`, section
   * 1). The row stays in its group.
   *
   * {@link elsewhere} is the cheapest price anybody else on this basket quotes,
   * which is often the thing that decides whether to walk across the road, and null
   * when nobody quotes one. The line is still a line to buy either way.
   */
  | {
      readonly kind: 'unlisted';
      /** The chosen shop's chain, so the sentence names where it is missing from. */
      readonly chain: string;
      readonly elsewhere: {
        readonly price: number;
        readonly currency: string | null;
        readonly chain: string;
      } | null;
    }
  /**
   * The chosen shop prices no line of this basket, so nothing says it does not
   * sell this one: "No price here" (velista `0153`).
   *
   * {@link elsewhere} is the cheapest price another of the basket's shops quotes,
   * or null. It is drawn in the mark and never in the price column, and the total
   * never adds it: it is not a price of this shop.
   */
  | {
      readonly kind: 'noPriceHere';
      /** The chosen shop's chain. */
      readonly chain: string;
      readonly elsewhere: {
        readonly price: number;
        readonly currency: string | null;
        readonly chain: string;
      } | null;
    };

/** One drawn row. A row, and under `grouping: 'list'` the entry it is drawn for. */
export interface BasketViewRow {
  /**
   * What `@for` tracks, unique inside a section.
   *
   * The row's key is not enough under the list grouping: a row two households ask
   * for is two drawn rows, and two of them tracked by one key make Angular
   * destroy one. So an entry row is keyed by the pair.
   */
  readonly key: string;
  readonly row: BasketRow;
  /**
   * The entry this row is drawn for, or null for a row about the whole thing
   * (velista `0077`, section 4).
   *
   * A row two households asked for is drawn twice under `grouping: 'list'`, each
   * time for one entry and with that household's own numbers, and this is which
   * one. Null under every other grouping, where a row is about itself.
   */
  readonly entry: BasketRowEntry | null;
  /**
   * What this row says about the chosen shop, or null (velista `0078`, section 5).
   *
   * Decided here rather than by the row component, because the **sink** is decided
   * here and the two are one answer: a row the shop does not list is marked and
   * moved, and a component working the first half out for itself is a second place
   * for them to disagree. Null on every row while no shop is chosen.
   *
   * Named `priceMark` beside {@link BasketRow.mark}, which is the change mark
   * backend `0130` gave a row and velista `0093` draws.
   */
  readonly priceMark: BasketPriceMark | null;
  /**
   * What the chosen shop is known not to have on this row, or null (velista
   * `0102`).
   *
   * Beside {@link priceMark} rather than inside its union, because a row can carry
   * both: a product the shop neither prices nor stocks is not sold there and is
   * missing too. **It never moves a row**, and neither does the price mark since
   * velista `0139`.
   */
  readonly shelf: BasketShelfMark | null;
  /**
   * "Bought here {{bought}} of the last {{of}} times", as its two numbers, or null
   * (velista `0104`).
   *
   * Only while the usual filter is on, only on a row the server says is `HERE`, and
   * only when `bought` is under {@link BASKET_USUAL_MESSAGE_BELOW}. The numbers are
   * the server's, passed through untouched. With the filter off, every row carries
   * null, so nothing about the page changes until somebody asks for it.
   */
  readonly usual: Pick<BasketRowUsual, 'bought' | 'of'> | null;
}

/**
 * What is written at a section's leading edge: words this app owns, or data.
 *
 * `0075` made every heading a translation key, which was true of the one sink it
 * drew and stopped being true the moment `0077` headed a section with a **list's
 * name**. A household calls its list what it likes and no key can hold that, so the
 * two kinds are a tagged union rather than a string the page guesses at: a page that
 * had to decide whether "Dairy" was a key or a name would get it wrong for a
 * household that named its list `basket.group.noCategory`, and would more usually get
 * it wrong for one whose list is called "Dairy".
 */
export type BasketViewHeading =
  /**
   * Words this app wrote, resolved by the page: every sink.
   *
   * {@link args} is what the sentence interpolates, and it exists for `0078`'s
   * sink alone: "Not listed at Mercadona" names a chain, which is data, inside a
   * sentence this app owns. Absent on every other heading, which takes none.
   */
  | {
      readonly kind: 'key';
      readonly key: string;
      readonly args?: Readonly<Record<string, string>>;
    }
  /**
   * Words somebody else wrote, drawn as they are: a list's own name, and since
   * velista `0118` a category's, which the catalog names in data.
   */
  | { readonly kind: 'text'; readonly text: string };

/**
 * One run of rows under one heading, or the whole list when nothing is grouped.
 *
 * ## The heading is words, and the hint is always a key
 *
 * {@link BasketViewHeading} says why the heading is a union and the hint is not: a
 * hint is a sentence this app wrote about why a section exists, and nobody else ever
 * writes one. The pipeline is pure and has no translator either way, so both kinds
 * are resolved by the page.
 */
export interface BasketViewSection {
  readonly key: string;
  /** The words at the leading edge, or null for the one unheaded section. */
  readonly heading: BasketViewHeading | null;
  /** A translation key for the words at the heading's trailing edge, or null. */
  readonly hint: string | null;
  /**
   * What this section's own rows come to, or null where there is one section
   * (velista `0077`, section 3).
   *
   * A section is a whole screen's worth of shopping when the view is grouped by
   * list, and saying how much of **it** is done is the point of grouping that way.
   * Null for the unheaded section of an ungrouped view, where it would only repeat
   * the sentence in the tools row above it.
   *
   * Counted by {@link basketRowsProgress} over **states the server wrote**, and a
   * spec asserts that over a whole unfiltered basket it equals `Basket.progress`,
   * so a heading and the sentence above it cannot disagree about what "got" means.
   * Under the list grouping it counts the section's **entries**, because that is
   * what the section draws: each household's own share of each row.
   */
  readonly progress: BasketProgress | null;
  readonly rows: readonly BasketViewRow[];
  /**
   * Set on the first category drawn after the shop's aisles (velista `0120`, rule
   * A3 of the mock): the page draws the band that says these categories could not
   * be found in this shop above this section's heading.
   *
   * Only when there is at least one aisle before it, so a shop that covers nothing
   * draws the category grouping with no band, and never on "No category", whose own
   * hint already says why it exists. Absent everywhere else.
   */
  readonly uncoveredBand?: true;
}

/** The one section an ungrouped, unfiltered basket is drawn as. */
const ALL_SECTION_KEY = 'all';

/**
 * The one heading every entry this reader cannot place goes under (section 8.2).
 *
 * It replaced the sink for "lines on no list yet". No such line exists any more:
 * a line is on a list or it does not exist (backend `0136`), so the rows a reader
 * cannot head are the ones whose list they were not **served**, and there is one
 * sentence for all of them rather than a name they may not have.
 */
const OTHER_LISTS_SECTION_KEY = 'other-lists';

/**
 * The sink holding every row with no category to go under (`0077`): a row with no
 * product and no category, or one whose categories none could be read (`0118`).
 */
const NO_CATEGORY_SECTION_KEY = 'no-category';

/** What an aisle's section key starts with, beside `category:` and `list:`. */
const AISLE_SECTION_PREFIX = 'aisle:';

/**
 * Turn a basket's rows into the sections a page draws (velista `0075`,
 * section 3).
 *
 * ## Three steps, in this order and no other
 *
 * 1. **Filter.** The search (`0074`), the list filter (section 8.2) and the usual
 *    filter (velista `0104`) decide which rows stay.
 * 2. **Order.** The server's order, or A to Z.
 * 3. **Group.** The ordered rows are cut into sections.
 *
 * Filter, then order, then group, so a row keeps whatever place the order gave it
 * **inside** its group: four rows of one category come out in the order the whole
 * basket put them in, which is why grouping needs no ordering rule of its own.
 * Reversing the last two would let a group impose an order the shopper did not
 * choose.
 *
 * ## The sink is part of the order, and that is why it is second
 *
 * A row the chosen shop does not list goes last (velista `0078`, section 5), and
 * it goes last **before** anything is cut up, which is one partition rather than
 * one per section. Grouping then keeps it: the sunk rows are already at the end of
 * the array, so each category and each list ends with its own, in the order they
 * were in. Sinking after grouping would need the rule written once per grouping,
 * and the three copies would eventually disagree.
 *
 * A crossed out row ({@link isCrossedOutRow}: `REMOVED`, or `BOUGHT_ELSEWHERE`)
 * sinks below them, and passes every filter on the way: it is information about
 * the basket rather than a thing to find, so nothing hides it and nothing lets it
 * sit among the things still to buy. Velista `0093` and `0142` draw it.
 */
export function composeBasketView(
  rows: readonly BasketRow[],
  state: BasketViewState,
  context: BasketViewContext
): readonly BasketViewSection[] {
  // Over the whole basket rather than over what survived the filter: a search that
  // hides eight rows must not change what the ninth says about the shop, and the
  // "has this shop priced anything" test below is a fact about the basket.
  const prices = priceView(rows, state, context);
  const usual = basketUsualApplies(state, context);
  const kept = keepUsual(filterRows(rows, state, context), usual);
  const ordered = orderRows(kept, state, context);
  const sunk = sinkRemoved(ordered);
  return groupRows(sunk, state, context, { prices, usual });
}

/**
 * Whether the usual filter is on **and** has something to filter on (velista
 * `0104`).
 *
 * The switch is on, a shop is chosen, and the read the rows came from was made at
 * it. While a read at a newly chosen shop is still out the rows' `usual` counts
 * the last shop's chain, so nothing is hidden and nothing is said until the answer
 * lands, which is the wait `0102` already makes the prices take.
 */
export function basketUsualApplies(
  state: Pick<BasketViewState, 'shop' | 'usual'>,
  context: Pick<BasketViewContext, 'shop'>
): boolean {
  return state.usual && basketReadAtShop(state, context);
}

/**
 * Whether the usual filter keeps one row (velista `0104`; backend `0165`,
 * section 1).
 *
 * `NEVER_BOUGHT` and `HERE` stay, and every other state goes: `ELSEWHERE`, and
 * `NO_SHOP_KNOWN`, which is a separate state so that keeping it is one line here if
 * the first weeks prove it should be kept (backend `0165`, section 3).
 *
 * Two more rows stay, and neither is a state. A crossed out row passes every filter,
 * for the reason it also sinks. And a row with no `usual` at all is kept, because
 * nobody has said where it is bought: a read at a shop answers it on every row, so
 * this is a row a write put on the screen before the next read, usually one
 * somebody has just added, and hiding it would take it away under their thumb.
 */
export function keptByUsual(row: BasketRow): boolean {
  if (isCrossedOutRow(row) || row.usual === null) {
    return true;
  }
  const state = row.usual.state;
  return state === 'NEVER_BOUGHT' || state === 'HERE';
}

/**
 * The usual filter, after the search and the lists and before the order.
 *
 * It **hides and does nothing else**. The rows it keeps are handed to the order
 * exactly as they arrived, so they come out in the order they had with it off: it
 * never reorders, groups or sinks a row by where it is bought (velista `0104`).
 */
function keepUsual(
  rows: readonly BasketRow[],
  applies: boolean
): readonly BasketRow[] {
  return applies ? rows.filter(keptByUsual) : rows;
}

/** What a drawn row says about the chosen shop, decided once per basket. */
interface RowNotes {
  readonly prices: PriceView | null;
  /** Whether the usual filter applies, and so whether a kept row may say why. */
  readonly usual: boolean;
}

/**
 * The message under one kept row, or null (velista `0104`).
 *
 * `HERE` with fewer than {@link BASKET_USUAL_MESSAGE_BELOW} purchases here. A row
 * never bought stays with nothing under it, because there is nothing to count.
 */
function usualNote(
  row: BasketRow,
  applies: boolean
): Pick<BasketRowUsual, 'bought' | 'of'> | null {
  const usual = row.usual;
  if (
    !applies ||
    usual === null ||
    usual.state !== 'HERE' ||
    usual.bought >= BASKET_USUAL_MESSAGE_BELOW
  ) {
    return null;
  }
  return { bought: usual.bought, of: usual.of };
}

/**
 * What the chosen shop makes of this basket: a mark per line, which lines sank, and
 * what the shop is known not to have (velista `0078`; `0102`).
 *
 * Null when the products were not read at the chosen shop: no shop is chosen, which
 * is the default, or a read at a newly chosen one is still out. With a shop that
 * prices nothing on this basket, every line with a product says it has **no price
 * here** (velista `0153`) and never that it is not sold: velista `0078` section 5.1
 * holds, a shop nobody has priced is not a shop that stocks nothing, and marking
 * every line "not listed at Mercadona" there would be the app inventing a fact.
 * The shelf half does not wait
 * for prices, because a shop can say what it lacks without saying what anything
 * costs, and the one source of shop availability today prints no prices at all.
 */
interface PriceView {
  /** The chosen shop's chain, in the reader's language, for every sentence here. */
  readonly chain: string;
  /** One mark per row that has one, by `rowKey`. A row absent from it draws nothing. */
  readonly marks: ReadonlyMap<string, BasketPriceMark>;
  /** What the shop is known not to have, by `rowKey`. Never moves a row. */
  readonly shelves: ReadonlyMap<string, BasketShelfMark>;
}

function priceView(
  rows: readonly BasketRow[],
  state: BasketViewState,
  context: BasketViewContext
): PriceView | null {
  const shop = context.shop;
  if (!basketReadAtShop(state, context) || shop === null) {
    return null;
  }

  const chain = inLocale(shop.chain, context.locale);
  const marks = new Map<string, BasketPriceMark>();
  const shelves = new Map<string, BasketShelfMark>();
  const priced = basketPricedAtShop(rows, state, context);

  for (const row of rows) {
    const shelf = basketShelfMark(row, context.products, true);
    if (shelf !== null) {
      shelves.set(row.rowKey, shelf);
    }

    const product = basketRowPick(row, context.products);
    if (product === undefined) {
      // No product to price: the row says nothing about prices.
      continue;
    }

    const here = product.atShop;
    const best = cheapestElsewhere(
      product,
      here?.priceScopeId ?? null,
      context
    );

    if (!priced) {
      // No price anywhere at this shop (velista `0153`): the row draws no price,
      // says so, and names the cheapest price elsewhere beside it.
      marks.set(row.rowKey, { kind: 'noPriceHere', chain, elsewhere: best });
      continue;
    }

    if (here === null || here.price === null) {
      // "Not sold here" (velista `0139`, section 1). The row stays in its group:
      // velista `0078` sank it to a section of its own, which a row that is one
      // product no longer needs.
      marks.set(row.rowKey, { kind: 'unlisted', chain, elsewhere: best });
      continue;
    }

    if (best !== null && best.price < here.price) {
      marks.set(row.rowKey, {
        kind: 'cheaper',
        price: best.price,
        currency: best.currency,
        chain: best.chain,
      });
    }
  }

  return { chain, marks, shelves };
}

/**
 * Whether the products carry what the chosen shop says about them (velista `0102`).
 *
 * True only when a shop is chosen **and** the read was made at it. Everything this
 * pipeline says about a shop waits for this: the shelf marks, the prices and the
 * sink. A read still out at a newly chosen shop answers false, so no row quotes the
 * last shop under the next one's name.
 */
export function basketReadAtShop(
  state: Pick<BasketViewState, 'shop'>,
  context: Pick<BasketViewContext, 'shop'>
): boolean {
  return state.shop !== null && context.shop?.id === state.shop;
}

/**
 * Whether the chosen shop prices any row on this screen (velista `0078`,
 * sections 5 and 5.1; `0102`).
 *
 * **Not the price** since velista `0153`: which price a row draws, the total
 * adds and a settle names is {@link basketReadAtShop}'s question: at a shop, the
 * shop's price or none, and never the cheapest at another chain under its chip.
 *
 * False when no shop is chosen, when the read at it is still out, and for **a shop
 * that prices nothing on this basket**: a shop nobody has priced is not a shop that
 * stocks nothing, so nothing claims a line is unlisted there, and each line says it
 * has no price here instead. One priced product is enough to say somebody has
 * priced this shop, which is what makes its silence about the rest worth drawing.
 */
export function basketPricedAtShop(
  rows: readonly BasketRow[],
  state: Pick<BasketViewState, 'shop'>,
  context: Pick<BasketViewContext, 'products' | 'shop'>
): boolean {
  if (!basketReadAtShop(state, context)) {
    return false;
  }
  return rows.some((row) => {
    const here = basketRowPick(row, context.products)?.atShop;
    return here !== undefined && here !== null && here.price !== null;
  });
}

/**
 * The cheapest price any **other** scope on this basket quotes, and who quotes it.
 *
 * A minimum rather than the first entry, although backend `0109` sorts them cheapest
 * first: an ordering promised by a response is not one this file can be held to, and
 * the scan is over a handful of offers. "Other" is every scope but the one the shop's
 * own price was read at, which is `0078`'s comparison with the shop's price now read
 * from `atShop`.
 *
 * A scope {@link BasketViewContext.scopes} cannot name is skipped rather than drawn
 * with its id. "1.99 € at 7f3c…" is not a sentence, and the offer it came
 * from is still counted by nothing else on the screen.
 */
function cheapestElsewhere(
  product: BasketProduct,
  here: string | null,
  context: BasketViewContext
): { price: number; currency: string | null; chain: string } | null {
  let best: { price: number; currency: string | null; chain: string } | null =
    null;

  for (const offer of product.offers) {
    if (offer.priceScopeId === here || offer.price === null) {
      continue;
    }
    const scope = context.scopes.get(offer.priceScopeId);
    if (scope === undefined) {
      continue;
    }
    if (best === null || offer.price < best.price) {
      best = {
        price: offer.price,
        currency: offer.currency,
        chain: inLocale(scope.supermarketName, context.locale),
      };
    }
  }

  return best;
}

/**
 * Put the crossed out rows at the end: `REMOVED` and `BOUGHT_ELSEWHERE`.
 *
 * A stable partition and not a sort, so everything above them keeps the order the
 * step before gave it. By identity when there is none, which is every basket until
 * somebody edits a list under it. A row somebody took off the basket is a fact
 * about it rather than a thing to buy, so it never sits among the things still to
 * buy.
 *
 * Rows the chosen shop does not list sank here too, to a section of their own
 * (velista `0078`, section 5). Velista `0139` keeps them in their group with the
 * words "Not sold here", because a row is one product now and its place is the
 * place of that product.
 */
function sinkRemoved(rows: readonly BasketRow[]): readonly BasketRow[] {
  if (!rows.some(isCrossedOutRow)) {
    return rows;
  }
  return [
    ...rows.filter((row) => !isCrossedOutRow(row)),
    ...rows.filter(isCrossedOutRow),
  ];
}

/** Step one: the search, and then the lists. */
function filterRows(
  rows: readonly BasketRow[],
  state: BasketViewState,
  context: BasketViewContext
): readonly BasketRow[] {
  const searched =
    context.query === ''
      ? rows
      : rows.filter(
          (row) =>
            isCrossedOutRow(row) ||
            matchesBasketRow(
              row,
              basketRowPick(row, context.products),
              context.query,
              context.locale
            )
        );

  const lists = state.lists;
  if (lists === null) {
    return searched;
  }

  return searched.filter((row) => keptByLists(row, lists));
}

/**
 * Whether the list filter keeps one row (velista `0090`, section 8.2).
 *
 * Three cases and they are three. A row with **any** served entry on a kept list
 * stays, which is the filter doing its job. A row with an entry this reader was
 * not served stays too, because **a reader cannot filter out what they cannot
 * name**: the entry might be on a kept list and there is no way to ask. And a
 * crossed out row stays whatever the filter says, for the reason it also sinks.
 *
 * This is the successor of "lines on no list yet are always shown" (velista
 * `0075`, section 6). No such line exists now, and the sentence that replaced it
 * is about redaction rather than about a line nobody has claimed.
 */
function keptByLists(row: BasketRow, lists: ReadonlySet<string>): boolean {
  if (isCrossedOutRow(row)) {
    return true;
  }
  return row.entries.some(
    (entry) => entry.listId === null || lists.has(entry.listId)
  );
}

/** Step two: the server's order, or the one this app computes. */
function orderRows(
  rows: readonly BasketRow[],
  state: BasketViewState,
  context: BasketViewContext
): readonly BasketRow[] {
  if (state.order !== 'alpha') {
    // By identity, not by a copy. This is the order the array already holds, which
    // backend `0110` makes the order the shopper walks, so there is nothing to do.
    return rows;
  }

  // Base sensitivity, so "Ávila" sorts with "Avila" and "leche" with "Leche": a
  // shopper scanning an alphabetical list does not hold the accent rules of their
  // own language in mind while doing it.
  const collator = new Intl.Collator(context.locale, { sensitivity: 'base' });
  // Copied before sorting, because `sort` mutates and the array it was handed is
  // the store's own. `sort` is stable, so rows that collate equal keep the order
  // the step before gave them.
  return [...rows].sort((left, right) =>
    collator.compare(left.content, right.content)
  );
}

/** Step three: cut the ordered rows into sections, however the shopper asked. */
function groupRows(
  rows: readonly BasketRow[],
  state: BasketViewState,
  context: BasketViewContext,
  notes: RowNotes
): readonly BasketViewSection[] {
  if (state.grouping === 'category') {
    // Until the tree lands there is no parent to name, and a leaf heading drawn
    // now would be replaced by its parent a moment later (velista `0138`).
    if (context.parents === null) {
      return ungrouped(rows, notes);
    }
    // A search lists what it found, and a row found once is drawn once: under the
    // first heading it would have, and under no other.
    const once = foldForSearch(context.query) !== '';
    return basketGroupsByAisle(state, context)
      ? byAisle(
          rows,
          context,
          context.sections ?? [],
          context.parents,
          notes,
          once
        )
      : byCategory(rows, context, context.parents, notes, once);
  }
  if (state.grouping === 'list') {
    return byList(rows, context, notes);
  }
  return ungrouped(rows, notes);
}

/**
 * Nothing is grouped: one unheaded section.
 *
 * It had a second one, the sink for the rows the chosen shop does not list
 * (velista `0078`, section 5). Velista `0139` keeps such a row where it is, with
 * "Not sold here" on it.
 */
function ungrouped(
  rows: readonly BasketRow[],
  notes: RowNotes
): readonly BasketViewSection[] {
  return [section(ALL_SECTION_KEY, null, null, rowsOf(rows, notes), false)];
}

/**
 * The aisle view: every row under the parent of each of its product's categories
 * (`0077`, section 3; velista `0138`).
 *
 * ## A heading is a root, never a leaf
 *
 * The leaves are too fine to group by: a shopping list of a hundred lines drew most
 * headings over one or two rows. So a section is keyed on the id of the **root** a
 * leaf sits under (`ProductCategory.parentId`) and headed by the root's name
 * from {@link BasketViewContext.parents}, also when a root holds one row. A product
 * with two leaves under one root is one row under it, and a product with leaves
 * under two roots is drawn under both, which the owner decided (`0138`).
 *
 * ## Sections take the order of their first row
 *
 * A root is created the first time a row lands in it and the sections come out
 * in that order, which is the whole ordering rule and it needs no second one. Under
 * "The way you shop" the aisles then order the categories, which is the point of
 * that order; under A to Z the sections follow their first row's name, which reads
 * as alphabetical enough. The tree's order is deliberately **not** used here (velista
 * `0118`): the shopper's walk is the better order, and it is the one `0077` chose.
 *
 * ## A row can be in two places
 *
 * {@link BasketProduct.categories} is a list, so a product under two roots puts its
 * row under two headings. `basketViewRows` counts it once, which is what keeps the
 * sheet's button from reporting more rows than the basket has.
 *
 * Except while searching: `once` draws each row under the first root it has and no
 * other, because a search's answer listing the same row twice reads as two finds.
 *
 * ## "No category" is last, always
 *
 * A row with no product goes under the category its lines store (velista `0226`),
 * named by the tree, or by the read when the tree does not hold it. What is left is
 * a row nobody put in a category, a row whose category no source can name, and a
 * row whose product the catalog can no longer name because the basket has outlived
 * it. They are things to buy with nowhere to go, so the heading says why rather than
 * inventing one. A product none of whose roots the tree knows joins them: no
 * category could be read, or each names a root the tree no longer holds. A product
 * with one known root and one stale root is drawn under the known one only.
 */
function byCategory(
  rows: readonly BasketRow[],
  context: BasketViewContext,
  parents: ReadonlyMap<string, LocalizedName>,
  notes: RowNotes,
  once = false
): readonly BasketViewSection[] {
  // Insertion ordered, which is what makes a section's place its first row's
  // place. A `Map` guarantees that; an object keyed on the same strings would not.
  const roots = new Map<
    string,
    { readonly name: string; readonly rows: BasketRow[] }
  >();
  const noCategory: BasketRow[] = [];

  for (const row of rows) {
    const product = basketRowPick(row, context.products);
    let placed = false;
    const ids =
      row.productId === null && row.categoryId !== null
        ? [row.categoryId]
        : (product?.categories ?? []).map((category) => category.parentId);
    for (const id of ids) {
      const root = parents.get(id);
      const name =
        row.productId === null
          ? basketCategoryName(id, context)
          : root === undefined
            ? null
            : catalogName(root, context.locale);
      if (name === null) {
        // A root nothing names: a stale id.
        continue;
      }
      placed = true;
      const held = roots.get(id);
      if (held === undefined) {
        roots.set(id, { name, rows: [row] });
      } else if (!held.rows.includes(row)) {
        // Two leaves of one root, or one leaf listed twice: one row under it.
        held.rows.push(row);
      }
      if (once) {
        break;
      }
    }
    if (!placed) {
      noCategory.push(row);
    }
  }

  const sections: BasketViewSection[] = [];
  for (const [id, held] of roots) {
    sections.push(
      section(
        `category:${id}`,
        { kind: 'text', text: held.name },
        null,
        rowsOf(held.rows, notes),
        true
      )
    );
  }

  if (noCategory.length > 0) {
    sections.push(
      section(
        NO_CATEGORY_SECTION_KEY,
        { kind: 'key', key: 'basket.group.noCategory' },
        'basket.group.noCategoryHint',
        rowsOf(noCategory, notes),
        true
      )
    );
  }

  return sections;
}

/**
 * Whether grouping by category draws the shop's aisles (velista `0120`).
 *
 * Three things have to be true, and until they are the grouping is `byCategory`
 * exactly as before, with nothing waiting (target 3):
 *
 * - the products describe the chosen shop ({@link basketReadAtShop}), so a read
 *   still out at a newly chosen shop never files its rows under the new shop's
 *   aisles;
 * - that shop's sections have loaded and there is at least one, so a shop nobody has
 *   configured looks exactly as it does today;
 * - the read named sections at all: a product carrying `sectionIds` is the server
 *   saying it asked, and a read whose sections call failed carries none.
 *
 * The filter sheet's radio and the chip ask the same question, so the words switch to
 * Aisle and By aisle in the same frame as the headings, and a chip never names a
 * grouping the headings do not show.
 */
export function basketGroupsByAisle(
  state: Pick<BasketViewState, 'shop'>,
  context: Pick<BasketViewContext, 'shop' | 'sections' | 'products'>
): boolean {
  if (!basketReadAtShop(state, context)) {
    return false;
  }
  if ((context.sections ?? []).length === 0) {
    return false;
  }
  for (const product of context.products.values()) {
    if (Array.isArray(product.sectionIds)) {
      return true;
    }
  }
  return false;
}

/**
 * The aisle view of a shop somebody configured (velista `0120`, target 2).
 *
 * Four parts, in this order:
 *
 * 1. **The shop's aisles**, one section per shop section that holds a row, in the
 *    order the shop is walked, headed by the section's name. A row goes under every
 *    section its product names, so a frozen pizza in Pizzas and in Frozen is drawn
 *    in both and is still one line: settling either copy settles the row, and
 *    `basketViewRows` counts it once. A line with no product goes in the one aisle
 *    that covers the category it stores ({@link aisleOfCategory}; the owner,
 *    2026-12-22), among the rows there in the same order as they are.
 * 2. **The categories that only lines with no product are in** (velista `0226`), for
 *    the lines whose category no aisle covers. They carry no band, which is about
 *    products the shop was asked for.
 * 3. **The parent categories of the products no section holds**, built by
 *    {@link byCategory} exactly as it builds them without a shop, first row's
 *    place and data names. The first of them carries the band. A parent heading
 *    here holds only the rows the sections left out, also when a sibling leaf of
 *    the same parent is in a section (velista `0138`, section 2).
 * 4. **"No category"**, last, as ever.
 *
 * A section id the shop's list does not name is ignored, and a product left with no
 * known section is one no aisle holds: a list read earlier than the basket is not a
 * reason to lose a row.
 *
 * While searching, `once` draws a row under the first of its aisles in the shop's
 * order and no other, as {@link byCategory} does with roots.
 *
 * Inside every section the incoming order stays. `0141`'s walk order is an order of
 * rows and the shop's order is an order of aisles, so neither needs the other.
 */
function byAisle(
  rows: readonly BasketRow[],
  context: BasketViewContext,
  shopSections: readonly ShopSection[],
  parents: ReadonlyMap<string, LocalizedName>,
  notes: RowNotes,
  once = false
): readonly BasketViewSection[] {
  const held = new Map<string, BasketRow[]>(
    shopSections.map((one) => [one.id, []])
  );
  const uncovered: BasketRow[] = [];

  for (const row of rows) {
    const named = aislesOf(row, context, shopSections);
    // In the shop's order, so the one aisle a search keeps is the first one walked.
    const ids = once
      ? [...held.keys()].filter((id) => named.includes(id)).slice(0, 1)
      : named;
    let placed = false;
    for (const id of ids) {
      const aisle = held.get(id);
      if (aisle !== undefined) {
        if (!aisle.includes(row)) {
          aisle.push(row);
        }
        placed = true;
      }
    }
    if (!placed) {
      uncovered.push(row);
    }
  }

  const sections: BasketViewSection[] = [];
  const drawn = new Set<string>();
  for (const one of shopSections) {
    const aisle = held.get(one.id) ?? [];
    // Once: a list naming the same section twice still draws one heading.
    if (aisle.length === 0 || drawn.has(one.id)) {
      continue;
    }
    drawn.add(one.id);
    sections.push(
      section(
        `${AISLE_SECTION_PREFIX}${one.id}`,
        { kind: 'text', text: catalogName(one.name, context.locale) },
        null,
        rowsOf(aisle, notes),
        true
      )
    );
  }

  const rest = byCategory(uncovered, context, parents, notes, once);
  // The band says that the shop has no aisle for what is under it, which only a
  // product can show.
  const named = rest.filter((one) => one.key !== NO_CATEGORY_SECTION_KEY);
  const typed = named.filter((one) =>
    one.rows.every((drawn) => drawn.row.productId === null)
  );
  const [first, ...others] = named.filter((one) => !typed.includes(one));
  return [
    ...sections,
    ...typed,
    ...(first === undefined
      ? []
      : [
          sections.length === 0
            ? first
            : { ...first, uncoveredBand: true as const },
        ]),
    ...others,
    ...rest.filter((one) => one.key === NO_CATEGORY_SECTION_KEY),
  ];
}

/** The ids of the aisles a row is in: its product's, or its category's one. */
function aislesOf(
  row: BasketRow,
  context: BasketViewContext,
  shopSections: readonly ShopSection[]
): readonly string[] {
  if (row.productId !== null) {
    return basketRowPick(row, context.products)?.sectionIds ?? [];
  }
  const aisle =
    row.categoryId === null
      ? null
      : aisleOfCategory(row.categoryId, shopSections, context.roots);
  return aisle === null ? [] : [aisle.id];
}

/**
 * The household view: each list as it was written, with its own numbers (`0077`,
 * section 4).
 *
 * One section per served list any entry is on, headed by the list's **name**, and
 * a row is drawn once per entry, so a row two households asked for is two drawn
 * rows. Each carries its entry, and the row component reads that household's own
 * numbers and state off it rather than the row's summed ones.
 *
 * ## Every entry this reader cannot place goes under one heading, last
 *
 * An entry whose `listId` is null is on a list this reader was not served. There
 * is one heading for all of them and it names none of them, which is the only
 * honest thing it can say: "Other lists". It is last, because a reader can act on
 * the sections they can name and cannot act on this one.
 *
 * The grouping is offered only when the basket serves at least one list, so on a
 * guest's screen this section would be the whole basket. That test is
 * `BasketViewStore._offersGrouping`, and it is asked before anybody reaches here.
 */
function byList(
  rows: readonly BasketRow[],
  context: BasketViewContext,
  notes: RowNotes
): readonly BasketViewSection[] {
  const prices = notes.prices;
  const lists = new Map<string, BasketViewRow[]>();
  const others: BasketViewRow[] = [];

  for (const row of rows) {
    for (const entry of row.entries) {
      const drawn: BasketViewRow = {
        // The pair, not the row's key: one row asked for by two households is two
        // drawn rows, and one key for both would have Angular destroy one.
        key: `${row.rowKey}:${entry.lineId}`,
        row,
        entry,
        priceMark: prices?.marks.get(row.rowKey) ?? null,
        shelf: prices?.shelves.get(row.rowKey) ?? null,
        usual: usualNote(row, notes.usual),
      };

      const listId = entry.listId;
      const ref = listId === null ? undefined : context.lists.get(listId);
      if (listId === null || ref === undefined) {
        others.push(drawn);
        continue;
      }

      const held = lists.get(listId);
      if (held === undefined) {
        lists.set(listId, [drawn]);
      } else {
        held.push(drawn);
      }
    }
  }

  const sections: BasketViewSection[] = [];
  for (const [listId, drawn] of lists) {
    sections.push(
      section(
        `list:${listId}`,
        // The name and not a key: a household calls its list what it likes. Every
        // row above answered `context.lists`, so the ref is present here.
        { kind: 'text', text: context.lists.get(listId)?.name ?? '' },
        null,
        drawn,
        true
      )
    );
  }

  if (others.length > 0) {
    sections.push(
      section(
        OTHER_LISTS_SECTION_KEY,
        { kind: 'key', key: 'basket.group.otherLists' },
        null,
        others,
        true
      )
    );
  }

  return sections;
}

/** A run of rows as rows about themselves, which is every grouping but by list. */
function rowsOf(
  rows: readonly BasketRow[],
  notes: RowNotes
): readonly BasketViewRow[] {
  const prices = notes.prices;
  return rows.map((row) => ({
    key: row.rowKey,
    row,
    entry: null,
    priceMark: prices?.marks.get(row.rowKey) ?? null,
    shelf: prices?.shelves.get(row.rowKey) ?? null,
    usual: usualNote(row, notes.usual),
  }));
}

/**
 * One section, counted or not.
 *
 * `counted` is false for the unheaded section of an ungrouped view, where a count
 * would only repeat the sentence in the tools row above it, and true wherever there
 * is a heading to put it on.
 *
 * It counts **what the section draws**: its entries under the list grouping, where
 * each drawn row is one household's share, and its distinct rows everywhere else,
 * so a row drawn under two categories is one thing to buy and says so.
 */
function section(
  key: string,
  heading: BasketViewHeading | null,
  hint: string | null,
  rows: readonly BasketViewRow[],
  counted: boolean
): BasketViewSection {
  return {
    key,
    heading,
    hint,
    progress: counted ? basketRowsProgress(countedUnits(rows)) : null,
    rows,
  };
}

/**
 * What one section's count is taken over: its entries, or its distinct rows.
 *
 * Under the list grouping every drawn row carries an entry and the entry is what
 * the section is about, so "three of five" under a household's heading is that
 * household's own shopping. Everywhere else a row is about itself, and a row drawn
 * twice under one heading is counted once.
 */
function countedUnits(
  rows: readonly BasketViewRow[]
): readonly { readonly state: BasketRowState }[] {
  const seen = new Set<string>();
  const units: { readonly state: BasketRowState }[] = [];
  for (const drawn of rows) {
    const entry = drawn.entry;
    if (entry !== null) {
      units.push(entry);
      continue;
    }
    if (seen.has(drawn.row.rowKey)) {
      continue;
    }
    seen.add(drawn.row.rowKey);
    units.push(drawn.row);
  }
  return units;
}

/**
 * What a run of rows or entries comes to: got, had none, and how many there are
 * (velista `0090`, section 8.3).
 *
 * **It counts states and compares no number with another.** That is the whole
 * difference from `basketLinesProgress`, which asked whether a line's settled
 * amount had reached what it asked for, and is the arithmetic backend `0130`
 * section 4 took over: the server knows about closes, skips and purchases another
 * shopper made, and this side knows what it was told.
 *
 * `total` is every unit that is not crossed out, because a row somebody took off the
 * basket is not a thing to buy and must not make the basket look unfinished.
 *
 * **`done` is not `finished`.** A `NOT_AVAILABLE` row is closed without anything
 * being bought, so counting it as one somebody got would report a shop that had
 * none as a purchase, which is the claim the row's own caption is careful not to
 * make.
 *
 * A spec asserts that over an unfiltered, ungrouped basket this equals the
 * server's own `Basket.progress`, so the heading of a section and the sentence
 * above it cannot disagree about what "got" means.
 */
export function basketRowsProgress(
  units: readonly { readonly state: BasketRowState }[]
): BasketProgress {
  let done = 0;
  let unavailable = 0;
  let total = 0;

  for (const unit of units) {
    // Neither counts for anything, which is `progressOf` of the shared rules
    // (backend `0203`, section 4): a buy made outside the basket is no part of it.
    if (isCrossedOutRow(unit)) {
      continue;
    }
    total += 1;
    if (unit.state === 'DONE') {
      done += 1;
    } else if (unit.state === 'NOT_AVAILABLE') {
      unavailable += 1;
    }
  }

  return { done, unavailable, total };
}

/**
 * The distinct rows a set of sections draws, in the order they are drawn.
 *
 * **Distinct**, because `0077` draws a row asked for by three households three
 * times, once per entry, and a count that said twelve of nine would be worse than
 * no count. What the sheet's button and the chip row's count both say is this
 * length, so there is one answer to "how many rows am I looking at" rather than
 * two that agree until somebody groups by list.
 */
export function basketViewRows(
  sections: readonly BasketViewSection[]
): readonly BasketRow[] {
  const seen = new Set<string>();
  const rows: BasketRow[] = [];
  for (const part of sections) {
    for (const drawn of part.rows) {
      if (seen.has(drawn.row.rowKey)) {
        continue;
      }
      seen.add(drawn.row.rowKey);
      rows.push(drawn.row);
    }
  }
  return rows;
}

/** One chip on the page, naming a property that is not at its default. */
export interface BasketViewChip {
  /** Which property this chip's x puts back to its default. */
  readonly property: BasketViewProperty;
  /** The translation key for the chip's words. */
  readonly key: string;
  /** What that key interpolates, or null when it takes nothing. */
  readonly args: Readonly<Record<string, string | number>> | null;
  /**
   * Set on the shop chip of a basket started at a shop (velista `0102`), which draws
   * a lock and no x: an x that does nothing is a broken promise, and nobody can put
   * that shop back to any, the owner included. Tapping it opens the sheet, where the
   * line under the fieldset says why.
   */
  readonly locked?: true;
}

/**
 * What the chip row draws, one chip per property that is not at its default
 * (velista `0075`, section 5).
 *
 * Order and grouping are chipped even though neither hides a single line. The row
 * is how the state of this screen is understood **without opening the sheet**, and
 * a basket that is suddenly alphabetical with nothing saying so looks broken to the
 * next person handed the phone.
 *
 * The shop's chip is the chain's name alone rather than the shop's: the chip row is
 * one line on a 390 wide phone, and "Mercadona" is what distinguishes this view
 * from the default while a street name is what distinguishes one Mercadona from
 * another. `0078` is what fills `chainName` in; until then a chosen shop chips its
 * own id, which no reader can reach because that plan draws the control that sets
 * it.
 */
export function basketViewChips(
  state: BasketViewState,
  names: {
    /** The served lists by id, for the one list case (velista `0090`). */
    readonly lists: ReadonlyMap<string, BasketListRef>;
    /** How many source lists the basket has, for the several lists case. */
    readonly listCount: number;
    /** The chosen shop's chain, which `0078` supplies. */
    readonly chainName?: string | null;
    /** Whether the shop is the basket's own, which no chip can take off (`0102`). */
    readonly shopLocked?: boolean;
    /** Whether grouping by category draws the shop's aisles (`0120`). */
    readonly byAisle?: boolean;
  }
): readonly BasketViewChip[] {
  const chips: BasketViewChip[] = [];

  if (state.order !== DEFAULT_BASKET_VIEW_STATE.order) {
    chips.push({
      property: 'order',
      key: 'basket.view.order.alpha',
      args: null,
    });
  }

  if (state.grouping !== DEFAULT_BASKET_VIEW_STATE.grouping) {
    chips.push({
      property: 'grouping',
      key:
        state.grouping === 'list'
          ? 'basket.view.chip.byList'
          : names.byAisle === true
            ? 'basket.view.chip.byAisle'
            : 'basket.view.chip.byCategory',
      args: null,
    });
  }

  if (state.shop !== null) {
    chips.push({
      property: 'shop',
      key: 'basket.view.chip.shop',
      args: { name: names.chainName ?? state.shop },
      ...(names.shopLocked === true ? { locked: true as const } : {}),
    });
  }

  // Only with a shop, which is the only time the switch is drawn: a chip for a
  // filter the sheet has no control for could not be understood or turned off.
  if (state.usual && state.shop !== null) {
    chips.push({
      property: 'usual',
      key: 'basket.view.usual.chip',
      args: null,
    });
  }

  const lists = state.lists;
  if (lists !== null) {
    const kept = [...lists];
    // One kept list is named, because the name is the useful half and it fits. Two
    // of three is counted, because two names do not fit beside the other chips and
    // a truncated household name is worse than a number.
    const onlyName =
      kept.length === 1 ? (names.lists.get(kept[0])?.name ?? null) : null;
    chips.push(
      onlyName === null
        ? {
            property: 'lists',
            key: 'basket.view.lists.some',
            args: { kept: kept.length, total: names.listCount },
          }
        : {
            property: 'lists',
            key: 'basket.view.lists.only',
            args: { name: onlyName },
          }
    );
  }

  return chips;
}

/** How many of the five properties are not at their default, for the badge. */
export function basketViewActiveCount(state: BasketViewState): number {
  let count = 0;
  if (state.order !== DEFAULT_BASKET_VIEW_STATE.order) {
    count += 1;
  }
  if (state.grouping !== DEFAULT_BASKET_VIEW_STATE.grouping) {
    count += 1;
  }
  if (state.shop !== null) {
    count += 1;
  }
  if (state.lists !== null) {
    count += 1;
  }
  if (state.usual && state.shop !== null) {
    count += 1;
  }
  return count;
}

/**
 * Put one property back to its default, which is what a chip's x does.
 *
 * Here rather than four methods on the store, so that the chip row has one thing to
 * call with the property it is holding and cannot get the mapping wrong.
 */
export function resetBasketViewProperty(
  state: BasketViewState,
  property: BasketViewProperty
): BasketViewState {
  return { ...state, [property]: DEFAULT_BASKET_VIEW_STATE[property] };
}
