import type { CatalogItem, Line } from './domain';
import type { LineApprovalStatus } from './enums';
import { withRetryWords, type FailureCopy } from './failure-copy';
import { LINE_QUANTITY_MAX } from './limits';
import { foldName, lineName } from './line-name';
import type { LineUnit } from './line-unit';

/**
 * The most lines a `line_add_needs_choice` refusal names (backend `0228`, section 5).
 * The server's own cap, stated here so a mapper can hold a refusal to it.
 */
export const ADD_CHOICE_MAX = 10;

/**
 * What a free text add says about a name the list already holds (velista `0170`,
 * backend `0228`).
 *
 * At most one of the three, and never `newLine` on an add that carries products:
 *
 * - `askIfAmbiguous`: the caller can draw a question, so a name that one line with no
 *   product holds, or that two or more lines hold, refuses the add and names them
 *   (backend `0300`, rule 2).
 * - `intoLineId`: the person chose that line. The server adds the add's amount to it,
 *   wanted or kept at zero, and never falls back to a new line (backend `0300`, rule
 *   4).
 * - `newLine`: the person chose a new line.
 */
export interface AddLineOptions {
  readonly askIfAmbiguous?: true;
  readonly intoLineId?: string;
  readonly newLine?: true;
  /**
   * The root category of the new line, or null for none (velista `0230`). Read only
   * beside {@link newLine}. Stated, null included, the server refuses a category that
   * a line of the name with no product already stores (`line_category_taken`); absent,
   * it never refuses (backend `0300`, rules 6 and 8).
   */
  readonly categoryId?: string | null;
  /**
   * Not one of the three, and sent beside any of them (velista `0208`): an add that
   * raises a line answers what the raise took into the ask (backend `0276`).
   */
  readonly reportExtra?: true;
}

/**
 * What an add did (backend `0260`, R1; velista `0185`): it made a line, it raised a
 * line kept at zero, or it met a line the list already asks for and changed
 * nothing. velista's own union of the server's `outcome` (rule D4).
 */
export type AddOutcome = 'created' | 'raised' | 'alreadyOnList';

/**
 * What choosing a line of the question does (backend `0300`, D9): the add's amount
 * goes onto it, and a line at the cap is only shown, because it can take no more.
 * velista's own union of the server's `outcome` (rule D4).
 */
export type AddChoiceOutcome = 'raised' | 'alreadyOnList';

/** One line a `line_add_needs_choice` refusal names, as the server sent it. */
export interface AddChoiceLine {
  readonly lineId: string;
  readonly content: string;
  readonly named: boolean;
  readonly quantity: number;
  /** What {@link quantity} counts (backend `0246`, velista `0182`). */
  readonly unit: LineUnit;
  readonly itemIds: readonly string[];
  readonly productGroupId: string | null;
  /** The category the line stores, or null (backend `0298`). */
  readonly categoryId: string | null;
  readonly approvalStatus: LineApprovalStatus;
  /** What choosing it does (backend `0300`, rule 4). */
  readonly outcome: AddChoiceOutcome;
  /**
   * The line's quantity once it is chosen: the raised amount, or {@link quantity}
   * for a line at the cap.
   */
  readonly resultingQuantity: number;
}

/**
 * The question a refused free text add asks: which of these lines, or a new one
 * (velista `0170`, target 5). The lines are in list position order.
 */
export interface AddChoice {
  readonly lines: readonly AddChoiceLine[];
  /**
   * Whether a new line can be the answer: true for every typed name and false for a
   * chosen product (backend `0300`, D12). True from a server that does not say.
   */
  readonly newLineOffered: boolean;
}

/** One row of the popover that asks it, drawn. */
export interface AddChoiceRow {
  readonly lineId: string;
  /** The name the list row draws (velista `0144`). */
  readonly name: string;
  /**
   * "Hacendado · 1 L", or the category of a line with no product (velista `0230`,
   * target 3). Null while the product is not loaded or has neither. Empty while the
   * category of the line cannot be named yet: the line is drawn with no words, so
   * the row does not move when they come.
   */
  readonly product: string | null;
  readonly imageUrl: string | null;
  /**
   * The line's quantity now, and what choosing it leaves it at: the server's
   * `resultingQuantity`. The same number for a line at the cap, which a choice only
   * shows.
   */
  readonly from: number;
  readonly to: number;
  /** What choosing the row does (backend `0300`, rule 4). */
  readonly outcome: AddChoiceOutcome;
  /** What `from` and `to` count (velista `0182`). */
  readonly unit: LineUnit;
}

