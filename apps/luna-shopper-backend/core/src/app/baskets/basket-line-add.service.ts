import { Injectable } from '@nestjs/common';
import {
  BasketKind,
  isOpenBasket,
  type AddBasketLineRequest,
  type BasketRowResult,
  type BasketSearchScope,
  type BasketSearchScopeRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  ForbiddenException,
} from '@portfolio/luna-shopper/platform';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineService } from '../lists/line.service';
import { ProfileService } from '../profiles/profile.service';
import { BasketProductChangeService } from './basket-product-change.service';
import { servesLocations } from './basket-redaction';
import { resolvePick } from './basket-settle.service';
import { BasketWriteContext } from './basket-write.context';

/**
 * Putting a line on one of the basket's lists (plan 0136, section 5.4).
 *
 * ## This reverses plan 0055, and says so
 *
 * That plan let a guest add a line, on the argument that "a guest in an aisle
 * who remembers the milk is exactly the reader the shared basket exists for".
 * What made it safe was that the line "lives in the basket and nowhere else": it
 * named no zone, claimed no zone line and emitted no zone event.
 *
 * **No such place exists now.** A basket holds no lines of its own, so there is
 * nowhere for a line with no list to live, and a line that reaches a list is a
 * write to a household. So `targetListId` is required and the route is account
 * participants only.
 *
 * ## Two conditions, one refusal
 *
 * The actor holds `WRITE` on the target list **themselves**, and the list is in
 * the basket's coverage. Either missing is the same `ForbiddenException` that
 * does not say which, so the route cannot be used to probe which lists an owner
 * covers.
 *
 * ## The write is the list's own
 *
 * `LineService.add`, so plan 0091's merge onto a line the list already holds and
 * plan 0037's approval both apply, and the zone hears the ordinary `line.added`
 * or `line.updated`. A result that is `PENDING` is a covered line, so the row
 * appears with `awaitingApproval` and can be bought: plan 0092 section 4.2 is the
 * precedent, where a created line "starts under the list's own approval rule"
 * and was still settled.
 */
@Injectable()
export class BasketLineAddService {
  constructor(
    private readonly context: BasketWriteContext,
    private readonly lines: LineService,
    private readonly profiles: ProfileService,
    private readonly events: CoreEventsPublisher,
    // Where the buys of a trip were priced, which the gateway asks before a
    // change of product (plan 0202, section 3). Last, so no positional
    // construction in a spec has to shift an argument.
    private readonly productChange: BasketProductChangeService
  ) {}

  async add(req: AddBasketLineRequest): Promise<BasketRowResult> {
    const opened = await this.context.open(req);
    if (!isOpenBasket(opened.basket.status)) {
      throw new BasketFinishedException(
        'This basket is finished, so nothing more can be added to it'
      );
    }
    if (!opened.participant.userId) {
      // Refused before anything is read. A guest has no account, so there is no
      // `WRITE` to hold and no list they could name.
      throw new ForbiddenException(
        'Only people with an account can add a line to a basket'
      );
    }

    if (
      !opened.servedListIds.has(req.targetListId) ||
      !opened.coveredListIds.includes(req.targetListId)
    ) {
      // One refusal for both conditions. `servedListIds` is the actor's own
      // `WRITE` over the coverage, so the first test covers the second in every
      // reachable case; both are written because they are two rules and a future
      // change to either must not silently satisfy the other.
      throw new ForbiddenException('That list cannot be added to from here');
    }

    const added = await this.lines.add({
      // The **actor's** own account, which is what makes this different from
      // every other write here: adding is the one gesture that is not delegated,
      // so it is authorized by the person making it.
      userId: req.userId,
      listId: req.targetListId,
      content: req.content,
      quantity: req.quantity,
      // What the quantity counts, as the list's own add takes it (plan 0246).
      unit: req.unit,
      itemIds: req.itemIds,
      // What an add converts with when it meets a line of another unit (plan
      // 0299 E5), as the gateway read it.
      sizing: req.sizing,
      // Whether a person typed the name, as it arrived (plan 0207, section
      // 1.3). `LineService.add` keeps the two rules about it.
      named: req.named,
      // The category of a line this add creates (backend plan 0297). Handed on
      // as it arrived: beside `newLine`, absent and null are two requests (plan
      // 0300, rules 6 and 7).
      categoryId: req.categoryId,
      // The answer to the question a typed name can raise (plan 0228), as it
      // arrived. The rule is the list's own, so the basket asks the same
      // question the list page does and reads the same refusal.
      askIfAmbiguous: req.askIfAmbiguous,
      intoLineId: req.intoLineId,
      newLine: req.newLine,
      // The basket the line arrived through, on the change record (plan 0138,
      // section 4). Here the actor and the authorized account are the same
      // person, because adding is the one gesture that is not delegated, and the
      // participant is still carried: it is how the change is recognized as this
      // reader's own on their own basket.
      via: opened.via(),
      // A `RAISED` add takes the extra into the ask either way (plan 0276),
      // and answers what it took in when asked, as the list's own add does.
      reportExtra: req.reportExtra,
    });

    // No announcement of its own (plan 0139, section 3). The add went through
    // `LineService.add`, which announces to every basket covering the list, and
    // this basket is one of them: it had to cover the list to add to it. An add
    // that met a wanted line nobody chose wrote nothing and announced nothing
    // (plan 0260).
    //
    // The entries name every line the add met when it met wanted ones, so the
    // shopping list can find the rows to mark, and `addOutcome` says which of
    // the three things happened (plan 0260, section 2). An add asks with
    // `askIfAmbiguous` as the list's add does (plan 0300). Without it an add
    // that wrote nothing names every line it met, lines at zero included (the
    // owner, 2026-11-16); one with no buy that keeps it a row has no entry.
    const lineIds =
      added.outcome === 'ALREADY_ON_LIST' && added.alreadyOnList.length > 0
        ? added.alreadyOnList.map((line) => line.id)
        : [added.line.id];
    return {
      ...(await opened.result(lineIds)),
      addOutcome: added.outcome,
      ...(added.extra ? { extra: added.extra } : {}),
    };
  }

