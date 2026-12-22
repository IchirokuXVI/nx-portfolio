import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { needsPriceChoice } from '@portfolio/luna-shopper/basket-rules';
import {
  BasketListsEmptyReason,
  type BasketPriceChoicesView,
  type BasketProductListsView,
  type BasketProductListView,
  type GetBasketPriceChoicesRequest,
  type GetBasketProductListsRequest,
  type GetBasketRowListsRequest,
  type GetLiveBasketRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  ConflictException,
  ForbiddenException,
} from '@portfolio/luna-shopper/platform';
import { Repository } from 'typeorm';
import { Basket } from '../entities';
import { LineService } from '../lists/line.service';
import { BasketLiveService } from './basket-live.service';
import { BasketReadService } from './basket-read.service';
import {
  BASKET_LIST_REFS_SQL,
  LINES_HOLDING_ITEM_SQL,
  type BasketListRefRow,
  type LineHoldingItemRow,
} from './basket-read.sql';
import { resolvePick } from './basket-settle.service';
import {
  BasketWriteContext,
  type OpenBasketWrite,
} from './basket-write.context';

/**
 * The two reads about the product of a line (plan 0201, sections 1 and 5).
 *
 * A covered line counts as one product, and core knows that product for every
 * line but one kind: a line with several products, no favourite and no buy in
 * this trip counts as the cheapest of them, and core holds no price. So the
 * gateway asks here which lines those are, prices them, and hands the picks to
 * the basket read.
 *
 * **Core still sees no price.** It answers ids and takes ids back.
 */
@Injectable()
export class BasketProductService {
  constructor(
    @InjectRepository(Basket)
    private readonly baskets: Repository<Basket>,
    private readonly context: BasketWriteContext,
    private readonly read: BasketReadService,
    private readonly live: BasketLiveService,
    private readonly lines: LineService
  ) {}

  /** The covered lines whose product needs a price, for one reader. */
  async priceChoices(
    req: GetBasketPriceChoicesRequest
  ): Promise<BasketPriceChoicesView> {
    const opened = await this.context.open(req);
    return {
      basketId: opened.basket.id,
      participantId: opened.participant.id,
      lines: await this.choicesOf(opened.basket, opened.coveredListIds),
    };
  }

  /**
   * The same, for the permanent basket of an account.
   *
   * The live read arrives with an account and no participant, because there is
   * no participant until the basket exists. So this makes the basket as the
   * live read would, and answers the basket and the participant beside the
   * lines: the gateway needs both to ask what the basket is priced at.
   */
  async livePriceChoices(
    req: GetLiveBasketRequest
  ): Promise<BasketPriceChoicesView> {
    const { basket, participant } = await this.live.open(req.userId);
    const opened = await this.context.open({
      basketId: basket.id,
      participantId: participant.id,
    });
    return {
      basketId: basket.id,
      participantId: participant.id,
      lines: await this.choicesOf(basket, opened.coveredListIds),
    };
  }

  /**
   * The covered lists that can still take a product (section 5).
   *
   * Every covered list the actor writes themselves that holds no covered line
   * counting as that product. For each, the oldest line that holds the product
   * among its products, when the list has one: it can be at zero, and the page
   * raises it with the demand route instead of making a second line.
   *
   * ## "Counting as" is core's own answer
   *
   * It is decided with no picks, as on every path but the full read (decided
   * by the owner on 2026-10-13). So a list whose line has several products and
   * no favourite, and whose cheapest is this product, is answered here with
   * that line although the full read already draws it in the row. The client
   * holds that row and its entries, and leaves out a list it already shows.
   *
   * A guest is refused: they hold no list, so there is nothing to answer, and
   * the refusal says so instead of an empty array that reads as "every list
   * already asks for it".
   *
   * An empty answer says why (plan 0280, target 3), by {@link emptyReason}.
   */
  async productLists(
    req: GetBasketProductListsRequest
  ): Promise<BasketProductListsView> {
    const opened = await this.context.open(req);
    if (!opened.participant.userId) {
      throw new ForbiddenException(
        'Only people with an account can add a product to a list'
      );
    }

    const { entries, keys } = await this.read.keyedLinesOf(
      opened.basket,
      opened.coveredListIds
    );
    const asking = new Set(
      entries
        .filter((entry) => keys.productOf(entry.lineId) === req.itemId)
        .map((entry) => entry.listId)
    );
    const open = openListsOf(opened, asking);
    if (open.length === 0) {
      return { lists: [], reason: emptyReason(opened, asking) };
    }

    const [refs, holding] = await Promise.all([
      this.baskets.query<BasketListRefRow[]>(BASKET_LIST_REFS_SQL, [open]),
      this.baskets.query<LineHoldingItemRow[]>(LINES_HOLDING_ITEM_SQL, [
        open,
        req.itemId,
      ]),
    ]);
    // Oldest first for each list, so the first one seen is the one kept.
    const lineOf = new Map<string, LineHoldingItemRow>();
    for (const row of holding) {
      if (!lineOf.has(row.listId)) {
        lineOf.set(row.listId, row);
      }
    }
    return {
      lists: refs.map((ref): BasketProductListView => {
        const line = lineOf.get(ref.listId);
        return {
          listId: ref.listId,
          listName: ref.name,
          zoneId: ref.zoneId,
          zoneName: ref.zoneName,
          lineId: line?.lineId ?? null,
          lineName: line?.content ?? null,
          quantity: line ? Number(line.quantity) : null,
        };
      }),
    };
  }

