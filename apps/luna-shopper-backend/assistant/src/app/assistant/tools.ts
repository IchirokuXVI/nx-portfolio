import {
  defaultQuantityOf,
  isLineUnit,
  LINE_ADD_CHOICE_MAX,
  LINE_BATCH_MAX_ITEMS,
  LINE_QUANTITY_MAX,
  LINE_QUANTITY_MIN,
  LINE_UNITS,
  LineApprovalStatus,
  ListResolutionBranch,
  SettlementOutcome,
  UsernamePropagation,
  type AddLineResult,
  type LineSettlementResult,
  type LineUnit,
  type LineView,
} from '@portfolio/luna-shopper/contracts';
import type { ModelToolDeclaration } from '../provider/model-provider';
import { GatewayApiClient, GatewayApiError } from './gateway-api.client';
import type { ChoiceCollector, ListLinkCollector } from './link-and-choices';
import {
  matchByName,
  normalize,
  resolveList,
  type ContextList,
  type ListResolution,
} from './list-resolution';
import type { KnownLine, TurnContext } from './turn-context';

/**
 * The five tools (plan 0039 section 6, plan 0043 section 1), hand written.
 *
 * Backlog 0005 section 2 wants the catalog generated from the gateway's OpenAPI
 * document, and that stays right for an assistant with a wide surface. Five
 * tools is not a wide surface, and a generator plus its tests would dwarf the
 * thing being tested.
 *
 * **The freedom is in the text and the constraint is in the actions** (section
 * 7). There is no sixth thing the bot can do because there is no sixth tool, and
 * an absent capability is a much harder boundary than an instruction. What plan
 * 0039 section 12 excludes is absent from this file rather than discouraged in
 * the prompt, and plan 0043 section 2 reopened exactly one entry on that list:
 * **a line** can now be deleted. Deleting a list, a zone or an account, all zone
 * governance, and approving or rejecting a line are still not here, and that
 * section's table is the argument for why a line is different in kind from every
 * one of them.
 *
 * Two properties every tool here shares:
 *
 * - **It names things the way a person does, with one deliberate exception.**
 *   Arguments are product text and list names, results are shaped for a
 *   sentence, and the ids the client needs are emitted separately, as a link
 *   and as choices (rule A3, plan 0046). The exception is a **line id**, which `query_lists` returns and
 *   the two tools from plan 0043 take back: removing a line and settling one
 *   have to say which line, and a description would be a guess where an id is a
 *   fact. It is bounded rather than trusted — an id is accepted only if this
 *   turn genuinely read it from the gateway (plan 0043, section 3.1), so an
 *   invented one is refused here rather than handed to a `DELETE`.
 * - **It acts through the gateway with the caller's token.** A write the caller
 *   could not make by tapping fails with the ordinary error, which the bot
 *   relays in words.
 */

/** Everything a tool is allowed to reach. Assembled per turn, dropped with it. */
export interface ToolRuntime {
  context: TurnContext;
  api: GatewayApiClient;
  /**
   * The one list this answer may send somebody to, when the turn touches exactly
   * one (plan 0046, section 2.4).
   */
  link: ListLinkCollector;
  /**
   * The answers to a question this turn asked, when it asked one (section 4).
   * Separate from the link on purpose: candidates are lists the turn could not
   * choose between, not lists it touched.
   */
  choices: ChoiceCollector;
  /** The conversation so far as plain text, for branch 2 of list resolution. */
  transcript: string[];
  /**
   * How many entries of the capped transcript the assistant wrote (plan 0225,
   * section 3).
   *
   * `transcript` has no roles, and this is the one fact about them a tool needs:
   * a confirmation answers a question, and with no earlier assistant message
   * there was no question to answer, whatever the model put in `confirmed`.
   */
  priorAssistantTurns: number;
  /** Recorded when a write resolved a list, for section 10's turn record. */
  recordListResolution(branch: ListResolutionBranch): void;
  /**
   * Facts about this call for the turn record (plan 0043, section 6).
   *
   * Kept apart from the result the model sees, and from the arguments, because
   * neither carries what that section asks the record to carry. **A deletion is
   * recorded with the number of lines and the list, never with the line
   * contents**: the count is in the arguments, the contents are in the result,
   * and the list is in neither. **A refusal by this service is recorded
   * separately from a failure**, because "the model tried to delete lines it had
   * not read" and "the gateway said no" are different facts about the prompt,
   * and the first one is the number to watch.
   */
  noteForRecord(fields: { list?: string; refused?: true }): void;
}

export interface AssistantTool {
  declaration: ModelToolDeclaration;
  /**
   * The same tool as a scoped turn sees it, when a scope changes what it can be
   * asked (plan 0046, section 5.2). Defaults to {@link declaration}.
   *
   * A tool declares **per scope** so that an absent parameter is genuinely
   * absent. Narrowing the catalog and leaving the declarations alone left a
   * scoped turn reading a `list` parameter and a description about being told to
   * ask, which is the model being taught the question in the same breath the
   * context tells it there is only one list.
   */
  scopedDeclaration?: ModelToolDeclaration;
  execute(
    args: Record<string, unknown>,
    runtime: ToolRuntime
  ): Promise<unknown>;
}

// ---------------------------------------------------------------------------
// 6.1 upsert_lines (plan 0040, section 7)
// ---------------------------------------------------------------------------

/** How an item's quantity is meant (plan 0040, section 7.2). */
type UpsertMode = 'set' | 'add';

/** One item of an `upsert_lines` call, after its arguments have been read. */
interface UpsertItem {
  product: string;
  mode: UpsertMode;
  /**
   * Absent only for `set`, and it means the caller named no number. That is not
   * the same as one: on a line that already exists it is what makes the call
   * write nothing at all (section 7.2).
   */
  quantity: number | undefined;
  /**
   * What {@link quantity} counts, when they named a weight or a volume (plan
   * 0246, section 5). Absent is pieces or packs.
   */
  unit: LineUnit | undefined;
  /**
   * The one line this item changes, when a name met two or more lines and the
   * person said which one they meant (owner decision 50, plan 0260). Absent,
   * the item finds its line by name as before.
   */
  lineId: string | undefined;
  /**
   * The person asked in words for a new line counted by weight or volume
   * rather than pieces (the owner, 2026-11-18, plan 0260 section 5.1). Read
   * only by {@link freshLine}, and only with a weight or volume {@link unit}:
   * see {@link amountUnitOf}.
   */
  countByAmount: boolean;
  /**
   * Whether the call carried a number. {@link quantity} cannot say it for an
   * `add`, which reads a missing number as one more.
   */
  amountSaid: boolean;
}

/**
 * What a weight or a volume is sent as (plan 0246, section 5). One sentence
 * for both tools, so `upsert_lines` and `settle_lines` cannot disagree.
 *
 * The last two sentences are W1 over section 5, as the owner ruled on
 * 2026-11-17 (plan 0260, section 5.1): a new line from this tool names no
 * product and counts pieces, so {@link freshLine} writes a weight into its
 * name, unless the person asked in words for a line counted by weight
 * (`countByAmount`, the owner, 2026-11-18); a line already on the list is
 * written in its own unit, so a weight goes to a line in grams as grams, and
 * {@link unitMismatch} answers an amount the line cannot count.
 */
const UNIT_PARAMETER = {
  type: 'string',
  enum: [...LINE_UNITS],
  description:
    'What the number counts. GRAM for a weight, MILLILITER for a volume, both as the number of grams or millilitres: 300 g is 300, 1.5 kg is 1500, half a kilo is 500, a litre and a half is 1500. Omit for pieces or packs. A new line that names no product counts pieces unless its item sets countByAmount, so its weight or volume is written into its name ("queso 300 g") and you still send it here the same way. A line already on the list keeps the unit it counts in: send its amount in that unit, and when what they said does not fit it, the result tells you the line\'s unit and nothing is written.',
};

/**
 * What to put on the list, which is the same question in both scopes (plan 0046,
 * section 5.2).
 *
 * Hoisted so the open and the scoped declaration share it by reference. The only
 * thing a scope changes about `upsert_lines` is whether there is a list to name,
 * and two copies of this schema would drift on the first edit to a product's
 * wording.
 */
const upsertItemsParameter = {
  type: 'array',
  minItems: 1,
  maxItems: LINE_BATCH_MAX_ITEMS,
  description: 'Everything they asked for, in the order they said it.',
  items: {
    type: 'object',
    properties: {
      product: {
        type: 'string',
        description:
          "The thing to buy, in this person's own words, without the quantity.",
      },
      quantity: {
        type: 'integer',
        minimum: LINE_QUANTITY_MIN,
        maximum: LINE_QUANTITY_MAX,
        description:
          'How many. Omit when they did not say. With mode "add" it is how many to add, and omitting it means one more.',
      },
      unit: UNIT_PARAMETER,
      countByAmount: {
        type: 'boolean',
        description: `True only when the person asked in words for a new line counted in grams, kilos, millilitres or litres instead of pieces: "add flour and count it in grams", "a line for rice measured by weight, 500 g". Saying a weight is not that request: for "500 g of flour" leave this out, and the weight goes into the name of a line counted in pieces. With it, also send unit, GRAM for a weight or MILLILITER for a volume, even when they said no amount; with no amount the line starts at ${amountOf(defaultQuantityOf('GRAM'), 'GRAM')} or ${amountOf(defaultQuantityOf('MILLILITER'), 'MILLILITER')}. It changes nothing about a line already on the list.`,
      },
      mode: {
        type: 'string',
        enum: ['set', 'add'],
        description:
          '"set" is the default and means the list should end up with this many. Send "add" when they asked for more of something on top of what is already there: "two more", "another", "a couple extra". Never work out the new total yourself.',
      },
      lineId: {
        type: 'string',
        description:
          'The id of the one line to change, only after a result of this tool in this turn handed you several lines that match this product and the person has told you which one they meant. Copy the id exactly from that result. Omit it otherwise.',
      },
    },
    required: ['product'],
  },
};

