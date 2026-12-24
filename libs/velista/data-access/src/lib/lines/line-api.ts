import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type {
  AbsorbedExtra,
  AddLineOptions,
  AddLineQuantityRequest,
  AddLineRequest,
  AlsoOnVm,
  CountLineExtraRequest,
  ItemLists,
  Line,
  LineApprovalStatus,
  LineOrder,
  LineReminderChange,
  LineSettlement,
  LineUnit,
  MergeLinesRequest,
  Page,
  PieceEstimate,
  SetLineApprovalRequest,
  SettleLineOptions,
  SettleLineRequest,
  SettlementOutcome,
  UpdateLineRequest,
} from '@portfolio/velista/models';
import { firstValueFrom } from 'rxjs';
import { ApiUrl } from '../api-url';
import { operation } from '../auth/http-context';
import { toAbsorbedExtra, toCounted } from '../mapping/absorbed-extra-mapper';
import { toAddOutcome } from '../mapping/add-choice-mappers';
import {
  toAlsoOnPlace,
  toDeletedId,
  toItemLists,
  toLine,
  toLineSettlement,
  toPage,
} from '../mapping/mappers';
import { isRecord, mapArray, str } from '../mapping/primitives';
import { required } from '../mapping/required';
import type {
  LineAddResult,
  LineServiceI,
  LineUpdateResult,
} from './line-service';

/**
 * The fields of {@link AddLineOptions} as the request carries them: `true` or an id,
 * never `false` and never an empty string, so an absent field keeps the server's
 * default as the single source of it.
 *
 * `products` says the add carries products. `newLine` is then never sent: it is an
 * answer for typed words alone, and the gateway refuses it beside products (backend
 * `0260`, rule 7). The other two go with a product add as with typed words.
 *
 * `categoryId` goes beside `newLine` alone (velista `0230`), a null as a null: absent
 * and null are two answers to the server (backend `0300`, rules 6 and 8).
 */
export function addLineOptionsRequest(
  options: AddLineOptions | undefined,
  products = false
): Pick<
  AddLineRequest,
  'askIfAmbiguous' | 'intoLineId' | 'newLine' | 'categoryId'
> {
  if (options === undefined) {
    return {};
  }
  if (options.intoLineId !== undefined && options.intoLineId !== '') {
    return { intoLineId: options.intoLineId };
  }
  if (options.newLine === true) {
    if (products) {
      return {};
    }
    return options.categoryId === undefined
      ? { newLine: true }
      : { newLine: true, categoryId: options.categoryId };
  }
  return options.askIfAmbiguous === true ? { askIfAmbiguous: true } : {};
}

/**
 * Lines, over HTTP. The default behind `LINE_SERVICE`.
 *
 * Provided by the app layer and never at root (rule D5): it depends on the `HttpClient`
 * the app configures.
 *
 * The routes sit on two controllers and this class does not hide that: reading goes
 * through the list, and everything addressed at one line goes through `/v1/lines/:id`.
 * Collapsing the two into one private helper would save a line and
 * lose the fact that the second group needs no list id at all, which is exactly why
 * a comment sheet opened as a route can still write.
 */
@Injectable()
export class LineApi implements LineServiceI {
  private readonly _http = inject(HttpClient);
  private readonly _urls = inject(ApiUrl);

  async listLines(
    listId: string,
    options?: { cursor?: string; limit?: number; order?: LineOrder }
  ): Promise<Page<Line>> {
    let params = new HttpParams();
    if (options?.cursor !== undefined) {
      params = params.set('cursor', options.cursor);
    }
    if (options?.limit !== undefined) {
      // Validated to [1, 100], and out of range is a 400 rather than a clamp.
      params = params.set('limit', clampLimit(options.limit));
    }
    // No order unless one is asked for. The server's default is newest join first since
    // backend `0296` (velista `0223`). A gateway older than `0296` answers 400 to
    // `joined` but reads a request with no order in position order, so a rollback or a
    // bundle ahead of its server draws the list instead of failing it.
    if (options?.order !== undefined) {
      params = params.set('order', options.order);
    }

    const body = await firstValueFrom(
      this._http.get<unknown>(`${this._list(listId)}/lines`, {
        params,
        context: operation('lines.list'),
      })
    );

    return toPage(body, toLine);
  }

