import type { AddLineOptions, Line } from '@portfolio/velista/models';
import { ADD_CHOICE_MAX, LINE_QUANTITY_MAX } from '@portfolio/velista/models';
import type { LineServiceI } from './line-service';

/**
 * What both line implementations must do about the list order (velista `0223`,
 * test 11, backend `0296`).
 *
 * A line carries `joinedAt`, the time it last joined its list: when it was made, or
 * when a write that asks for it raised it from 0 or less to above 0. A buy never
 * changes it, and a merge keeps the newest among the lines that were above 0. The
 * memory fake is held to it directly, the API class through a gateway stand in that
 * answers what the real routes answer. A spec of either calls this first.
 *
 * The undo of a buy is a basket act and not a route of this service, so it is held
 * to the rule by the basket's own specs and by the store's (test 8).
 */
export interface LineOrderContract {
  readonly service: LineServiceI;
  /** A list the caller can write, decide and settle on. */
  readonly listId: string;
}

const time = (line: Line) => line.joinedAt.getTime();

export function describeLineOrderContract(
  name: string,
  make: () => LineOrderContract | Promise<LineOrderContract>
): void {
  describe(`${name}: the list order contract (velista 0223, test 11)`, () => {
    let service: LineServiceI;
    let listId: string;

    beforeEach(async () => {
      const harness = await make();
      service = harness.service;
      listId = harness.listId;
    });

    async function first(): Promise<string | undefined> {
      return (await service.listLines(listId)).items[0]?.id;
    }

    async function held(lineId: string): Promise<Line> {
      const found = (
        await service.listLines(listId, { limit: 100 })
      ).items.find((line) => line.id === lineId);
      if (found === undefined) {
        throw new Error(`line ${lineId} is not on the list`);
      }
      return found;
    }

    it('gives a new line a joinedAt after every line on the list, and reads it first', async () => {
      const older = await service.addLine(listId, 'Contract saffron', 1);
      const newer = await service.addLine(listId, 'Contract cumin', 1);

      expect(time(newer)).toBeGreaterThan(time(older));
      expect(await first()).toBe(newer.id);
    });

    it('moves a line raised from 0 by a step to the top', async () => {
      const zero = await service.addLine(listId, 'Contract saffron', 0);
      const other = await service.addLine(listId, 'Contract cumin', 1);

      const raised = await service.addQuantity(zero.id, 1, 'UNIT');

      expect(raised.quantity).toBe(1);
      expect(time(raised)).toBeGreaterThan(time(other));
      expect(await first()).toBe(zero.id);
    });

    it('moves a line raised from 0 by an amount set to the top', async () => {
      const zero = await service.addLine(listId, 'Contract saffron', 0);
      const other = await service.addLine(listId, 'Contract cumin', 1);

      const { line: raised } = await service.updateLine(zero.id, {
        quantity: 3,
      });

      expect(raised.quantity).toBe(3);
      expect(time(raised)).toBeGreaterThan(time(other));
      expect(await first()).toBe(zero.id);
    });

    it('leaves the joinedAt of a line raised from above 0', async () => {
      const line = await service.addLine(listId, 'Contract saffron', 1);
      const other = await service.addLine(listId, 'Contract cumin', 1);

      const stepped = await service.addQuantity(line.id, 1, 'UNIT');
      const { line: set } = await service.updateLine(line.id, { quantity: 4 });

      expect(time(stepped)).toBe(time(line));
      expect(time(set)).toBe(time(line));
      expect(await first()).toBe(other.id);
    });

    it('moves a line at 0 that a typed add lands on to the top', async () => {
      const zero = await service.addLine(listId, 'Contract saffron', 0);
      const other = await service.addLine(listId, 'Contract cumin', 1);

      const result = await service.addLineResult(listId, 'Contract saffron');

      expect(result.outcome).toBe('raised');
      expect(result.line.id).toBe(zero.id);
      expect(time(result.line)).toBeGreaterThan(time(other));
      expect(await first()).toBe(zero.id);
    });

    it('leaves the joinedAt of a line a buy empties', async () => {
      const line = await service.addLine(listId, 'Contract saffron', 1);
      await service.addLine(listId, 'Contract cumin', 1);

      const { line: bought } = await service.settle(line.id, 'BOUGHT', {
        quantity: 1,
        unit: 'UNIT',
      });

      expect(bought.quantity).toBe(0);
      expect(time(bought)).toBe(time(line));
      expect(time(await held(line.id))).toBe(time(line));
    });

    it('keeps the newest joinedAt among the merged lines that were above 0', async () => {
      const older = await service.addLine(listId, 'Contract saffron', 1);
      const newer = await service.addLine(listId, 'Contract cumin', 1);

      const { line: merged } = await service.updateLine(older.id, {
        content: 'Contract cumin',
        confirmMerge: true,
      });

      expect(merged.quantity).toBe(2);
      expect(time(merged)).toBe(time(newer));
    });

    it('does not take the joinedAt of a merged line that was at 0', async () => {
      const shown = await service.addLine(listId, 'Contract saffron', 1);
      await service.addLine(listId, 'Contract cumin', 0);

      const { line: merged } = await service.updateLine(shown.id, {
        content: 'Contract cumin',
        confirmMerge: true,
      });

      expect(merged.quantity).toBe(1);
      expect(time(merged)).toBe(time(shown));
    });
  });
}