const upsertLines: AssistantTool = {
  declaration: {
    name: 'upsert_lines',
    description:
      "Put things on one of this person's shopping lists, or change how many of something is on it. Use it whenever they ask for something to be added. Pass every product they named in one call: ten things is one call with ten items, never ten calls. Give each product exactly as they said it, without the quantity. When a product matches two or more lines already on the list, nothing is written for it and you are handed those lines: ask which one they meant, then call this again with lineId set to the id of that line. Only name a list or a zone that appears in the context you were given; if they did not say which list and the context does not make it obvious, call this anyway with no list and you will be told to ask.",
    parameters: {
      type: 'object',
      properties: {
        items: upsertItemsParameter,
        list: {
          type: 'string',
          description:
            'The name of the list, exactly as it appears in the context. Omit when they did not name one. Everything in one call goes on the same list; two lists is two calls.',
        },
        zone: {
          type: 'string',
          description:
            'The name of the zone, when they named one and it narrows which list is meant.',
        },
      },
      required: ['items'],
    },
  },

  /**
   * Scoped, there is no list to name, so there is no `list` and no `zone` (plan
   * 0046, section 5.2).
   *
   * The parameters are the argument. A `list` property says plainly that there is
   * a choice of list to make, and the open description's closing sentence, "call
   * this anyway with no list and you will be told to ask", teaches the question
   * outright. Plan 0044 enforced the scope inside `execute` and the person was
   * asked anyway, because the model asked **instead of** calling the tool and
   * enforcement inside a tool cannot answer a question asked before reaching it.
   */
  scopedDeclaration: {
    name: 'upsert_lines',
    description:
      'Put things on the list this person is looking at, or change how many of something is on it. Use it whenever they ask for something to be added. Pass every product they named in one call: ten things is one call with ten items, never ten calls. Give each product exactly as they said it, without the quantity. When a product matches two or more lines already on the list, nothing is written for it and you are handed those lines: ask which one they meant, then call this again with lineId set to the id of that line. There is one list and it is the one they are looking at. Never ask which list they meant.',
    parameters: {
      type: 'object',
      properties: {
        items: upsertItemsParameter,
      },
      required: ['items'],
    },
  },

  async execute(args, runtime) {
    const items = foldDuplicates(readItems(args['items']));
    if (items.length === 0) {
      return { ok: false, problem: 'no products were given' };
    }

    // One list per call, still (section 7.1). List resolution runs once, so the
    // branch recorded for the turn stays one branch per call and keeps meaning
    // what it meant. "Milk on the flat list and bread on the office list" is two
    // calls, which is correct: they are two decisions about which list, and each
    // deserves its own record and its own chance to ask.
    //
    // On a scoped turn there is nothing to resolve: the list came in the request
    // and `resolveScoped` either returns it or refuses the call outright (plan
    // 0044, section 2.1).
    const scopedList = runtime.context.scopedList;
    if (scopedList !== undefined && namesAnotherList(args, scopedList)) {
      return outOfScope(scopedList);
    }

    const resolution: ListResolution =
      scopedList !== undefined
        ? { branch: ListResolutionBranch.ONLY_LIST, list: scopedList }
        : resolveList({
            named: readString(args['list']),
            zone: readString(args['zone']),
            transcript: runtime.transcript,
            lists: runtime.context.lists,
          });
    runtime.recordListResolution(resolution.branch);

    // Branch 4. A write that guessed is worse than a question, so the turn ends
    // with one and nothing is written. This is the ordinary case for somebody
    // with several lists, and the result says so plainly enough that the model
    // asks rather than apologizes.
    if (resolution.branch === ListResolutionBranch.ASKED) {
      // The candidates are the answers to the question, not lists this turn
      // touched (plan 0046, section 2.4). Sending them to the link collector
      // would guarantee "several lists" on exactly the turn that most needs the
      // person to pick one, and the link would come back null anyway.
      runtime.choices.lists(resolution.candidates);
      return {
        ok: false,
        needsList: true,
        message:
          'Nothing was written. Ask which of these lists they meant, then call this tool again with that name.',
        // The model's own copy, so it can ask the question in words naming
        // real lists. The chips the person taps are the collector's above, and
        // the two are deliberately not the same object: this one is prose the
        // model rewrites, and that one is what comes back as the next turn.
        choices: resolution.candidates.map(describeList),
      };
    }

    const list = resolution.list;

    let lines: LineView[];
    try {
      // One read for the whole call, which is the other half of what folding the
      // duplicates buys: a second write computed against a cache that predates
      // the first is the lost update of section 2, reappearing inside one call.
      lines = await runtime.context.lines(list.listId);
    } catch (error) {
      return refused(error, 'read that list');
    }

    // One slot per item, filled by index rather than appended, so the report
    // comes back in the order the person said things even though the writes are
    // grouped: the new ones go in one request and the rest one at a time.
    const results: (ItemResult | undefined)[] = new Array(items.length);
    let firstFailure: unknown;
    let firstFailureUnit: LineUnit | undefined;
    let wrote = false;

    // Owner decision 50 (plan 0260): a name that two or more lines of the
    // list fit is a question, never a guess, lines at 0 included. The item
    // writes nothing and the model is handed the lines to ask about; the
    // answer comes back as `lineId`, which names exactly one line.
    const planned: {
      item: UpsertItem;
      index: number;
      existing: LineView | undefined;
    }[] = [];
    items.forEach((item, index) => {
      if (item.lineId !== undefined) {
        // A rejected line is no line to choose, as it is no match by name
        // either; and a line the product does not fit is not one of the
        // lines the model was handed, as core's `intoLineId` refuses it.
        const target = lines.find(
          (line) =>
            line.id === item.lineId &&
            line.approvalStatus !== LineApprovalStatus.REJECTED
        );
        if (target === undefined || !fitsName(target, item.product)) {
          runtime.noteForRecord({ refused: true });
          results[index] = notALineOfTheList(
            item.product,
            target === undefined ? 'unknown' : 'other_product'
          );
          return;
        }
        // The line they chose keeps its own name: the product the model
        // passed beside the id only found the lines to choose from. Only a
        // weight or a volume said of it rewrites the amount folded into it.
        planned.push({
          item: {
            ...item,
            product: foldsAmount(item) ? nameOf(target) : target.content,
          },
          index,
          existing: target,
        });
        return;
      }
      const matches = findMatchingLines(lines, item.product);
      const ask = severalMatches(item.product, matches);
      if (ask !== undefined) {
        results[index] = ask;
        return;
      }
      planned.push({
        item,
        index,
        existing: matches[0] ?? findSameProduct(lines, item.product),
      });
    });
    // Two items can reach one line by two roads, one by name and one by its
    // id, and two writes against one read is the lost update the fold of
    // `foldDuplicates` exists to prevent. So they fold again here, once the
    // line of each is known, by the same rule.
    foldOntoLines(planned);

    // Owner's ruling of 2026-11-17 (plan 0260, section 5.1): a line is
    // written in the unit it counts in, and an amount it cannot count is
    // answered, never converted. So is one above the ceiling, which is
    // answered rather than left to a refusal of the whole batch.
    for (let position = 0; position < planned.length; ) {
      const entry = planned[position];
      const answer =
        (entry.existing !== undefined
          ? unitMismatch(entry.existing, entry.item)
          : undefined) ?? overCeiling(entry.existing, entry.item);
      if (answer === undefined) {
        position += 1;
        continue;
      }
      runtime.noteForRecord({ refused: true });
      results[entry.index] = answer;
      planned.splice(position, 1);
    }

    const fresh = planned.filter((entry) => !entry.existing);
    if (fresh.length > 0) {
      try {
        const added = await runtime.api.addLines(
          runtime.context.caller,
          list.listId,
          fresh.map((entry) => freshLine(entry.item))
        );
        wrote = true;
        // The batch answers in request order, which is what lets a line be put
        // back against the item that asked for it.
        //
        // It answers what each item did (plan 0260, section 2). Everything here
        // was resolved as new against a read of the list, so a line met means
        // that read was stale or the person named one thing twice in one
        // sentence. A line already wanted is left as it was, which is what
        // this tool reports for a line it found itself: `unchanged`. A line at
        // zero is raised: `increased`. An answer with no `outcome`, from a core
        // of before that plan during a deploy, is read from `merged`.
        //
        // An item that met two or more lines wrote nothing, because a batch
        // cannot ask which one (the owner, 2026-11-16): the model is handed
        // the lines and told to ask.
        added.forEach((result, position) => {
          runtime.link.list(list);
          const { item, index } = fresh[position];
          const described =
            (result.outcome === 'ALREADY_ON_LIST'
              ? severalMatches(item.product, result.alreadyOnList ?? [])
              : undefined) ?? describeLine(batchAction(result), result.line);
          // A line by weight they named no amount for starts at one step,
          // and the person is told so (the owner, 2026-11-18).
          results[index] =
            described.action === 'added' && startsAtStep(item)
              ? {
                  ...described,
                  note: `They named no amount, so the line starts at ${described.amount}. Say so, and that they can change it.`,
                }
              : described;
        });
      } catch (error) {
        firstFailure = error;
        // A batch refused for one item's unit names that item (plan 0260
        // R7): it carries the line already on the list, and the others were
        // only refused alongside it.
        const index = unitDiffersHelp(error)?.index;
        for (const [position, entry] of fresh.entries()) {
          results[entry.index] =
            typeof index === 'number' && index !== position
              ? {
                  product: entry.item.product,
                  refused: true,
                  reason:
                    'nothing was added, because another item of this call was refused',
                }
              : itemRefused(entry.item.product, error);
        }
      }
    }

    for (const entry of planned) {
      const existing = entry.existing;
      if (!existing) {
        continue;
      }
      const { product, mode, quantity, unit } = entry.item;

      // Naming something already on the list with no number asks for nothing, so
      // nothing is written (section 7.2). The edit this used to send was not
      // harmless: it bumped the version, sent a `LineUpdated`, quietly returned a
      // **rejected** line to `PENDING`, and on an **approved** line refused a
      // caller without `DECIDE` outright. Somebody mentioning milk a second time
      // was told they were not allowed to do something they never meant to do.
      if (mode === 'set' && quantity === undefined) {
        runtime.link.list(list);
        results[entry.index] = describeLine('unchanged', existing);
        continue;
      }

      try {
        const line =
          mode === 'add'
            ? await runtime.api.addLineQuantity(
                runtime.context.caller,
                existing.id,
                quantity ?? 1,
                // The unit the delta was said in, pieces when none was (plan
                // 0246 M8). A line of another unit refuses it, and the tool
                // says so rather than retrying in the line's unit.
                unit ?? 'UNIT'
              )
            : await runtime.api.updateLine(
                runtime.context.caller,
                existing.id,
                lineEdit(existing, entry.item)
              );
        wrote = true;
        runtime.link.list(list);
        results[entry.index] = describeLine(
          mode === 'add' ? 'increased' : 'updated',
          line
        );
      } catch (error) {
        if (firstFailure === undefined) {
          firstFailure = error;
          // What the refused line counts in, so the sentence can name it.
          firstFailureUnit = existing.unit;
        }
        results[entry.index] = itemRefused(product, error, existing.unit);
      }
    }

    // One invalidation for the call rather than one per write, so a later read in
    // the same turn is true and the list was not re-fetched between two writes
    // that were decided together.
    if (wrote) {
      runtime.context.invalidate(list.listId);
    } else if (firstFailure !== undefined) {
      // Nothing was written and something was refused, so the call refused: the
      // API's own localized sentence is the answer, not a per item envelope
      // describing a partial success that did not happen.
      return refused(firstFailure, 'add that to the list', firstFailureUnit);
    }

    return {
      ok: true,
      list: list.listName,
      zone: list.zoneName,
      items: results.filter(
        (result): result is ItemResult => result !== undefined
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// 6.2 query_lists
// ---------------------------------------------------------------------------

const queryLists: AssistantTool = {
  declaration: {
    name: 'query_lists',
    description:
      "Look at what is actually on this person's lists: whether something is on one, how much of it, what is still pending, which list has it. Call it before answering any question about the contents of a list. Never answer such a question from memory. The result names how many lines matched; when it says nothing matched, say that nothing is on the list.",
    parameters: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          description:
            'The thing being asked about. Omit to report on the whole list.',
        },
        list: {
          type: 'string',
          description:
            'The name of one list to look at, exactly as it appears in the context. Omit to look at every list this person can see.',
        },
        zone: {
          type: 'string',
          description:
            'The name of a zone, to narrow which lists are looked at.',
        },
        pendingOnly: {
          type: 'boolean',
          description:
            'True when they asked what is still to buy, rather than what is on the list.',
        },
      },
      required: [],
    },
  },

  /**
   * Scoped, there is one list to look at and it is not chosen (plan 0046,
   * section 5.2).
   *
   * `list` and `zone` are gone for the same reason as on `upsert_lines`: a
   * parameter offering a choice is a statement that there is one to make. What
   * changes here is only the wording of the remaining two, because reading is not
   * the operation a wrong guess damages.
   */
  scopedDeclaration: {
    name: 'query_lists',
    description:
      'Look at what is actually on the list this person is looking at: whether something is on it, how much of it, what is still pending. Call it before answering any question about the contents of the list. Never answer such a question from memory. The result names how many lines matched; when it says nothing matched, say that nothing is on the list.',
    parameters: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          description:
            'The thing being asked about. Omit to report on the whole list.',
        },
        pendingOnly: {
          type: 'boolean',
          description:
            'True when they asked what is still to buy, rather than what is on the list.',
        },
      },
      required: [],
    },
  },

  async execute(args, runtime) {
    const item = readString(args['item']);
    const pendingOnly = args['pendingOnly'] === true;

    // Read only, so unlike a write there is nothing here that a wrong guess
    // would damage: an unmatched name widens the search rather than ending the
    // turn with a question. This is the one tool that should feel instant.
    const named = readString(args['list']);
    const zone = readString(args['zone']);
    const targets = selectLists(runtime.context.lists, named, zone);

    if (targets.length === 0) {
      return {
        ok: true,
        lists: [],
        message: 'This person can see no lists at all.',
      };
    }

    try {
      const lists = [];
      for (const list of targets) {
        const lines = await runtime.context.lines(list.listId);
        const matching = lines.filter(
          (line) =>
            (!item || mentionsProduct(line, item)) &&
            // Wanted, since plan 0047: a line's quantity is the only thing
            // that says whether the household still needs it, and a line at zero
            // is one nobody has to go and get.
            (!pendingOnly || line.quantity > 0)
        );

        runtime.link.list(list);

        lists.push({
          list: list.listName,
          zone: list.zoneName,
          // Named for what it counts (plan 0225, section 1). This used to be
          // `total`, and beside an empty `matches` a "total: 2" was read as two
          // eggs by every model of the evaluation, Haiku included. The name says
          // it is the size of the list, whatever `item` asked for.
          linesOnList: lines.length,
          // What `matches` holds, so a zero sits next to an empty array rather
          // than a two.
          found: matching.length,
          // Reported as found, never derived from a count the model can guess at.
          // Every fact about a line in the reply has to come from this array.
          matches: matching.map((line) => ({
            // The one id the model is given, and the reason this tool is the
            // prerequisite for the two that change a line (plan 0043, section
            // 3.1). It goes back in a tool argument and never into the reply,
            // which the prompt says in those words. Handing it out here is what
            // "the model has to have looked" is made of: an id it did not get
            // from a result in this turn is refused before it reaches a write.
            id: line.id,
            product: line.content,
            quantity: line.quantity,
            // What the number counts, and the two said together, so a 750
            // on a line in grams is never read as 750 pieces (the owner,
            // 2026-11-17, plan 0260 section 5.1).
            unit: unitOf(line),
            amount: amountOf(line.quantity, unitOf(line)),
            approval: line.approvalStatus,
          })),
          // The sentence to say, because a number and an empty array still left
          // the model to compose it, and composing it is where it went wrong.
          ...(matching.length === 0
            ? { message: nothingMatched(item, pendingOnly, lines.length) }
            : {}),
        });
      }

      return { ok: true, item: item ?? null, pendingOnly, lists };
    } catch (error) {
      return refused(error, 'read that list');
    }
  },
};