  async addLine(
    listId: string,
    content: string,
    quantity?: number,
    itemIds?: readonly string[],
    named?: false,
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<Line> {
    const result = await this.addLineResult(
      listId,
      content,
      quantity,
      itemIds,
      named,
      options,
      unit
    );
    return result.line;
  }

  async addLineResult(
    listId: string,
    content: string,
    quantity?: number,
    itemIds?: readonly string[],
    named?: false,
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<LineAddResult> {
    // Built as the request type rather than spread from anything, because the
    // gateway's pipe runs with `forbidNonWhitelisted` and an unexpected property is a
    // 400. `quantity` is omitted rather than sent as 1, so the server's own default
    // stays the single source of it.
    //
    // `itemIds` is omitted rather than sent empty for the same reason, and there is
    // no difference between the two on the server: a free text line is what an
    // absent set means, and it stays first class (plan 0043, section 6).
    const products = itemIds !== undefined && itemIds.length > 0;
    const request: AddLineRequest = {
      content,
      ...(quantity === undefined ? {} : { quantity }),
      // Sent whenever the caller names it, which every add of a product does
      // (velista `0182`). Absent is `UNIT` on the server, a free text add.
      ...(unit === undefined ? {} : { unit }),
      ...(products ? { itemIds } : {}),
      // Only ever `false` on the wire, and only with a product: typed text says
      // nothing, and the server's default names it (backend `0207`).
      ...(named === false && products ? { named } : {}),
      // Each only as itself (backend `0228`), and with a product too since the
      // owner's ruling of 2026-11-16: a product add that meets two or more lines is
      // a question as well. Never `newLine` beside products (backend `0260`, R7).
      ...addLineOptionsRequest(options, products),
      // Beside any of the three (velista `0208`): a raise answers its report.
      ...(options?.reportExtra === true ? { reportExtra: true } : {}),
    };

    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._list(listId)}/lines`, request, {
        context: operation('lines.add'),
      })
    );

    // The route answers what the add did, not the line alone (plan 0091): it may
    // have met a line the list already held rather than created one. Since backend
    // `0260` it says which of three things happened; a gateway of before it names
    // none, and `merged` then reads as a raise, as it always did.
    const record = isRecord(body) ? body : null;
    const merged = record?.['merged'] === true;
    const outcome =
      toAddOutcome(record?.['outcome']) ?? (merged ? 'raised' : 'created');
    const line = required(toLine(record?.['line']), 'lines.add');
    // A met line that does not map is dropped. `line` is the first one met, so a
    // list that maps to nothing still names it.
    const met =
      outcome === 'alreadyOnList'
        ? mapArray(record?.['alreadyOnList'], toLine)
        : [];
    return {
      line,
      merged,
      outcome,
      alreadyOnList:
        outcome === 'alreadyOnList' && met.length === 0 ? [line] : met,
      // Read on its own, from `unknown` (rule D4), and only for a raise: an add
      // that made or met a line took nothing in.
      extra: outcome === 'raised' ? toAbsorbedExtra(record?.['extra']) : null,
    };
  }

  async updateLine(
    lineId: string,
    changes: {
      content?: string;
      named?: false;
      quantity?: number;
      unit?: LineUnit;
      itemIds?: readonly string[];
      adoptItemIds?: readonly string[];
      favoriteItemId?: string | null;
      preferredSupermarketId?: string | null;
      pieceEstimate?: PieceEstimate | null;
      categoryId?: string | null;
      reminder?: LineReminderChange;
      confirmMerge?: boolean;
      reportExtra?: boolean;
      allowSameName?: boolean;
    }
  ): Promise<LineUpdateResult> {
    const request: UpdateLineRequest = {};
    if (changes.content !== undefined) {
      (request as { content?: string }).content = changes.content;
    }
    // Only ever `false`: a write of `content` with no flag names the line, so a
    // name is given by sending it and taken away by saying so (backend `0207`).
    if (changes.named === false) {
      (request as { named?: false }).named = false;
    }
    if (changes.quantity !== undefined) {
      (request as { quantity?: number }).quantity = changes.quantity;
    }
    // With the quantity it counts and never alone (velista `0182`): the server
    // refuses a unit with no quantity to start from.
    if (changes.quantity !== undefined && changes.unit !== undefined) {
      (request as { unit?: LineUnit }).unit = changes.unit;
    }
    // An empty array is **sent**, unlike on an add: there it means "say nothing
    // about products", here it means "clear the set back to free text", and the
    // server tells them apart by absence.
    if (changes.itemIds !== undefined) {
      (request as { itemIds?: readonly string[] }).itemIds = changes.itemIds;
    }
    // Sent only when there is something to adopt, and never as an empty array:
    // adopting nothing is not a gesture, and a field that was always present would
    // make every ordinary edit look like one (backend plan 0070, section 9).
    if (changes.adoptItemIds !== undefined) {
      (request as { adoptItemIds?: readonly string[] }).adoptItemIds =
        changes.adoptItemIds;
    }
    // Null is **sent**, because it clears the field. Absent leaves it alone
    // (backend plan 0199, section 1).
    if (changes.favoriteItemId !== undefined) {
      (request as { favoriteItemId?: string | null }).favoriteItemId =
        changes.favoriteItemId;
    }
    if (changes.preferredSupermarketId !== undefined) {
      (
        request as { preferredSupermarketId?: string | null }
      ).preferredSupermarketId = changes.preferredSupermarketId;
    }
    if (changes.pieceEstimate !== undefined) {
      (request as { pieceEstimate?: PieceEstimate | null }).pieceEstimate =
        changes.pieceEstimate;
    }
    if (changes.categoryId !== undefined) {
      (request as { categoryId?: string | null }).categoryId =
        changes.categoryId;
    }
    if (changes.reminder !== undefined) {
      (request as { reminder?: LineReminderChange }).reminder =
        changes.reminder;
    }
    // Only ever `true` on the wire. A rename that has not been confirmed says nothing,
    // so the server refuses the collision and names the other line (plan 0112).
    if (changes.confirmMerge === true) {
      (request as { confirmMerge?: boolean }).confirmMerge = true;
    }
    // Only ever `true`, and only beside a quantity (velista `0208`): the report is
    // about a raise of the amount, which a save with no quantity cannot be.
    if (changes.reportExtra === true && changes.quantity !== undefined) {
      (request as { reportExtra?: boolean }).reportExtra = true;
    }
    // Only ever `true`, and never beside `confirmMerge`, which the gateway refuses
    // (backend `0293`). Absent on every rename that does not need it: a gateway one
    // release older refuses the field as unknown (velista `0221`).
    if (changes.allowSameName === true && changes.confirmMerge !== true) {
      (request as { allowSameName?: boolean }).allowSameName = true;
    }

    const body = await firstValueFrom(
      this._http.patch<unknown>(this._line(lineId), request, {
        context: operation('lines.update'),
      })
    );

    return this._updateResult(body, 'lines.update');
  }

  async mergeLines(
    lineId: string,
    otherLineId: string
  ): Promise<LineUpdateResult> {
    const request: MergeLinesRequest = { otherLineId };
    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._line(lineId)}/merge`, request, {
        context: operation('lines.merge'),
      })
    );
    // The body of a confirmed rename (backend `0293`): the line that remains, and
    // the one it absorbed. No report of an extra: a merge takes nothing in.
    const result = this._updateResult(body, 'lines.merge');
    return { line: result.line, absorbedLineId: result.absorbedLineId };
  }

  /**
   * An edit's answer: a line view with optional fields beside it, so the line maps
   * as any other and each field beside it is read on its own, from `unknown` (rule D4).
   */
  private _updateResult(body: unknown, op: string): LineUpdateResult {
    return {
      line: required(toLine(body), op),
      absorbedLineId: isRecord(body) ? str(body['absorbedLineId']) : null,
      // Beside the line too (backend `0276`), read from `unknown` (rule D4).
      extra: isRecord(body) ? toAbsorbedExtra(body['extra']) : null,
    };
  }

  async addQuantity(
    lineId: string,
    delta: number,
    unit: LineUnit
  ): Promise<Line> {
    const request: AddLineQuantityRequest = { delta, unit };

    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._line(lineId)}/quantity`, request, {
        context: operation('lines.addQuantity'),
      })
    );

    return required(toLine(body), 'lines.addQuantity');
  }

  async raiseReportingExtra(
    lineId: string,
    delta: number,
    unit: LineUnit
  ): Promise<{ readonly line: Line; readonly extra: AbsorbedExtra | null }> {
    const request: AddLineQuantityRequest = { delta, unit, reportExtra: true };

    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._line(lineId)}/quantity`, request, {
        context: operation('lines.addQuantity'),
      })
    );

    // The answer is a line view with `extra` beside it (backend `0276`), so the line
    // maps as any other and the extra is read on its own, from `unknown` (rule D4).
    return {
      line: required(toLine(body), 'lines.addQuantity'),
      extra: isRecord(body) ? toAbsorbedExtra(body['extra']) : null,
    };
  }

  async countExtra(
    lineId: string,
    amount: number,
    expect: number,
    unit: LineUnit
  ): Promise<{ readonly line: Line; readonly counted: number | null }> {
    const request: CountLineExtraRequest = { unit, amount, expect };

    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._line(lineId)}/extra`, request, {
        context: operation('lines.countExtra'),
      })
    );

    // A line view with `counted` beside it (backend `0276`, target state 8).
    return {
      line: required(toLine(body), 'lines.countExtra'),
      counted: isRecord(body) ? toCounted(body['counted']) : null,
    };
  }

  async settle(
    lineId: string,
    outcome: SettlementOutcome,
    options: SettleLineOptions & { readonly unit: LineUnit }
  ): Promise<{ line: Line; settlement: LineSettlement }> {
    // `quantity` is refused outright on a trip that found nothing, so it is
    // dropped here rather than sent and rejected: the whitelist would answer 400
    // for a field the caller never meant to set.
    const request: SettleLineRequest = {
      outcome,
      // The line's unit, always (velista `0182`): required by the server.
      unit: options.unit,
      ...(outcome === 'NOT_AVAILABLE' || options?.quantity === undefined
        ? {}
        : { quantity: options.quantity }),
      ...(options?.itemId === undefined ? {} : { itemId: options.itemId }),
      // Only on a purchase: a trip that found nothing records no shop (velista
      // `0114`), and the server prices nothing for it either.
      ...(outcome === 'NOT_AVAILABLE' ||
      options?.supermarketLocationId === undefined
        ? {}
        : { supermarketLocationId: options.supermarketLocationId }),
    };

    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._line(lineId)}/settle`, request, {
        context: operation('lines.settle'),
      })
    );

    const record = body as Record<string, unknown> | null;
    return {
      line: required(toLine(record?.['line']), 'lines.settle'),
      settlement: required(
        toLineSettlement(record?.['settlement']),
        'lines.settle'
      ),
    };
  }

  async listSettlements(
    lineId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>> {
    return this._settlements(
      `${this._line(lineId)}/settlements`,
      'lines.settlements',
      options
    );
  }

  async listItemSettlements(
    itemId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>> {
    return this._settlements(
      this._urls.gateway(`/v1/items/${itemId}/settlements`),
      'lines.itemSettlements',
      options
    );
  }

  /**
   * Which other lists still want a product (backend plan 0053, section 3).
   *
   * Mapped from `unknown` like every other read here (rule D4), and the mapping is
   * where `hasMore` stops being optional: the server sends it, and a client that let
   * it be undefined would silently never draw the "and more" it exists for.
   */
  async listsHoldingItem(
    itemId: string,
    options?: { excludeListId?: string }
  ): Promise<AlsoOnVm> {
    let params = new HttpParams();
    if (options?.excludeListId !== undefined) {
      params = params.set('excludeListId', options.excludeListId);
    }

    const body = await firstValueFrom(
      this._http.get<unknown>(this._urls.gateway(`/v1/items/${itemId}/lists`), {
        params,
        context: operation('lines.holdingLists'),
      })
    );

    return isRecord(body)
      ? {
          places: mapArray(body['lists'], toAlsoOnPlace),
          hasMore: body['hasMore'] === true,
        }
      : { places: [], hasMore: false };
  }

  async linesHoldingItem(itemId: string): Promise<ItemLists> {
    const body = await firstValueFrom(
      this._http.get<unknown>(
        this._urls.gateway(`/v1/items/${itemId}/list-lines`),
        { context: operation('lines.holdingLines') }
      )
    );

    return toItemLists(body, itemId);
  }

  /**
   * Both history reads, which differ only in their URL and their label.
   *
   * Collapsed into one helper where {@link _list} and {@link _line} deliberately
   * are not: those two stay apart because they say something about which id a
   * route needs, and these two say nothing except that a page of settlements is
   * a page of settlements.
   */
  private async _settlements(
    url: string,
    label: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>> {
    let params = new HttpParams();
    if (options?.cursor !== undefined) {
      params = params.set('cursor', options.cursor);
    }
    if (options?.limit !== undefined) {
      params = params.set('limit', clampLimit(options.limit));
    }

    const body = await firstValueFrom(
      this._http.get<unknown>(url, { params, context: operation(label) })
    );

    return toPage(body, toLineSettlement);
  }

  async setApproval(lineId: string, status: LineApprovalStatus): Promise<Line> {
    // `approvalStatus`, not `approved`. `SetApprovalDto` takes the enum, so a boolean
    // body is refused by the whitelist before core sees it.
    const request: SetLineApprovalRequest = { approvalStatus: status };

    const body = await firstValueFrom(
      this._http.post<unknown>(`${this._line(lineId)}/approval`, request, {
        context: operation('lines.setApproval'),
      })
    );

    return required(toLine(body), 'lines.setApproval');
  }

  async deleteLine(lineId: string): Promise<string> {
    const body = await firstValueFrom(
      this._http.delete<unknown>(this._line(lineId), {
        context: operation('lines.delete'),
      })
    );

    // The acknowledgement carries the id, and a body that does not is still a delete
    // that happened: the id the caller passed is the honest answer rather than a
    // thrown error over a successful request.
    return toDeletedId(body) ?? lineId;
  }

  private _list(listId: string): string {
    return this._urls.gateway(`/v1/lists/${listId}`);
  }

  private _line(lineId: string): string {
    return this._urls.gateway(`/v1/lines/${lineId}`);
  }
}

function clampLimit(limit: number): string {
  return String(Math.min(100, Math.max(1, Math.trunc(limit))));
}
