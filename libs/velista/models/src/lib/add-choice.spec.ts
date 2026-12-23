import {
  ADD_CHOICE_STEP_FRESH,
  addChoiceName,
  addChoiceProblemCopy,
  addChoiceRows,
  addChoiceStep,
  addChoiceStepLeft,
  addChoiceStepNoteKey,
  addChoiceStepRefused,
  addChoiceStepSent,
  addMayMeetLine,
  addMayMeetProduct,
  type AddChoice,
  type AddChoiceProblem,
} from './add-choice';
import type { CatalogItem } from './domain';
import type { FailureCopy } from './failure-copy';
import { LINE_QUANTITY_MAX } from './limits';

const MILK: CatalogItem = {
  id: 'item-a',
  pieceCount: null,
  quantityStep: null,
  name: { es: 'Leche entera', en: 'Whole milk' },
  brand: 'Hacendado',
  size: 1,
  unit: 'LITER',
  productGroupId: null,
  categories: [],
  offer: null,
  unitBasis: null,
  chainPrices: [],
  imageUrl: 'https://img/milk.jpg',
  packCount: null,
  approxWeight: null,
};

const CHOICE: AddChoice = {
  lines: [
    {
      lineId: 'line-a',
      content: 'Leche entera',
      named: false,
      quantity: 2,
      unit: 'UNIT',
      itemIds: ['item-a'],
      productGroupId: null,
      categoryId: null,
      approvalStatus: 'APPROVED',
      outcome: 'alreadyOnList',
      resultingQuantity: 2,
    },
    {
      lineId: 'line-b',
      content: 'Leche entera',
      named: true,
      quantity: 0,
      unit: 'UNIT',
      itemIds: ['item-missing'],
      productGroupId: null,
      categoryId: null,
      approvalStatus: 'APPROVED',
      outcome: 'raised',
      resultingQuantity: 1,
    },
  ],
  newLineOffered: true,
};

