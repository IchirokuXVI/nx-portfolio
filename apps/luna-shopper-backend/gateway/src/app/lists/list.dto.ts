import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  LINE_ADD_CHOICE_MAX,
  LINE_BATCH_MAX_ITEMS,
  LINE_ITEM_SET_CEILING,
  LINE_ITEM_SET_MAX,
  LINE_ORDERS,
  LINE_QUANTITY_MAX,
  LINE_QUANTITY_MIN,
  LINE_REMINDER_DAYS_MAX,
  LINE_REMINDER_DAYS_MIN,
  LINE_UNITS,
  LineApprovalStatus,
  ListPermission,
  PIECE_ESTIMATE_UNITS,
  SettlementOutcome,
  type LineUnit,
  type PieceEstimate,
} from '@portfolio/luna-shopper/contracts';
import { PageQueryDto } from '@portfolio/luna-shopper/platform';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  type ValidationArguments,
} from 'class-validator';

/**
 * What a line's `quantity` counts (plan 0246). One description for every DTO
 * that names it, so the routes cannot say different things about one field.
 */
export const LINE_UNIT_DOCS = {
  optional:
    'What `quantity` counts: UNIT for pieces or packs, GRAM for a weight in grams, MILLILITER for a volume in millilitres (plan 0246). Base units only, so 750 g is 750 and 1.5 l is 1500. Absent is UNIT. Any line counts in any of the three, whatever products it holds, and no unit is refused for them (plan 0299). A product the unit does not convert to has no price on the line. An add of a product that meets only a line of another unit joins that line when its amount converts, and answers 409 `line_unit_differs` when it does not.',
  update:
    'Change what `quantity` counts (plan 0246). It must come with `quantity`, the amount the line starts from in the new unit, or the edit answers 400. Absent leaves the unit alone. Any line takes any of the three, whatever products it holds, and an edit of the products leaves the unit alone (plan 0299).',
  required:
    'The unit the number was made in, which must be the line’s (plan 0246). Required: a unit that is not the line’s answers 409 `line_unit_mismatch` and changes nothing, and the client reads the line again.',
} as const;

/**
 * An id in the case the databases answer it in. `@IsUUID()` takes upper case,
 * and core compares a category as text (backend plan 0298). Anything but text
 * passes as it came, so null stays null and the validator refuses the rest.
 */
export const asLowerCaseId = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

/**
 * What `categoryId` means on a write of a line (backend plan 0297), written
 * once for the list's adds, the basket's add and the edit.
 */
export const LINE_CATEGORY_DOCS = {
  add: 'The root category of the catalog the new line is in (backend plan 0297). Absent and null both mean none. An id that is unknown, or that is the id of a child category, answers 400 validation_failed whose detail names categoryId, and a catalog that cannot answer is 503 catalog_unavailable; neither writes anything. It is stored on a line with products too, and has an effect only on a line with none. It is written only on a line the add creates: an add that meets a line leaves the category of that line as it is (backend plan 0300). A typed name that cannot ask lands on the line with no product of that name that stores this category, if there is one. Beside newLine true, an absent field and null differ: null asks for a line with no category and can answer 409 line_category_taken, and an absent field is never refused.',
  update:
    'The root category of the catalog the line is in (backend plan 0297). Null clears it, and an absent field leaves it alone. An id that is unknown, or that is the id of a child category, answers 400 validation_failed whose detail names categoryId, and a catalog that cannot answer is 503 catalog_unavailable; neither writes anything. It needs WRITE on the list. An edit that names nothing else leaves the approval of the line as it is. It stays when a product is added, and has an effect only on a line with none.',
} as const;

/**
 * The flag of plan 0276 on the five requests that can raise a line. A JSON
 * `true` or `false` only, and absent is false: `@IsOptional` would let a null
 * through to core, whose schema refuses it with an error that is not this
 * route's 400, and the pipe's implicit conversion reads the string "false" as
 * true, so the body is read as it was spelled.
 */