  /**
   * The covered lists that can take a row with no product (plan 0280, targets
   * 1 to 3).
   *
   * Of the covered lists the actor writes themselves, each that is not an
   * entry of the row, by what {@link LineService.textLineFits} reads of the
   * row's name, unit and category there: a line with no product of all three,
   * or with no category, is named with that line (plan 0298), a list with no
   * line of the name is named with the line fields null, and a list that has
   * the name in another shape is left out. So is a list whose line is drawn
   * now, which with the row's own lists set aside is in another row. A buy
   * there would land on a line of another row, or make a second line of a name
   * the list's own add never makes twice; for the reason, it already has it.
   *
   * The name is the anchor's content, as the row holds it: the row key is
   * built from it, so it folds to the key. A guest is refused as on the product
   * read. A row that holds a product answers 409 `conflict`: the client thought
   * it held none, reads the basket again, and uses the product read.
   */
  async rowLists(
    req: GetBasketRowListsRequest
  ): Promise<BasketProductListsView> {
    const opened = await this.context.open(req);
    if (!opened.participant.userId) {
      throw new ForbiddenException(
        'Only people with an account can add a product to a list'
      );
    }
    const row = await opened.row(req.rowKey, [req.rowKey]);
    if (resolvePick(row, undefined) !== null) {
      throw new ConflictException(
        'Somebody else changed this while you were looking at it'
      );
    }

    // The row's entries are every covered line under its key, which the
    // resolver above does not load: it reads the lines a write names.
    const { entries, keys } = await this.read.keyedLinesOf(
      opened.basket,
      opened.coveredListIds
    );
    const rowKey = keys.keyOf({
      id: row.anchor.lineId,
      content: row.anchor.content,
      unit: row.anchor.unit,
    });
    const asking = new Set(
      entries
        .filter(
          (entry) =>
            keys.keyOf({
              id: entry.lineId,
              content: entry.content,
              unit: entry.unit,
            }) === rowKey
        )
        .map((entry) => entry.listId)
    );
    const open = openListsOf(opened, asking);
    if (open.length === 0) {
      return { lists: [], reason: emptyReason(opened, asking) };
    }
    const fits = await this.lines.textLineFits(
      this.baskets.manager,
      open,
      row.anchor.content,
      row.anchor.unit,
      keys.categoryOf(row.anchor.lineId)
    );
    const drawn = new Set(entries.map((entry) => entry.lineId));
    const taking = open.filter((listId) => {
      const fit = fits.get(listId);
      return fit?.kind === 'LINE'
        ? !drawn.has(fit.line.id)
        : fit?.kind !== 'OTHER';
    });
    if (taking.length === 0) {
      return { lists: [], reason: BasketListsEmptyReason.ON_EVERY_LIST };
    }
    const refs = await this.baskets.query<BasketListRefRow[]>(
      BASKET_LIST_REFS_SQL,
      [taking]
    );
    return {
      lists: refs.map((ref): BasketProductListView => {
        const fit = fits.get(ref.listId);
        const line = fit?.kind === 'LINE' ? fit.line : null;
        return {
          listId: ref.listId,
          listName: ref.name,
          zoneId: ref.zoneId,
          zoneName: ref.zoneName,
          lineId: line?.id ?? null,
          lineName: line?.content ?? null,
          quantity: line ? Number(line.quantity) : null,
        };
      }),
    };
  }

  /** The covered lines that reach the step of the rule that needs a price. */
  private async choicesOf(
    basket: Basket,
    coveredListIds: readonly string[]
  ): Promise<BasketPriceChoicesView['lines']> {
    const { entries } = await this.read.keyedLinesOf(basket, coveredListIds);
    return entries
      .filter((entry) => needsPriceChoice(entry))
      .map((entry) => ({
        lineId: entry.lineId,
        itemIds: [...entry.itemIds],
        // What the gateway's pick orders by (plan 0246, section 4.3): the
        // cost of this amount in this unit with each product.
        unit: entry.unit,
        quantity: entry.quantity,
      }));
  }
}

/**
 * The covered lists the actor writes themselves that are not among `asking`,
 * in the order the basket covers them.
 */
function openListsOf(
  opened: OpenBasketWrite,
  asking: ReadonlySet<string>
): string[] {
  return opened.coveredListIds.filter(
    (listId) => opened.servedListIds.has(listId) && !asking.has(listId)
  );
}

/**
 * Why no list can take a row (plan 0280, target 3), for an answer whose
 * `lists` came out empty. `asking` is the lists already entries of the row.
 */
function emptyReason(
  opened: OpenBasketWrite,
  asking: ReadonlySet<string>
): BasketListsEmptyReason {
  const others = opened.coveredListIds.filter((listId) => !asking.has(listId));
  if (others.length === 0) {
    return BasketListsEmptyReason.NO_OTHER_LIST;
  }
  if (!others.some((listId) => opened.servedListIds.has(listId))) {
    return BasketListsEmptyReason.NO_WRITABLE_LIST;
  }
  return BasketListsEmptyReason.ON_EVERY_LIST;
}