/** What {@link addChoiceRows} reads of the catalog and of the lines already held. */
export interface AddChoiceFacts {
  readonly itemOf: (itemId: string) => CatalogItem | null;
  /** The favourite of a line the screen holds, which decides the product it shows. */
  readonly favoriteOf: (lineId: string) => string | null;
  readonly locale: string;
  readonly brandSizeOf: (item: CatalogItem) => string | null;
  /**
   * What a line with no product says under its name: the name of its category, "No
   * category", or "Unknown category" for one that left the tree (velista `0230`).
   * Null while nothing can say which, which draws an empty line. Absent where the
   * screen names none.
   */
  readonly categoryNameOf?: (categoryId: string | null) => string | null;
}

/** Whether a line of the question is its words alone: no product and no group. */
function isPlain(line: AddChoiceLine): boolean {
  return line.itemIds.length === 0 && line.productGroupId === null;
}

/**
 * The lines of the question as it draws them (velista `0230`, target 4): the line
 * with no product and no category first, which is where an add that nobody answers
 * lands, then the others in the order the refusal named them.
 */
function drawnLines(
  choice: Pick<AddChoice, 'lines'>
): readonly AddChoiceLine[] {
  const first = choice.lines.find(
    (line) => isPlain(line) && line.categoryId === null
  );
  return first === undefined
    ? choice.lines
    : [first, ...choice.lines.filter((line) => line !== first)];
}

/**
 * The rows of the question, one per line, in the order of {@link drawnLines}.
 *
 * Each row says what a choice of it does, as the server said it (backend `0300`, D9):
 * the line goes up to `resultingQuantity`, and a line at the cap stays as it is and
 * is shown. Held to the cap the server raises to, so the arrow never promises a
 * number the line cannot reach.
 */
export function addChoiceRows(
  choice: Pick<AddChoice, 'lines'>,
  facts: AddChoiceFacts
): readonly AddChoiceRow[] {
  return drawnLines(choice).map((line) => {
    const { categoryNameOf } = facts;
    const category =
      categoryNameOf !== undefined && isPlain(line)
        ? (categoryNameOf(line.categoryId) ?? '')
        : null;
    const name = lineName(
      {
        content: line.content,
        named: line.named,
        itemIds: line.itemIds,
        favoriteItemId: facts.favoriteOf(line.lineId),
      },
      (itemId) => facts.itemOf(itemId)?.name ?? null,
      facts.locale
    );
    const item = name.itemId === null ? null : facts.itemOf(name.itemId);
    return {
      lineId: line.lineId,
      name: name.text,
      product: item === null ? category : facts.brandSizeOf(item),
      imageUrl: item?.imageUrl ?? null,
      from: line.quantity,
      to:
        line.outcome === 'alreadyOnList'
          ? line.quantity
          : Math.min(LINE_QUANTITY_MAX, line.resultingQuantity),
      unit: line.unit,
      outcome: line.outcome,
    };
  });
}

/**
 * The name the question's title says: the stored words of the first line it draws,
 * which is the row's own spelling, and not the words as typed ("Leche entera", where
 * somebody typed "leche entera"). The typed words only when the line holds none.
 */
export function addChoiceName(
  choice: Pick<AddChoice, 'lines'>,
  typed: string
): string {
  const stored = drawnLines(choice)[0]?.content.trim() ?? '';
  return stored === '' ? typed : stored;
}

/** One option of the category step: "No category", or a root (velista `0230`). */
export interface AddChoiceCategory {
  /** The root's id, or null for "No category". */
  readonly categoryId: string | null;
  readonly name: string;
  /**
   * A line of the name with no product already stores it, so a new line there would
   * be the same thing twice. Drawn and reachable, and not an answer (D6).
   */
  readonly taken: boolean;
  /**
   * The server cannot check a category now, so this root is drawn and is not an answer
   * (velista `0230`, target 16). Never true of "No category", which needs no check.
   */
  readonly closed: boolean;
}

/**
 * Why the last press on the category step made no line (velista `0230`, targets 12
 * and 16): the category was taken meanwhile, the server could not check it, or the add
 * failed for any other reason.
 */