/**
 * What both line implementations must do about the category of a line (velista
 * `0225`, backend `0297`): a write sets it, null clears it, and any other write, a
 * product add too, leaves it as it is.
 */
export function describeLineCategoryContract(
  name: string,
  make: () => LineOrderContract | Promise<LineOrderContract>
): void {
  describe(`${name}: the category contract (velista 0225)`, () => {
    let service: LineServiceI;
    let listId: string;

    beforeEach(async () => {
      const harness = await make();
      service = harness.service;
      listId = harness.listId;
    });

    async function held(lineId: string): Promise<Line | undefined> {
      return (await service.listLines(listId, { limit: 100 })).items.find(
        (line) => line.id === lineId
      );
    }

    it('makes a line with no category', async () => {
      const line = await service.addLine(listId, 'Contract saffron', 1);
      expect(line.categoryId).toBeNull();
    });

    it('sets it and clears it', async () => {
      const { id } = await service.addLine(listId, 'Contract saffron', 1);

      const set = await service.updateLine(id, { categoryId: 'cat-1' });
      expect(set.line.categoryId).toBe('cat-1');
      expect((await held(id))?.categoryId).toBe('cat-1');

      const cleared = await service.updateLine(id, { categoryId: null });
      expect(cleared.line.categoryId).toBeNull();
      expect((await held(id))?.categoryId).toBeNull();
    });

    it('keeps it through a write that does not state it, and through a product add', async () => {
      const { id } = await service.addLine(listId, 'Contract saffron', 1);
      await service.updateLine(id, { categoryId: 'cat-1' });

      const renamed = await service.updateLine(id, {
        content: 'Contract cumin',
      });
      expect(renamed.line.categoryId).toBe('cat-1');

      const chosen = await service.updateLine(id, { itemIds: ['item-1'] });
      expect(chosen.line.itemIds).toEqual(['item-1']);
      expect(chosen.line.categoryId).toBe('cat-1');
    });
  });
}

/**
 * What both line implementations must do about a taken name (backend `0293`, velista
 * `0221`): a rename with `allowSameName` keeps both lines, and two lines merge by id
 * into the one above on the list, whichever of the two the call names.
 */
/**
 * The code a refused call carries: on the error itself from the memory fake, and in
 * the problem body from the API class, which no interceptor maps in these specs.
 */
async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
    return null;
  } catch (error) {
    const record = error as { code?: unknown; error?: { code?: unknown } };
    return record.code ?? record.error?.code ?? null;
  }
}

