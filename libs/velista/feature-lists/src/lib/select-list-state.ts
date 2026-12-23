import {
  listErrorKey,
  type ListOperation,
} from '@portfolio/velista/data-access';
import {
  catalogName,
  estimatedPiecePrice,
  inLineOrder,
  lineAmount,
  lineAmountProductOf,
  lineShownProduct,
  lineStepOf,
  listCost,
  pieceQuestionOf,
  pricedBy,
  pricedByEstimate,
  serverFold,
  soldAsOf,
  withRetryWords,
  type CatalogItem,
  type Line,
  type LineAction,
  type LineAmountProduct,
  type LineEditScope,
  type LineIndicator,
  type LineMember,
  type LineName,
  type LineProductPrice,
  type LineProductPriceRead,
  type LineRowProduct,
  type LineRowShownProduct,
  type LineRowVm,
  type LineWriteState,
  type ListAbilitiesVm,
  type ListHeaderVm,
  type ListPageState,
  type ListPermission,
  type ListViewerVm,
  type PriceWords,
  type ProductOffer,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  pieceEstimateText,
  priceWords,
  type CatalogTranslate,
} from '@portfolio/velista/ui';

/**
 * What the caller may do on this list, as the server answered it.
 *
 * One field, and that is the whole of plan 0030 section 3. It used to carry a zone role
 * and a flag recording that a write had already been refused, and both were the client
 * re-deriving an authorization answer it had never been given. `myPermissions` rides on
 * every `ListView` now, so the caller is the set they hold and nothing else.
 *
 * `userId` left with them. Nothing in this function asks who the caller is any more: the
 * creator was the one person the client could prove was a writer, and the creator's power
 * became an ordinary access row in backend plan 0036 section 2.5, so their id decides
 * nothing here. The struct survives rather than collapsing into a bare array, because it
 * is the caller half of the input and the next fact about the caller has a place to go.
 */
export interface CallerFacts {
  /**
   * Empty means read only, an absent or unreadable `myPermissions` included.
   *
   * The deliberate inversion of the old optimism (plan 0030, section 3.2). With four
   * permissions there are eight controls to be wrong about, and guessing all of them and
   * correcting each from its own refusal would be a screen that rearranges itself while
   * somebody is using it.
   */
  readonly permissions: readonly ListPermission[];
}

/** Everything `selectListState` needs, and nothing that is not a fact. */
export interface ListStateInput {
  /** The list itself, from `ListStore`'s cache. Undefined on a cold arrival. */
  readonly list: ShoppingListSummary | undefined;
  readonly zoneName: string | null;
  readonly lines: readonly Line[];
  readonly linesState: 'idle' | 'loading' | 'loaded' | 'failed';
  readonly writes: ReadonlyMap<
    string,
    {
      readonly outcome: 'pending' | 'failed' | 'overwritten';
      readonly byUserId: string | null;
      /** What a failed write failed with, for the row's words (plan 0228). */
      readonly error: unknown;
      /** What the write was doing. Absent is `lines.write`. */
      readonly operation?: ListOperation;
    }
  >;
  readonly commentCounts: ReadonlyMap<string, number>;
  /**
   * Which lines are in somebody's active basket, by line id, valued by who.
   *
   * Presence rather than state (section 3.3), and it arrives on a zone event rather
   * than on any read, which is why it is a separate map instead of a field on the line:
   * it appears and disappears while the page is open and nothing derived from it is
   * ever written back.
   */
  readonly claims: ReadonlyMap<string, string>;
  readonly caller: CallerFacts;
  /** Resolves a user id to a name in this zone, or null. */
  readonly nameOf: (userId: string) => string | null;
  /**
   * Who else has this list open, already resolved and already without the reader.
   *
   * Resolved by the container, as `selectHomeState`'s presence is: the filtering of the
   * caller is a rendering decision, and the name, the role and the arrival time each
   * need a store, while this function is pure so that none of that happens here.
   */
  readonly viewers: readonly ListViewerVm[];
  /**
   * Whoever is editing one line, by line id, or null. Never the reader themselves.
   *
   * `PresenceStore.editorOfLine` is the shape this is: it has existed since `0017` with
   * this comment on it, *"the shape a line row wants"*, and until now no line row called
   * it. Advisory throughout: it changes nothing about what the row does.
   */
  readonly editorOf: (lineId: string) => string | null;
  /**
   * The format and the brand of a line's one product, or null.
   *
   * Resolved by the container, which holds the catalog, the reader's language and
   * the translator. Asked only of a line that names exactly one product. Absent
   * draws no detail on any row.
   */
  readonly detailOf?: (itemId: string) => string | null;
  /**
   * The name a line is drawn with, through `lineName` (velista `0144`), or absent
   * for its `content`. A line with no name of its own draws its product's name.
   */
  readonly nameOfLine?: (line: Line) => Pick<LineName, 'text' | 'own'>;
  /**
   * The words for the category a line stores, null for none (velista `0230`, target
   * 17). Absent while the tree is not read, and no row then says a category.
   */
  readonly categoryNameOf?: (categoryId: string | null) => string | null;
  /**
   * The products of the lines and their prices (velista `0145`), or absent for rows
   * drawn without a catalog. Resolved by the container, which holds the catalog,
   * the reader's language and the translator.
   */
  readonly catalog?: ListStateCatalog;
  readonly live: boolean;
  readonly errorKey: string | null;
  readonly correlationId: string | null;
  readonly gone: boolean;
}