// ---------------------------------------------------------------------------
// 6.3 rename_me
// ---------------------------------------------------------------------------

/**
 * The three propagation values, in the words a person uses for them.
 *
 * `MATCHING_ZONES` is the default the bot sends, which is what "change the name
 * on zones too" means in practice and is the only one of the three that is safe
 * as a default: somebody who deliberately became "Mamá" in the family zone keeps
 * it, which is exactly the case plan 0018's own comment says the default exists
 * to protect. `ALL_ZONES` would clobber it, and it is sent only when the caller
 * says something that plainly means everywhere.
 */
const SCOPES: Record<string, UsernamePropagation> = {
  everywhere: UsernamePropagation.ALL_ZONES,
  account_only: UsernamePropagation.GLOBAL_ONLY,
  account_and_matching_zones: UsernamePropagation.MATCHING_ZONES,
};

const renameMe: AssistantTool = {
  declaration: {
    name: 'rename_me',
    description:
      "Change this person's own username. It changes what other people see, so tell them what you are about to do and call this only once they have agreed, with confirmed set to true. Before they have agreed, call it with confirmed false to check the change is possible and get the sentence to ask.",
    parameters: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'The new username they asked for.',
        },
        scope: {
          type: 'string',
          enum: Object.keys(SCOPES),
          description:
            'account_and_matching_zones is the default and is right for "change my name": their account, and the groups where they are still called the old name. account_only when they say to leave the groups alone. everywhere only when they plainly mean every group whatever it currently says.',
        },
        confirmed: {
          type: 'boolean',
          description:
            'True only after they have agreed to the exact change in this conversation.',
        },
      },
      required: ['username'],
    },
  },

  async execute(args, runtime) {
    const username = readString(args['username']);
    if (!username) {
      return { ok: false, problem: 'no username was given' };
    }

    const scopeKey = readString(args['scope']) ?? 'account_and_matching_zones';
    const propagation = SCOPES[scopeKey] ?? UsernamePropagation.MATCHING_ZONES;

    // The one line ceremony section 6.3 describes. It is a single reversible
    // call, so this is a sentence and not the multi step gate the destructive
    // operations would need if they were here, which they are not.
    const confirmation = readConfirmation(args, runtime);
    if (confirmation !== 'confirmed') {
      return {
        ok: false,
        needsConfirmation: true,
        wouldChange: describeScope(propagation),
        username,
        message: withUnasked(
          confirmation,
          'Nothing has changed yet. Tell them exactly what will change and ask them to confirm, then call this again with confirmed true.'
        ),
      };
    }

    try {
      // One request. Plan 0018 built the cascade server side, so there is nothing
      // to orchestrate here and nothing that can half succeed.
      const profile = await runtime.api.setUsername(
        runtime.context.caller,
        username,
        propagation
      );
      return {
        ok: true,
        username: profile.username,
        changed: describeScope(propagation),
      };
    } catch (error) {
      // Usernames are global and unique since plan 0018, so this genuinely comes
      // back saying the name is taken. That is an answer the bot relays in words,
      // not an error, and the API already wrote the sentence in their language.
      return refused(error, 'change that name');
    }
  },
};

