import type { Line } from '@portfolio/velista/models';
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
