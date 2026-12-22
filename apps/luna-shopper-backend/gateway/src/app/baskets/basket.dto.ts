import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BASKET_CHANGE_LIMITS,
  BASKET_LIMITS,
  BASKET_SHARING_LIMITS,
  BasketStatus,
  LINE_QUANTITY_MAX,
  LINE_UNITS,
  SettlementOutcome,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import { asQueryFlag } from '@portfolio/luna-shopper/platform';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ADD_CHOICE_DOCS,
  asLowerCaseId,
  AsSpelledNumber,
  AtMostExpect,
  LINE_CATEGORY_DOCS,
  LINE_UNIT_DOCS,
  NotBesideNewLine,
  OnTypedNameOnly,
  ReportExtra,
  RequiredLineUnit,
} from '../lists/list.dto';

/**
 * Request bodies for the basket (plan 0136).
 *
 * Every write carries `from`: what the client believed the number was when it
 * drew the control. A gesture whose meaning depends on where it started must be
 * refused rather than reinterpreted when somebody else moved it, which is why
 * `from` is **required** on three of the four and never optional.
 *
 * Every write on a row also carries `lineIds` (plan 0201, section 4). A row is
 * recomputed on every read, and two reads at two shops can group the same
 * lines differently, so the write names the lines it means and core acts on
 * those and no others. The `rowKey` of the path must be one of them.
 */

/**
 * The lines a write on a row acts on (plan 0201, section 4).
 *
 * One stack of decorators for the five places that take it, so the bounds
 * cannot differ between them: 1 to `BASKET_LIMITS.maxWriteLines` ids, each a
 * uuid, none twice.
 */
function LineIds(description: string): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      type: [String],
      format: 'uuid',
      minItems: 1,
      maxItems: BASKET_LIMITS.maxWriteLines,
      uniqueItems: true,
      description,
    }),
    IsArray(),
    ArrayMinSize(1),
    ArrayMaxSize(BASKET_LIMITS.maxWriteLines),
    ArrayUnique(),
    IsUUID('all', { each: true })
  );
}

/** One entry's share of a settle, when the caller allocates by hand. */
export class BasketAllocationDto {
  @ApiProperty({ format: 'uuid', description: 'The list line to charge.' })
  @IsUUID()
  lineId!: string;

  @ApiProperty({ minimum: 0, maximum: LINE_QUANTITY_MAX })
  @IsInt()
  @Min(0)
  @Max(LINE_QUANTITY_MAX)
  quantity!: number;
}

export class SettleBasketRowDto {
  @LineIds(
    'The list lines this settle acts on: the entries of the row as you drew it. The `rowKey` of the path must be one of them. A line the basket does not cover, or on a list you were not served, answers 404.'
  )
  lineIds!: string[];

  @ApiProperty({ enum: SettlementOutcome, enumName: 'SettlementOutcome' })
  @IsIn(Object.values(SettlementOutcome))
  outcome!: SettlementOutcome;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'Units bought. Absent means everything the row still asks for. Ignored for NOT_AVAILABLE, which is an outcome rather than a quantity. It is not capped at what the row asks for: buying three of a row that says two records three. On a line counted by weight or volume served by packs or pieces, the amount is rounded up to whole packs, and the settlement says what was recorded (plan 0259).',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  quantity?: number;

  @RequiredLineUnit()
  unit!: LineUnit;

  @ApiProperty({
    minimum: 0,
    description:
      'The sum of `left` over the lines in `lineIds`, as you drew them. Refused with `stale_quantity` when somebody else moved it first, which is also what catches a double tap. It has no ceiling: it is what the lines hold, a sum of several lines or a line stored above the ceiling (plan 0262), and not what the settle writes.',
  })
  @IsInt()
  @Min(0)
  from!: number;