/** What the rows of a list read of the catalog (velista `0145`, sections 2 and 7). */
export interface ListStateCatalog {
  /** The catalog's record of a product, or null while not loaded, gone or failed. */
  readonly itemOf: (itemId: string) => CatalogItem | null;
  /** Whether the lookup has answered about a product: found, gone or failed. */
  readonly settled: (itemId: string) => boolean;
  /** Whether the read of a product failed. */
  readonly failed: (itemId: string) => boolean;
  /** The prices of a product near the reader, as `lineProductPrices` reads them. */
  readonly pricesOf: (itemId: string) => LineProductPriceRead;
  readonly locale: string;
  /** "Hacendado · 1 L", or null with neither. */
  readonly brandSizeOf: (item: CatalogItem) => string | null;
  /**
   * How big a product is ("1000 ml", "~2,5 kg"), or null for a loose product and a
   * count of one: `productSizeText` (velista `0191`, the compact row's first fact).
   */
  readonly sizeOf: (item: CatalogItem) => string | null;
  /** A price in the reader's language. */
  readonly formatMoney: (amount: number, currency: string | null) => string;
  /**
   * The translator, bound to {@link locale}, for what a price is per ("/ kg")
   * (velista `0179`).
   */
  readonly translate: CatalogTranslate;
}

/**
 * The whole page, as one value, from facts alone.
 *
 * Pure and exported so the acceptance criteria can be tested without a component, a
 * fixture or a fake clock. Every branch in section 3 is a return from this function,
 * which is what lets a spec assert "a turned down line sorts last" in one line instead
 * of by rendering a page and querying the DOM.
 *
 * `selectGroupState` set this pattern for `0010` and this follows it, with one
 * addition: this one also resolves the **two state machines** of section 3.4 into the
 * handful of things a row actually varies by. That resolution has to happen exactly
 * once, and here is the only place that can be true of.
 */
export function selectListState(input: ListStateInput): ListPageState {
  if (input.gone) {
    return { kind: 'gone' };
  }

  if (input.errorKey !== null) {
    return {
      kind: 'error',
      messageKey: input.errorKey,
      correlationId: input.correlationId,
    };
  }

  const header = selectHeader(input);

  // The header draws from the cache the moment the caller arrives from the group page,
  // so the common path shows a named list immediately and skeletons only the lines. A
  // cold arrival skeletons the title too and the lines still load (rule L2).
  if (input.linesState === 'idle' || input.linesState === 'loading') {
    return { kind: 'loading', header };
  }

  const abilities = selectAbilities(input.caller.permissions);
  const namesakes = plainNamesakes(input.lines);
  const lines = sortLines(input.lines).map((line) =>
    toRow(line, input, abilities, namesakes)
  );

  return {
    kind: 'loaded',
    header,
    lines,
    abilities,
    empty: lines.length === 0,
    // A list fact rather than an ability, so it is read from the summary and not from
    // the permission set. False while the list itself is still a cold cache miss, which
    // is the safe direction: an optimistic row drawn PENDING and corrected to APPROVED
    // is a row settling down, and the reverse is an approve button flashing (section 5).
    autoApproveLines: input.list?.autoApproveLines ?? false,
  };
}

