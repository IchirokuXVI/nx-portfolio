import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiParam,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  baseContentType,
  COMMENT_PATTERNS,
  LINE_PATTERNS,
  LIST_PATTERNS,
  SettlementOutcome,
  type AddLineQuantityResult,
  type AddLineResult,
  type CommentAudioView,
  type CommentPage,
  type CommentView,
  type CountLineExtraRequest,
  type CountLineExtraResult,
  type GetLineReminderRequest,
  type GetTripLineRequest,
  type LinePage,
  type LineReminderView,
  type LineSettlementPage,
  type LineSettlementResult,
  type LineSettlePickRequest,
  type LineSuggestionPage,
  type LineView,
  type ListAccessView,
  type ListPage,
  type ListsHoldingItemRequest,
  type ListsHoldingItemResult,
  type ListSuggestionsRequest,
  type ListsWithItemLinesRequest,
  type ListsWithItemLinesResult,
  type ListTripRowsRequest,
  type ListTripsRequest,
  type ListView,
  type MergeLinesRequest,
  type SettleLineRequest,
  type SettlePick,
  type TripKind,
  type TripLineView,
  type TripPage,
  type TripRowPage,
  type UpdateLineResult,
} from '@portfolio/luna-shopper/contracts';
import {
  PageQueryDto,
  THROTTLE_LIMITS,
  UuidParam,
} from '@portfolio/luna-shopper/platform';
import type { Request, Response } from 'express';
import { AuthUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { CurrentUser } from '../auth/jwt.strategy';
import {
  pricedItemId,
  SettlePriceService,
  settleQuantityOf,
} from '../baskets/settle-price.service';
import { ApiContractResponse, ApiProblemResponses } from '../docs';
import { NatsClient } from '../messaging/nats-client';
import { CommentTranscriptionService } from './comment-transcription.service';
import { LineCategoryCheck } from './line-category-check';
import { LineSizing, sizingField } from './line-sizing';
import {
  AddCommentDto,
  AddLineDto,
  AddLineQuantityDto,
  AddLinesDto,
  AddVoiceCommentDto,
  CountLineExtraDto,
  CreateListDto,
  LineQueryDto,
  ListQueryDto,
  MergeLinesDto,
  ReorderLinesDto,
  SetApprovalDto,
  SetListAccessDto,
  SettleLineDto,
  UpdateLineDto,
  UpdateListDto,
} from './list.dto';
import { TripLineCatalog } from './trip-line-catalog';
import {
  VOICE_RECORDING_FIELD,
  VoiceRecordingInterceptor,
  type VoiceRecording,
} from './voice-recording.interceptor';

/** Shopping lists scoped to a zone (plan 0007). */
@ApiTags('lists')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@ApiProblemResponses({ auth: true, membership: true })
@Controller({ path: 'zones/:zoneId/lists', version: '1' })
export class ZoneListsController {
  constructor(private readonly nats: NatsClient) {}

  @Post()
  @ApiContractResponse(LIST_PATTERNS.create, { status: HttpStatus.CREATED })
  @ApiProblemResponses({ body: true })
  create(
    @AuthUser() user: CurrentUser,
    @UuidParam('zoneId') zoneId: string,
    @Body() dto: CreateListDto
  ): Promise<ListView> {
    return this.nats.send<ListView>(LIST_PATTERNS.create, {
      userId: user.userId,
      zoneId,
      name: dto.name,
      shareWithZone: dto.shareWithZone,
    });
  }

  @Get()
  @ApiContractResponse(LIST_PATTERNS.list)
  list(
    @AuthUser() user: CurrentUser,
    @UuidParam('zoneId') zoneId: string,
    @Query() query: ListQueryDto
  ): Promise<ListPage> {
    return this.nats.send<ListPage>(LIST_PATTERNS.list, {
      userId: user.userId,
      zoneId,
      cursor: query.cursor,
      limit: query.limit,
      order: query.order,
    });
  }
}

/**
 * One product's purchase history, across every list the caller can read (plan
 * 0047, section 6.2).
 *
 * Its own controller because it is keyed on a **catalog item** rather than on a
 * list or a line, and it is `/v1/items/:id/settlements` rather than
 * `/v1/catalog/items/:id/settlements` because catalog does not serve it and could
 * not: the rows live in core, beside the lists whose access decides which of them
 * this caller may see.
 */
@ApiTags('lines')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@ApiProblemResponses({ auth: true, membership: true })
@Controller({ path: 'items', version: '1' })
export class ItemHistoryController {
  constructor(private readonly nats: NatsClient) {}

  @Get(':id/settlements')
  @ApiContractResponse(LINE_PATTERNS.itemSettlements)
  settlements(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query() query: PageQueryDto
  ): Promise<LineSettlementPage> {
    return this.nats.send<LineSettlementPage>(LINE_PATTERNS.itemSettlements, {
      userId: user.userId,
      itemId: id,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  /**
   * Which of the caller's other lists still want this product (plan 0053,
   * section 3).
   *
   * The read behind a line screen's "also on Weekly shop" indicator, which
   * velista `0047` section 5 could previously only compute from whatever lists
   * the session happened to have loaded: it under reported, and drew nothing
   * when empty, so "nobody asked" and "it is on no other list" were one picture.
   *
   * Here rather than under a list, for the reason the settlement history above is
   * here: it is keyed on a **catalog item** and spans every zone the caller is
   * in, so there is no one list or zone it belongs beneath. It is core that
   * answers it, not catalog, because the access that decides which lists may be
   * named lives beside the lists.
   *
   * `excludeListId` is the list the caller is asking *from*, which a list screen
   * sends and a basket screen does not: a basket line belongs to no single list,
   * so there is nothing for it to exclude.
   *
   * Capped rather than paginated, and it takes no page query at all: the answer
   * is a caption, and a cursor would make it a listing of every readable list
   * that happens to want milk.
   */
  @Get(':id/lists')
  @ApiContractResponse(LIST_PATTERNS.holdingItem)
  @ApiProblemResponses({ body: true })
  holdingLists(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query('excludeListId') excludeListId?: string
  ): Promise<ListsHoldingItemResult> {
    const req: ListsHoldingItemRequest = {
      userId: user.userId,
      itemId: id,
      excludeListId: excludeListId ?? null,
    };
    return this.nats.send<ListsHoldingItemResult>(
      LIST_PATTERNS.holdingItem,
      req
    );
  }

  /**
   * Every list the caller can read, with the lines of each one that hold this
   * product (plan 0196, section 3).
   *
   * The read behind the sheet that adds a product from the catalog tab of
   * velista: one row for each list, with a stepper. A list that does not hold
   * the product is in the answer with `lines: []`, which is the difference
   * from `:id/lists` above. That route did not change, and the line page
   * still reads it.
   *
   * Here for the reason the two routes above are: it is keyed on a catalog
   * item, it spans every zone of the caller, and core holds the access that
   * decides which lists may be named.
   *
   * It takes no query at all. The answer is capped at 100 lists and says so
   * in `hasMore`.
   */
  @Get(':id/list-lines')
  @ApiContractResponse(LIST_PATTERNS.linesHoldingItem)
  @ApiProblemResponses({ body: true })
  listLines(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<ListsWithItemLinesResult> {
    const req: ListsWithItemLinesRequest = {
      userId: user.userId,
      itemId: id,
    };
    return this.nats.send<ListsWithItemLinesResult>(
      LIST_PATTERNS.linesHoldingItem,
      req
    );
  }
}

/** Direct list operations and its lines (plan 0007). */
@ApiTags('lists')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@ApiProblemResponses({ auth: true, membership: true })
@Controller({ path: 'lists', version: '1' })
export class ListsController {
  /** What an add converts with in core (plan 0299, section 5.2). */
  private readonly sizing: LineSizing;
  /** The category a line is allowed (backend plan 0297). */
  private readonly categories: LineCategoryCheck;
  /** The shops and photos of one old buy (plan 0295, target 6). */
  private readonly tripLineCatalog: TripLineCatalog;

  constructor(private readonly nats: NatsClient) {
    this.sizing = new LineSizing(nats);
    this.categories = new LineCategoryCheck(nats);
    this.tripLineCatalog = new TripLineCatalog(nats);
  }

  @Patch(':id')
  @ApiContractResponse(LIST_PATTERNS.update)
  @ApiProblemResponses({ body: true })
  update(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateListDto
  ): Promise<ListView> {
    return this.nats.send<ListView>(LIST_PATTERNS.update, {
      userId: user.userId,
      listId: id,
      name: dto.name,
      autoApproveLines: dto.autoApproveLines,
      sharedWithZone: dto.sharedWithZone,
    });
  }

  @Delete(':id')
  @ApiContractResponse(LIST_PATTERNS.delete)
  remove(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<{ id: string }> {
    return this.nats.send(LIST_PATTERNS.delete, {
      userId: user.userId,
      listId: id,
    });
  }

  @Put(':id/access')
  @ApiContractResponse(LIST_PATTERNS.setAccess)
  @ApiProblemResponses({ body: true })
  setAccess(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: SetListAccessDto
  ): Promise<{ listId: string }> {
    return this.nats.send(LIST_PATTERNS.setAccess, {
      userId: user.userId,
      listId: id,
      entries: dto.entries,
    });
  }

  /**
   * The list's stored access table (plan 0036, section 6).
   *
   * `MANAGE` only: who else may write to a list is governance rather than
   * content, so `READ` does not reach it. The gate is core's, as it is for every
   * other route here. Group staff appear in no entry, because their grant is
   * derived from `ZoneRole` and there is nothing stored to return.
   */
  @Get(':id/access')
  @ApiContractResponse(LIST_PATTERNS.getAccess)
  getAccess(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<ListAccessView> {
    return this.nats.send<ListAccessView>(LIST_PATTERNS.getAccess, {
      userId: user.userId,
      listId: id,
    });
  }

  /**
   * The shopping trips that touched this list, newest first (plan 0122,
   * section 3).
   *
   * A trip is a basket that drew from the list, or a run of purchases somebody
   * settled by hand. Live trips come whole on the first response and are `[]` on
   * every response to a cursor; ended trips come a page at a time, because they
   * grow for as long as a household shops.
   *
   * `READ` on the list, and the gate is core's. A reader learns the name and id
   * of a basket owned by somebody else, which is section 5's narrow reversal of
   * plan 0052: what the basket holds, who is on it and what it costs stay behind
   * the participant guard on the basket's own routes.
   */
  @Get(':id/trips')
  @ApiContractResponse(LIST_PATTERNS.trips)
  listTrips(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query() query: PageQueryDto
  ): Promise<TripPage> {
    const req: ListTripsRequest = {
      userId: user.userId,
      listId: id,
      cursor: query.cursor,
      limit: query.limit,
    };
    return this.nats.send<TripPage>(LIST_PATTERNS.trips, req);
  }

  /**
   * What one trip did to each zone line of this list (plan 0122, section 4).
   *
   * Read only when somebody opens the group, so a closed trip costs one head.
   * A row carries no name and no current quantity: the client holds every line
   * of the list and joins on `lineId`.
   *
   * The kind rides the path in lower case and the contract in upper case. Core
   * refuses a kind it does not know, and answers not found for a trip that does
   * not exist or touches no line of this list.
   */
  @Get(':id/trips/:kind/:tripId/rows')
  @ApiParam({ name: 'kind', enum: ['basket', 'session'] })
  @ApiContractResponse(LIST_PATTERNS.tripRows)
  @ApiProblemResponses({ body: true })
  listTripRows(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Param('kind') kind: string,
    @Param('tripId') tripId: string,
    @Query() query: PageQueryDto
  ): Promise<TripRowPage> {
    const req: ListTripRowsRequest = {
      userId: user.userId,
      listId: id,
      kind: kind.toUpperCase() as TripKind,
      tripId,
      cursor: query.cursor,
      limit: query.limit,
    };
    return this.nats.send<TripRowPage>(LIST_PATTERNS.tripRows, req);
  }

  /**
   * Everything one trip did to one zone line of this list (plan 0295): the
   * head of the trip, the row as the rows read gives it, each standing buy
   * with its price, product and shop, and the changes that led to the amount
   * asked for. A change carries `merged` for another line folded into this
   * one, and `absorbed` for a change made on that other line before the
   * merge, whose amounts are that line's own and not this one's. `before`
   * counts in `unitBefore` and `after` in `unit`: the two differ when the
   * change moved the line's unit, and `unitBefore` is null for a line that
   * was added.
   *
   * `READ` on the list, and the gate is core's. Not found for a trip, a line or
   * a pair that the rows read would not show. Not paged: at most 50 buys,
   * newest first, and the newest 20 changes.
   *
   * Composed here: core knows the shop and the product by id, and catalog
   * names the shop and serves the product's photo of today. When catalog does
   * not answer the body is served all the same, with the shop's id and null
   * names, and no photo.
   */
  @Get(':id/trips/:kind/:tripId/lines/:lineId')
  @ApiParam({ name: 'kind', enum: ['basket', 'session'] })
  @ApiContractResponse(LIST_PATTERNS.tripLine)
  @ApiProblemResponses({ body: true })
  async tripLine(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Param('kind') kind: string,
    @Param('tripId') tripId: string,
    @Param('lineId') lineId: string
  ): Promise<TripLineView> {
    const req: GetTripLineRequest = {
      userId: user.userId,
      listId: id,
      kind: kind.toUpperCase() as TripKind,
      tripId,
      lineId,
    };
    const view = await this.nats.send<TripLineView>(
      LIST_PATTERNS.tripLine,
      req
    );
    return this.tripLineCatalog.compose(view);
  }

  /**
   * Which lines of this list at zero are due again (plan 0123, section 5).
   *
   * A suggestion is an existing line offering to come back, never a new line, so
   * a row carries the line id and the numbers behind the offer and the client
   * joins it on the lines it already holds. Not paged and not capped: every due
   * line, the most overdue first (plan 0125).
   *
   * `READ` on the list, and the gate is core's. Nothing is stored and there is no
   * event: a client reads again on the signals it already hears.
   */
  @Get(':id/suggestions')
  @ApiContractResponse(LIST_PATTERNS.suggestions)
  listSuggestions(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<LineSuggestionPage> {
    const req: ListSuggestionsRequest = { userId: user.userId, listId: id };
    return this.nats.send<LineSuggestionPage>(LIST_PATTERNS.suggestions, req);
  }

  /**
   * What the app calculated for one line of this list (plan 0301, section 4):
   * the days between its purchases, the amount a suggestion would come with,
   * and whether it went unbought for too long to be suggested by itself.
   *
   * What a person chose is not here. It is `reminder` on the line. `READ` on the
   * list, for any standing line, wanted or not. A deleted line and a line of
   * another list are not found.
   */
  @Get(':id/lines/:lineId/reminder')
  @ApiContractResponse(LIST_PATTERNS.lineReminder)
  lineReminder(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('lineId') lineId: string
  ): Promise<LineReminderView> {
    const req: GetLineReminderRequest = {
      userId: user.userId,
      listId: id,
      lineId,
    };
    return this.nats.send<LineReminderView>(LIST_PATTERNS.lineReminder, req);
  }

  @Get(':id/lines')
  @ApiContractResponse(LINE_PATTERNS.list)
  listLines(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query() query: LineQueryDto
  ): Promise<LinePage> {
    return this.nats.send<LinePage>(LINE_PATTERNS.list, {
      userId: user.userId,
      listId: id,
      cursor: query.cursor,
      limit: query.limit,
      order: query.order,
    });
  }

  @Post(':id/lines')
  @ApiContractResponse(LINE_PATTERNS.add, { status: HttpStatus.CREATED })
  @ApiProblemResponses({
    body: true,
    lineAddChoice: true,
    lineCategory: true,
    lineUnitDiffers: true,
  })
  async addLine(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: AddLineDto
  ): Promise<AddLineResult> {
    await this.categories.assertRoots(user.userId, [dto.categoryId]);
    // Any unit, whatever the products (plan 0299 E1). Core is told their size
    // fields, so an add that meets a line of another unit can convert.
    const sizing = await this.sizing.sizingOf(dto.itemIds ?? []);
    return this.nats.send<AddLineResult>(LINE_PATTERNS.add, {
      userId: user.userId,
      listId: id,
      content: dto.content,
      quantity: dto.quantity,
      unit: dto.unit,
      itemIds: dto.itemIds,
      ...sizingField(sizing, dto.itemIds),
      productGroupId: dto.productGroupId,
      named: dto.named,
      categoryId: dto.categoryId,
      askIfAmbiguous: dto.askIfAmbiguous,
      intoLineId: dto.intoLineId,
      newLine: dto.newLine,
      // Optional (plan 0276): a `RAISED` add answers what it took into the ask.
      reportExtra: dto.reportExtra,
    });
  }

  /**
   * Add several lines at once (plan 0040, section 6).
   *
   * Not restricted to the assistant, and not called from velista today, which is
   * stated because it is the one thing here that reads as an oversight. "Paste a
   * shopping list", "add the usual" and importing last week's list are all this
   * route, and it is a genuine gap in the API that the assistant happened to be
   * the first caller to hit.
   *
   * It stays on the default throttle bucket (section 6.4). A named limit would be
   * a number chosen with no evidence behind it, and the write is cheap and
   * already capped by the array's `maxItems`.
   */
  @Post(':id/lines/batch')
  @ApiContractResponse(LINE_PATTERNS.addMany, { status: HttpStatus.CREATED })
  @ApiProblemResponses({
    body: true,
    lineCategory: true,
    lineUnitDiffers: true,
  })
  async addLines(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: AddLinesDto
  ): Promise<AddLineResult[]> {
    // Every item, in one read of the tree (backend plan 0297).
    await this.categories.assertRoots(
      user.userId,
      dto.items.map((item) => item.categoryId)
    );
    // The products of every item, in one catalog read (plan 0299).
    const sizing = await this.sizing.sizingOf(
      dto.items.flatMap((item) => item.itemIds ?? [])
    );
    return this.nats.send<AddLineResult[]>(LINE_PATTERNS.addMany, {
      userId: user.userId,
      listId: id,
      items: dto.items.map((item) => ({
        ...item,
        ...sizingField(sizing, item.itemIds),
      })),
    });
  }

  @Post(':id/lines/reorder')
  @ApiContractResponse(LINE_PATTERNS.reorder, { status: HttpStatus.CREATED })
  @ApiProblemResponses({ body: true })
  reorder(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: ReorderLinesDto
  ): Promise<{ listId: string }> {
    return this.nats.send(LINE_PATTERNS.reorder, {
      userId: user.userId,
      listId: id,
      orderedLineIds: dto.orderedLineIds,
    });
  }
}

/** Direct line operations and its comments (plan 0007). */
@ApiTags('lines')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@ApiProblemResponses({ auth: true, membership: true })
@Controller({ path: 'lines', version: '1' })
export class LinesController {
  /** The category a line is allowed (backend plan 0297). */
  private readonly categories: LineCategoryCheck;

  constructor(
    private readonly nats: NatsClient,
    private readonly transcription: CommentTranscriptionService,
    /** What a settle cost, read here and never sent by a client (plan 0143). */
    private readonly prices: SettlePriceService
  ) {
    this.categories = new LineCategoryCheck(nats);
  }

  /**
   * Edit a line (plan 0007, section 2), and merge it on a rename that collides
   * (plan 0112). Between two lines with no product, a rename collides only with
   * a line that stores the same category (plan 0297, D7).
   *
   * The answer is always the line as it now stands, which after a merge is the
   * surviving line and can carry a different `id` from the path. A client that
   * ignores `absorbedLineId` still converges, because the `line.deleted` event
   * for the absorbed line arrives anyway.
   */
  @Patch(':id')
  @ApiContractResponse(LINE_PATTERNS.update)
  @ApiProblemResponses({
    body: true,
    lineCategory: true,
    lineMerge: true,
    staleQuantity: true,
    lineUnitDiffers: true,
  })
  async update(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateLineDto
  ): Promise<UpdateLineResult> {
    await this.categories.assertRoots(user.userId, [dto.categoryId]);
    return this.nats.send<UpdateLineResult>(LINE_PATTERNS.update, {
      userId: user.userId,
      lineId: id,
      content: dto.content,
      quantity: dto.quantity,
      // What the quantity counts, which core refuses without a quantity
      // beside it (plan 0246, section 3.2). Nothing asks whether the products
      // of the line sell in it (plan 0299 E1).
      unit: dto.unit,
      // As it arrived (plan 0299): null clears, and an absent key is
      // `undefined` here and is dropped on the way to core.
      pieceEstimate: dto.pieceEstimate,
      // As it arrived (plan 0301), with the same reading of null and absent
      // for each of its keys.
      reminder: dto.reminder,
      // The quantity the client saw (plan 0209), checked in core under the
      // lock of the write.
      from: dto.from,
      itemIds: dto.itemIds,
      adoptItemIds: dto.adoptItemIds,
      // Passed as they arrived (plan 0199): null clears, and an absent key is
      // `undefined` here and is dropped on the way to core.
      favoriteItemId: dto.favoriteItemId,
      preferredSupermarketId: dto.preferredSupermarketId,
      categoryId: dto.categoryId,
      named: dto.named,
      confirmMerge: dto.confirmMerge,
      // Keep both lines on a taken name (backend plan 0293). Core reads only
      // `true`.
      allowSameName: dto.allowSameName,
      // Optional (plan 0276): a raise of the quantity answers what it took in.
      reportExtra: dto.reportExtra,
    });
  }

  /**
   * Merge two lines of one list by their ids (backend plan 0293, target 5).
   *
   * The answer is the body of a confirmed rename: the line that remains, whose
   * `id` can be either of the two, and `absorbedLineId` for the line that went
   * away. The events are the ones of a confirmed rename: `line.deleted` for the
   * absorbed line, then `line.updated` for the survivor. The names are not
   * compared, because a person chose the two lines.
   */
  @Post(':id/merge')
  @ApiContractResponse(LINE_PATTERNS.merge, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({
    body: true,
    lineMerge: 'byId',
    lineUnitDiffers: true,
  })
  merge(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: MergeLinesDto
  ): Promise<UpdateLineResult> {
    const req: MergeLinesRequest = {
      userId: user.userId,
      lineId: id,
      otherLineId: dto.otherLineId,
    };
    return this.nats.send<UpdateLineResult>(LINE_PATTERNS.merge, req);
  }

  /**
   * Add units to a line, or take them off (plan 0040, section 3).
   *
   * A sub resource rather than a `quantityDelta` field on the `PATCH`, for the
   * reason `:id/approval` and `:id/status` are also sub resources: `PATCH` means
   * "here is the new value", and a body where one field is absolute and another
   * is relative needs a mutual exclusion rule that every existing client then has
   * to be told never to trip. {@link UpdateLineDto} is what velista already sends
   * from three places, and giving it a field it must never populate is a trap
   * with no upside.
   *
   * It answers with the line as it now stands, like every other line route. The
   * caller knows the delta it sent and `quantity` is the new count, so "two more,
   * five now" is available from the response plus what the caller already had; a
   * bespoke envelope on one route out of ten would be a cost paid by every reader
   * of the API for a subtraction.
   *
   * Every raise moves the units bought above the ask in open shopping lists
   * into the ask, and the line still rises by the whole delta (plan 0276).
   * With `reportExtra: true` the answer carries `extra`: how many were taken
   * in, what "Count the extra" would take off, and who bought them, as user
   * ids.
   */
  @Post(':id/quantity')
  @ApiContractResponse(LINE_PATTERNS.addQuantity, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ body: true, lineUnitMismatch: true })
  addQuantity(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: AddLineQuantityDto
  ): Promise<AddLineQuantityResult> {
    return this.nats.send<AddLineQuantityResult>(LINE_PATTERNS.addQuantity, {
      userId: user.userId,
      lineId: id,
      delta: dto.delta,
      // Required (plan 0246 M8), and checked against the line by core.
      unit: dto.unit,
      // Optional (plan 0276): absent answers the line alone.
      reportExtra: dto.reportExtra,
    });
  }

  /**
   * "Count the extra" (plan 0276, section 8): lower the line by what a
   * raise's report offered. The actor's own permissions, exactly as any
   * lowering of the amount, and refused with `stale_quantity` when the line
   * no longer holds `expect`.
   */
  @Post(':id/extra')
  @ApiContractResponse(LINE_PATTERNS.countExtra, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({
    body: true,
    lineUnitMismatch: true,
    staleQuantity: true,
  })
  countExtra(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: CountLineExtraDto
  ): Promise<CountLineExtraResult> {
    const req: CountLineExtraRequest = {
      userId: user.userId,
      lineId: id,
      unit: dto.unit,
      amount: dto.amount,
      expect: dto.expect,
    };
    return this.nats.send<CountLineExtraResult>(LINE_PATTERNS.countExtra, req);
  }

  @Post(':id/approval')
  @ApiContractResponse(LINE_PATTERNS.setApproval, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ body: true })
  setApproval(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: SetApprovalDto
  ): Promise<LineView> {
    return this.nats.send<LineView>(LINE_PATTERNS.setApproval, {
      userId: user.userId,
      lineId: id,
      approvalStatus: dto.approvalStatus,
    });
  }

  /**
   * Say what happened to this line on a trip (plan 0047, section 4). `WRITE`.
   *
   * `WRITE` and not `DECIDE` since plan 0131: the same person settles the same
   * line from a basket, so one rule now answers for both surfaces. Approving a
   * line and moving an approved quantity keep `DECIDE`.
   *
   * It replaced `POST :id/status`, which moved a line between trip states a zone
   * line no longer carries. Buying decrements the quantity by what was bought and
   * records the purchase; finding the shop out of it records that and moves
   * nothing; **skipping is not a call at all**.
   *
   * It answers with both halves, the line as it now stands and the settlement
   * that moved it, and this is the one line route that does. Neither is derivable
   * from the other: the caller knows what it asked for and not what the line was
   * at when the lock was taken, and the settlement carries an id and a time that
   * exist only after the write.
   */
  @Post(':id/settle')
  @ApiContractResponse(LINE_PATTERNS.settle, { status: HttpStatus.CREATED })
  @ApiProblemResponses({ body: true, lineUnitMismatch: true })
  async settle(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: SettleLineDto
  ): Promise<LineSettlementResult> {
    // What one of it costs and what it is called (plan 0143; plan 0202). Here
    // the caller is the account the price is read as, their own default profile
    // supplies the scopes, and `servedLocations` is true: they are the caller's
    // own shops. With no `itemId`, core says which product the line records and
    // that is the product priced and named (plan 0151, section 3). A line with
    // several products and none named records no product, so nothing is read.
    //
    // The gateway chooses the price (plan 0202, section 2): at the shop when
    // the caller named one, else the cheapest across the caller's scopes with
    // no shop and no chain. `dto.priceScopeId` is not read. A shop that has no
    // price for the product records no shop, so naming a shop never fails a
    // purchase (velista `0114`).
    //
    // Core is asked about the line also when the product is named, because the
    // price of one piece can need the line's own estimate of what a piece
    // weighs (plan 0299, section 4), and only core holds that.
    const pick = await this.settlePick(user.userId, id);
    const choice = await this.prices.choose({
      userId: user.userId,
      profileId: undefined,
      itemId: pricedItemId(dto.itemId, pick),
      lineEstimates: [
        { lineId: id, pieceEstimate: pick?.pieceEstimate ?? null },
      ],
      supermarketLocationId: dto.supermarketLocationId,
      servedLocations: true,
      // The price of one of the line's unit (plan 0246 M7). Core refuses a
      // unit that is not the line's, so a price read in it is never written.
      unit: dto.unit,
    });
    const { paid, itemSnapshot } = choice;
    const req: SettleLineRequest = {
      userId: user.userId,
      lineId: id,
      outcome: dto.outcome,
      // Whole packs when what served the line comes whole (plan 0259 O2): the
      // server decides what is written. A close holds no units and is never
      // rounded, and neither is a settle with no price.
      quantity:
        dto.outcome === SettlementOutcome.BOUGHT && choice.whole
          ? settleQuantityOf(dto.quantity ?? 1, choice)
          : dto.quantity,
      unit: dto.unit,
      itemId: dto.itemId,
      paid: paid ?? undefined,
      ...(itemSnapshot ? { itemSnapshot } : {}),
    };
    return this.nats.send<LineSettlementResult>(LINE_PATTERNS.settle, req);
  }

  /**
   * The product a settle that names none records on this line, as core answers
   * it (plan 0151, section 3).
   *
   * Undefined when core cannot answer. The settle is about to ask core about the
   * same line and will fail or succeed on its own terms, which is how the basket
   * route treats the same question.
   */
  private async settlePick(
    userId: string,
    lineId: string
  ): Promise<SettlePick | undefined> {
    const req: LineSettlePickRequest = { userId, lineId };
    try {
      return await this.nats.send<SettlePick>(LINE_PATTERNS.settlePick, req);
    } catch {
      return undefined;
    }
  }

  /**
   * This line's own history, newest first (plan 0047, section 6.1). `READ`.
   *
   * A settlement is a zone fact: what the flat bought and when is exactly the
   * shared knowledge a shared list exists to hold. What it never says is which
   * basket a purchase came out of (section 3.1).
   */
  @Get(':id/settlements')
  @ApiContractResponse(LINE_PATTERNS.settlements)
  settlements(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query() query: PageQueryDto
  ): Promise<LineSettlementPage> {
    return this.nats.send<LineSettlementPage>(LINE_PATTERNS.settlements, {
      userId: user.userId,
      lineId: id,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  @Delete(':id')
  @ApiContractResponse(LINE_PATTERNS.delete)
  remove(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<{ id: string }> {
    return this.nats.send(LINE_PATTERNS.delete, {
      userId: user.userId,
      lineId: id,
    });
  }

  @Get(':id/comments')
  @ApiContractResponse(COMMENT_PATTERNS.list)
  listComments(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query() query: ListQueryDto
  ): Promise<CommentPage> {
    return this.nats.send<CommentPage>(COMMENT_PATTERNS.list, {
      userId: user.userId,
      lineId: id,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  @Post(':id/comments')
  @ApiContractResponse(COMMENT_PATTERNS.add, { status: HttpStatus.CREATED })
  @ApiProblemResponses({ body: true })
  addComment(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: AddCommentDto
  ): Promise<CommentView> {
    return this.nats.send<CommentView>(COMMENT_PATTERNS.add, {
      userId: user.userId,
      lineId: id,
      body: dto.body,
    });
  }

  /**
   * Leave a comment that is a recording (plan 0045).
   *
   * **A sibling route rather than a second shape on the one above**, and the one
   * above is untouched. A file interceptor on a route that also accepts a JSON
   * body means the global `ValidationPipe` sees a different thing depending on
   * the content type, and the typed comment path is the busiest write in the
   * product.
   *
   * The response comes back the moment the comment and its bytes are stored,
   * carrying a recording and no body yet. The transcript is asked for afterwards,
   * and when it lands core emits `comment.updated` to the line's room. That order
   * is what makes a provider outage cost a transcript and never a message.
   *
   * Its own rate limit bucket, stricter than the default: an upload is orders of
   * magnitude more expensive than a sentence, and that bucket was sized for
   * sentences.
   */
  @Post(':id/comments/voice')
  @Throttle(THROTTLE_LIMITS.voiceComment)
  @UseInterceptors(VoiceRecordingInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [VOICE_RECORDING_FIELD],
      properties: {
        [VOICE_RECORDING_FIELD]: { type: 'string', format: 'binary' },
        durationSeconds: { type: 'number', minimum: 0, maximum: 3600 },
      },
    },
  })
  @ApiContractResponse(COMMENT_PATTERNS.addVoice, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ body: true })
  async addVoiceComment(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Req() request: Request,
    @Body() dto: AddVoiceCommentDto
  ): Promise<CommentView> {
    // Put there by the interceptor, which has already enforced the byte cap on
    // the stream and the content type against the allowlist.
    //
    // `multer` has already dropped the parameters, so `mimetype` is the bare
    // container rather than the `audio/webm;codecs=opus` the browser negotiated.
    // `baseContentType` is applied anyway, because this line must not depend on
    // that being true: core matches on the base type and so does the provider.
    const file = (request as { file?: VoiceRecording }).file as VoiceRecording;
    const contentType = baseContentType(file.mimetype);

    const comment = await this.nats.send<CommentView>(
      COMMENT_PATTERNS.addVoice,
      {
        userId: user.userId,
        lineId: id,
        // Base64 over the broker, which is the third of a megabyte of inflation
        // the raised `max_payload` accounts for (plan 0041, section 4.2).
        audio: file.buffer.toString('base64'),
        contentType,
        durationSeconds: dto.durationSeconds ?? null,
      }
    );

    // Started, not awaited. Nobody should wait on a model to leave a comment,
    // and the comment is already stored and playable by this point.
    //
    // The normalised type, the same one core stored, so a recording is described
    // to the provider exactly as it is described in the database.
    // The uploader is the author, so the token's kind is the author's (plan
    // 0234, section 6).
    this.transcription.schedule(comment, file.buffer, contentType, user.kind);

    return comment;
  }
}

/**
 * A comment's recording, on its own controller because it hangs off the comment
 * rather than the line (plan 0045, section 5).
 */
@ApiTags('comments')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@ApiProblemResponses({ auth: true, membership: true })
@Controller({ path: 'comments', version: '1' })
export class CommentsController {
  constructor(private readonly nats: NatsClient) {}

  /**
   * The bytes, gated on `READ` of the comment's list.
   *
   * That is the same gate as reading the comment's text, and there is
   * deliberately no separate permission: plan 0036 section 4.3 says `READ` is
   * genuinely everything else about a list's content, and a recording somebody
   * left on a line is that.
   *
   * **The whole body, no range requests.** A hundred kilobyte file does not need
   * a 206, and scrubbing inside one that is already fetched is the browser's
   * problem rather than the server's. If a longer format ever ships, ranges are
   * added then, deliberately.
   *
   * **`Cache-Control: private, immutable`** with a long age. The bytes never
   * change: a comment is not editable and neither is its recording. This is the
   * one route in the product where an immutable cache is unambiguously correct,
   * and it is what keeps a re-listened thread from re-downloading. `private`
   * because the response is gated on who is asking, so no shared cache may hold
   * it.
   *
   * **Never a redirect to storage.** The bytes come from this route today, and if
   * plan 0045 section 2's exit is ever taken they still come from this route,
   * from somewhere else. Handing clients a storage URL would make the storage
   * decision part of the API.
   *
   * It writes the response itself rather than returning a value, because the body
   * is audio rather than JSON. `@ApiResponse` documents that in place of
   * `ApiContractResponse`, which describes a JSON contract shape this route has
   * none of.
   */
  @Get(':id/audio')
  @Header('Cache-Control', 'private, max-age=31536000, immutable')
  @ApiProduces('audio/*')
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The recording, as the bytes the browser produced.',
    content: { 'audio/*': { schema: { type: 'string', format: 'binary' } } },
  })
  async getCommentAudio(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Res() response: Response
  ): Promise<void> {
    const audio = await this.nats.send<CommentAudioView>(
      COMMENT_PATTERNS.getAudio,
      { userId: user.userId, commentId: id }
    );

    const bytes = Buffer.from(audio.audio, 'base64');
    response.setHeader('Content-Type', audio.contentType);
    response.setHeader('Content-Length', bytes.byteLength);
    response.end(bytes);
  }
}