  @ApiPropertyOptional({
    minimum: 1,
    description:
      'Read on NOT_AVAILABLE only: the sum of `bought` over the lines in `lineIds`, as you drew them (plan 0282). Send it to say they had none on a bought row: when the row has nothing left (`from` is 0), the buys made through this basket on those lines in this trip are taken back, whoever on the basket made them, and the close is written in one write. A number that does not match, or a row with units left, answers 409 `stale_quantity` with nothing written. Leave it out for an ordinary close. Ignored on BOUGHT.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  bought?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The product of the row as you drew it: its `productId`, or another product chosen for this trip only, which does not have to be a product of any of the lines. An id the catalog does not know answers 400 `validation_failed` on `itemId`. Left out, the settle records the product the named lines count as when they agree on one, and none otherwise. Leave it out for lines that hold no product.',
  })
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description:
      'No longer read (plan 0202). The gateway chooses the price itself, as the basket’s owner: at the shop of the settle, or the cheapest across the owner’s areas when the settle has no shop. The field is accepted for one release, so a client that still sends it is not refused.',
  })
  @IsOptional()
  @IsUUID()
  priceScopeId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The one shop you are standing in, when you chose one. The buy is priced at that shop, also when it is outside the basket owner’s areas, and records the shop with its chain. A shop that has no price for the product records no price and no shop. Leave it out in "any shop" mode: the buy then records the cheapest price across the owner’s areas, with no shop and no chain. On a basket started at a shop, that shop is the shop of every settle, and a different one answers 409 `basket_shop_locked`.',
  })
  @IsOptional()
  @IsUUID()
  supermarketLocationId?: string;

  @ApiPropertyOptional({
    type: [BasketAllocationDto],
    description:
      'Which household got what. Derived oldest first when absent. Every `lineId` must be one of `lineIds`.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASKET_LIMITS.maxSources)
  @ValidateNested({ each: true })
  @Type(() => BasketAllocationDto)
  allocations?: BasketAllocationDto[];
}

/**
 * A buy of the row's product for a covered list that does not ask for it
 * (plan 0273).
 *
 * The body has no field for the product, a price or a name (plan 0273,
 * amended on 2026-11-22). The product is the row's, which the server reads
 * from the row key: a row with no product answers 409
 * `basket_row_has_no_product`. The gateway reads the price and the name as it
 * does for a settle, and the name is what a line made here is called: a
 * product catalog names in no language answers 409
 * `basket_product_has_no_name` when a line would have to be made, and a
 * catalog that does not answer then answers 503 `catalog_unavailable`.
 */
export class BuyForListBasketRowDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The covered list the buy is for. You must hold WRITE on it yourself (403 otherwise), and a list the basket does not cover answers 404.',
  })
  @IsUUID()
  targetListId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'That list’s line of the product, the `lineId` of `GET :id/products/:itemId/lists`, when it has one. It must be on `targetListId` and hold the row’s product. A line that is already an entry of the row answers 409 `basket_line_already_in_row`: buy on it with the settle. Left out, the list’s line of the product is found as the list’s own add finds it, and made at quantity 0 when there is none. On a row with no product it is the `lineId` of `GET :id/rows/:rowKey/lists`: a line with no product of the row’s name and unit that stores another category than the row answers 409 `conflict` (plan 0298).',
  })
  @IsOptional()
  @IsUUID()
  lineId?: string;

  @ApiProperty({
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'Units bought. The line’s quantity stays at 0: what the list asks for does not move, and the buy is recorded against the line. On a line counted by weight or volume served by packs or pieces, the amount is rounded up to whole packs, and the settlement says what was recorded (plan 0259).',
  })
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  quantity!: number;

  @RequiredLineUnit()
  unit!: LineUnit;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description:
      'Not read, as on the settle (plan 0202): the gateway chooses the price itself, as the basket’s owner.',
  })
  @IsOptional()
  @IsUUID()
  priceScopeId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The one shop you are standing in, when you chose one, as on the settle. On a basket started at a shop, a different one answers 409 `basket_shop_locked`.',
  })
  @IsOptional()
  @IsUUID()
  supermarketLocationId?: string;
}