function selectHeader(input: ListStateInput): ListHeaderVm {
  const { list, lines, linesState } = input;

  // Counted from the lines the page is holding once they are here, because those are
  // optimistic and the counter has to move with the thumb. Before they arrive the
  // cached summary's counts stand in, which is what makes the header useful on the
  // first frame rather than a pair of zeroes.
  const counted = linesState === 'loaded';

  return {
    listName: list?.name ?? null,
    zoneName: input.zoneName,
    // Lines the household still wants, which is `quantity > 0` (backend plan 0047,
    // section 2.3). It counted lines somebody had ticked, and the rename is a change
    // of subject: "four things needed" is the figure a header should have been
    // showing, and "four things already bought" stopped being computable at all.
    wantedCount: counted
      ? lines.filter((line) => line.quantity > 0).length
      : (list?.wantedCount ?? 0),
    lineCount: counted ? lines.length : (list?.lineCount ?? 0),
    ...costOf(counted ? lines : [], input.catalog),
    viewers: input.viewers,
    live: input.live,
  };
}

/**
 * What the caller may do, as four membership tests on the set the server sent.
 *
 * Nothing is guessed and nothing is inferred, which is the whole change (plan 0030,
 * section 3). Group staff are not special-cased either: a zone `OWNER` or `ADMIN` holds
 * all four permissions on every list in the zone and the server sends them all four
 * (backend plan 0036, section 2.4), so the last place this screen re-derived an
 * authorization rule the server had already applied is gone.
 *
 * **Each boolean is exactly one permission, and `MANAGE` implies none of the others
 * here.** Backend plan 0036's summary table reads as though it did, but its own call
 * site table (section 4) is what the server actually enforces, and there `line.add` asks
 * for `WRITE`, `line.setStatus` for `DECIDE`, and `comment.add` for `WRITE` or `DECIDE`.
 * Widening these booleans would draw a composer for a `{READ, MANAGE}` row and have the
 * server refuse every use of it, which is precisely the failure rule G2 exists to
 * prevent. What `MANAGE` really buys beyond governance is per row rather than per
 * person, and {@link editScopeFor} and {@link actionsFor} are where it is spent.
 *
 * The `MANAGE` column of section 4's table is not contradicted by that: it describes the
 * ordinary list admin, who was granted the other three in the same sheet, and such a
 * caller does get everything in it.
 *
 * Exported because two sheets that open over this page need the same answer from the
 * same list, and a second copy of these four tests is a second answer waiting to
 * disagree with this one.
 */
export function selectAbilities(
  permissions: readonly ListPermission[]
): ListAbilitiesVm {
  const held = new Set(permissions);
  const canWrite = held.has('WRITE');
  const canDecide = held.has('DECIDE');
  const canManage = held.has('MANAGE');

  return {
    canWrite,
    canDecide,
    // The server's rule for `comment.add`, stated once. `MANAGE` is deliberately not in
    // it: governing a list is not the same as being part of the conversation on it, and
    // a list admin who wants to comment holds one of the other two in every real case.
    canComment: canWrite || canDecide,
    canManage,
    // A summary of the three above rather than a fourth fact, so the banner is decided
    // in one place instead of by every surface asking "and none of the others either?".
    readOnly: !canWrite && !canDecide && !canManage,
  };
}

/**
 * The list order (velista `0223`): turned down lines last, then the line that joined
 * most recently first. `compareLineOrder` is the rule, shared with the store.
 *
 * A rejected line **stays on the list**: removing it would make somebody's line vanish
 * with no explanation, and the person who wrote it is the one least likely to be
 * looking at the screen when it happens. So it goes quiet and it sorts last, which is
 * the same argument `0010` made for a rejected membership (section 3.4).
 */
function sortLines(lines: readonly Line[]): readonly Line[] {
  return inLineOrder(lines);
}

/**
 * The lines with no product whose name another line with no product has, by id
 * (velista `0230`, target 17). Their rows say their category.
 */
export function plainNamesakes(lines: readonly Line[]): ReadonlySet<string> {
  const byName = new Map<string, string[]>();
  for (const line of lines) {
    if (line.itemIds.length > 0) {
      continue;
    }
    const name = serverFold(line.content);
    const held = byName.get(name);
    if (held === undefined) {
      byName.set(name, [line.id]);
    } else {
      held.push(line.id);
    }
  }
  return new Set([...byName.values()].filter((held) => held.length > 1).flat());
}