export function ReportExtra(): PropertyDecorator {
  return (target, key) => {
    ApiPropertyOptional({
      description:
        'Report the units bought above the ask that this raise moved into the ask, and what an answer of Count the extra would take off the line.',
    })(target, key);
    ValidateIf((_, value) => value !== undefined)(target, key);
    Transform(
      ({ obj }: { obj: Record<string, unknown> }) => obj?.[key as string]
    )(target, key);
    IsBoolean()(target, key);
  };
}

/** An optional line unit, as the add and the update take it. */
function OptionalLineUnit(description: string): PropertyDecorator {
  return (target, key) => {
    ApiPropertyOptional({
      enum: LINE_UNITS,
      description,
    })(target, key);
    IsOptional()(target, key);
    IsIn([...LINE_UNITS])(target, key);
  };
}

/** A required line unit, as a delta, a settle and a demand take it (M8). */
export function RequiredLineUnit(): PropertyDecorator {
  return (target, key) => {
    ApiProperty({
      enum: LINE_UNITS,
      description: LINE_UNIT_DOCS.required,
    })(target, key);
    IsIn([...LINE_UNITS])(target, key);
  };
}

export class CreateListDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  /**
   * Whether every approved member of the zone gets access to it (plan 0034).
   *
   * Optional, and omitting it shares. See `CreateListRequest.shareWithZone`: the
   * default is the common case and it is also the behaviour every client written
   * before this field existed already relies on.
   */
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  shareWithZone?: boolean;
}

export class UpdateListDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  /**
   * Whether a new line on this list arrives already approved (plan 0037,
   * section 3).
   *
   * List configuration rather than a preference, so core gates it on `MANAGE`,
   * and it governs only what a **new** line starts as: turning it on leaves the
   * lines already pending exactly where they are.
   */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  autoApproveLines?: boolean;

  /**
   * Whether everybody in the group may use this list, people who join later
   * included (plan 0042, section 2.1).
   *
   * The property `shareWithZone` performed once at creation, now stored and
   * changeable afterwards. Turning it **on** grants read, write and decide to
   * everybody currently approved; turning it **off** revokes nobody, and stops
   * only the next person from being granted.
   */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  sharedWithZone?: boolean;
}

export class ListAccessEntryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  membershipId!: string;

  /**
   * The whole of what this membership may do on the list, replacing the single
   * `ListRole` (plan 0036, section 2). `setAccess` sets the row outright rather
   * than patching it, so this array is the complete answer for that membership.
   *
   * **An empty array is valid and is how access is revoked** (section 5, rule
   * 5): core deletes the row rather than storing a zero-permission one, so no
   * `ArrayNotEmpty` here. Duplicates are refused because the value is a set and
   * a repeated member says nothing a single one does not.
   */
  @ApiProperty({
    enum: ListPermission,
    isArray: true,
    description:
      'The complete permission set for this membership. Empty revokes access.',
  })
  @IsArray()
  @ArrayUnique()
  @IsEnum(ListPermission, { each: true })
  permissions!: ListPermission[];
}