/**
 * Take part of a row back.
 *
 * One body with a discriminating `target` rather than two routes, because they
 * are one gesture with two things it can be aimed at. `units` and `from` belong
 * to `UNITS` alone: a close holds no units, so it has no number to take back,
 * and the service refuses them on the other branch.
 */
export class RevertBasketRowDto {
  @LineIds(
    'The list lines this revert acts on. The `rowKey` of the path must be one of them.'
  )
  lineIds!: string[];

  @ApiProperty({
    enum: ['UNITS', 'CLOSE'],
    description:
      'UNITS takes back what somebody said they bought. CLOSE takes back the standing "the shop did not have it".',
  })
  @IsIn(['UNITS', 'CLOSE'])
  target!: 'UNITS' | 'CLOSE';

  @ApiPropertyOptional({ minimum: 1, maximum: LINE_QUANTITY_MAX })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  units?: number;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'The sum of `bought` over the lines in `lineIds`, as you drew them. Required for UNITS. It has no ceiling, because it is what the lines hold and not what the revert writes (plan 0262).',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  from?: number;
}

export class SetBasketRowDemandDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The list line whose ask to move, always. It is the `rowKey` of the path. It can be a line at zero on a covered list, which is how a list that holds a product at zero asks for it again.',
  })
  @IsUUID()
  lineId!: string;

  @ApiProperty({
    minimum: 0,
    description: `The list's whole ask from now on: what the line still holds plus what this basket's buys met of it (the entry's \`asked\`), never what is left after them (plan 0274). Zero is allowed. An ask below what the buys met leaves the line at 0 and turns the difference into units bought above the ask. It has no ceiling of its own, because the ask is the line plus what was bought toward it: core refuses an ask whose line would end above ${LINE_QUANTITY_MAX}.`,
  })
  @IsInt()
  @Min(0)
  quantity!: number;

  @RequiredLineUnit()
  unit!: LineUnit;

  @ApiProperty({
    minimum: 0,
    description:
      "The entry's `left` as you drew it: what the line itself held, not the ask. A write that landed since moves it and the demand is refused with `stale_quantity`. It has no ceiling, because it is what the line holds and not what the demand writes: a line stored above the ceiling is moved down with its own amount here (plan 0262).",
  })
  @IsInt()
  @Min(0)
  from!: number;

  @ReportExtra()
  reportExtra?: boolean;
}

/**
 * "Count the extra" on a row (plan 0276, section 9): lower the line by what
 * the raise of this row's demand reported, once the person said the extra
 * covers the raise. Checked as the demand is, against the basket's owner.
 */
export class CountBasketRowExtraDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The list line whose raise is counted, as on the demand. It is the `rowKey` of the path.',
  })
  @IsUUID()
  lineId!: string;

  @RequiredLineUnit()
  unit!: LineUnit;

  @ApiProperty({
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'What to take off the line: the `extra.countable` the demand answered. A positive whole number, at most `expect`.',
  })
  @AsSpelledNumber()
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  @AtMostExpect()
  amount!: number;

  @ApiProperty({
    minimum: 0,
    description:
      "The entry's `left` the demand answered: the line's quantity. A write that landed since moves it, and the count answers 409 `stale_quantity` with the current amount and writes nothing. It has no ceiling, because it is what the line holds.",
  })
  @AsSpelledNumber()
  @IsInt()
  @Min(0)
  expect!: number;
}

/**
 * Put a line on one of the basket's lists.
 *
 * **`targetListId` is required, and that is the field's presence doing work.**
 * Plan 0055's guest composer had no target because the line lived in the basket
 * and nowhere else. A basket holds no lines now, so a line has to reach a list
 * or it does not exist, and naming which one is the whole of the gesture.
 */