function toRow(
  line: Line,
  input: ListStateInput,
  abilities: ListAbilitiesVm,
  namesakes: ReadonlySet<string>
): LineRowVm {
  const note = input.writes.get(line.id) ?? null;
  const write: LineWriteState = note?.outcome ?? 'none';

  const awaiting = line.approvalStatus === 'PENDING';
  const rejected = line.approvalStatus === 'REJECTED';
  const claimedBy = input.claims.get(line.id) ?? null;
  const name = input.nameOfLine?.(line) ?? null;

  return {
    id: line.id,
    content: name?.text ?? line.content,
    named: name?.own ?? true,
    product:
      input.catalog === undefined
        ? undefined
        : rowProduct(line, input.catalog, {
            choose: canChooseProduct(abilities),
            // The field that answers the question is the line sheet's, and it is
            // drawn for the same readers.
            estimate: canSetPieceEstimate(line, abilities),
          }),
    // One product is the only case with one format and one brand to state. It is
    // what tells two lines of the same name apart.
    detail:
      line.itemIds.length === 1
        ? (input.detailOf?.(line.itemIds[0]) ?? null)
        : null,
    category: namesakes.has(line.id)
      ? (input.categoryNameOf?.(line.categoryId) ?? null)
      : null,
    quantity: line.quantity,
    unit: line.unit,
    // The product's step (velista `0186`, decision A), over the records the page
    // read: a record still loading says nothing, so the row steps by the default.
    step:
      input.catalog === undefined
        ? null
        : lineStepOf(line, input.catalog.itemOf),
    approvalStatus: line.approvalStatus,
    settled: isSettled(line),
    indicators: indicatorsFor(line, claimedBy),
    // A name and not an id: the row says nothing rather than naming a stranger.
    claimedBy: claimedBy === null ? null : input.nameOf(claimedBy),
    captionKey: captionKeyFor(awaiting, rejected),
    write,
    failure:
      note?.outcome === 'failed'
        ? withRetryWords(
            listErrorKey(note.error, note.operation ?? 'lines.write'),
            'list.line.failed'
          )
        : null,
    overwrittenBy:
      note?.byUserId === null || note?.byUserId === undefined
        ? null
        : input.nameOf(note.byUserId),
    commentCount: input.commentCounts.get(line.id),
    // **Everybody who can see the row can open it**, which is the change (velista plan
    // 0043, section 5.1). The tap used to be the tick, so it followed `DECIDE` and a
    // reader's rows sat there not answering; it opens what the app knows about the
    // thing now, and knowing is not a permission.
    interactive: true,
    // The stepper is the half that still follows `DECIDE`, because moving the number is
    // saying what the household now has. The two came apart here for the first time,
    // and a `WRITE` only caller is why: they get a full composer, a row that opens, and
    // a number that does not move, with one caption at the top of the page saying who
    // does the buying rather than each row refusing in turn (section 7).
    adjustable: abilities.canDecide,
    decidable: abilities.canDecide && awaiting,
    restorable: abilities.canDecide && rejected,
    // Advisory, and it locks nothing (section 3).
    editor: input.editorOf(line.id),
  };
}

/**
 * The product a row shows and how it draws it (velista `0145`, sections 2, 3 and 7).
 *
 * The product is `lineShownProduct`, the first card of the line page. Until the
 * lookup has answered about it the row draws bones; a failed read draws the row's
 * name and no product.
 */
