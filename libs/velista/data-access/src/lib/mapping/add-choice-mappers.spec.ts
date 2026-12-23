import { ADD_CHOICE_MAX } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import {
  toAddChoice,
  toAddChoiceProblem,
  toAddUnitRefusal,
  toRefusedLine,
} from './add-choice-mappers';

function refusal(details: Record<string, unknown> | undefined): GatewayError {
  return new GatewayError({
    code: 'line_add_needs_choice',
    status: 409,
    correlationId: 'ref',
    details,
  });
}

const ENTRY = {
  lineId: 'line-a',
  content: 'Leche entera',
  named: true,
  quantity: 2,
  itemIds: ['item-a'],
  productGroupId: null,
  approvalStatus: 'APPROVED',
};

/** Velista `0170`, target 7: the refusal maps to the model from `unknown` (rule D4). */
describe('toAddChoice', () => {
  it('reads the lines of a line_add_needs_choice refusal, in their order', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          ENTRY,
          { ...ENTRY, lineId: 'line-b', named: false, quantity: 0 },
        ],
      })
    );

    expect(choice).toEqual({
      lines: [
        {
          lineId: 'line-a',
          content: 'Leche entera',
          named: true,
          quantity: 2,
          unit: 'UNIT',
          itemIds: ['item-a'],
          productGroupId: null,
          categoryId: null,
          approvalStatus: 'APPROVED',
          // No outcome from an older backend: an amount is already on the list.
          outcome: 'alreadyOnList',
          resultingQuantity: 2,
        },
        expect.objectContaining({
          lineId: 'line-b',
          named: false,
          quantity: 0,
          // ...and a line at zero is raised by one step of its unit.
          outcome: 'raised',
          resultingQuantity: 1,
        }),
      ],
      // An older server does not say, and there a new line was always an answer.
      newLineOffered: true,
    });
  });

  it('reads the category of a line, and whether a new line is on offer (backend 0298)', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          { ...ENTRY, categoryId: 'cat-dish' },
          { ...ENTRY, categoryId: 7 },
        ],
        newLineOffered: false,
      })
    );
    expect(choice?.lines.map((line) => line.categoryId)).toEqual([
      'cat-dish',
      null,
    ]);
    expect(choice?.newLineOffered).toBe(false);
  });

  it('reads what choosing each line does, as the server says it (the ruling of 2026-11-16)', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          {
            ...ENTRY,
            lineId: 'line-z',
            quantity: 0,
            unit: 'GRAM',
            outcome: 'RAISED',
            resultingQuantity: 250,
          },
          {
            ...ENTRY,
            lineId: 'line-w',
            quantity: 750,
            unit: 'GRAM',
            outcome: 'ALREADY_ON_LIST',
            resultingQuantity: 750,
          },
          // An outcome this build does not know falls back to the amount.
          { ...ENTRY, lineId: 'line-u', quantity: 0, outcome: 'MERGED' },
        ],
      })
    );

    expect(
      choice?.lines.map(({ lineId, outcome, resultingQuantity }) => ({
        lineId,
        outcome,
        resultingQuantity,
      }))
    ).toEqual([
      { lineId: 'line-z', outcome: 'raised', resultingQuantity: 250 },
      { lineId: 'line-w', outcome: 'alreadyOnList', resultingQuantity: 750 },
      { lineId: 'line-u', outcome: 'raised', resultingQuantity: 1 },
    ]);
  });

  it('reads a wanted line the choice adds to as one that is raised (backend 0300)', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          { ...ENTRY, outcome: 'RAISED', resultingQuantity: 3 },
          {
            ...ENTRY,
            lineId: 'line-full',
            quantity: 99_999,
            outcome: 'ALREADY_ON_LIST',
            resultingQuantity: 99_999,
          },
        ],
      })
    );

    expect(
      choice?.lines.map(({ outcome, resultingQuantity }) => [
        outcome,
        resultingQuantity,
      ])
    ).toEqual([
      ['raised', 3],
      ['alreadyOnList', 99_999],
    ]);
  });

  it('holds a raise it works out itself to the ceiling of 99 999, never under what the line holds (velista 0188, S6)', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          // No resultingQuantity: the client works out one step more.
          {
            ...ENTRY,
            lineId: 'line-g',
            quantity: 99_990,
            unit: 'GRAM',
            outcome: 'RAISED',
          },
          {
            ...ENTRY,
            lineId: 'line-h',
            quantity: 100_000,
            unit: 'GRAM',
            outcome: 'RAISED',
          },
          { ...ENTRY, lineId: 'line-c', quantity: 100_000, outcome: 'RAISED' },
          { ...ENTRY, lineId: 'line-d', quantity: 99_990, outcome: 'RAISED' },
          { ...ENTRY, lineId: 'line-e', quantity: 99_999, outcome: 'RAISED' },
        ],
      })
    );

    expect(choice?.lines.map((line) => line.resultingQuantity)).toEqual([
      99_999,
      // A line stored above the ceiling keeps its amount; nothing lowers it.
      100_000, 100_000,
      // A count is held to the same ceiling.
      99_991, 99_999,
    ]);
  });

  it('reads the unit of a line, a count when it is absent or unknown (velista 0182)', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          { ...ENTRY, unit: 'GRAM' },
          { ...ENTRY, lineId: 'line-b', unit: 'POUND' },
        ],
      })
    );

    expect(choice?.lines.map((line) => line.unit)).toEqual(['GRAM', 'UNIT']);
  });

  it('is null for any other failure', () => {
    expect(toAddChoice(new Error('offline'))).toBeNull();
    expect(
      toAddChoice(
        new GatewayError({
          code: 'line_merge_required',
          status: 409,
          correlationId: 'ref',
          details: { lines: [ENTRY] },
        })
      )
    ).toBeNull();
  });

  it('drops an entry it cannot draw, and is null when none is left', () => {
    expect(
      toAddChoice(
        refusal({ lines: [ENTRY, { lineId: 'x' }, 'nonsense', null] })
      )?.lines.map((line) => line.lineId)
    ).toEqual(['line-a']);
    expect(toAddChoice(refusal({ lines: [{ lineId: 'x' }] }))).toBeNull();
    expect(toAddChoice(refusal(undefined))).toBeNull();
  });

  it('falls back on fields a newer server sends in a shape this build does not know', () => {
    const choice = toAddChoice(
      refusal({
        lines: [
          {
            ...ENTRY,
            approvalStatus: 'SOMETHING_NEW',
            itemIds: ['item-a', 7],
            productGroupId: 3,
            named: 'yes',
          },
        ],
      })
    );

    expect(choice?.lines[0]).toEqual(
      expect.objectContaining({
        approvalStatus: 'PENDING',
        itemIds: ['item-a'],
        productGroupId: null,
        named: true,
      })
    );
  });

  it('holds a refusal to the cap of ten', () => {
    const lines = Array.from({ length: 12 }, (_, at) => ({
      ...ENTRY,
      lineId: `line-${at}`,
    }));

    expect(toAddChoice(refusal({ lines }))?.lines).toHaveLength(ADD_CHOICE_MAX);
  });
});