export function describeLineSameNameContract(
  name: string,
  make: () => LineOrderContract | Promise<LineOrderContract>
): void {
  describe(`${name}: the same name contract (velista 0221)`, () => {
    let service: LineServiceI;
    let listId: string;

    beforeEach(async () => {
      const harness = await make();
      service = harness.service;
      listId = harness.listId;
    });

    async function held(): Promise<readonly Line[]> {
      return (await service.listLines(listId, { limit: 100 })).items;
    }

    it('saves a taken name with allowSameName, and both lines stay', async () => {
      const first = await service.addLine(listId, 'Contract saffron', 2);
      const second = await service.addLine(listId, 'Contract cumin', 1);

      const result = await service.updateLine(second.id, {
        content: 'Contract saffron',
        allowSameName: true,
      });

      expect(result.absorbedLineId).toBeNull();
      expect(result.line.id).toBe(second.id);
      expect(result.line.content).toBe('Contract saffron');
      const lines = await held();
      expect(lines.some((line) => line.id === first.id)).toBe(true);
      expect(lines.some((line) => line.id === second.id)).toBe(true);
    });

    it('still refuses a taken name without the flag', async () => {
      await service.addLine(listId, 'Contract saffron', 2);
      const second = await service.addLine(listId, 'Contract cumin', 1);

      expect(
        await refusalOf(
          service.updateLine(second.id, { content: 'Contract saffron' })
        )
      ).toBe('line_merge_required');
    });

    /** A line of this name, put in a category or left with none. */
    async function typed(
      content: string,
      categoryId: string | null
    ): Promise<Line> {
      const { id } = await service.addLine(listId, content, 1);
      return (await service.updateLine(id, { categoryId })).line;
    }

    // The owner, 2026-12-22 (backend `0297`, D7).
    it.each([
      ['no category', null, 'no category', null],
      ['a category', 'cat-1', 'the same one', 'cat-1'],
    ])(
      'asks before a rename of a line with %s onto a line with %s, and merges on the answer',
      async (_mine, mine, _theirs, theirs) => {
        await typed('Contract saffron', theirs);
        const renamed = await typed('Contract cumin', mine);

        expect(
          await refusalOf(
            service.updateLine(renamed.id, { content: 'Contract saffron' })
          )
        ).toBe('line_merge_required');

        const merged = await service.updateLine(renamed.id, {
          content: 'Contract saffron',
          confirmMerge: true,
        });
        expect(merged.absorbedLineId).not.toBeNull();
        expect(merged.line.quantity).toBe(2);
        expect(merged.line.categoryId).toBe(mine);
      }
    );

    it.each([
      ['no category', null, 'a category', 'cat-1'],
      ['a category', 'cat-1', 'no category', null],
      ['a category', 'cat-1', 'another one', 'cat-2'],
    ])(
      'asks nothing for a rename of a line with %s onto a line with %s, and both stay',
      async (_mine, mine, _theirs, theirs) => {
        const other = await typed('Contract saffron', theirs);
        const renamed = await typed('Contract cumin', mine);

        const saved = await service.updateLine(renamed.id, {
          content: 'Contract saffron',
        });
        expect(saved.absorbedLineId).toBeNull();
        expect(saved.line.id).toBe(renamed.id);
        expect(saved.line.categoryId).toBe(mine);

        // The confirmation changes nothing where there is nothing to merge.
        await service.updateLine(renamed.id, { content: 'Contract cumin' });
        const confirmed = await service.updateLine(renamed.id, {
          content: 'Contract saffron',
          confirmMerge: true,
        });
        expect(confirmed.absorbedLineId).toBeNull();

        const ids = (await held())
          .filter((line) => line.content === 'Contract saffron')
          .map((line) => line.id);
        expect(ids).toHaveLength(2);
        expect(ids).toEqual(expect.arrayContaining([other.id, renamed.id]));
      }
    );

    it('compares the line as the rename leaves it: its category and its products', async () => {
      const other = await typed('Contract saffron', 'cat-1');
      const renamed = await typed('Contract cumin', null);

      // Put in the category of the other line by the same request.
      expect(
        await refusalOf(
          service.updateLine(renamed.id, {
            content: 'Contract saffron',
            categoryId: 'cat-1',
          })
        )
      ).toBe('line_merge_required');
      // Given a product by the same request, so the name decides alone.
      expect(
        await refusalOf(
          service.updateLine(renamed.id, {
            content: 'Contract saffron',
            itemIds: ['item-1'],
          })
        )
      ).toBe('line_merge_required');

      const merged = await service.updateLine(renamed.id, {
        content: 'Contract saffron',
        itemIds: ['item-1'],
        confirmMerge: true,
      });
      expect([other.id, renamed.id]).toContain(merged.line.id);
      expect(merged.line.itemIds).toEqual(['item-1']);
      expect(merged.line.categoryId).toBe('cat-1');
    });

    it('asks for a line with a product, whatever category either stores', async () => {
      const product = await typed('Contract saffron', 'cat-2');
      await service.updateLine(product.id, { itemIds: ['item-1'] });
      const renamed = await typed('Contract cumin', 'cat-1');

      expect(
        await refusalOf(
          service.updateLine(renamed.id, { content: 'Contract saffron' })
        )
      ).toBe('line_merge_required');
    });

    it('merges two lines by id into the line above, from either of the two', async () => {
      // The names are not compared by a merge by id.
      const older = await service.addLine(listId, 'Contract saffron', 2);
      const newer = await service.addLine(listId, 'Contract cumin', 3);

      const result = await service.mergeLines(older.id, newer.id);

      // The newer line is drawn above, and it survives with the sum.
      expect(result.line.id).toBe(newer.id);
      expect(result.absorbedLineId).toBe(older.id);
      expect(result.line.quantity).toBe(5);
      const lines = await held();
      expect(lines.some((line) => line.id === older.id)).toBe(false);
    });

    it('refuses two lines that count in different units', async () => {
      const pieces = await service.addLine(listId, 'Contract saffron', 2);
      const grams = await service.addLine(
        listId,
        'Contract cumin',
        250,
        [],
        undefined,
        undefined,
        'GRAM'
      );

      expect(await refusalOf(service.mergeLines(pieces.id, grams.id))).toBe(
        'line_unit_differs'
      );
    });
  });
}