function rowProduct(
  line: Line,
  catalog: ListStateCatalog,
  can: { readonly choose: boolean; readonly estimate: boolean }
): LineRowProduct {
  const shown = shownProductOf(line, catalog);
  if (shown === null) {
    return { kind: 'none', canChoose: can.choose };
  }
  if (!catalog.settled(shown.itemId)) {
    return { kind: 'loading' };
  }

  const item = catalog.itemOf(shown.itemId);
  if (item === null && catalog.failed(shown.itemId)) {
    return { kind: 'unread' };
  }

  const offer = shown.kind === 'priced' ? shown.offer : null;
  const member: LineMember = { product: item, offer };
  // A product the line's amount cannot be priced with draws no price at all
  // (velista `0227`, target state 5): "9,95 € / kg" beside three pieces reads as
  // the price of one. A record nobody could read says nothing about it.
  const priced = item === null || pricedBy(line, member) === 'amount';
  const one = estimatedPiecePrice(line, member);
  const estimate = item === null ? null : pricedByEstimate(line, item);
  return {
    kind: 'shown',
    itemId: shown.itemId,
    name:
      item === null ? null : nonEmpty(catalogName(item.name, catalog.locale)),
    brandSize: item === null ? null : catalog.brandSizeOf(item),
    imageUrl: item?.imageUrl ?? null,
    favorite: line.favoriteItemId === shown.itemId,
    others: line.itemIds.length - 1,
    // Priced by the product's kind (velista `0179`): the piece price of a kilo
    // piece, and no price without one, a price per kilo with its "/ kg", or the
    // price. A product the catalog has not named is priced by its offer alone.
    price: priced
      ? perUnitOf(
          priceWords(offer, item, catalog.locale, catalog.translate),
          catalog
        )
      : null,
    pieceEstimatePrice:
      one === null
        ? null
        : {
            amount: catalog.formatMoney(one / 100, offer?.currency ?? null),
            per: catalog.translate('list.row.perUnit'),
          },
    question: can.estimate ? pieceQuestionOf(line, member) : null,
    // The compact row's facts (velista `0191`, section 2.1). Built here and
    // nowhere else, so both layouts read one product. Its unit price is `price`.
    brand: item === null ? null : nonEmpty(item.brand ?? ''),
    // What one piece weighs, as the shopper said it, on a product with no size of
    // its own. A pack keeps the size it prints.
    size:
      item === null
        ? null
        : (catalog.sizeOf(item) ??
          (estimate === null
            ? null
            : pieceEstimateText(estimate, catalog.locale, catalog.translate))),
    total: totalOf(line, item, offer, catalog),
  };
}

/**
 * A row's price of one, with "/ u" where `priceWords` names no basis (velista
 * `0198`): a pack's price and a kilo piece's piece price read "1,20 € / u", as a
 * price by the kilo reads "2,50 € / kg". The catalog keeps its bare price.
 *
 * Also on a line that counts grams or millilitres of a pack or a kilo piece (the
 * owner's ruling of 2026-11-23): the price drawn there is still the price of one
 * pack or piece, so a 500 g pack of rice on a line of 1200 g reads "1,20 € / u".
 * A product sold by the kilo or the litre keeps its "/ kg" or "/ L".
 */
function perUnitOf(
  price: PriceWords | null,
  catalog: ListStateCatalog
): PriceWords | null {
  if (price === null || price.per !== null) {
    return price;
  }
  return { amount: price.amount, per: catalog.translate('list.row.perUnit') };
}

/**
 * What a line's whole amount costs with its shown product, with its estimate mark,
 * or null at zero and when a figure is missing (velista `0191`, the owner's decision
 * of 2026-11-12). The same `lineAmount` over the same product the list's total
 * counts, so the rows add up to the header.
 */
function totalOf(
  line: Line,
  item: CatalogItem | null,
  offer: ProductOffer | null,
  catalog: ListStateCatalog
): LineRowShownProduct['total'] {
  if (offer === null || line.quantity <= 0) {
    return null;
  }
  const cost = lineAmount(
    line.quantity,
    line.unit,
    amountProductOf(offer, item),
    offer,
    line.pieceEstimate
  );
  return cost === null
    ? null
    : {
        amount: catalog.formatMoney(cost.cents / 100, offer.currency),
        estimated: cost.estimated,
      };
}

/**
 * The shown product as `lineAmount` reads it: how it is sold and its size, so a kilo
 * piece counts its piece price and a weight its price per kilo times its grams
 * (velista `0179` and `0182`). A product the catalog has not named is read by its
 * offer: a set piece price names a kilo piece.
 */
function amountProductOf(
  offer: ProductOffer | null,
  item: CatalogItem | null
): LineAmountProduct {
  return item !== null
    ? lineAmountProductOf(item)
    : {
        kind: soldAsOf(offer, null),
        unit: null,
        size: null,
        approxWeight: null,
      };
}

/** `lineShownProduct` over the catalog's prices, or null for a line with none. */
function shownProductOf(
  line: Line,
  catalog: ListStateCatalog
): LineProductPrice | null {
  // The size fields say which products can serve the line's unit (velista
  // `0183`): the record when held, nothing when the lookup answered without one.
  return lineShownProduct(
    line,
    catalog.pricesOf,
    (itemId) =>
      catalog.itemOf(itemId) ?? (catalog.settled(itemId) ? null : undefined)
  );
}