export class SetListAccessDto {
  @ApiProperty({ type: [ListAccessEntryDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ListAccessEntryDto)
  entries!: ListAccessEntryDto[];
}

/**
 * One line of an {@link AddLinesDto} batch (plan 0040, section 6.5).
 *
 * Everything an add can carry **except the group**, which is what makes it the
 * base of {@link AddLineDto} rather than a copy of it: the bounds on a batched
 * line stay the bounds on a single one by construction and cannot drift apart.
 * A batch is a paste, an import or the assistant, and none of those is somebody
 * picking a group in the composer, so a subscription is the one thing a batched
 * line cannot ask for (plan 0070, section 9). Accepting it here and ignoring it
 * in core would be worse than not accepting it.
 */
export class AddLinesItemDto {
  @ApiProperty({ maxLength: 400 })
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  content!: string;

  @ApiPropertyOptional({
    minimum: LINE_QUANTITY_MIN,
    maximum: LINE_QUANTITY_MAX,
    description:
      'The amount of a line the item creates, or of the raise of a line at 0 (plan 0260). An item that meets a line above 0 writes nothing and answers outcome ALREADY_ON_LIST. Absent is one step of the unit: 1 piece, 25 g or 25 ml.',
  })
  @IsOptional()
  @IsInt()
  @Min(LINE_QUANTITY_MIN)
  @Max(LINE_QUANTITY_MAX)
  quantity?: number;

  @OptionalLineUnit(LINE_UNIT_DOCS.optional)
  unit?: LineUnit;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: LINE_ITEM_SET_MAX,
    description:
      'The catalog products this line stands for (plan 0048, section 1.1). Picking a group in the composer sends that group’s members here. Absent or empty is a free text line, which stays first class.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LINE_ITEM_SET_MAX)
  @IsUUID(undefined, { each: true })
  itemIds?: string[];

  @ApiPropertyOptional({
    default: true,
    description:
      'Whether a person typed the content (plan 0207). Send false when the content is the name of a product and nobody chose it. False is kept only when the line holds a product: a line with no product is always named. An add that raises a line that is already on the list leaves the flag of that line as it is.',
  })
  // The value as the body spelled it. The pipe converts implicitly, and that
  // conversion reads the string "false" as true, which here would name a line
  // nobody named. Only a JSON true or false passes.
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
}

/**
 * What the three fields of plan 0228 mean, written once for the list's add and
 * the basket's add, which take them alike because both are `LineService.add`.
 */
export const ADD_CHOICE_DOCS = {
  askIfAmbiguous: `The client can ask which line an add means (plan 0228; backend plan 0300). True: a typed name that a line of the list already has answers 409 line_add_needs_choice, also when one line has it, and nothing is written; the one exception is a single line that holds a product, which is met with no question. An add of a product answers it only when it meets two or more lines. details.lines names the lines, at most ${LINE_ADD_CHOICE_MAX}, in list order (newest join first, backend plan 0296), and always the one with no product and no category; each has its own unit, its quantity, the categoryId it stores or null, the outcome choosing it answers (RAISED, or ALREADY_ON_LIST for a line that holds ${LINE_QUANTITY_MAX} already, for an add of 0 in the unit of the line or in one that converts to it, and for a line above 0 whose quantity the caller may not edit, which is an APPROVED line for a caller with neither DECIDE nor MANAGE) and the resultingQuantity. details.newLineOffered says whether newLine true is an answer: true for every typed name, false on an add of a product or a group. Absent or false: a typed name lands on one line, the one with no product that stores the stated categoryId, else the one with no category, else the first with no product, else the first; above 0 nothing is written and the answer is 201 ALREADY_ON_LIST, at 0 it is raised and the answer is RAISED. An add of a product that meets two or more lines writes nothing and answers 201 ALREADY_ON_LIST with every one of them in alreadyOnList, lines at 0 included. Never asked about a unit. Not read beside newLine true.`,
  intoLineId: `The line the person chose, the answer to line_add_needs_choice (plan 0228), on a free text add or a product add. It must be one of the lines the add meets, whatever category it stores; any other id, a line of another list and a REJECTED line answer 404 not_found, and the add never falls back to a new line. The line is raised by the add amount, above 0 and at 0 alike, and the answer is RAISED (backend plan 0300). On a line of another unit that is the amount converted, or one step of the unit of the line for a typed name or an add that states no quantity (backend plan 0299). A product add whose stated quantity no longer converts to the unit of the line, because the line changed after the question, answers 409 line_unit_differs and nothing is written. A line that holds ${LINE_QUANTITY_MAX} already, an add of quantity 0 in the unit of the line or in one that converts to it, and a line above 0 whose quantity the caller may not edit, which is an APPROVED line for a caller with neither DECIDE nor MANAGE, answer ALREADY_ON_LIST and nothing is written; the last is never a 403. The stated categoryId is not read. Refused beside newLine true.`,
  newLine:
    'The person asked for a new line of this typed name (plan 0228; backend plan 0300). With a categoryId in the body, null for no category, the line is created in it, or the answer is 409 line_category_taken when a line of that name with no product stores that one: details carries its lineId and the categoryId, and nothing is written. With no categoryId in the body it is never refused: a line with no category is created, or the one there is answers ALREADY_ON_LIST above 0 and is raised at 0. A free text add only: true beside itemIds or a productGroupId answers 400 under newLine, because a second line of one product in one unit is what plan 0260 prevents (the owner, 2026-11-16).',
} as const;

/**
 * `intoLineId` and `newLine: true` are two answers to one question (plan
 * 0228), so a body that sends both is refused. Applied beside `@IsOptional()`
 * on `intoLineId`, which is fine here: an absent id cannot contradict
 * anything.
 */
export function NotBesideNewLine(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'notBesideNewLine',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const body = args.object as { newLine?: unknown };
          return value === undefined || body.newLine !== true;
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} cannot be sent beside newLine true`;
        },
      },
    });
  };
}

/**
 * `newLine: true` answers the question of a typed name alone (the owner,
 * 2026-11-16), so a body that sends it beside products or a group is refused
 * under `newLine`. Core refuses it too, for a caller that is not this route.
 */
export function OnTypedNameOnly(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'onTypedNameOnly',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const body = args.object as {
            itemIds?: unknown;
            productGroupId?: unknown;
          };
          // An explicit null group is no group, as core reads it: that add
          // is free text, so newLine true answers it.
          return (
            value !== true ||
            ((!Array.isArray(body.itemIds) || body.itemIds.length === 0) &&
              (body.productGroupId === undefined ||
                body.productGroupId === null))
          );
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} true is an answer for a typed name alone`;
        },
      },
    });
  };
}