/** Velista `0230`, targets 12 and 16: what the category step can say about a refusal. */
describe('toAddChoiceProblem', () => {
  const failed = (code: GatewayError['code'], status: number) =>
    new GatewayError({ code, status, correlationId: 'ref' });

  it.each([
    [failed('line_category_taken', 409), 'taken'],
    [failed('catalog_unavailable', 503), 'noCatalog'],
    [failed('validation_failed', 400), 'noCatalog'],
    [failed('forbidden', 403), 'failed'],
    [failed('internal', 500), 'failed'],
    [new Error('offline'), 'failed'],
  ])('reads %s as %s', (error, problem) => {
    expect(toAddChoiceProblem(error, 'c-1')).toBe(problem);
  });

  it('never blames the catalog for a refusal of "No category", which does not need it', () => {
    for (const status of [400, 503]) {
      expect(
        toAddChoiceProblem(failed('catalog_unavailable', status), null)
      ).toBe('failed');
    }
  });
});

/** Velista `0185`, section 4: the refusal of a product add of another unit. */
describe('toAddUnitRefusal', () => {
  function differs(details?: Record<string, unknown>): GatewayError {
    return new GatewayError({
      code: 'line_unit_differs',
      status: 409,
      correlationId: 'ref',
      details,
    });
  }

  it('reads the line the add met: its id, its own spelling and its unit', () => {
    expect(
      toAddUnitRefusal(
        differs({
          line: {
            lineId: 'line-milk',
            content: 'Leche entera',
            unit: 'MILLILITER',
            quantity: 1500,
          },
          unit: 'UNIT',
          index: null,
        }),
        'Leche'
      )
    ).toEqual({
      lineId: 'line-milk',
      name: 'Leche entera',
      unit: 'MILLILITER',
    });
  });

  it('is still the refusal with no line: the added name and no unit', () => {
    expect(toAddUnitRefusal(differs(undefined), 'Leche')).toEqual({
      lineId: null,
      name: 'Leche',
      unit: null,
    });
    expect(toAddUnitRefusal(differs({ line: 'x' }), 'Leche')).toEqual({
      lineId: null,
      name: 'Leche',
      unit: null,
    });
  });

  it('reads a missing or unknown unit as none, and blank words as the added name', () => {
    expect(
      toAddUnitRefusal(
        differs({ line: { lineId: 'l1', content: '  ', unit: 'LITRE' } }),
        'Leche'
      )
    ).toEqual({ lineId: 'l1', name: 'Leche', unit: null });
    expect(
      toAddUnitRefusal(differs({ line: { lineId: 'l1', content: 'Pan' } }), 'x')
    ).toEqual({ lineId: 'l1', name: 'Pan', unit: null });
  });

  it('is null for any other failure', () => {
    expect(toAddUnitRefusal(new Error('boom'), 'Leche')).toBeNull();
    expect(
      toAddUnitRefusal(
        new GatewayError({
          code: 'line_add_needs_choice',
          status: 409,
          correlationId: 'ref',
        }),
        'Leche'
      )
    ).toBeNull();
  });
});