/**
 * What the pending lines cost (section 6), formatted, and whether it is an
 * estimate (velista `0182`), or a null cost with no priced line or no catalog.
 */
function costOf(
  lines: readonly Line[],
  catalog: ListStateCatalog | undefined
): { readonly cost: string | null; readonly costEstimated: boolean } {
  if (catalog === undefined || lines.length === 0) {
    return { cost: null, costEstimated: false };
  }
  const cost = listCost(
    lines.map((line) => {
      const shown = line.quantity > 0 ? shownProductOf(line, catalog) : null;
      const item = shown === null ? null : catalog.itemOf(shown.itemId);
      const offer = shown?.kind === 'priced' ? shown.offer : null;
      return {
        quantity: line.quantity,
        unit: line.unit,
        pieceEstimate: line.pieceEstimate ?? null,
        offer,
        product: amountProductOf(offer, item),
      };
    })
  );
  return cost === null
    ? { cost: null, costEstimated: false }
    : {
        cost: catalog.formatMoney(cost.cents / 100, cost.currency),
        costEstimated: cost.estimated,
      };
}

/**
 * Whether the reader may choose the product of a line from its row (section 5):
 * `WRITE` or `MANAGE`, whatever the line's approval. A writer's change to the
 * product set of an approved line puts it back to pending rather than being
 * refused (backend plan 0076); only an approved line's quantity is out of reach.
 */
function canChooseProduct(abilities: ListAbilitiesVm): boolean {
  return abilities.canWrite || abilities.canManage;
}

function nonEmpty(value: string): string | null {
  return value.trim() === '' ? null : value;
}

/**
 * Whether a line is settled: at zero, **with a purchase on record**.
 *
 * The count is the whole of it, and it is why backend plan 0047 section 5 says "at
 * least once" rather than testing the quantity alone. A line somebody typed and has
 * never needed is at zero too, and it has not been bought, it has simply never been
 * wanted yet. The two are drawn differently on purpose (section 3.2) and nothing else
 * on the line can tell them apart.
 */
function isSettled(line: Line): boolean {
  return line.quantity === 0 && line.boughtCount > 0;
}

/**
 * The indicators this row carries, in the order they are drawn (section 3.3).
 *
 * A **list**, because a row can carry more than one at once: a loaf that was missing
 * last week, is wanted again, and is in somebody's basket right now shows two of them.
 * That is the case a single value could not express, and it is the ordinary case rather
 * than a corner.
 *
 * Empty on an ordinary row and empty on the never wanted one, which is the point of
 * {@link isSettled}: there is nothing to report about a thing nobody has needed yet.
 *
 * The order is bought, then missing, then claimed: two facts about the record and then
 * the one live thing, so a row reads as history followed by news rather than the other
 * way round.
 *
 * **Exported since velista plan 0047 section 5**, for the detail sheet's header. The
 * sheet opens from a row and has to agree with it, and the only way two surfaces agree
 * about a rule made of three unrelated facts is by calling the same function: a header
 * that recomputed "bought when the quantity is zero, unless nothing was ever bought"
 * would be the second copy this comment already warns about.
 */
export function indicatorsFor(
  line: Line,
  claimedByUserId: string | null
): readonly LineIndicator[] {
  const indicators: LineIndicator[] = [];

  if (isSettled(line)) {
    indicators.push('bought');
  }

  // The **most recent** settlement and not a flag, which is why it can be true of a
  // line that is emphatically still wanted: "they did not have it" is a fact about the
  // last trip and it expires the moment somebody does buy it.
  if (line.lastSettlementOutcome === 'NOT_AVAILABLE') {
    indicators.push('notAvailable');
  }

  // The only one that comes from outside the list, and the only one that is presence
  // rather than state. It must never be mistaken for the line having been dealt with,
  // which is why it is last and why it is drawn as a live dot rather than a mark.
  if (claimedByUserId !== null) {
    indicators.push('claimed');
  }

  return indicators;
}

/**
 * The caption, or null.
 *
 * **Two** things produce one now, where `0012` had three. "Not in the shop" left, and
 * it is not a loss: it became an indicator, which is what lets it appear beside
 * "somebody is buying this" on the same row. A caption is one line of text and cannot
 * say two things at once (section 3.3).
 *
 * An ordinary row still never grows a second line.
 */