/** The details a refused call carries, read as {@link refusalOf} reads its code. */
async function detailsOf(
  call: Promise<unknown>
): Promise<Record<string, unknown>> {
  try {
    await call;
  } catch (error) {
    const record = error as { details?: object; error?: { details?: object } };
    return { ...(record.details ?? record.error?.details) };
  }
  throw new Error('the call was not refused');
}

/**
 * What both line implementations must do about a product add that names its line, when
 * the line counts in another unit (backend `0299`, sections 5.2 and 5.3).
 *
 * The harness gives the memory a catalog that holds `item-rice-loose`, sold by the
 * kilo, so only the estimate of a line converts grams to pieces.
 */
export function describeLineProductChoiceContract(
  name: string,
  make: () => LineOrderContract | Promise<LineOrderContract>
): void {
  describe(`${name}: the product choice contract (backend 0299)`, () => {
    let service: LineServiceI;
    let listId: string;

    beforeEach(async () => {
      const harness = await make();
      service = harness.service;
      listId = harness.listId;
    });

    /** A line that counts pieces of the rice, with what one piece weighs or not. */
    async function rice(
      content: string,
      grams: number | null,
      alsoHolds: readonly string[] = []
    ) {
      const made = await service.addLine(listId, content, 2, [
        'item-rice-loose',
        ...alsoHolds,
      ]);
      if (grams !== null) {
        await service.updateLine(made.id, {
          pieceEstimate: { amount: grams, unit: 'GRAM' },
        });
      }
      return made.id;
    }

    const addInto = (intoLineId: string, grams?: number) =>
      service.addLineResult(
        listId,
        'Loose round rice',
        grams,
        ['item-rice-loose'],
        false,
        { intoLineId },
        'GRAM'
      );

    const stored = async () =>
      (await service.listLines(listId, { limit: 100 })).items;

    it.each([
      ['no line of the product converts', null],
      ['another line of the product converts', 125],
    ])(
      'refuses a chosen line the amount does not convert to, when %s',
      async (_, grams) => {
        const chosen = await rice('Contract rice', null);
        // Newer, so it is first on the list, and the refusal still names the chosen.
        // It holds a second product, or this add would meet the line above.
        const other = await rice('Contract paella rice', grams, [
          'item-coffee-loose',
        ]);
        expect(other).not.toBe(chosen);
        const before = await stored();

        expect(await refusalOf(addInto(chosen, 500))).toBe('line_unit_differs');
        expect(await detailsOf(addInto(chosen, 500))).toMatchObject({
          line: { lineId: chosen, unit: 'UNIT', quantity: 2 },
          unit: 'GRAM',
        });
        expect(await stored()).toEqual(before);
      }
    );

    it('refuses a chosen line that does not convert beside a line in grams, and does not find it when no amount is stated', async () => {
      const chosen = await rice('Contract rice', null);
      const grams = await service.addLine(
        listId,
        'Contract paella rice',
        250,
        ['item-rice-loose', 'item-coffee-loose'],
        undefined,
        undefined,
        'GRAM'
      );
      expect(grams.id).not.toBe(chosen);
      const before = await stored();

      expect(await refusalOf(addInto(chosen, 500))).toBe('line_unit_differs');
      expect(await detailsOf(addInto(chosen, 500))).toMatchObject({
        line: { lineId: chosen, unit: 'UNIT', quantity: 2 },
        unit: 'GRAM',
      });
      expect(await refusalOf(addInto(chosen))).toBe('not_found');
      expect(await stored()).toEqual(before);
    });

    it('does not find a chosen line that converts beside a line in grams', async () => {
      const chosen = await rice('Contract rice', 125);
      await service.addLine(
        listId,
        'Contract paella rice',
        250,
        ['item-rice-loose', 'item-coffee-loose'],
        undefined,
        undefined,
        'GRAM'
      );

      expect(await refusalOf(addInto(chosen, 500))).toBe('not_found');
    });

    it('adds the converted amount, one step for none stated, and nothing for 0', async () => {
      const chosen = await rice('Contract rice', 125);

      expect(await addInto(chosen, 500)).toMatchObject({
        outcome: 'raised',
        line: { id: chosen, quantity: 6, unit: 'UNIT' },
      });
      expect(await addInto(chosen)).toMatchObject({
        outcome: 'raised',
        line: { id: chosen, quantity: 7 },
      });
      expect(await addInto(chosen, 0)).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id: chosen, quantity: 7 },
      });
    });
  });
}