export class AddBasketLineDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The list to put it on. You must hold WRITE on it yourself, and it must be one the basket covers.',
  })
  @IsUUID()
  targetListId!: string;

  @ApiProperty({
    minLength: 1,
    maxLength: BASKET_LIMITS.contentMaxLength,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(BASKET_LIMITS.contentMaxLength)
  content!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: LINE_QUANTITY_MAX })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  quantity?: number;

  @ApiPropertyOptional({
    enum: LINE_UNITS,
    description: LINE_UNIT_DOCS.optional,
  })
  @IsOptional()
  @IsIn([...LINE_UNITS])
  unit?: LineUnit;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'The product set to attach, as the list’s own add takes it.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASKET_LIMITS.maxOptions)
  @IsUUID('4', { each: true })
  itemIds?: string[];

  @ApiPropertyOptional({
    default: true,
    description:
      'Whether a person typed the content (plan 0207), as the list’s own add takes it. False is kept only when the line holds a product.',
  })
  // As on the list's own add: only a JSON true or false passes.
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj?.['named'])
  @IsOptional()
  @IsBoolean()
  named?: boolean;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: LINE_CATEGORY_DOCS.add,
  })
  @Transform(asLowerCaseId)
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  // The three fields of plan 0228, as the list's own add takes them: the
  // basket's add is that add, so it asks the same question.
  @ApiPropertyOptional({ description: ADD_CHOICE_DOCS.askIfAmbiguous })
  @Transform(
    ({ obj }: { obj: Record<string, unknown> }) => obj?.['askIfAmbiguous']
  )
  @IsOptional()
  @IsBoolean()
  askIfAmbiguous?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description: ADD_CHOICE_DOCS.intoLineId,
  })
  @IsOptional()
  @IsUUID()
  @NotBesideNewLine()
  intoLineId?: string;

  @ApiPropertyOptional({ description: ADD_CHOICE_DOCS.newLine })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj?.['newLine'])
  @IsOptional()
  @IsBoolean()
  @OnTypedNameOnly()
  newLine?: boolean;

  // As the list's own add takes it (plan 0276).
  @ReportExtra()
  reportExtra?: boolean;
}

/**
 * Change the product of basket lines (plan 0202, section 3).
 *
 * The body has no field for a price or a name. The gateway reads both, as it
 * does for a settle.
 */
export class ChangeBasketLinesProductDto {
  @LineIds(
    'The list lines whose product changes: the entries of the row as you drew it. A line the basket does not cover answers 404 for the whole request, and nothing is written.'
  )
  lineIds!: string[];

  @ApiProperty({
    format: 'uuid',
    description:
      'The product the lines change to. It does not have to be a product of any of them. An id the catalog does not know answers 400 `validation_failed` on `itemId`.',
  })
  @IsUUID()
  itemId!: string;

  @ApiProperty({
    description:
      'True keeps the change: the product joins the products of each line and becomes its favourite, which needs the right to edit each line, and one line that fails that answers 403 with nothing written. False holds it for this trip only: the buys of this trip are rewritten and no line is. With false and no buy in this trip nothing is written, and the answer is the lines as they are.',
  })
  @IsBoolean()
  keep!: boolean;
}

/**
 * Put the named lines of a row off for now (plan 0137; plan 0201, section 4).
 *
 * The body of the `PUT`. It carries no `from`, for the reason the contract
 * gives: "not today" means the same whatever the row says is left.
 */
export class SkipBasketRowDto {
  @LineIds(
    'The list lines to put off. The `rowKey` of the path must be one of them.'
  )
  lineIds!: string[];

  @ApiPropertyOptional({
    minimum: 1,
    description:
      'The sum of `bought` over the lines in `lineIds`, as you drew them (plan 0282). Send it to say not today on a bought row: when the row has nothing left, the buys made through this basket on those lines in this trip are taken back, whoever on the basket made them, and a fresh skip is written in one write. A number that does not match, or a row with units left, answers 409 `stale_quantity` with nothing written. Leave it out for an ordinary skip.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  bought?: number;
}

/**
 * Take the skip back from the named lines (plan 0137; plan 0201, section 4).
 *
 * **A query and not a body**, because a body on a `DELETE` is not delivered
 * reliably: proxies and HTTP clients are free to drop it. So the lines travel
 * as one comma separated parameter, `?lineIds=a,b`. The parameter repeated
 * (`?lineIds=a&lineIds=b`) is read the same way.
 *
 * The bounds are the ones of every other write on a row. A hundred ids are
 * about 3,700 characters, which fits a URL.
 */
export class UnskipBasketRowQueryDto {
  @LineIds(
    'The list lines to take the skip back from, comma separated. The `rowKey` of the path must be one of them.'
  )
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',') : value
  )
  lineIds!: string[];
}