/**
 * Add one line to a list (plan 0007, section 2).
 *
 * A batched line plus the one thing only a single add can say: which group the
 * set came from.
 */
export class AddLineDto extends AddLinesItemDto {
  // The bounds are the batch item's, inherited. Only the text differs: a batch
  // item cannot choose a line.
  @ApiPropertyOptional({
    minimum: LINE_QUANTITY_MIN,
    maximum: LINE_QUANTITY_MAX,
    description:
      'The amount of a line the add creates, or of the raise of a line at 0 (plan 0260) or of the line intoLineId names (backend plan 0300). An add that meets a line above 0 that nobody chose writes nothing and answers outcome ALREADY_ON_LIST, and so does a chosen line that 0 is added to or whose quantity the caller may not edit. Absent is one step of the unit: 1 piece, 25 g or 25 ml.',
  })
  override quantity?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The catalog product group this set came from (plan 0070, section 9), which subscribes the line to it: products the group gains later appear on the line, and products it loses go, unless somebody has adopted or removed them. The server takes the set as sent and never re-derives it from the group, so the line holds exactly what the suggestion said it would add.',
  })
  @IsOptional()
  @IsUUID()
  productGroupId?: string;

  @ApiPropertyOptional({
    description: ADD_CHOICE_DOCS.askIfAmbiguous,
  })
  // Only a JSON true or false passes, as on `named`.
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

  @ApiPropertyOptional({
    description: ADD_CHOICE_DOCS.newLine,
  })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj?.['newLine'])
  @IsOptional()
  @IsBoolean()
  @OnTypedNameOnly()
  newLine?: boolean;

  // On a single add alone: a batch reports nothing (plan 0276).
  @ReportExtra()
  reportExtra?: boolean;
}

/**
 * Add several lines to one list in one request (plan 0040, section 6).
 *
 * The item type is {@link AddLinesItemDto}, which {@link AddLineDto} extends, so
 * the bounds on a batched line are the bounds on a single one by construction and
 * cannot drift apart. Every item is validated at the edge, which is what lets
 * core answer all or nothing: by the time it sees the batch, a bad item has
 * already produced a 400 for the whole request.
 */