// ---------------------------------------------------------------------------
// 0043.3 remove_lines
// ---------------------------------------------------------------------------

/**
 * The most lines one call may take off a list (plan 0043, section 3.4).
 *
 * Small enough that a plausible misunderstanding cannot take a whole list with
 * it, and large enough for the way people actually talk: nobody names eleven
 * things to remove in one breath, and somebody who means the whole list is asking
 * for something this tool deliberately cannot do. A call over the cap is refused
 * whole rather than truncated, because a partially executed deletion is the worst
 * outcome available here.
 */
const REMOVE_LINES_MAX = 10;

const removeLines: AssistantTool = {
  declaration: {
    name: 'remove_lines',
    description:
      'Take one or more lines off a shopping list. Use it when they ask for something to come off: "take the olive oil off", "we do not need the rice". It works only with line ids that came back from query_lists in this same turn, so look the list up first and never write an id yourself. Before it removes anything, tell them exactly which things are about to go, by name, and call it with confirmed true only once they have said yes. Everything in one call comes off the same list. It cannot empty a list.',
    parameters: {
      type: 'object',
      properties: {
        lineIds: {
          type: 'array',
          minItems: 1,
          maxItems: REMOVE_LINES_MAX,
          description:
            'The ids of the lines to remove, exactly as query_lists gave them to you in this turn. If two things on the list could be what they meant, do not pick one: ask them which.',
          items: { type: 'string' },
        },
        confirmed: {
          type: 'boolean',
          description:
            'True only after they have agreed, in this conversation, to these exact things being removed.',
        },
      },
      required: ['lineIds'],
    },
  },

  async execute(args, runtime) {
    const ids = readIds(args['lineIds']);

    // There is no "empty the list" (section 3.4). A call with no ids is not a
    // call to delete everything, and the answer names the screen that does it,
    // which is what plan 0039 section 12's last line provides for everything the
    // catalog leaves out.
    if (ids.length === 0) {
      return blocked(
        runtime,
        'Nothing was removed. This takes lines off one at a time and cannot empty a list. If that is what they want, tell them the list settings screen deletes a whole list and asks them to type its name first.'
      );
    }

    if (ids.length > REMOVE_LINES_MAX) {
      return blocked(
        runtime,
        `Nothing was removed. That is more than ${REMOVE_LINES_MAX} lines at once, which is more than this can take off in one call. Ask them which ones they mean and do it a few at a time.`
      );
    }

    // Rule A3 applied to a write (section 3.1). An id that came back from the
    // gateway during this turn exists and the caller can see it; an id the model
    // wrote into a sentence has neither property, and a deletion is the turn
    // least worth being relaxed about it on.
    const resolved: KnownLine[] = [];
    for (const id of ids) {
      const known = runtime.context.knownLine(id);
      if (known === undefined) {
        return blocked(
          runtime,
          'Nothing was removed, because you named a line this turn has not read. Call query_lists first and use the ids it gives you.',
          { notInContext: true }
        );
      }
      resolved.push(known);
    }

    const list = resolved[0].list;
    if (resolved.some((known) => known.list.listId !== list.listId)) {
      return blocked(
        runtime,
        'Nothing was removed. Everything in one call has to come off the same list, so make one call per list.'
      );
    }

    const scopedList = runtime.context.scopedList;
    if (scopedList !== undefined && list.listId !== scopedList.listId) {
      runtime.noteForRecord({ refused: true });
      return outOfScope(scopedList);
    }

    // Section 3.3, and the reason it is one round trip rather than a stored
    // gate: the transcript is the state (plan 0039, section 4), so the question
    // ends the turn and the answer arrives in the next one with nothing kept in
    // between. On a voice turn it is read back, which is the case this matters
    // most in.
    const confirmation = readConfirmation(args, runtime);
    if (confirmation !== 'confirmed') {
      runtime.link.list(list);
      return {
        ok: false,
        needsConfirmation: true,
        list: list.listName,
        count: resolved.length,
        // By their text, and not "those two items": a confirmation of a pronoun
        // is not a confirmation.
        wouldRemove: resolved.map((known) => known.line.content),
        message: withUnasked(
          confirmation,
          'Nothing has been removed yet. Name these to them exactly, ask them to confirm, then call this again with the same ids and confirmed true.'
        ),
      };
    }

    // The list, beside the count the arguments already carry, and nothing about
    // what was on the lines (section 6).
    runtime.noteForRecord({ list: list.listId });

    const removed: string[] = [];
    let failure: unknown;

    for (const known of resolved) {
      try {
        await runtime.api.deleteLine(runtime.context.caller, known.line.id);
        removed.push(known.line.content);
        // Gone, so nothing later in this turn can name it again (plan 0043,
        // section 3.1). There is no second half to this any more: the collector
        // used to need telling as well, because the `query_lists` that found the
        // line a moment ago had emitted a chip for it, and since plan 0046 the
        // only thing a link can be is a list.
        runtime.context.forgetLine(known.line.id);
      } catch (error) {
        failure = error;
        break;
      }
    }

    if (removed.length > 0) {
      runtime.context.invalidate(list.listId);
      // Rule A3, and plan 0043 section 5: the link is the **list** they came
      // off. Since plan 0046 that is the only thing a link can ever be, so the
      // deleted lines cannot be linked to and there is nothing to forget: the
      // list surviving a deletion was the behaviour plan 0043 wanted all along.
      runtime.link.list(list);
    }

    if (failure !== undefined) {
      const { reason } = refused(failure, 'remove that line');
      return {
        ok: false,
        list: list.listName,
        // Exactly what happened. **It never claims a rollback it did not
        // perform** (section 3.5): a wrong sentence about what is on the list is
        // the worst output this feature can produce.
        removed,
        stillThere: resolved
          .slice(removed.length)
          .map((known) => known.line.content),
        reason,
        message:
          removed.length > 0
            ? 'Some of them went and the rest are still on the list. Say exactly that, naming which is which. Nothing was put back.'
            : 'Nothing was removed.',
      };
    }

    return { ok: true, list: list.listName, zone: list.zoneName, removed };
  },
};

// ---------------------------------------------------------------------------
// 0047.4 settle_lines
// ---------------------------------------------------------------------------

/**
 * The same sentence said out loud, mapped onto a settlement (plan 0047, section
 * 2.4).
 *
 * It replaced `set_line_status`, whose subject went with the trip status a zone
 * line no longer carries. The array shape and the resolution rule plan 0043 gave
 * that tool are unaffected and are kept verbatim: ids from this turn or nothing
 * is written, and every line they named goes in one call.
 *
 * The third value is gone with the state machine. "Put the bread back" is a
 * quantity, not an outcome, and nothing here writes one: the person is looking at
 * the screen that has the control on it.
 */