  /**
   * Where a search inside this basket is priced (plan 0055, section 5.1).
   *
   * Core answers what the basket is priced against and catalog answers what that
   * means today. The three candidate scopes, and why this is the one: the
   * caller's own default profile is refused because a guest has none and a
   * registered participant's would rank a stranger's basket by a different
   * city's shops; the basket's own profile is what it is priced against
   * everywhere else on the screen; and no scope at all is the fallback.
   *
   * A `GENERATED` basket answers its stored `pricingProfileId`. A `LIVE` basket
   * stores none and resolves the owner's default on every request, because a
   * basket that never ends cannot freeze a profile its owner goes on editing.
   */
  async searchScope(req: BasketSearchScopeRequest): Promise<BasketSearchScope> {
    // Resolved rather than read straight off the row, so a revoked participant
    // cannot use the basket as an open catalog proxy after being thrown out.
    const opened = await this.context.open(req);
    // The product a settle on this row records when it names none, which is
    // what the gateway has to price (plan 0151, section 1). `resolvePick` is
    // the settle's own rule, called the way the settle calls it, so the price
    // and the settlement cannot name two different products.
    const row =
      req.lineIds === undefined || req.lineIds.length === 0
        ? null
        : await opened.row(req.lineIds[0], req.lineIds);
    const picked = row === null ? null : resolvePick(row, undefined);
    return {
      ownerUserId: opened.basket.ownerUserId,
      profileId:
        opened.basket.kind === BasketKind.LIVE
          ? await this.profiles.pricingProfileId(
              opened.basket.ownerUserId,
              undefined
            )
          : opened.basket.pricingProfileId,
      // The **actor's** flag where the two above are the basket's, and the same
      // one the read obeys (plan 0136, section 2). It rides here so that the
      // settle of plan 0143, which already asks this question to price what was
      // paid, learns whether this reader may record the shop they named without
      // reading a whole basket for one boolean.
      servesLocations: servesLocations(opened.participant),
      // The basket's own shop, which a settle records when it names none and
      // may not contradict (plan 0163, section 5).
      supermarketLocationId: opened.basket.supermarketLocationId ?? null,
      ...(row === null
        ? {}
        : {
            // The lines agree on one product or the settle records none
            // (plan 0201), so there is never a second product to choose from.
            pick: {
              pickedItemId: picked,
              optionCount: picked === null ? 0 : 1,
            },
            // What each line says one piece weighs or holds, which the price
            // of one piece is read with (plan 0299, section 4). By line,
            // because the lines of a row can state different ones (F7).
            lineEstimates: row.entries.map((entry) => ({
              lineId: entry.lineId,
              pieceEstimate: entry.pieceEstimate ?? null,
            })),
          }),
      // Where the buys a change of product will rewrite were priced (plan
      // 0202, section 3). The gateway reads a price at each of those scopes
      // before it asks for the change, because core reads none.
      ...(row !== null && req.tripBuys === true
        ? { tripBuys: await this.productChange.tripBuysOf(opened, row) }
        : {}),
    };
  }
}