/** Velista `0170`, target 5: the rows of the question, and target 3's prediction. */
describe('addChoiceRows', () => {
  const facts = {
    itemOf: (itemId: string) => (itemId === MILK.id ? MILK : null),
    favoriteOf: () => null,
    locale: 'en',
    brandSizeOf: (item: CatalogItem) => `${item.brand} · 1 L`,
  };

  const TYPED = { ...CHOICE.lines[1], itemIds: [], content: 'Soup' };
  const SOUPS: AddChoice = {
    newLineOffered: true,
    lines: [
      { ...TYPED, lineId: 'line-c', categoryId: 'dish' },
      { ...CHOICE.lines[0], lineId: 'line-p', content: 'Soup' },
      { ...TYPED, lineId: 'line-d', categoryId: null, content: 'soup' },
    ],
  };
  const categoryNameOf = (id: string | null) =>
    id === 'dish' ? 'Prepared meals' : 'No category';

  it('draws the line with no category first, then the others in list order (velista 0230, target 4)', () => {
    const rows = addChoiceRows(SOUPS, { ...facts, categoryNameOf });
    expect(rows.map((row) => row.lineId)).toEqual([
      'line-d',
      'line-c',
      'line-p',
    ]);
    // The title is the first row's own spelling.
    expect(addChoiceName(SOUPS, 'SOUP')).toBe('soup');
  });

  it('says the category of every line with no product, alone or not (velista 0230, target 3)', () => {
    expect(
      addChoiceRows(SOUPS, { ...facts, categoryNameOf }).map(
        (row) => row.product
      )
    ).toEqual(['No category', 'Prepared meals', 'Hacendado · 1 L']);
    expect(
      addChoiceRows(
        { lines: [SOUPS.lines[0]] },
        { ...facts, categoryNameOf }
      )[0].product
    ).toBe('Prepared meals');
    // A category nothing can name yet keeps its line and draws no words.
    expect(
      addChoiceRows(
        { lines: [SOUPS.lines[0]] },
        { ...facts, categoryNameOf: () => null }
      )[0].product
    ).toBe('');
    expect(addChoiceRows(SOUPS, facts)[0].product).toBeNull();
  });

  describe('addChoiceStep', () => {
    const read = {
      tree: 'loaded' as const,
      roots: [
        { id: 'fruit', name: 'Fruits' },
        { id: 'dish', name: 'Prepared meals' },
      ],
      none: 'No category',
    };

    it('offers no category and every root, in the order of the tree, and marks what the name has', () => {
      expect(addChoiceStep(SOUPS, ADD_CHOICE_STEP_FRESH, read)).toEqual({
        state: 'ready',
        catalogDown: false,
        problem: null,
        failure: null,
        categories: [
          {
            categoryId: null,
            name: 'No category',
            taken: true,
            closed: false,
          },
          { categoryId: 'fruit', name: 'Fruits', taken: false, closed: false },
          {
            categoryId: 'dish',
            name: 'Prepared meals',
            taken: true,
            closed: false,
          },
        ],
      });
    });

    it('does not count what a line with a product stores', () => {
      const step = addChoiceStep(
        {
          newLineOffered: true,
          lines: [{ ...CHOICE.lines[0], categoryId: 'fruit' }],
        },
        ADD_CHOICE_STEP_FRESH,
        read
      );
      expect(step?.categories.some((each) => each.taken)).toBe(false);
    });

    it('marks what the server said is taken since', () => {
      const step = addChoiceStep(
        SOUPS,
        {
          taken: ['fruit'],
          catalogDown: false,
          problem: 'taken',
          failure: null,
        },
        read
      );
      expect(step?.categories.every((each) => each.taken)).toBe(true);
      expect(step).toMatchObject({ problem: 'taken' });
    });

    it.each([
      ['idle', 'waiting'],
      ['loading', 'waiting'],
      ['failed', 'ready'],
      ['loaded', 'ready'],
    ] as const)('says a tree that is %s as %s', (tree, state) => {
      expect(
        addChoiceStep(SOUPS, ADD_CHOICE_STEP_FRESH, { ...read, tree })?.state
      ).toBe(state);
    });

    /** What a page says of a refusal. */
    const COPY: FailureCopy = { key: null, text: 'No.', kind: 'refused' };

    /** The same name with no line that has no category, so "No category" is free. */
    const FILED: AddChoice = {
      newLineOffered: true,
      lines: SOUPS.lines.filter((line) => line.categoryId !== null),
    };

    it.each([
      ['free', FILED, false, 'list.addChoice.step.noCatalog'],
      ['taken', SOUPS, true, 'list.addChoice.step.noCatalogTaken'],
    ] as const)(
      'offers "No category" alone when the tree cannot be read, %s (D7)',
      (_, choice, taken, note) => {
        const step = addChoiceStep(choice, ADD_CHOICE_STEP_FRESH, {
          ...read,
          tree: 'failed',
        });
        expect(step?.categories).toEqual([
          { categoryId: null, name: 'No category', taken, closed: false },
        ]);
        expect(step && addChoiceStepNoteKey(step)).toBe(note);
      }
    );

    it('closes every root once a category could not be checked, until the step is left (target 16)', () => {
      const down = addChoiceStepRefused(
        ADD_CHOICE_STEP_FRESH,
        'noCatalog',
        'fruit',
        COPY
      );
      const closed = (held: typeof down) =>
        addChoiceStep(FILED, held, read)?.categories.map((each) => each.closed);
      const note = (held: typeof down) => {
        const step = addChoiceStep(FILED, held, read);
        return step && addChoiceStepNoteKey(step);
      };

      expect(closed(down)).toEqual([false, true, true]);
      expect(note(down)).toBe('list.addChoice.step.noCatalog');
      // A press on "No category" does not open them again, and its own refusal wins.
      expect(closed(addChoiceStepSent(down))).toEqual([false, true, true]);
      const failed = addChoiceStepRefused(down, 'failed', null, COPY);
      expect(closed(failed)).toEqual([false, true, true]);
      expect(addChoiceStep(FILED, failed, read)?.failure).toBe(COPY);
      expect(addChoiceStepSent(failed).failure).toBeNull();
      expect(addChoiceStepLeft(failed).failure).toBeNull();
      expect(note(addChoiceStepRefused(down, 'taken', null, COPY))).toBe(
        'list.addChoice.step.noCatalogTaken'
      );

      expect(closed(addChoiceStepLeft(down))).toEqual([false, false, false]);
      expect(note(addChoiceStepLeft(down))).toBeNull();
    });

    it('says why a new line was refused, and only that it was not saved when it can pass later (plan 0228)', () => {
      const words = (problem: AddChoiceProblem, copy: FailureCopy) =>
        addChoiceProblemCopy(problem, copy, 'Soup');

      expect(words('failed', COPY)).toBe(COPY);
      expect(words('noCatalog', { ...COPY, kind: 'retry' })).toEqual({
        key: 'list.addChoice.step.failed',
        args: { name: 'Soup' },
        text: null,
        kind: 'retry',
      });
      expect(words('taken', COPY)).toEqual({
        key: 'list.addChoice.step.categoryTaken',
        args: { name: 'Soup' },
        text: null,
        kind: 'refused',
      });
    });

    it('is null for a question a new line is no answer to', () => {
      expect(
        addChoiceStep(
          { ...SOUPS, newLineOffered: false },
          ADD_CHOICE_STEP_FRESH,
          read
        )
      ).toBeNull();
    });
  });

  it('draws each line as its row would, in the refusal’s order', () => {
    expect(addChoiceRows(CHOICE, facts)).toEqual([
      {
        lineId: 'line-a',
        // Not named: the product's name in the reader's language (velista 0144).
        name: 'Whole milk',
        product: 'Hacendado · 1 L',
        imageUrl: 'https://img/milk.jpg',
        // A line the server says takes no more: a choice shows it (backend
        // `0300`, rule 4).
        from: 2,
        to: 2,
        unit: 'UNIT',
        outcome: 'alreadyOnList',
      },
      {
        lineId: 'line-b',
        name: 'Leche entera',
        // A product not loaded yet has no product line, and no picture.
        product: null,
        imageUrl: null,
        // A bought line counts, from 0 (D2).
        from: 0,
        to: 1,
        unit: 'UNIT',
        outcome: 'raised',
      },
    ]);
  });

  it('caps the raise as the server caps it', () => {
    const rows = addChoiceRows(
      {
        lines: [
          {
            ...CHOICE.lines[1],
            resultingQuantity: LINE_QUANTITY_MAX + 5,
          },
        ],
      },
      facts
    );

    expect(rows[0].to).toBe(LINE_QUANTITY_MAX);
  });

  it('takes a row at zero to the amount the server names, in its own unit (the ruling of 2026-11-16)', () => {
    const rows = addChoiceRows(
      {
        lines: [
          {
            ...CHOICE.lines[1],
            lineId: 'g',
            unit: 'GRAM',
            resultingQuantity: 25,
          },
          {
            ...CHOICE.lines[1],
            lineId: 'ml',
            unit: 'MILLILITER',
            resultingQuantity: 250,
          },
          {
            ...CHOICE.lines[1],
            lineId: 'u',
            unit: 'UNIT',
            resultingQuantity: 1,
          },
        ],
      },
      facts
    );

    expect(
      rows.map(({ from, to, unit, outcome }) => ({ from, to, unit, outcome }))
    ).toEqual([
      { from: 0, to: 25, unit: 'GRAM', outcome: 'raised' },
      { from: 0, to: 250, unit: 'MILLILITER', outcome: 'raised' },
      { from: 0, to: 1, unit: 'UNIT', outcome: 'raised' },
    ]);
  });

  it('leaves a line already on the list at its amount, whatever it would be raised to', () => {
    const rows = addChoiceRows(
      {
        lines: [
          {
            ...CHOICE.lines[0],
            quantity: 750,
            unit: 'GRAM',
            resultingQuantity: 775,
          },
        ],
      },
      facts
    );

    expect(rows[0]).toMatchObject({
      from: 750,
      to: 750,
      outcome: 'alreadyOnList',
    });
  });
});