export class AddLinesDto {
  @ApiProperty({
    type: [AddLinesItemDto],
    minItems: 1,
    maxItems: LINE_BATCH_MAX_ITEMS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LINE_BATCH_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => AddLinesItemDto)
  items!: AddLinesItemDto[];
}

/**
 * A signed change to a line's quantity (plan 0040, section 3.7).
 *
 * Zero is refused because a delta of zero is a request that means nothing and is
 * more likely a client bug than an intention. The bound is the quantity ceiling,
 * so neither direction can be used to write a number nobody meant; the
 * **resulting** quantity is what the floor and ceiling then apply to, in core,
 * because core is the only layer that can see it.
 */
export class AddLineQuantityDto {
  @ApiProperty({
    minimum: -LINE_QUANTITY_MAX,
    maximum: LINE_QUANTITY_MAX,
    description:
      'How many to add, or a negative number to take off. Never zero. The resulting quantity has to stay within the line quantity bounds.',
  })
  @IsInt()
  @NotEquals(0)
  @Min(-LINE_QUANTITY_MAX)
  @Max(LINE_QUANTITY_MAX)
  delta!: number;

  @RequiredLineUnit()
  unit!: LineUnit;

  @ReportExtra()
  reportExtra?: boolean;
}

/**
 * "Count the extra" (plan 0276, section 8): lower the line by what a raise's
 * report offered, once the person said the extra covers the raise.
 *
 * `amount` above `expect` is a 400 here and in core: the count can never take
 * the line below zero.
 */
export class CountLineExtraDto {
  @RequiredLineUnit()
  unit!: LineUnit;