/**
 * Make one chain the preferred supermarket of every named line (plan 0283).
 *
 * The chain must be one catalog knows; an unknown one answers 400
 * `validation_failed` naming `supermarketId`. It need not list the product.
 */
export class SetBasketRowSupermarketDto {
  @LineIds(
    'The list lines whose preferred supermarket is set. The `rowKey` of the path must be one of them.'
  )
  lineIds!: string[];

  @ApiProperty({
    format: 'uuid',
    description: 'The chain, by its catalog id.',
  })
  @IsUUID()
  supermarketId!: string;
}

/**
 * Clear the preferred supermarket of the named lines (plan 0283).
 *
 * A query and not a body, for the reason {@link UnskipBasketRowQueryDto}
 * gives: `?lineIds=a,b`.
 */
export class ClearBasketRowSupermarketQueryDto {
  @LineIds(
    'The list lines whose preferred supermarket is cleared, comma separated. The `rowKey` of the path must be one of them.'
  )
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',') : value
  )
  lineIds!: string[];
}

export class RenameBasketRowDto {
  @LineIds(
    'The list lines to rename, each on its own list. The `rowKey` of the path must be one of them. A line that has a product answers 400 `validation_failed`: a row with a product is named by the catalog.'
  )
  lineIds!: string[];

  @ApiProperty({
    minLength: 1,
    maxLength: BASKET_LIMITS.contentMaxLength,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(BASKET_LIMITS.contentMaxLength)
  content!: string;

  @ApiPropertyOptional({
    description:
      'Agree to the merge the new name would cause on a list where another line already holds it. A line with no product holds the name only when it stores the same category as the renamed line, and no category counts as the same as no category. A line with a product or a product group holds it by its name alone (backend plan 0297, D7). Two of the named lines on one list meet each other by the same rule. When two lines would merge, anything but true refuses the rename with `line_merge_required`, and the refusal writes nothing. When none would, the rename asks nothing.',
  })
  @IsOptional()
  @IsBoolean()
  confirmMerge?: boolean;
}

/**
 * The query half of the changes view (plan 0138, section 8).
 *
 * **Every value lives on this DTO**, including the ones a route might otherwise
 * take as a second `@Query()`: a `@Query('x')` beside a `@Query()` object makes
 * the whole route answer 400, so the object is the only shape a query ever has
 * here.
 *
 * Its own class rather than `PageQueryDto`, because the bounds are this route's:
 * the page is twenty by default and a hundred at most, stated in the contract so
 * core and the gateway cannot name different numbers.
 */
/**
 * The query half of the basket read (plan 0163, section 2).
 *
 * Only a shop id travels. A person's coordinates never reach this read.
 */
export class BasketReadQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Read the basket at this shop: every product carries `atShop`, its price at the shop and what is known about its availability there, and the shop is named in `scopes`. The shop does not have to be in the owner’s areas. On a basket started at a shop, that shop is always used and a different one answers 409 `basket_shop_locked`.',
  })
  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class BasketChangesQueryDto {
  @ApiPropertyOptional({
    description: 'The `nextCursor` of the previous page. Opaque.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: BASKET_CHANGE_LIMITS.maxPageSize,
    description: `Changes per page. ${BASKET_CHANGE_LIMITS.pageSize} when absent.`,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(BASKET_CHANGE_LIMITS.maxPageSize)
  limit?: number;
}

/**
 * Say which changes were drawn (plan 0138, section 6).
 *
 * The id of the newest change the client **drew**, never "everything up to now"
 * and never a timestamp: a change that arrived between the read and this call
 * stays unseen, and no client clock is ever compared to a server one.
 */
export class AcknowledgeBasketChangesDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The newest change you drew, from `newestUnseenChangeId` on the basket or from the changes view. One older than the cursor writes nothing and answers the count as it stands.',
  })
  @IsUUID()
  through!: string;
}