function captionKeyFor(awaiting: boolean, rejected: boolean): string | null {
  if (awaiting) {
    return 'list.line.awaitingApproval';
  }
  if (rejected) {
    return 'list.line.rejected';
  }

  return null;
}

/**
 * Which fields the detail sheet may make live on this line, or null for no edit at all.
 *
 * A function of the caller's permissions **and** the line's approval together, which is
 * the point of deriving it per row (plan 0030, section 4): the same caller gets a
 * different sheet on two rows of one list. Writing those answers down separately is how
 * they end up disagreeing.
 *
 * The cases mirror backend plan 0076 section 1, in the order the server checks them:
 *
 * - `MANAGE` may edit any field of any line, because a governed thing needs somebody who
 *   can fix a line that was approved with a typo in it;
 * - **`WRITE` is what makes the fields live at all**, on every row. `DECIDE` is a separate
 *   permission rather than a larger one, so a caller holding it alone edits no content
 *   anywhere and gets no fields on any row. They are not left without a control: the
 *   quantity stepper is `LineRowVm.adjustable`, which asks `canDecide` on its own, and
 *   approving and rejecting are theirs too;
 * - `WRITE` alone on an `APPROVED` line yields its content and not its number, because
 *   the content is what a person typed wrong and the quantity is what the group agreed
 *   to. Held with `DECIDE` the number comes back, since the server's refusal of that one
 *   field is a refusal of callers who cannot approve.
 *
 * Until plan 0066 a writer got nothing at all on an approved line, which landed on the
 * person who typed "Mile" and could not fix it: a list that auto approves, or an author
 * who holds `DECIDE`, approves the line before its author has read it back.
 *
 * Exported for the detail sheet, which is a routed child and has to reach the same
 * answer about the same row without the page handing it down.
 */
export function editScopeFor(
  line: Line,
  abilities: ListAbilitiesVm
): LineEditScope | null {
  if (abilities.canManage) {
    return 'full';
  }

  if (!abilities.canWrite) {
    return null;
  }

  if (line.approvalStatus === 'APPROVED') {
    return abilities.canDecide ? 'full' : 'content';
  }

  return 'full';
}

/**
 * Whether this caller may say what one piece of the line weighs or holds (velista
 * `0227`): whoever may change its amount (backend `0299` F6), as `authorizeEdit`
 * decides it for a request that names the estimate alone.
 *
 * Wider than a `full` {@link editScopeFor} by one case: **`DECIDE` alone on an
 * approved line**, which moves the number and edits nothing else. On a line that is
 * not approved the server asks that caller for `WRITE`.
 */
export function canSetPieceEstimate(
  line: Line,
  abilities: ListAbilitiesVm
): boolean {
  return (
    editScopeFor(line, abilities) === 'full' ||
    (abilities.canDecide && line.approvalStatus === 'APPROVED')
  );
}

/**
 * What the detail sheet offers this reader for this line (velista plan 0083).
 *
 * It was the row's overflow menu, and 0083 deleted the menu. The answer did not
 * change, only the place it is drawn: the sheet draws the name and amount fields for
 * `edit`, a Delete line button for `delete`, and Comments for everybody.
 *
 * **A read-only caller still gets `['comments']`**, and that is a deliberate reading of
 * plan 0030. Its section 3.1 says the comments sheet "opens for everybody with `READ`
 * and draws its composer only for `canComment`, with the read-only note in its place",
 * so a reader keeps the reading of a conversation even though they may not add to it.
 *
 * Exported for the detail sheet, which reaches the same answer about the same line
 * without the page handing it down.
 */
export function actionsFor(
  line: Line,
  abilities: ListAbilitiesVm
): readonly LineAction[] {
  const actions: LineAction[] = [];

  if (editScopeFor(line, abilities) !== null) {
    actions.push('edit');
  }

  actions.push('comments');

  // `WRITE` deletes what has not been agreed to yet; `MANAGE` deletes anything at all,
  // including an approved line that should never have existed (backend plan 0036,
  // section 4.1). There is no third case, and `DECIDE` is deliberately not one: a
  // decider drags the number to zero, which keeps the line and everything it knows
  // about itself. Deleting is the only thing that discards a history (section 5.3).
  if (
    abilities.canManage ||
    (abilities.canWrite && line.approvalStatus !== 'APPROVED')
  ) {
    actions.push('delete');
  }

  return actions;
}