  @ApiProperty({
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'What to take off the line: the `extra.countable` the raise answered. A positive whole number, at most `expect`.',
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
      'The line quantity the raise answered. The line must still hold it when the count is written, or the count answers 409 `stale_quantity` with the current amount and writes nothing. It has no ceiling, because it is what the line holds and not what the count writes.',
  })
  @AsSpelledNumber()
  @IsInt()
  @Min(0)
  expect!: number;
}

/**
 * A number of the count's body as it was spelled (plan 0276, section 10): the
 * pipe converts implicitly, and that would read the string "2" as 2, where
 * the count refuses a number spelled as a string with a 400.
 */
export function AsSpelledNumber(): PropertyDecorator {
  return (target, key) => {
    Transform(
      ({ obj }: { obj: Record<string, unknown> }) => obj?.[key as string]
    )(target, key);
  };
}

/**
 * `amount` at most `expect` (plan 0276, section 7). Registered beside the
 * field's own bounds, and silent when `expect` is not a number, which its own
 * validators refuse.
 */
export function AtMostExpect(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'atMostExpect',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const expect = (args.object as { expect?: unknown }).expect;
          return (
            typeof value !== 'number' ||
            typeof expect !== 'number' ||
            value <= expect
          );
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must be at most expect`;
        },
      },
    });
  };
}

/** What one piece weighs or holds, as a shopper estimates it (plan 0299). */
export class PieceEstimateDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'What one piece weighs or holds, a whole number of `unit`: 125 for a piece of about 125 g.',
  })
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  amount!: number;

  @ApiProperty({ enum: [...PIECE_ESTIMATE_UNITS] })
  @IsIn([...PIECE_ESTIMATE_UNITS])
  unit!: PieceEstimate['unit'];
}

/**
 * What a person chooses about being reminded of a line (plan 0301).
 *
 * `enabled` is refused as null, and the two values take null as "automatic",
 * which is why they differ in how an absent key is let through.
 */
export class UpdateLineReminderDto {
  @ApiPropertyOptional({
    description:
      'Whether the line may be suggested. False is never, and it keeps the chosen days and amount. An absent field leaves it alone.',
  })
  // Only a JSON true or false passes, as on `named`.
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj?.['enabled'])
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    minimum: LINE_REMINDER_DAYS_MIN,
    maximum: LINE_REMINDER_DAYS_MAX,
    description:
      'How often the line is bought, in days, as a person chose it. The line is suggested a few days before they have passed since its last purchase. Null gives it back to the app, and an absent field leaves it alone.',
  })
  @AsSpelledNumber()
  @IsOptional()
  @IsInt()
  @Min(LINE_REMINDER_DAYS_MIN)
  @Max(LINE_REMINDER_DAYS_MAX)
  days?: number | null;

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'The amount a suggestion comes with, in the unit of the line, as a person chose it. A change of the unit of the line clears it, unless the same update states another. Null gives it back to the app, and an absent field leaves it alone.',
  })
  @AsSpelledNumber()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  amount?: number | null;
}

@ApiExtraModels(PieceEstimateDto)
export class UpdateLineDto {
  @ApiPropertyOptional({ maxLength: 400 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  content?: string;

  @ApiPropertyOptional({
    minimum: LINE_QUANTITY_MIN,
    maximum: LINE_QUANTITY_MAX,
  })
  @IsOptional()
  @IsInt()
  @Min(LINE_QUANTITY_MIN)
  @Max(LINE_QUANTITY_MAX)
  quantity?: number;

  @OptionalLineUnit(LINE_UNIT_DOCS.update)
  unit?: LineUnit;

  /** Null reaches core as "clear", as {@link favoriteItemId} does. */
  @ApiPropertyOptional({
    anyOf: [
      { $ref: getSchemaPath(PieceEstimateDto) },
      // OpenAPI 3.1's null, which the 3.0 types of the decorator do not name.
      { type: 'null' } as never,
    ],
    description:
      'What one piece of the line weighs or holds, as the shopper estimates it (plan 0299). Null clears it, and an absent field leaves it alone. It is read only where the catalog has no conversion between the unit of the line and the product: a count of pieces of a product sold by the kilo or the litre, and a weight or a volume of a pack with no size. Every price made with it is an estimate. Who may change the quantity of the line may change it.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PieceEstimateDto)
  // Typed by the interface: a class here is emitted into the schema beside the
  // `anyOf`, and the null is lost again.
  pieceEstimate?: PieceEstimate | null;

  @ApiPropertyOptional({
    type: () => UpdateLineReminderDto,
    description:
      'When the line is suggested again and with how much (plan 0301). Each field in it is optional, and an absent one is left as it is. It belongs to the line, so everybody on the list shares it. It needs write access to the list, and alone it never puts an approved line back to pending.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateLineReminderDto)
  reminder?: UpdateLineReminderDto;

  @ApiPropertyOptional({
    minimum: LINE_QUANTITY_MIN,
    description:
      'The quantity of the line as the client drew it (plan 0209). When present, the line must still hold it when the edit is written, or the edit answers 409 stale_quantity and writes nothing, as a stale from on the demand of a basket row does: somebody bought from the line in between. Absent, the edit writes what it was given. It has no ceiling, because it is what the line holds and not what the edit writes: a line stored above the ceiling is edited down with its own amount here (plan 0262).',
  })
  @IsOptional()
  @IsInt()
  @Min(LINE_QUANTITY_MIN)
  from?: number;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: LINE_ITEM_SET_CEILING,
    description:
      'Replace the line’s product set (plan 0048, section 1.1); an empty array clears it back to free text. A whole set and not an add or a remove, for the same reason reorder takes the whole order. The real bound is max(100, what the line currently holds) and is applied in core, which is the only layer that can see the second half of it: a line a growing group has carried past 100 has to stay editable, or it could never be shrunk back under the cap (plan 0070, section 7.2).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LINE_ITEM_SET_CEILING)
  @IsUUID(undefined, { each: true })
  itemIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    maxItems: LINE_ITEM_SET_CEILING,
    description:
      'Products to take ownership of, moving them from the line’s group to the person holding the line (plan 0070, section 9). A field of its own and not an inference from itemIds, because keeping a product in a set replacement is not a statement about who owns it: reading adoption out of that would adopt the whole line every time somebody removed one product. Ids the line does not hold are ignored, and adopting twice is a no op.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LINE_ITEM_SET_CEILING)
  @IsUUID(undefined, { each: true })
  adoptItemIds?: string[];

  /**
   * `@IsOptional()` skips the validators for null as well as for an absent key,
   * and leaves the null on the object. That is the whole mechanism here: null
   * reaches core as "clear" and an absent key as "leave alone".
   */
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'The favourite product of the line (plan 0199). Null clears it, and an absent field leaves it alone. The id must be one of the products of the line as the set stands after this same update, so one request can add a product and make it the favourite; any other id answers 400 validation_failed. A product that leaves the line stops being the favourite.',
  })
  @IsOptional()
  @IsUUID()
  favoriteItemId?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'The supermarket chain the line is bought at (plan 0199). A chain and never a shop. Null clears it, and an absent field leaves it alone. It does not depend on the products of the line.',
  })
  @IsOptional()
  @IsUUID()
  preferredSupermarketId?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: LINE_CATEGORY_DOCS.update,
  })
  @Transform(asLowerCaseId)
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({
    description:
      'Whether a person typed the name of the line (plan 0207). Absent beside a content, the line becomes named. Absent with no content, the flag stays as it is. False beside a content takes the name away, and the content is then the name of a product; a content that another line of the list holds, by the rule of confirmMerge, still answers 409 line_merge_required. False alone changes the flag and leaves the name. A line that the update leaves with no product is named, whatever this says.',
  })
  // As on the add: only a JSON true or false passes.
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj?.['named'])
  @IsOptional()
  @IsBoolean()
  named?: boolean;

  @ApiPropertyOptional({
    description:
      'Merge this line with the line that already holds the new content (plan 0112, section 2). Another line holds the new name when it has that name and stores the same category, and no category counts as the same as no category. When either line has a product or a product group, the name decides alone (backend plan 0297, D7). Such a rename answers 409 line_merge_required and writes nothing unless this is true; the refusal names the other line in details. A line of the same name under another category is not asked about, and the list then has two lines of that name. With it, the line above on the list survives with the summed quantity and both lines’ products, comments, settlements and basket origins, and the answer names the removed line in absorbedLineId. It changes nothing on a rename to a free name.',
  })
  @IsOptional()
  @IsBoolean()
  confirmMerge?: boolean;

  @ApiPropertyOptional({
    description:
      'Keep both lines on a rename onto a name another line of the list holds, by the rule of confirmMerge (backend plan 0293). Only a JSON true counts. With it, such a rename is written as a rename onto a free name: the same approval rule, the same change row and the same line.updated event, and the answer carries no absorbedLineId. Without it, such a rename answers 409 line_merge_required as before. True beside confirmMerge true answers 400 under allowSameName. To merge two lines later, POST /v1/lines/{id}/merge.',
  })
  // As `named`: only a JSON true or false passes.
  @Transform(
    ({ obj }: { obj: Record<string, unknown> }) => obj?.['allowSameName']
  )
  @IsOptional()
  @IsBoolean()
  @NotBesideConfirmMerge()
  allowSameName?: boolean;

  @ReportExtra()
  reportExtra?: boolean;
}

/**
 * `allowSameName: true` and `confirmMerge: true` are opposite answers to one
 * question (backend plan 0293, target 2), so a body that sends both is
 * refused. Core refuses it too, for a caller that is not this route.
 */
export function NotBesideConfirmMerge(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'notBesideConfirmMerge',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const body = args.object as { confirmMerge?: unknown };
          return value !== true || body.confirmMerge !== true;
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} cannot be sent beside confirmMerge true`;
        },
      },
    });
  };
}