export type AddChoiceProblem = 'taken' | 'noCatalog' | 'failed';

/**
 * "A new line" and the category step behind it, drawn (velista `0230`, targets 7 to
 * 16). Null in its place offers no new line, which is a chosen product's question.
 */
export interface AddChoiceStep {
  /**
   * `ready` offers a new line, also when the tree could not be read. `waiting` draws
   * the row and takes no press, while the tree is read.
   */
  readonly state: 'ready' | 'waiting';
  /** "No category" alone while the tree is not read (D7). */
  readonly categories: readonly AddChoiceCategory[];
  /** The categories cannot be loaded, so only "No category" can be the answer. */
  readonly catalogDown: boolean;
  /** The category that was pressed last was taken meanwhile. */
  readonly problem: 'taken' | null;
  /** Why the last press failed for any other reason (velista `0228`). */
  readonly failure: FailureCopy | null;
}

/** What a page holds of an open category step, beside the question itself. */
export interface AddChoiceStepState {
  /** The categories the server said are taken since the question was asked. */
  readonly taken: readonly (string | null)[];
  /** The server could not check a category since the step was opened (target 16). */
  readonly catalogDown: boolean;
  readonly problem: AddChoiceStep['problem'];
  readonly failure: AddChoiceStep['failure'];
}

/** The step of a question nobody has pressed "A new line" in yet. */
export const ADD_CHOICE_STEP_FRESH: AddChoiceStepState = {
  taken: [],
  catalogDown: false,
  problem: null,
  failure: null,
};

/** The step as a press on it is sent: what the last answer said is over. */
export function addChoiceStepSent(
  held: AddChoiceStepState
): AddChoiceStepState {
  return { ...held, problem: null, failure: null };
}

/**
 * The step once it is left for the question. Which categories are taken stays known.
 * The roots can be pressed again, because the catalog may answer by the next visit.
 */
export function addChoiceStepLeft(
  held: AddChoiceStepState
): AddChoiceStepState {
  return { ...held, catalogDown: false, problem: null, failure: null };
}

/**
 * The step after a new line in `categoryId` was refused (velista `0230`). `copy` is
 * what {@link addChoiceProblemCopy} says of it, drawn when the step has no sentence of
 * its own for the problem.
 */
export function addChoiceStepRefused(
  held: AddChoiceStepState,
  problem: AddChoiceProblem,
  categoryId: string | null,
  copy: FailureCopy
): AddChoiceStepState {
  return {
    catalogDown: held.catalogDown || problem === 'noCatalog',
    problem: problem === 'taken' ? problem : null,
    failure: problem === 'failed' ? copy : null,
    taken: problem === 'taken' ? [...held.taken, categoryId] : held.taken,
  };
}

/**
 * The words of a new line that was not made (velista `0228`, `0230`): a taken category
 * has a sentence of its own, a failure that can pass later says that the line was not
 * saved, and any other refusal keeps `copy`, the page's own words for why.
 *
 * It is also the sentence for an answer that arrives after the step was waved away. No
 * option is on the screen then, so a category that could not be checked is said here.
 */
export function addChoiceProblemCopy(
  problem: AddChoiceProblem,
  copy: FailureCopy,
  name: string
): FailureCopy {
  return problem === 'taken'
    ? { key: CATEGORY_TAKEN, args: { name }, text: null, kind: 'refused' }
    : withRetryWords(copy, 'list.addChoice.step.failed', { name });
}

const CATEGORY_TAKEN = 'list.addChoice.step.categoryTaken';

/**
 * The sentence under the options of the step, which takes `{{name}}`, or null for
 * none. {@link AddChoiceStep.failure} goes before it. A catalog that is down goes
 * before a category that was taken: with only "No category" to press, its sentence
 * says that too.
 */
export function addChoiceStepNoteKey(step: AddChoiceStep): string | null {
  if (step.catalogDown) {
    return step.categories.some(
      ({ categoryId, taken }) => categoryId === null && taken
    )
      ? 'list.addChoice.step.noCatalogTaken'
      : 'list.addChoice.step.noCatalog';
  }
  return step.problem === null ? null : CATEGORY_TAKEN;
}