/** Velista `0185`, decision 51: the line a refusal of another unit names, held by the card. */
describe('toRefusedLine', () => {
  function differs(details?: Record<string, unknown>): GatewayError {
    return new GatewayError({
      code: 'line_unit_differs',
      status: 409,
      correlationId: 'ref',
      details,
    });
  }

  it('reads the whole line the add met, a line at zero included', () => {
    expect(
      toRefusedLine(
        differs({
          line: {
            lineId: 'line-milk',
            content: 'Leche entera',
            unit: 'MILLILITER',
            quantity: 0,
          },
          unit: 'UNIT',
          index: null,
        })
      )
    ).toEqual({
      lineId: 'line-milk',
      content: 'Leche entera',
      unit: 'MILLILITER',
      quantity: 0,
    });
  });

  it('is null for a bag that does not name the line in full', () => {
    expect(toRefusedLine(differs(undefined))).toBeNull();
    expect(
      toRefusedLine(
        differs({ line: { lineId: 'l1', content: 'Pan', unit: 'UNIT' } })
      )
    ).toBeNull();
    expect(
      toRefusedLine(
        differs({
          line: { lineId: 'l1', content: 'Pan', unit: 'LITRE', quantity: 2 },
        })
      )
    ).toBeNull();
    expect(
      toRefusedLine(
        differs({
          line: { lineId: '', content: 'Pan', unit: 'UNIT', quantity: 2 },
        })
      )
    ).toBeNull();
  });

  it('is null for any other failure', () => {
    expect(toRefusedLine(new Error('boom'))).toBeNull();
  });
});