/**
 * Merge two lines of one list by their ids (backend plan 0293, target 5).
 * The path names one line and the body the other.
 */
export class MergeLinesDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The other line, on the same list as the line of the path and not the same line. The line above on the list (the newer joinedAt) survives with the summed amount and both lines’ products, comments, settlements and trip rows, so the id of the answer can be either of the two lines, and absorbedLineId names the other. It keeps its own name, except when it is not named and the other line is: then it takes the name a person typed. The names are not compared.',
  })
  @IsUUID()
  otherLineId!: string;
}

export class SetApprovalDto {
  @ApiProperty({ enum: LineApprovalStatus })
  @IsEnum(LineApprovalStatus)
  approvalStatus!: LineApprovalStatus;
}

/**
 * What happened to a line on a trip (plan 0047, section 4).
 *
 * It replaced `SetStatusDto`, which moved a line between trip states a zone line
 * no longer carries. **Skipping is not one of the values**: leaving a line alone
 * writes nothing at all, so it is the absence of this call.
 *
 * The `quantity` rules are conditional and are stated in core rather than here,
 * because core is where the line is read: `BOUGHT` takes a whole number of units
 * defaulting to one, and `NOT_AVAILABLE` refuses one outright rather than
 * quietly writing zero over it.
 */
export class SettleLineDto {
  @ApiProperty({ enum: SettlementOutcome })
  @IsEnum(SettlementOutcome)
  outcome!: SettlementOutcome;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: LINE_QUANTITY_MAX,
    description:
      'How many were bought. Defaults to one, and may exceed what the line asks for: the extra unit is real and belongs in the consumption history. Not allowed when the shop did not have it. On a line counted by weight or volume served by packs or pieces, the amount is rounded up to whole packs, and the settlement says what was recorded (plan 0259).',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LINE_QUANTITY_MAX)
  quantity?: number;

  @RequiredLineUnit()
  unit!: LineUnit;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      "Which of the line's products was bought. Recorded on the settlement as it was at the time, with its name, because the line's product set can change afterwards. Left out, a line with one product records that product, and its price is read for it. A line with several products and none named records no product and no price.",
  })
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description:
      'No longer read (plan 0202). The gateway chooses the price itself: at the shop you name, or the cheapest across your own areas when you name none. The field is accepted for one release, so a client that still sends it is not refused.',
  })
  @IsOptional()
  @IsUUID()
  priceScopeId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The shop it was bought at. The gateway works the scope out from the shop (its most specific scope, when that scope has a price for the product) and records the shop, its chain, the scope and that price; when nothing resolves it records none of them and the purchase still succeeds. Left out, the purchase records the cheapest price across your own areas, with no shop and no chain.',
  })
  @IsOptional()
  @IsUUID()
  supermarketLocationId?: string;
}

export class ReorderLinesDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('all', { each: true })
  orderedLineIds!: string[];
}

export class AddCommentDto {
  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  body!: string;
}

/**
 * The rest of a voice comment's form (plan 0045, section 3).
 *
 * The recording itself is not here: it is a file part, handled by
 * {@link VoiceRecordingInterceptor}, which is why this DTO has one optional field
 * and no `body`. A voice comment has no text until the transcript arrives.
 *
 * `durationSeconds` arrives as a string, like every multipart field, so it is
 * coerced here. It is **metadata and never trusted** (section 6): nothing
 * authorizes on it and nothing rejects on it, and the upper bound below exists
 * only so an absurd value is not stored and drawn on a row.
 */
export class AddVoiceCommentDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 3600 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(3600)
  durationSeconds?: number;
}

export class ListQueryDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  order?: string;
}

export class LineQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...LINE_ORDERS],
    description:
      'joined (the default, backend plan 0296) is newest join first. position is the order of bundles older than velista 0223.',
  })
  @IsOptional()
  @IsIn([...LINE_ORDERS])
  order?: string;
}