/** What {@link addChoiceStep} reads of the catalog. */
export interface AddChoiceStepFacts {
  /** Where the read of the category tree is. */
  readonly tree: 'idle' | 'loading' | 'loaded' | 'failed';
  /** The roots of the tree in its own order, each with its name. */
  readonly roots: readonly { readonly id: string; readonly name: string }[];
  /** The words for a line with none: "No category". */
  readonly none: string;
}

/**
 * The step of a question, or null when a new line is no answer to it. The page asks
 * the tree as the question opens, so a tree not asked for yet waits as one being
 * read does. A tree that could not be read leaves "No category" as the one option,
 * so a line can always be saved without one (D7, the owner on 2026-12-23).
 */
export function addChoiceStep(
  choice: AddChoice,
  held: AddChoiceStepState,
  facts: AddChoiceStepFacts
): AddChoiceStep | null {
  if (!choice.newLineOffered) {
    return null;
  }
  const taken = new Set([
    ...choice.lines.filter(isPlain).map((line) => line.categoryId),
    ...held.taken,
  ]);
  const catalogDown = facts.tree === 'failed' || held.catalogDown;
  return {
    state:
      facts.tree === 'loaded' || facts.tree === 'failed' ? 'ready' : 'waiting',
    categories: [
      {
        categoryId: null,
        name: facts.none,
        taken: taken.has(null),
        closed: false,
      },
      ...(facts.tree === 'loaded' ? facts.roots : []).map(({ id, name }) => ({
        categoryId: id,
        name,
        taken: taken.has(id),
        closed: catalogDown,
      })),
    ],
    catalogDown,
    problem: held.problem,
    failure: held.failure,
  };
}

/**
 * Whether a free text add of `content` is likely to land on a line already held
 * (velista `0170`, target 3): a loaded line, not turned down, carries the same name
 * as the server folds it.
 *
 * A prediction and nothing more. It only decides whether a row is drawn before the
 * server answers, so that a row is not drawn and then taken away. The server's
 * answer always wins (D1).
 */
export function addMayMeetLine(
  lines: readonly Pick<Line, 'content' | 'approvalStatus'>[],
  content: string
): boolean {
  const typed = foldName(content);
  if (typed === '') {
    return false;
  }
  return lines.some(
    (line) =>
      line.approvalStatus !== 'REJECTED' && foldName(line.content) === typed
  );
}

/**
 * Whether a product add is likely to land on a line the list already holds
 * (velista `0185`, decision I): a loaded line, not turned down, holds every product
 * of the add, alone or among others, at any amount. A line above zero is met and the
 * server adds nothing (backend `0260`, A1 and R5); a line kept at zero, hidden or
 * not, is raised where it stands. Neither makes a new line, so no row is drawn
 * before the server answers: a drawn row would only be taken away again.
 *
 * A prediction, as {@link addMayMeetLine} is. The server's answer always wins.
 */
export function addMayMeetProduct(
  lines: readonly Pick<Line, 'itemIds' | 'approvalStatus'>[],
  itemIds: readonly string[]
): boolean {
  if (itemIds.length === 0) {
    return false;
  }
  return lines.some(
    (line) =>
      line.approvalStatus !== 'REJECTED' &&
      itemIds.every((id) => line.itemIds.includes(id))
  );
}

/**
 * A product add the server refused because the list already counts that thing in
 * another unit and the amount does not convert to it, neither by the sizes of the
 * product nor by what one piece on that line weighs (backend `0260`, section 3, and
 * `0299`, section 5.2, `line_unit_differs`). Nothing was written.
 *
 * Mapped from the refusal's `details.line`. `name` is the line's own spelling, or
 * the name of the product that was added when the refusal names none. `unit` is
 * the line's, null when it is missing or not one velista knows.
 */
export interface AddUnitRefusal {
  readonly lineId: string | null;
  readonly name: string;
  readonly unit: LineUnit | null;
}

/**
 * The key of the sentence that says a refusal (velista `0185`, section 4): the
 * unit the list counts the line in, or the one that names no unit when that is not
 * known. `list` reads "This list"; `basket` names the list, as `{{list}}`.
 */
export function addUnitRefusalKey(
  refusal: AddUnitRefusal,
  scope: 'list' | 'basket'
): string {
  return `${scope}.error.addUnitDiffers.${refusal.unit ?? 'unknown'}`;
}