const settleLines: AssistantTool = {
  declaration: {
    name: 'settle_lines',
    description:
      'Record that lines were bought, or that the shop did not have them. It works only with line ids that came back from query_lists in this same turn, so look the list up first and never write an id yourself. Pass every line they mentioned in one call: "we have got the milk and the bread" is one call with two ids. Do not ask them to confirm first, and do not ask afterwards either: they are looking at the screen it changes.',
    parameters: {
      type: 'object',
      properties: {
        lineIds: {
          type: 'array',
          minItems: 1,
          maxItems: LINE_BATCH_MAX_ITEMS,
          description:
            'The ids of the lines to settle, exactly as query_lists gave them to you in this turn.',
          items: { type: 'string' },
        },
        outcome: {
          type: 'string',
          enum: Object.values(SettlementOutcome),
          description:
            'BOUGHT when they have it: "got the milk", "we have got the bread", "that is in the trolley". NOT_AVAILABLE when the shop did not have it: "they had no eggs", "there was none left". These two are not the same thing and must never be swapped: BOUGHT means that errand is done and takes the units off what is still wanted, NOT_AVAILABLE means somebody still has to go somewhere else for it and changes nothing about how many are needed.',
        },
        quantity: {
          type: 'integer',
          minimum: 1,
          description:
            'How many were bought, when they said a number: "I got two of the milk". Leave it out for "we got the milk", which is one, or all of it on a line counted by weight. It has no meaning when the shop did not have it, so do not send it then.',
        },
        unit: UNIT_PARAMETER,
      },
      required: ['lineIds', 'outcome'],
    },
  },

  async execute(args, runtime) {
    const outcome = readOutcome(args['outcome']);
    if (outcome === undefined) {
      return {
        ok: false,
        problem: 'that is not something that can happen to a line',
      };
    }
    const quantity = readQuantity(args['quantity']);
    const unit = readUnit(args['unit']);
    if (quantity !== undefined && outcome === SettlementOutcome.NOT_AVAILABLE) {
      // Refused here rather than passed on, because core refuses it too and the
      // model has plainly misread the two fields for each other.
      return {
        ok: false,
        problem:
          'a line the shop did not have carries no quantity. Say what happened, or say how many they bought, not both',
      };
    }

    const ids = readIds(args['lineIds']);
    if (ids.length === 0) {
      return blocked(
        runtime,
        'Nothing was changed, because no line was named. Call query_lists and use the ids it gives you.'
      );
    }

    // The same rule as the deletion, identical in shape and one level lighter in
    // consequence (section 4): ids from this turn, or nothing is written.
    const resolved: KnownLine[] = [];
    for (const id of ids) {
      const known = runtime.context.knownLine(id);
      if (known === undefined) {
        return blocked(
          runtime,
          'Nothing was changed, because you named a line this turn has not read. Call query_lists first and use the ids it gives you.',
          { notInContext: true }
        );
      }
      resolved.push(known);
    }

    const scopedList = runtime.context.scopedList;
    if (
      scopedList !== undefined &&
      resolved.some((known) => known.list.listId !== scopedList.listId)
    ) {
      runtime.noteForRecord({ refused: true });
      return outOfScope(scopedList);
    }

    // **No confirmation**, and that is a decision rather than an omission: it is
    // visible, it is one tap to put right on the screen they are looking at, and
    // confirming every "got it" is nagging.
    const results: SettleResult[] = [];
    const touched = new Set<string>();
    let firstFailure: unknown;
    let firstFailureUnit: LineUnit | undefined;

    for (const known of resolved) {
      // The unit the person said, or the line's when they said none (plan
      // 0246, section 5). A line counted by weight with no amount said is
      // all of it: "we got the cheese" is the cheese the line asks for.
      const lineUnit = known.line.unit ?? 'UNIT';
      const settledQuantity =
        quantity === undefined &&
        unit === undefined &&
        lineUnit !== 'UNIT' &&
        outcome === SettlementOutcome.BOUGHT
          ? Math.max(known.line.quantity, 1)
          : quantity;
      try {
        const { line, settlement } = await runtime.api.settleLine(
          runtime.context.caller,
          known.line.id,
          outcome,
          unit ?? lineUnit,
          settledQuantity
        );
        touched.add(known.list.listId);
        runtime.link.list(known.list);
        results.push({
          product: line.content,
          // The server's values, reported rather than assumed to be the ones
          // that were asked for: how many it recorded, and how many are still
          // wanted afterwards, which is what makes a partial settle sayable.
          settled: settlement.quantity,
          stillWanted: line.quantity,
          ...(line.unit && line.unit !== 'UNIT' ? { unit: line.unit } : {}),
          ...recordedNoteOf(settledQuantity, settlement),
          list: known.list.listName,
        });
      } catch (error) {
        if (firstFailure === undefined) {
          firstFailure = error;
          firstFailureUnit = lineUnit;
        }
        const { reason } = refused(error, 'that', lineUnit);
        results.push({ product: known.line.content, refused: true, reason });
      }
    }

    for (const listId of touched) {
      runtime.context.invalidate(listId);
    }

    if (touched.size === 0 && firstFailure !== undefined) {
      // Nothing was written and something was refused, so the call refused: the
      // API's own localized sentence is the answer rather than an envelope
      // describing a partial success that did not happen.
      return refused(firstFailure, 'change that', firstFailureUnit);
    }

    if (touched.size > 0) {
      runtime.noteForRecord({ list: [...touched].join(',') });
    }

    return { ok: true, outcome, lines: results };
  },
};

export const ASSISTANT_TOOLS: AssistantTool[] = [
  upsertLines,
  queryLists,
  removeLines,
  settleLines,
  renameMe,
];

/**
 * What a turn scoped to one list may do (plan 0044, section 2.2).
 *
 * `rename_me` is **not here**, and that is the whole point of assembling a
 * catalog per turn rather than filtering inside a tool. Changing your username is
 * not an operation on a list; it is a perfectly good thing to ask the assistant
 * for, and the assistant panel is where you ask it. Somebody speaking into a
 * shopping list's add button has not asked to be renamed, and the one plausible
 * way it fires from there is a misheard sentence, which is the worst possible
 * reason for it to be reachable.
 *
 * **An absent capability is a much harder boundary than an instruction** (plan
 * 0039, section 7), and that argument only holds if the absence is real. A tool
 * that is declared and then refuses is a tool the model can still call and whose
 * refusal it has to be told how to handle.
 *
 * All four of the plan's tools are here now that plan 0043 has built
 * `remove_lines` and the tool plan 0047 turned into `settle_lines`. Both belong
 * on this list for the reason `rename_me` does not: they are operations on a
 * list, and taking something off the list in front of you or saying you have got
 * it is among the likeliest things to be said into that microphone.
 */
export const SCOPED_TOOLS: AssistantTool[] = [
  upsertLines,
  queryLists,
  removeLines,
  settleLines,
];

export const TOOL_DECLARATIONS: ModelToolDeclaration[] = ASSISTANT_TOOLS.map(
  (tool) => tool.declaration
);

export const SCOPED_TOOL_DECLARATIONS: ModelToolDeclaration[] =
  SCOPED_TOOLS.map((tool) => tool.scopedDeclaration ?? tool.declaration);

/** The catalog this turn was given, which is the only place a tool may be found. */
export function catalogFor(scoped: boolean): AssistantTool[] {
  return scoped ? SCOPED_TOOLS : ASSISTANT_TOOLS;
}

export function findTool(
  name: string,
  scoped = false
): AssistantTool | undefined {
  return catalogFor(scoped).find((tool) => tool.declaration.name === name);
}

/**
 * Whether a call named a list that is not the scoped one.
 *
 * Matching is the same {@link matchByName} list resolution uses, so a name that
 * matches the scoped list loosely **is** the scoped list. Strict normalized
 * equality was a second way to fail the promise this backstop exists to keep
 * (plan 0046, section 5.3): a model writing "the shopping list" for a list called
 * "Compra semanal" was told it was out of scope, and then told the person to go
 * and find the other list, which is the very thing a scope is meant to prevent.
 *
 * A call that named nothing is not out of scope: it meant the list on the screen,
 * which is the only one. And a call naming a genuinely different list is still
 * refused, which is the whole job.
 *
 * It survives section 5.2's scoped declarations because a model can still put a
 * `list` key in a call whose schema has no such property.
 */
function namesAnotherList(
  args: Record<string, unknown>,
  scoped: ContextList
): boolean {
  const named = readString(args['list']);

  return (
    named !== null &&
    named !== undefined &&
    named.trim().length > 0 &&
    matchByName([scoped], named).length === 0
  );
}

/**
 * The backstop for a call that named another list (plan 0044, section 2.1).
 *
 * A backstop rather than a normal path: the model is told in the context that
 * there is one list and it is this one, so naming another is already unlikely.
 * It exists because unlikely is not the same as cannot, and a write to the wrong
 * list is exactly the failure a scope was added to prevent.
 */