describe('addMayMeetLine', () => {
  const held = [
    { content: 'Leche  Entera', approvalStatus: 'APPROVED' as const },
    { content: 'Pan', approvalStatus: 'REJECTED' as const },
  ];

  it('meets a loaded line of the same name as the server folds it', () => {
    expect(addMayMeetLine(held, ' leche éntera ')).toBe(true);
  });

  it('ignores a turned down line, another name, and empty words', () => {
    expect(addMayMeetLine(held, 'Pan')).toBe(false);
    expect(addMayMeetLine(held, 'Leche')).toBe(false);
    expect(addMayMeetLine(held, '   ')).toBe(false);
  });
});

describe('addMayMeetProduct (velista 0185, decision I)', () => {
  const held = [
    {
      itemIds: ['bananas', 'apples'],
      quantity: 750,
      approvalStatus: 'APPROVED' as const,
    },
    { itemIds: ['bread'], quantity: 0, approvalStatus: 'APPROVED' as const },
    { itemIds: ['milk'], quantity: 2, approvalStatus: 'REJECTED' as const },
  ];

  it('meets a wanted line that holds every product, also among others', () => {
    expect(addMayMeetProduct(held, ['bananas'])).toBe(true);
    expect(addMayMeetProduct(held, ['apples', 'bananas'])).toBe(true);
  });

  it('meets a line kept at zero, which the add raises in place of a new row', () => {
    expect(addMayMeetProduct(held, ['bread'])).toBe(true);
  });

  it('does not meet a turned down line, a partial set or nothing', () => {
    expect(addMayMeetProduct(held, ['milk'])).toBe(false);
    expect(addMayMeetProduct(held, ['bananas', 'pears'])).toBe(false);
    expect(addMayMeetProduct(held, [])).toBe(false);
  });
});

describe('addChoiceName', () => {
  it('says the first line as it is stored, not the words as typed', () => {
    expect(addChoiceName(CHOICE, 'leche ENTERA')).toBe('Leche entera');
  });

  it('falls back to the typed words for a line that holds none', () => {
    expect(
      addChoiceName(
        { lines: [{ ...CHOICE.lines[0], content: '  ' }] },
        'leche entera'
      )
    ).toBe('leche entera');
  });
});
