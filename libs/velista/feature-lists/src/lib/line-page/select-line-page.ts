import {
  catalogName,
  drawnPieceField,
  LINE_UNITS,
  lineCardOrder,
  lineName,
  lineStepOf,
  pieceFieldOf,
  pricedBy,
  pricedByEstimate,
  type AlsoOnVm,
  type CatalogItem,
  type Line,
  type LinePageVm,
  type LineProductCardVm,
  type LineProductPrice,
  type LineProductPriceRead,
  type LineReminder,
  type LineUnit,
  type LineUnitProductRead,
  type PieceFieldVm,
  type PriceWords,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import { formatAmount } from '@portfolio/velista/platform';
import {
  lineAmountWords,
  pieceFieldVm,
  priceWords,
  productDetailText,
  unitPriceWords,
} from '@portfolio/velista/ui';
import { reminderRow } from '../line-reminder/reminder-row';
import { lineCategoryRow, type CategoryLabelOf } from './line-category';

/**
 * What the line page draws (velista plan `0135`, section 2).
 *
 * Pure, and free of Angular: the page reads the stores and hands their answers
 * in, with the translator as a function, because a selector holds no translator.
 *
 * Three absences are rules here and not gaps:
 *
 * - **No cards on a line of free text**, and then no supermarket row either. The
 *   supermarket prices the products, and there is none to price.
 * - **`alsoOn` is null until something answered it** (velista plan 0047, section 5).
 *   "Nobody asked" and "no other list has this" are opposite answers.
 * - **A price that was not read is `loading`, never "no price".** The card draws a
 *   bone, because saying a product has no price before anybody looked is a guess.
 */
export interface LinePageInput {
  readonly line: Line | undefined;
  readonly list: ShoppingListSummary | undefined;
  /** What the server calculated about the line, or undefined while it is read. */
  readonly calculated?: LineReminder;
  readonly zoneName: string | null;
  /** The catalog's record of a product, or null while it has not answered. */
  readonly itemNameOf: (itemId: string) => CatalogItem | null;
  readonly namesUnavailable: boolean;
  /** A member's name in this group, or null for somebody it cannot name. */
  readonly nameOf: (userId: string) => string | null;
  readonly callerUserId: string | null;
  readonly locale: string;
  /** The prices of one product near the reader. See {@link LineProductPriceRead}. */
  readonly priceOf: (itemId: string) => LineProductPriceRead;
  /**
   * The size fields of a product (velista `0183`). See
   * {@link LineUnitProductRead}: `undefined` while its record is not read.
   */
  readonly productOf: (itemId: string) => LineUnitProductRead;
  /** The name of a supermarket, in any language it has, or null if nobody can name it. */
  readonly supermarketNameOf: (supermarketId: string) => string | null;
  /**
   * The name of the line's category: null for none, `undefined` while nobody can
   * say. See `lineCategoryLabel`.
   */
  readonly categoryLabelOf: CategoryLabelOf;
  readonly alsoOn: AlsoOnVm | null;
  readonly commentCount: number | null;
  /** Whether this caller may change the products, the favourite and the supermarket. */
  readonly canEdit: boolean;
  /** Whether this caller may open the category sheet (velista `0225`). */
  readonly canSetCategory: boolean;
  /** Whether this caller may move the number. `DECIDE`. */
  readonly canStep: boolean;
  /** Whether this caller may change the name of the line, as the menu decides it. */
  readonly canRename: boolean;
  /** The translator, already bound to {@link locale}. */
  readonly translate: (key: string, args?: Record<string, unknown>) => string;
}

export function selectLinePage(input: LinePageInput): LinePageVm | null {
  if (input.line === undefined) {
    return null;
  }
  // A line read before velista `0182` carries no unit, and counts pieces.
  const line: Line = { ...input.line, unit: input.line.unit ?? 'UNIT' };

  // The favourite, then the cheapest (velista `0137`, section 2): the order the
  // basket is meant to choose in. The first card is the product the line shows,
  // and the row of the list shows it too: one function for both (velista `0145`).
  // Ordered by what the line's amount costs with each product, among the ones
  // that can serve its unit (velista `0183`, W3).
  const cards = lineCardOrder(line, input.priceOf, input.productOf).map(
    (price) => cardOf(price.itemId, price, line, input)
  );

  const name = lineName(
    line,
    (itemId) => input.itemNameOf(itemId)?.name ?? null,
    input.locale,
    input.priceOf,
    input.productOf
  );

  return {
    lineId: line.id,
    content: name.text,
    canAddName: !name.own && input.canRename,
    quantity: line.quantity,
    unit: line.unit,
    units: offeredUnits(line, input.productOf),
    // The product's step (velista `0186`), from the same records the cards read.
    step: lineStepOf(line, input.itemNameOf),
    quantityWords: formatAmount(line.quantity, line.unit, input.locale),
    listName: input.list?.name ?? null,
    zoneName: input.zoneName,
    addedBy: addedByOf(line.createdByUserId, input),
    canStep: input.canStep,
    cards,
    namesUnavailable: input.namesUnavailable && line.itemIds.length > 0,
    supermarket:
      line.itemIds.length === 0
        ? null
        : {
            name: supermarketLabel(line.preferredSupermarketId, input),
            canChange: input.canEdit,
          },
    category: line.itemIds.length === 0 ? lineCategoryRow(line, input) : null,
    reminder: reminderRow({
      setting: line.reminder,
      calculated: input.calculated,
      unit: line.unit,
      locale: input.locale,
    }),
    boughtCount: line.boughtCount,
    commentCount: input.commentCount,
    alsoOn: input.alsoOn,
    canEdit: input.canEdit,
  };
}

/**
 * The supermarket of a line as a word: its name, the word for one nobody can
 * name, or null for "Any".
 */
export function supermarketLabel(
  supermarketId: string | null,
  input: Pick<LinePageInput, 'supermarketNameOf' | 'translate'>
): string | null {
  if (supermarketId === null) {
    return null;
  }
  return (
    input.supermarketNameOf(supermarketId) ??
    input.translate('list.supermarket.other')
  );
}

function cardOf(
  itemId: string,
  price: LineProductPrice,
  line: Line,
  input: LinePageInput
): LineProductCardVm {
  const item = input.itemNameOf(itemId);
  const offer = price.offer;
  // A product the catalog has not named yet is priced by its offer alone
  // (`soldAsOf`): a set piece price names a kilo piece.
  const words = priceWords(offer, item, input.locale, input.translate);
  // A kilo piece whose offer has no piece price is unpriced, as everywhere
  // else (velista `0179`): velista never derives one. An unpriced card is never
  // the cheapest either.
  const unpriced = price.kind === 'priced' && words === null;

  return {
    itemId,
    name: item === null ? null : catalogName(item.name, input.locale),
    detail:
      item === null
        ? null
        : productDetailText(item, input.locale, input.translate),
    imageUrl: item?.imageUrl ?? null,
    priceKind: unpriced ? 'noPrice' : price.kind,
    price: words,
    ...captionOf(price, item, line.preferredSupermarketId !== null, input),
    ...lineCostOf(price, item, line, words !== null, input),
    cheapest: unpriced ? false : price.cheapest,
    favorite: line.favoriteItemId === itemId,
  };
}

/**
 * The units the chip offers (velista `0227`, target state 3; backend `0299` E2):
 * all three on a line with a product, whatever its kind, because the shopper
 * picks what the line counts in. A line of free text keeps its own unit and
 * draws no chip.
 *
 * While a product is still being read the line's own unit alone, so the chip
 * does not come and go with a read that finds no product.
 */
export function offeredUnits(
  line: Pick<Line, 'itemIds' | 'unit'>,
  productOf: (itemId: string) => LineUnitProductRead
): readonly LineUnit[] {
  return line.itemIds.length === 0 ||
    line.itemIds.some((itemId) => productOf(itemId) === undefined)
    ? [line.unit]
    : LINE_UNITS;
}

/**
 * The field that says what one piece weighs or holds (velista `0227`, section 4),
 * for the line page and the line sheet, or null for no field.
 *
 * `drawn` is what the two steppers show, which can be ahead of the stored line
 * while a run of presses is open, so the price under the label moves with them
 * (`drawnPieceField`).
 */
export function selectPieceField(
  line: Line,
  drawn: { readonly quantity: number; readonly estimate: number | null },
  input: {
    readonly priceOf: (itemId: string) => LineProductPriceRead;
    readonly productOf: (itemId: string) => LineUnitProductRead;
    readonly locale: string;
    readonly translate: (key: string, args?: Record<string, unknown>) => string;
  }
): PieceFieldVm | null {
  const fieldOf = (asked: Line) =>
    pieceFieldOf(
      asked,
      lineCardOrder(asked, input.priceOf, input.productOf),
      input.productOf
    );
  const field = drawnPieceField(
    fieldOf(line),
    line.pieceEstimate ?? null,
    drawn.estimate,
    (pieceEstimate) =>
      fieldOf({ ...line, quantity: drawn.quantity, pieceEstimate })
  );
  return field === null
    ? null
    : pieceFieldVm(field, input.locale, input.translate);
}

/**
 * The member's caption of the line's amount (velista `0183`, target state 6;
 * velista `0227`, target state 5): what the amount costs with it, or that the line
 * has no price with it. Nothing on a card that already says it has no price, and
 * nothing while the product is not known.
 *
 * A line with one product draws it only when it adds to the card: no price for the
 * line, or a price that rests on the line's own estimate.
 */
function lineCostOf(
  price: LineProductPrice,
  item: CatalogItem | null,
  line: Line,
  hasPrice: boolean,
  input: Pick<LinePageInput, 'locale' | 'translate'>
): { readonly lineCost: string | null; readonly cannotServe: boolean } {
  const none = { lineCost: null, cannotServe: price.serves === false };
  if (item === null || price.offer === null || !hasPrice) {
    return none;
  }
  if (pricedBy(line, { product: item, offer: price.offer }) !== 'amount') {
    return {
      lineCost: input.translate('line.unit.noPrice'),
      cannotServe: true,
    };
  }
  if (line.itemIds.length < 2 && pricedByEstimate(line, item) === null) {
    return none;
  }
  return {
    lineCost: lineAmountWords(
      price.amount,
      line,
      item,
      price.offer.currency,
      input.locale,
      input.translate
    ),
    cannotServe: false,
  };
}

/**
 * The line under the price: "Mercadona · 5,38 € / L", as the chain and the
 * unit price in two words, so the rail draws the "/ L" small (velista `0179`).
 *
 * With a supermarket chosen for the line the chain is left out, because every
 * card would repeat the name the row under the cards already says.
 */
function captionOf(
  price: LineProductPrice,
  item: CatalogItem | null,
  chosen: boolean,
  input: Pick<LinePageInput, 'locale' | 'translate'>
): { readonly chain: string | null; readonly unit: PriceWords | null } {
  const offer = price.offer;
  if (offer === null) {
    return { chain: null, unit: null };
  }

  const unit = unitPriceWords(offer, item, input.locale, input.translate);
  const chain =
    chosen || price.chain === null
      ? null
      : catalogName(price.chain, input.locale);

  return { chain: chain === '' ? null : chain, unit };
}

/**
 * What to call the person who put this line on the list (velista plan 0066,
 * section 4).
 *
 * The reader gets their own word. An id the group resolves gets that name. An id
 * it does not, and the empty string a line older than the field carries, both
 * get "somebody": an author who left the group and a line from a server that
 * predates the field are owed the same sentence.
 */
function addedByOf(
  createdByUserId: string,
  input: Pick<LinePageInput, 'callerUserId' | 'nameOf' | 'translate'>
): string {
  if (createdByUserId === '') {
    return input.translate('list.page.someone');
  }
  if (createdByUserId === input.callerUserId) {
    return input.translate('list.page.you');
  }
  return input.nameOf(createdByUserId) ?? input.translate('list.page.someone');
}