function outOfScope(scoped: ContextList): unknown {
  return {
    ok: false,
    outOfScope: true,
    message: `Nothing was written. This person is looking at "${scoped.listName}" and that is the only list you can change right now. Tell them where the other list lives instead of trying again.`,
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** What one item of an `upsert_lines` call ended up doing. */
interface ItemResult {
  product: string;
  action?: 'added' | 'updated' | 'increased' | 'unchanged';
  quantity?: number;
  /** What `quantity` counts, when it is not pieces (plan 0246). */
  unit?: LineUnit;
  /** `quantity` with its unit, "750 g" (the owner, 2026-11-17). */
  amount?: string;
  awaitingApproval?: boolean;
  refused?: true;
  reason?: string;
  /** The line that already holds this product in another unit (plan 0260). */
  onList?: MetLine;
  /**
   * The lines this item met when it met two or more, and nothing was added
   * (the owner, 2026-11-16).
   */
  matches?: MetLine[];
  /** What to do instead, said to the model in plain words (plan 0260). */
  instead?: string;
  /** Something to tell the person about a write that happened. */
  note?: string;
}

/**
 * The line a refused add met (plan 0260, `line_unit_differs`), described the
 * way `query_lists` describes a match: the id goes back in a tool argument
 * and never into the reply.
 */
interface MetLine {
  id: string;
  product: string;
  quantity: number;
  unit: LineUnit;
  /** The quantity with its unit, "750 g" (the owner, 2026-11-17). */
  amount: string;
}

/**
 * The line of `details.line` on a `line_unit_differs` an add answered, read
 * from `unknown` (rule D4), and the instruction that goes with it. Undefined
 * for any other error, and for a merge's refusal, which carries no details.
 */
function unitDiffersHelp(
  error: unknown
): { onList: MetLine; instead: string; index: number | null } | undefined {
  if (
    !(error instanceof GatewayApiError) ||
    error.code !== 'line_unit_differs' ||
    typeof error.details !== 'object' ||
    error.details === null
  ) {
    return undefined;
  }
  const details = error.details as Record<string, unknown>;
  const line =
    typeof details['line'] === 'object' && details['line'] !== null
      ? (details['line'] as Record<string, unknown>)
      : undefined;
  const unit = line?.['unit'];
  if (
    line === undefined ||
    typeof line['lineId'] !== 'string' ||
    typeof line['content'] !== 'string' ||
    typeof line['quantity'] !== 'number' ||
    (unit !== 'UNIT' && unit !== 'GRAM' && unit !== 'MILLILITER')
  ) {
    return undefined;
  }
  const product = line['content'];
  const words = UNIT_WORDS[unit];
  return {
    onList: {
      id: line['lineId'],
      product,
      quantity: line['quantity'],
      unit,
      amount: amountOf(line['quantity'], unit),
    },
    instead: `"${product}" is already on the list and counts in ${words}. Do not add it again. Change the amount on that line instead: call upsert_lines with "${product}" and the amount in ${words}.`,
    index: typeof details['index'] === 'number' ? details['index'] : null,
  };
}

/**
 * What a line says after the write, reported rather than computed.
 *
 * `quantity` is the server's number in every case, including `added_to`, which is
 * the point of the quantity route: the bot says five because the server said
 * five, not because it decided five (plan 0040, section 2).
 */
function describeLine(
  action: NonNullable<ItemResult['action']>,
  line: LineView
): ItemResult {
  return {
    product: line.content,
    action,
    quantity: line.quantity,
    // Grams or millilitres, so the model says "750 g" and not "750" (plan
    // 0246, section 5). Absent for pieces, as every line before that plan.
    ...(line.unit && line.unit !== 'UNIT' ? { unit: line.unit } : {}),
    // And the number with its unit, which cannot be read as pieces (the
    // owner, 2026-11-17).
    amount: amountOf(line.quantity, unitOf(line)),
    // Plan 0037: a list may hold new lines pending somebody's approval, and the
    // person who asked deserves to be told their milk is waiting rather than to
    // find out in the shop.
    awaitingApproval: line.approvalStatus === LineApprovalStatus.PENDING,
  };
}

/**
 * An item that two or more lines of the list fit, and that wrote nothing (the
 * owner, 2026-11-16, decision 50), as the model can act on it: these lines
 * match, ask which one, then name it with `lineId`. Undefined for fewer than
 * two lines.
 *
 * Both halves of `upsert_lines` reach it: the lines this tool found by name
 * before writing, and the `alreadyOnList` of a batch slot core answered
 * `ALREADY_ON_LIST` with two or more lines, because a batch cannot ask.
 */
function severalMatches(
  product: string,
  lines: readonly LineView[]
): ItemResult | undefined {
  if (lines.length < 2) {
    return undefined;
  }
  return {
    product,
    refused: true,
    reason:
      `nothing was written, because ${lines.length} lines on the list match it` +
      (lines.length > LINE_ADD_CHOICE_MAX
        ? ` (showing ${LINE_ADD_CHOICE_MAX} of ${lines.length})`
        : ''),
    matches: lines.slice(0, LINE_ADD_CHOICE_MAX).map(metLine),
    instead: `Do not guess which line "${product}" means. Ask the person which of these lines they meant, naming each by its name and its amount and never by its id. When they answer, call upsert_lines again with this product, the amount they want if they said one, and lineId set to the id of the line they chose. An id is good for this turn only, so if they answer in a later message, call upsert_lines once without lineId to get these lines again and then once with it.`,
  };
}

/**
 * An item whose `lineId` names no line it may write (decision 50): a stale or
 * invented id, a rejected line (`unknown`), or a line the product does not fit
 * (`other_product`). Nothing is written for it, and the model is told how to
 * get a real one rather than handed an exception.
 */
function notALineOfTheList(
  product: string,
  why: 'unknown' | 'other_product'
): ItemResult {
  return {
    product,
    refused: true,
    reason:
      why === 'unknown'
        ? 'nothing was written, because lineId is not a line of this list'
        : `nothing was written, because the line lineId names does not match "${product}"`,
    instead:
      'Never write an id yourself. Call upsert_lines again without lineId: if several lines match, the result gives you their ids, and you pass one of those.',
  };
}

/**
 * What one slot of a batch add did, as the person is told it (plan 0260,
 * section 5): `CREATED` is `added`, `RAISED` is `increased` and
 * `ALREADY_ON_LIST` is `unchanged`. A slot with no `outcome`, from a core of
 * before that plan, is read from `merged`.
 */
function batchAction(
  result: Pick<AddLineResult, 'merged'> &
    Partial<Pick<AddLineResult, 'outcome'>>
): 'added' | 'increased' | 'unchanged' {
  switch (result.outcome) {
    case 'CREATED':
      return 'added';
    case 'RAISED':
      return 'increased';
    case 'ALREADY_ON_LIST':
      return 'unchanged';
    default:
      return result.merged ? 'increased' : 'added';
  }
}

function itemRefused(
  product: string,
  error: unknown,
  lineUnit?: LineUnit
): ItemResult {
  const { reason, onList, instead } = refused(error, 'that', lineUnit);
  return {
    product,
    refused: true,
    reason,
    ...(onList !== undefined ? { onList, instead } : {}),
  };
}

/** How a weight or a volume is written into the name of a free text line. */
const UNIT_SYMBOLS: Record<Exclude<LineUnit, 'UNIT'>, string> = {
  GRAM: 'g',
  MILLILITER: 'ml',
};

/**
 * The batch item of a new line (plan 0246, W1 and section 9).
 *
 * Every line this tool creates is free text: it names no product. This tool
 * creates it in pieces, as plan 0246 section 9 states, so a weight or a volume
 * the person said is folded into the name and sent with no unit and no
 * quantity: "300 g of cheese" is a line called "queso 300 g" at one.
 *
 * The one exception is the owner's ruling of 2026-11-18 (plan 0260, section
 * 5.1): when the person asked in words for a line counted by weight or volume
 * ({@link amountUnitOf}), the line is created in GRAM or MILLILITER with the
 * amount in base units and its name left alone, or at
 * {@link defaultQuantityOf} that unit when they named no amount. The gateway
 * takes either unit on a free text line since PR #1002.
 */
function freshLine(item: UpsertItem): {
  content: string;
  quantity?: number;
  unit?: LineUnit;
} {
  const byAmount = amountUnitOf(item);
  if (byAmount !== undefined) {
    return {
      content: item.product,
      quantity:
        item.amountSaid && item.quantity !== undefined
          ? item.quantity
          : defaultQuantityOf(byAmount),
      unit: byAmount,
    };
  }
  if (item.unit !== undefined && item.unit !== 'UNIT') {
    return {
      content:
        item.quantity !== undefined
          ? `${item.product} ${item.quantity} ${UNIT_SYMBOLS[item.unit]}`
          : item.product,
    };
  }
  return {
    content: item.product,
    ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
  };
}

/**
 * The edit a `set` sends to a line already on the list (plan 0246, W1 and
 * section 5).
 *
 * A line with products counts in a unit they offer, so the unit is sent beside
 * its quantity, and only beside one: the gateway refuses a unit change with no
 * amount to start from. A free text line is written in its own unit (the
 * owner, 2026-11-17, plan 0260 section 5.1): a weight said of a line in grams
 * is its quantity in grams, with the unit. Only a free text line in pieces
 * takes a weight or a volume into its name, the way {@link freshLine} writes
 * a new one: "pon 300 g de queso" over "queso" is "queso 300 g" at one, and
 * no unit is sent. An amount in another unit never reaches here: it is
 * answered by {@link unitMismatch}.
 */
function lineEdit(
  line: LineView,
  item: UpsertItem
): { content: string; quantity?: number; unit?: LineUnit } {
  if (foldsIntoName(line, item)) {
    // `countByAmount` shapes a new line only (the owner, 2026-11-18).
    return item.quantity !== undefined
      ? { ...freshLine({ ...item, countByAmount: false }), quantity: 1 }
      : { content: item.product };
  }
  return {
    content: item.product,
    quantity: item.quantity,
    ...(item.unit !== undefined && item.quantity !== undefined
      ? { unit: item.unit }
      : {}),
  };
}

/** A line that names no product and follows no group (W1). */
function isFreeText(line: LineView): boolean {
  return line.itemIds.length === 0 && line.productGroupId === null;
}

/** What a line counts in, pieces for a line of before plan 0246. */
function unitOf(line: Pick<LineView, 'unit'>): LineUnit {
  return line.unit ?? 'UNIT';
}

/**
 * Whether an item writes its weight or volume into the name of the line it
 * sets: a free text line in pieces, and only that (plan 0246 W1, and the
 * owner, 2026-11-17).
 */
function foldsIntoName(line: LineView, item: UpsertItem): boolean {
  return (
    isFreeText(line) &&
    unitOf(line) === 'UNIT' &&
    item.unit !== undefined &&
    item.unit !== 'UNIT'
  );
}

/**
 * The answer to a `set` whose amount the line it lands on does not count in
 * (the owner, 2026-11-17, plan 0260 section 5.1), or undefined when the
 * amount fits.
 *
 * A plain count on a line in grams or millilitres would be stored as that
 * many grams, so it is not written. On a free text line so is any other unit
 * than its own, except a weight or a volume on a line in pieces, which
 * {@link lineEdit} folds into the name. On a line with products a weight or
 * a volume is a unit change the gateway checks against what the products are
 * sold in, as plan 0246 section 5 built it, and it is left to the gateway.
 *
 * The answer is the one a delta of another unit already gets from
 * {@link refused}, with the line beside it so the model can say its amount.
 */
function unitMismatch(
  line: LineView,
  item: UpsertItem
): ItemResult | undefined {
  if (item.mode !== 'set' || item.quantity === undefined) {
    return undefined;
  }
  const own = unitOf(line);
  const said = item.unit ?? 'UNIT';
  if (own === said || foldsIntoName(line, item)) {
    return undefined;
  }
  if (!isFreeText(line) && said !== 'UNIT') {
    return undefined;
  }
  const words = UNIT_WORDS[own];
  const how =
    own === 'UNIT'
      ? 'that number with no unit'
      : `that number of ${words} with unit ${own}`;
  return {
    product: item.product,
    refused: true,
    reason: `that line counts in ${words}; say the amount in ${words} or change the line`,
    onList: metLine(line),
    instead: `Nothing was written. "${line.content}" counts in ${words} and holds ${amountOf(line.quantity, own)}. Ask the person how much they want in ${words}, then call upsert_lines again with ${how}. Never turn a count into ${words}, or ${words} into another unit, yourself.`,
  };
}

/**
 * The answer to an amount above {@link LINE_QUANTITY_MAX} in the unit it is
 * written in, or undefined when it fits. Core refuses such a number too; this
 * answers it per item, in words the model can say, instead of a refusal of
 * the whole batch. An amount folded into a name is no quantity and is not
 * asked. A raise is asked against the line as this call read it.
 */
function overCeiling(
  line: LineView | undefined,
  item: UpsertItem
): ItemResult | undefined {
  if (item.quantity === undefined) {
    return undefined;
  }
  if (line === undefined) {
    if (freshLine(item).quantity === undefined) {
      return undefined;
    }
  } else if (item.mode === 'set' && foldsIntoName(line, item)) {
    return undefined;
  }
  // The unit the number is written in: the line's, as {@link unitMismatch}
  // left only amounts it counts, or the new unit of a product line's change.
  const unit = item.unit ?? 'UNIT';
  const total =
    line !== undefined && item.mode === 'add' && unitOf(line) === unit
      ? line.quantity + item.quantity
      : item.quantity;
  if (total <= LINE_QUANTITY_MAX) {
    return undefined;
  }
  return {
    product: item.product,
    refused: true,
    reason: `nothing was written, because the line would hold ${amountOf(total, unit)} and a line holds at most ${amountOf(LINE_QUANTITY_MAX, unit)}`,
    instead: `Tell the person a line holds at most ${amountOf(LINE_QUANTITY_MAX, unit)}, and ask for a smaller amount.`,
  };
}

/**
 * A line's amount with its unit, as the model reads it beside the number:
 * "750 g", "1500 ml", "3 pieces". Stated with the number so that a 750 on a
 * line in grams is never read as 750 pieces (the owner, 2026-11-17).
 */
function amountOf(quantity: number, unit: LineUnit): string {
  switch (unit) {
    case 'GRAM':
      return `${quantity} g`;
    case 'MILLILITER':
      return `${quantity} ml`;
    default:
      return quantity === 1 ? '1 piece' : `${quantity} pieces`;
  }
}

/** A line as a refusal or a question hands it to the model. */
function metLine(line: LineView): MetLine {
  return {
    id: line.id,
    product: line.content,
    quantity: line.quantity,
    unit: unitOf(line),
    amount: amountOf(line.quantity, unitOf(line)),
  };
}

/**
 * The amount {@link freshLine} writes at the end of a name, exactly: a space,
 * an integer, a space and `g` or `ml`. Nothing looser, so "pack 6" or "vitamin
 * b 12" keep their whole names.
 */
const FOLDED_AMOUNT = / \d+ (?:g|ml)$/;

/** A unit the model named, or undefined (plan 0246, section 5). */
function readUnit(value: unknown): LineUnit | undefined {
  return isLineUnit(value) && value !== 'UNIT' ? value : undefined;
}

/** How a unit is said in a tool result, for the sentence of a refusal. */
const UNIT_WORDS: Record<LineUnit, string> = {
  UNIT: 'pieces',
  GRAM: 'grams',
  MILLILITER: 'millilitres',
};

/** The items of a call, dropping anything that does not name a product. */
function readItems(value: unknown): UpsertItem[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const items: UpsertItem[] = [];
  for (const entry of value) {
    const bag = (entry ?? {}) as Record<string, unknown>;
    const product = readString(bag['product']);
    if (!product) {
      continue;
    }
    const mode: UpsertMode = bag['mode'] === 'add' ? 'add' : 'set';
    const quantity = readQuantity(bag['quantity']);
    // "Another" carries no number, and for an addition that means one more. For
    // `set` the absence is meaningful and is kept.
    items.push({
      product,
      mode,
      quantity: mode === 'add' ? (quantity ?? 1) : quantity,
      unit: readUnit(bag['unit']),
      lineId: readString(bag['lineId']),
      // Only a JSON true, as every flag of these tools.
      countByAmount: bag['countByAmount'] === true,
      amountSaid: quantity !== undefined,
    });
  }
  return items;
}

/**
 * Two items naming the same product become one (plan 0040, section 7.3).
 *
 * The lines are read once for the whole call, so a second write would otherwise
 * be computed against a cache that predates the first, which is the lost update
 * of section 2 reappearing inside a single tool call.
 *
 * Folded in the order they were said, so a later instruction refines an earlier
 * one: a `set` with a number supersedes everything before it, an `add` sums onto
 * whatever the fold is holding, and a `set` with no number asks for nothing
 * beyond what its neighbours already ask for and drops out.
 */
function foldDuplicates(items: UpsertItem[]): UpsertItem[] {
  const folded: UpsertItem[] = [];
  const at = new Map<string, number>();

  for (const item of items) {
    // Two amounts in two units are not summed (plan 0246): "a kilo of
    // apples and two apples" stays two items, and the list decides.
    // Two items that name two lines are two items however alike their names
    // are (decision 50): "the first milk to two, the second to three".
    const key = `${normalize(item.product)}\u0000${item.unit ?? 'UNIT'}\u0000${item.lineId ?? ''}`;
    const index = at.get(key);
    if (index === undefined) {
      at.set(key, folded.length);
      folded.push({ ...item });
      continue;
    }
    folded[index] = foldItem(folded[index], item);
  }

  return folded;
}

/**
 * One item folded onto the one held before it, by the rule of
 * {@link foldDuplicates}: a `set` with a number supersedes, an `add` sums, and
 * a `set` with no number leaves what is held.
 */
function foldItem(held: UpsertItem, item: UpsertItem): UpsertItem {
  // Asked once for a line by weight is asked for the line (2026-11-18).
  const countByAmount = held.countByAmount || item.countByAmount;
  if (item.mode === 'set') {
    return item.quantity !== undefined
      ? { ...item, countByAmount }
      : { ...held, countByAmount };
  }
  if (held.mode === 'set' && held.quantity !== undefined) {
    return {
      ...held,
      quantity: held.quantity + (item.quantity ?? 1),
      countByAmount,
    };
  }
  return {
    product: held.product,
    mode: 'add',
    quantity:
      (held.mode === 'add' ? (held.quantity ?? 1) : 0) + (item.quantity ?? 1),
    unit: held.unit,
    lineId: held.lineId,
    countByAmount,
    amountSaid: held.amountSaid || item.amountSaid,
  };
}

/**
 * The planned items of a call folded once more, by the line each one lands on
 * (decision 50): an item found by name and an item that named the same line by
 * its id are one write, as two items of one name are. Units stay apart as
 * {@link foldDuplicates} keeps them. The folded item keeps the slot of the
 * first, so the report holds one result for the line. In place.
 */
function foldOntoLines(
  planned: { item: UpsertItem; index: number; existing: LineView | undefined }[]
): void {
  const at = new Map<string, number>();
  for (let position = 0; position < planned.length; ) {
    const entry = planned[position];
    if (entry.existing === undefined) {
      position += 1;
      continue;
    }
    const key = `${entry.existing.id}\u0000${entry.item.unit ?? 'UNIT'}`;
    const held = at.get(key);
    if (held === undefined) {
      at.set(key, position);
      position += 1;
      continue;
    }
    planned[held] = {
      ...planned[held],
      item: foldItem(planned[held].item, entry.item),
    };
    planned.splice(position, 1);
  }
}

function describeList(list: ContextList): { list: string; zone: string } {
  return { list: list.listName, zone: list.zoneName };
}

function describeScope(propagation: UsernamePropagation): string {
  switch (propagation) {
    case UsernamePropagation.ALL_ZONES:
      return 'their account name, and their name in every group whatever it currently says';
    case UsernamePropagation.GLOBAL_ONLY:
      return 'their account name only; every group keeps the name it has';
    default:
      return 'their account name, and their name in the groups where it still matches the old one';
  }
}

/**
 * The sentence a settle result carries when the gateway rounded a weighed buy
 * up to whole packs (plan 0259, section 2.4): "recorded 1500 g, 2 packs of
 * 750 g". Nothing when the amount recorded is the one asked for, or when no
 * amount was asked.
 */
export function recordedNoteOf(
  asked: number | undefined,
  settlement: Pick<
    LineSettlementResult['settlement'],
    'quantity' | 'unit' | 'paidFor' | 'outcome'
  >
): { recorded?: string } {
  if (
    asked === undefined ||
    settlement.outcome !== SettlementOutcome.BOUGHT ||
    settlement.quantity === asked ||
    settlement.unit === 'UNIT' ||
    settlement.paidFor <= 0 ||
    settlement.quantity % settlement.paidFor !== 0
  ) {
    return {};
  }
  const symbol = settlement.unit === 'GRAM' ? 'g' : 'ml';
  const packs = settlement.quantity / settlement.paidFor;
  return {
    recorded: `recorded ${settlement.quantity} ${symbol}, ${packs} ${
      packs === 1 ? 'pack' : 'packs'
    } of ${settlement.paidFor} ${symbol}`,
  };
}

/** What one line of a `settle_lines` call ended up saying. */
interface SettleResult {
  product: string;
  /** Units recorded, and 0 when the shop did not have it. */
  settled?: number;
  /** What the line still asks for afterwards, which a partial settle leaves. */
  stillWanted?: number;
  /** What both numbers count, when it is not pieces (plan 0246). */
  unit?: LineUnit;
  /**
   * Said when the server recorded more than was asked, because what served a
   * weighed line comes in whole packs (plan 0259, section 2.4).
   */
  recorded?: string;
  list?: string;
  refused?: true;
  reason?: string;
}

/**
 * A call this service refused, before anything reached the gateway (plan 0043,
 * section 6).
 *
 * Recorded as a refusal rather than as a failure, because "the model tried to
 * delete lines it had not read" and "the gateway said no" are different facts
 * about the prompt, and the first one is the number to watch. The model is told
 * plainly enough that its next move is the tool call that would have made the
 * request legal, rather than an apology.
 */
function blocked(
  runtime: ToolRuntime,
  message: string,
  extra: Record<string, unknown> = {}
): unknown {
  runtime.noteForRecord({ refused: true });
  return { ok: false, blocked: true, ...extra, message };
}

/**
 * Whether a call that asks for consent may count as having it (plan 0225,
 * section 3).
 *
 * `unasked` is `confirmed: true` on a conversation in which the assistant has
 * not said anything yet. The evaluation saw one Haiku run send exactly that on
 * the first message, and a name changed with no question. A confirmation is an
 * answer, so with no earlier assistant message it is not one, whatever the
 * model decided the flag means. The cost is one extra turn for somebody who
 * says "yes, I confirm" in the same breath as the request.
 *
 * The `unasked` case is recorded as refused, because a write the model tried
 * without the question is the number plan 0043 section 6 says to watch.
 */
function readConfirmation(
  args: Record<string, unknown>,
  runtime: ToolRuntime
): 'confirmed' | 'unconfirmed' | 'unasked' {
  if (args['confirmed'] !== true) {
    return 'unconfirmed';
  }
  if (runtime.priorAssistantTurns === 0) {
    runtime.noteForRecord({ refused: true });
    return 'unasked';
  }
  return 'confirmed';
}

/**
 * The sentence for a list whose `matches` came back empty. `pendingOnly` also
 * drops lines at zero, so with it an empty result is neither an empty list nor
 * a product missing from it: the lines may all be bought (plan 0225, section 1).
 */
function nothingMatched(
  item: string | undefined,
  pendingOnly: boolean,
  linesOnList: number
): string {
  if (item) {
    const said = pendingOnly
      ? `Nothing still to buy on this list matches "${item}".`
      : `Nothing on this list matches "${item}".`;
    return `${said} Say so; do not use linesOnList as a count of anything.`;
  }
  // With no item and no pendingOnly nothing is filtered out, so an empty
  // result there is always an empty list.
  return pendingOnly && linesOnList > 0
    ? 'Nothing on this list is still to buy.'
    : 'This list is empty.';
}

/** The ask message, with the reason the flag did not count when that was it. */
function withUnasked(
  confirmation: 'unconfirmed' | 'unasked',
  message: string
): string {
  return confirmation === 'unasked'
    ? `${message} You have not asked yet in this conversation, so this does not count as confirmed. Ask first.`
    : message;
}

/** The ids of a call, in the order given, without the repeats. */
function readIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  for (const entry of value) {
    const id = readString(entry);
    if (id !== undefined && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * The outcome asked for, or `undefined` for anything that is not one of the two.
 *
 * Matched against the enum rather than lowercased and mapped, because the two
 * values are what the tool schema offers and what the gateway takes, and a
 * spelling this does not recognize is a call that should fail here rather than
 * be turned into whichever of the two looks closest.
 */
function readOutcome(value: unknown): SettlementOutcome | undefined {
  const wanted = readString(value);
  return Object.values(SettlementOutcome).find((outcome) => outcome === wanted);
}

/** Lists to read: the named one, else the named zone's, else all of them. */
function selectLists(
  lists: ContextList[],
  named: string | undefined,
  zone: string | undefined
): ContextList[] {
  const inZone = zone
    ? lists.filter(
        (list) =>
          normalize(list.zoneName) === normalize(zone) ||
          normalize(list.zoneName).includes(normalize(zone))
      )
    : lists;
  const scoped = inZone.length > 0 ? inZone : lists;

  if (!named) {
    return scoped;
  }
  const byName = scoped.filter(
    (list) =>
      normalize(list.listName) === normalize(named) ||
      normalize(list.listName).includes(normalize(named))
  );
  return byName.length > 0 ? byName : scoped;
}

/**
 * The same product already on the list, matched the way a person would.
 *
 * A whole name first. Then a free text line under the name with the amount
 * {@link freshLine} folded into it taken off, so "make the cheese 500 g" finds
 * "queso 300 g" and renames it rather than adding "queso 500 g" beside it
 * (plan 0246, W1).
 */
function findSameProduct(
  lines: LineView[],
  product: string
): LineView | undefined {
  const wanted = normalize(product);
  return (
    lines.find((line) => normalize(line.content) === wanted) ??
    lines.find((line) => fitsFoldedName(line, wanted))
  );
}

/**
 * Every line of the list that the name fits, in list order (decision 50, plan
 * 0260), in the two tiers {@link findSameProduct} reads: the lines of the
 * whole name, or when there is none, the free text lines under the name with
 * their folded amount taken off. A whole name still wins over a folded one, as
 * plan 0246 W1 made it. Lines at 0 count, as core counts them; rejected lines
 * do not, because the household already said no to them and core never meets
 * one either.
 */
function findMatchingLines(lines: LineView[], product: string): LineView[] {
  const wanted = normalize(product);
  const open = lines.filter(
    (line) => line.approvalStatus !== LineApprovalStatus.REJECTED
  );
  const whole = open.filter((line) => normalize(line.content) === wanted);
  return whole.length > 0
    ? whole
    : open.filter((line) => fitsFoldedName(line, wanted));
}

/** A free text line whose name, its folded amount taken off, is `wanted`. */
function fitsFoldedName(line: LineView, wanted: string): boolean {
  return (
    isFreeText(line) &&
    FOLDED_AMOUNT.test(line.content) &&
    normalize(line.content.replace(FOLDED_AMOUNT, '')) === wanted
  );
}

/**
 * Whether the product fits the line in either tier of
 * {@link findMatchingLines}, which is what a `lineId` must name (decision 50):
 * one of the lines the model could have been handed for that product.
 */
function fitsName(line: LineView, product: string): boolean {
  const wanted = normalize(product);
  return normalize(line.content) === wanted || fitsFoldedName(line, wanted);
}

/**
 * An item that writes its amount into the name of a free text line: a weight
 * or a volume with a number, as {@link lineEdit} folds it. Any other item
 * leaves the name of the line it changes as it is.
 */
function foldsAmount(item: UpsertItem): boolean {
  return (
    item.unit !== undefined &&
    item.unit !== 'UNIT' &&
    item.quantity !== undefined
  );
}

/**
 * The unit a new line is created in when the person asked in words for a line
 * counted by weight or volume (the owner, 2026-11-18, plan 0260 section 5.1),
 * or undefined for a line in pieces.
 *
 * The flag alone is not enough: it needs the dimension, a weight or volume
 * `unit`, because "count it by amount" does not say grams or millilitres and
 * this tool never guesses one. A flag with a number and no unit, or with no
 * unit at all, is read as no flag.
 */
function amountUnitOf(item: UpsertItem): 'GRAM' | 'MILLILITER' | undefined {
  return item.countByAmount && item.unit !== undefined && item.unit !== 'UNIT'
    ? item.unit
    : undefined;
}

/** A new line by weight or volume whose amount nobody named. */
function startsAtStep(item: UpsertItem): boolean {
  return amountUnitOf(item) !== undefined && !item.amountSaid;
}

/**
 * The name of a line as an item states it: a free text line's own name with
 * the amount {@link freshLine} folded into it taken off, so an edit through
 * {@link lineEdit} writes the new amount in its place.
 */
function nameOf(line: LineView): string {
  return isFreeText(line) && FOLDED_AMOUNT.test(line.content)
    ? line.content.replace(FOLDED_AMOUNT, '')
    : line.content;
}

function mentionsProduct(line: LineView, item: string): boolean {
  const content = normalize(line.content);
  const wanted = normalize(item);
  return (
    wanted.length > 0 && (content.includes(wanted) || wanted.includes(content))
  );
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined;
}

/**
 * A count a tool argument carries, or `undefined` when it carries none.
 *
 * Shared by `upsert_lines` and `settle_lines`. Anything that is not a number at
 * least one is dropped rather than refused, and the caller then uses its own
 * default: a model that answered "a couple" has still said the thing was bought,
 * and losing the count is a smaller error than losing the purchase.
 */
function readQuantity(value: unknown): number | undefined {
  const quantity = typeof value === 'number' ? Math.round(value) : Number.NaN;
  return Number.isFinite(quantity) && quantity >= 1 ? quantity : undefined;
}

/**
 * Turns a refusal from the API into something the model can say.
 *
 * The API's own localized `message` is passed through rather than replaced: "that
 * name is taken" is a sentence the platform already writes, in the caller's
 * language, and writing it a second time here would be a second translation of
 * one fact. Rule A1's payoff is exactly this — the blast radius of a misread
 * sentence is the blast radius of a mistaken tap, and the error is the same one.
 */
function refused(
  error: unknown,
  attempted: string,
  lineUnit?: LineUnit
): {
  ok: false;
  refused: true;
  attempted: string;
  reason: string;
  onList?: MetLine;
  instead?: string;
} {
  // An add met the product on a line of another unit (plan 0260). The
  // owner, 2026-11-12: the answer helps to fix it, so it hands the model the
  // line already on the list and says to change the amount there.
  const help = unitDiffersHelp(error);
  if (help !== undefined && error instanceof GatewayApiError) {
    return {
      ok: false,
      refused: true,
      attempted,
      reason: error.apiMessage ?? help.instead,
      onList: help.onList,
      instead: help.instead,
    };
  }
  // A delta or a settle in another unit than the line's (plan 0246, section
  // 5): said as what to do next, and never retried in the line's unit.
  if (
    error instanceof GatewayApiError &&
    error.code === 'line_unit_mismatch' &&
    lineUnit !== undefined
  ) {
    const words = UNIT_WORDS[lineUnit];
    return {
      ok: false,
      refused: true,
      attempted,
      reason: `that line counts in ${words}; say the amount in ${words} or change the line`,
    };
  }
  if (error instanceof GatewayApiError) {
    return {
      ok: false,
      refused: true,
      attempted,
      reason:
        error.apiMessage ??
        (error.status === 403
          ? 'they are not allowed to do that'
          : `the app answered ${error.status}`),
    };
  }
  return {
    ok: false,
    refused: true,
    attempted,
    reason: 'the app could not be reached',
  };
}