/** The longest search term the composer may send (plan 0055, section 5). */
export const BASKET_SUGGEST_QUERY_MAX_LENGTH = 120;

// --- The collection routes' bodies and queries (plan 0050) -------------------

/**
 * The generated shopping list request bodies (plan 0050, section 9).
 *
 * The caps come from `BASKET_LIMITS` rather than from numbers written
 * here, so the DTO, the JSON Schema and the service enforce the same five hundred
 * and the same one hundred. What the DTO cannot express is checked in core
 * anyway: a request that slips past validation still meets the service's own
 * rules, chiefly that a source the caller cannot draw from contributes nothing.
 */

export class BasketSourceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  zoneId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'Null means every list in the zone the caller may draw from, rather than one list within it.',
  })
  @IsOptional()
  @IsUUID()
  listId?: string | null;
}

export class CreateBasketDto {
  @ApiPropertyOptional({
    type: [BasketSourceDto],
    maxItems: BASKET_LIMITS.maxSources,
    description:
      'The zones and lists to draw from. Omitted falls back to the profile named below, then to the caller default profile, which draws from everything they may write to.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASKET_LIMITS.maxSources)
  @ValidateNested({ each: true })
  @Type(() => BasketSourceDto)
  sources?: BasketSourceDto[];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The shopping profile whose stored generation sources the run should use. Only consulted when no sources are given.',
  })
  @IsOptional()
  @IsUUID()
  profileId?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: BASKET_LIMITS.nameMaxLength,
    description:
      'Null renders as the generation date on the client. The default is never stored, because the server does not know the reader locale.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(BASKET_LIMITS.nameMaxLength)
  name?: string | null;

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      'Repeat the same key to get the basket the first call produced, rather than a second basket.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: BASKET_SHARING_LIMITS.maxParticipants - 1,
    uniqueItems: true,
    description:
      'People to share the basket with as it is created, chosen from GET /v1/contacts. Each must share an approved group with the caller at this moment, or the whole request is refused with validation_failed naming the ids that are not.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASKET_SHARING_LIMITS.maxParticipants - 1)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  memberUserIds?: string[];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The shop the basket is bought at. It must exist (404 otherwise) and does not have to be in your areas. It is fixed for the life of the basket and for everybody in it: no request changes it afterwards.',
  })
  @IsOptional()
  @IsUUID()
  supermarketLocationId?: string;
}

export class UpdateBasketDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: BASKET_LIMITS.nameMaxLength,
  })
  @IsOptional()
  @IsString()
  @MaxLength(BASKET_LIMITS.nameMaxLength)
  name?: string | null;

  @ApiPropertyOptional({ enum: BasketStatus })
  @IsOptional()
  @IsEnum(BasketStatus)
  status?: BasketStatus;
}

/** The query half of the history listing (plan 0050, section 7). */
export class ListBasketsQueryDto {
  @ApiPropertyOptional({
    description: 'The `nextCursor` of the previous page. Opaque.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description:
      'Include archived baskets, which the default listing leaves out without deleting them. Only the texts `true` and `false` are accepted: any other text, a flag with no value or a flag named twice is a 400.',
  })
  @IsOptional()
  @Transform(asQueryFlag)
  @IsBoolean()
  includeArchived?: boolean;
}

/** The query half of the shared baskets listing (plan 0114, section 8). */
export class ListSharedBasketsQueryDto {
  @ApiPropertyOptional({
    description: 'The `nextCursor` of the previous page. Opaque.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