/**
 * What both line implementations must do about a typed name the list holds (backend
 * `0300`, velista `0230` target 22): it asks, a choice adds, and a new line goes in a
 * category the name does not have.
 */
export function describeLineTypedAddContract(
  name: string,
  make: () => LineOrderContract | Promise<LineOrderContract>
): void {
  describe(`${name}: the typed add contract (velista 0230)`, () => {
    let service: LineServiceI;
    let listId: string;

    beforeEach(async () => {
      const harness = await make();
      service = harness.service;
      listId = harness.listId;
    });

    async function soup(
      categoryId: string | null,
      quantity = 1,
      itemIds: readonly string[] = []
    ): Promise<string> {
      const made = await service.addLine(
        listId,
        'Soup',
        quantity,
        itemIds,
        undefined,
        itemIds.length > 0 ? undefined : { newLine: true, categoryId }
      );
      return made.id;
    }

    const add = (options?: AddLineOptions) =>
      service.addLineResult(
        listId,
        'soup',
        undefined,
        undefined,
        undefined,
        options
      );

    async function stored(): Promise<readonly unknown[]> {
      return (await service.listLines(listId, { limit: 100 })).items
        .filter((line) => line.content.toLowerCase() === 'soup')
        .map((line) => [line.id, line.categoryId, line.quantity]);
    }

    it('creates when no line has the name', async () => {
      const made = await add({ askIfAmbiguous: true });
      expect(made).toMatchObject({
        outcome: 'created',
        line: { quantity: 1, categoryId: null },
      });
    });

    it.each([null, 'cat-1'])(
      'asks about one line with no product, stored in %s, and writes nothing',
      async (categoryId) => {
        const id = await soup(categoryId);
        const before = await stored();

        const asked = await detailsOf(add({ askIfAmbiguous: true }));
        expect(asked).toMatchObject({
          newLineOffered: true,
          lines: [
            {
              lineId: id,
              categoryId,
              quantity: 1,
              outcome: 'RAISED',
              resultingQuantity: 2,
            },
          ],
        });
        expect(await refusalOf(add({ askIfAmbiguous: true }))).toBe(
          'line_add_needs_choice'
        );
        expect(await stored()).toEqual(before);
      }
    );

    it('names ten of more than ten lines, newest first, and always the one with no category', async () => {
      const none = await soup(null);
      const made: string[] = [];
      for (let each = 0; each < 11; each += 1) {
        made.push(await soup(`cat-${each}`));
      }

      const asked = (await detailsOf(add({ askIfAmbiguous: true }))) as {
        lines: { lineId: string }[];
      };
      // The line with no category is where an add that nobody answers lands, so it
      // takes the last place from the tenth line.
      expect(asked.lines.map(({ lineId }) => lineId)).toEqual([
        ...made.reverse().slice(0, ADD_CHOICE_MAX - 1),
        none,
      ]);
    });

    it('asks nothing about one line that holds a product: shown above 0, raised at 0', async () => {
      const wanted = await soup(null, 1, ['item-1']);
      expect(await add({ askIfAmbiguous: true })).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id: wanted, quantity: 1 },
      });

      await service.updateLine(wanted, { quantity: 0, unit: 'UNIT' });
      expect(await add({ askIfAmbiguous: true })).toMatchObject({
        outcome: 'raised',
        line: { id: wanted, quantity: 1 },
      });
    });

    it('adds one step to the line that was chosen, with a product or not, and ignores a category stated', async () => {
      const plain = await soup('cat-1');
      const product = await soup(null, 1, ['item-1']);

      expect(
        await add({ intoLineId: plain, categoryId: 'cat-2' })
      ).toMatchObject({
        outcome: 'raised',
        merged: true,
        line: { id: plain, quantity: 2, categoryId: 'cat-1' },
      });
      expect(await add({ intoLineId: product })).toMatchObject({
        outcome: 'raised',
        line: { id: product, quantity: 2 },
      });
    });

    it('adds a step of the line, and only shows a line at the cap', async () => {
      const grams = await service.addLine(
        listId,
        'Soup',
        1000,
        [],
        undefined,
        undefined,
        'GRAM'
      );
      expect(await add({ intoLineId: grams.id })).toMatchObject({
        outcome: 'raised',
        line: { quantity: 1025 },
      });

      const full = await soup('cat-1', LINE_QUANTITY_MAX);
      expect(await detailsOf(add({ askIfAmbiguous: true }))).toMatchObject({
        lines: expect.arrayContaining([
          expect.objectContaining({
            lineId: full,
            outcome: 'ALREADY_ON_LIST',
            resultingQuantity: LINE_QUANTITY_MAX,
          }),
        ]),
      });
      expect(await add({ intoLineId: full })).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id: full, quantity: LINE_QUANTITY_MAX },
      });
    });

    it('writes nothing for a chosen line that 0 is added to, and the question says so', async () => {
      const id = await soup('cat-1');
      const before = (await service.listLines(listId, { limit: 100 })).items;
      const zero = (options: AddLineOptions) =>
        service.addLineResult(listId, 'soup', 0, undefined, undefined, options);

      expect(await detailsOf(zero({ askIfAmbiguous: true }))).toMatchObject({
        lines: [
          { lineId: id, outcome: 'ALREADY_ON_LIST', resultingQuantity: 1 },
        ],
      });
      expect(await zero({ intoLineId: id })).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id, quantity: 1 },
      });
      expect((await service.listLines(listId, { limit: 100 })).items).toEqual(
        before
      );
    });

    it('writes nothing for a chosen line at 0 that 0 is added to', async () => {
      const id = await soup('cat-1');
      await service.updateLine(id, { quantity: 0 });

      expect(
        await service.addLineResult(listId, 'soup', 0, undefined, undefined, {
          intoLineId: id,
        })
      ).toMatchObject({ outcome: 'alreadyOnList', line: { id, quantity: 0 } });
    });

    it('adds one step to a chosen line of another unit, though the add states 0', async () => {
      const id = await soup('cat-1');

      expect(
        await service.addLineResult(
          listId,
          'soup',
          0,
          undefined,
          undefined,
          { intoLineId: id },
          'GRAM'
        )
      ).toMatchObject({ outcome: 'raised', line: { id, quantity: 2 } });
    });

    it('refuses to add into a line that is no match', async () => {
      await soup(null);
      const other = await service.addLine(listId, 'Contract cumin', 1);
      expect(await refusalOf(add({ intoLineId: other.id }))).toBe('not_found');
    });

    it('makes a new line in a free category, and refuses a taken one', async () => {
      const id = await soup(null);

      expect(await add({ newLine: true, categoryId: 'cat-1' })).toMatchObject({
        outcome: 'created',
        line: { categoryId: 'cat-1', itemIds: [], quantity: 1 },
      });
      const before = await stored();
      for (const categoryId of [null, 'cat-1']) {
        expect(await refusalOf(add({ newLine: true, categoryId }))).toBe(
          'line_category_taken'
        );
      }
      expect(await detailsOf(add({ newLine: true, categoryId: null }))).toEqual(
        { lineId: id, categoryId: null }
      );
      expect(await stored()).toEqual(before);
    });

    it('does not count a line that holds a product as taking a category', async () => {
      await soup(null, 1, ['item-1']);
      expect(await add({ newLine: true, categoryId: null })).toMatchObject({
        outcome: 'created',
      });
    });

    it('never refuses a new line that states no category', async () => {
      await soup('cat-1');
      const made = await add({ newLine: true });
      expect(made).toMatchObject({
        outcome: 'created',
        line: { categoryId: null },
      });
      expect(await add({ newLine: true })).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id: made.line.id, quantity: 1 },
      });
    });

    it('lands an add nobody can be asked about on one line, and never creates', async () => {
      // First on the list is the newest.
      await soup('cat-1');
      const other = await soup('cat-2');
      expect(await add()).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id: other },
      });
      const none = await soup(null, 0);
      // The line with no category wins, and at zero it is raised.
      expect(await add()).toMatchObject({
        outcome: 'raised',
        line: { id: none, quantity: 1, categoryId: null },
      });
      expect(await stored()).toHaveLength(3);
    });
  });
}
