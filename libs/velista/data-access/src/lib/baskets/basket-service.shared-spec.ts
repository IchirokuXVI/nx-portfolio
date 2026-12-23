import type { Basket } from '@portfolio/velista/models';
import { MEMORY_CATEGORIES } from '../catalog/category-memory';
import type { BasketMemory } from './basket-memory';
import type { BasketServiceI } from './basket-service';

/**
 * What both basket implementations must say about a row with no product and its
 * category (velista `0226`, backend `0298`). The fake is held to it directly, the
 * API class through a gateway stand in that answers what the real route answers.
 */
export interface BasketCategoryContract {
  /** The read under test. */
  readonly read: () => ReturnType<BasketServiceI['getBasket']>;
  /** The fake the answers come from, seeded by the contract. */
  readonly memory: BasketMemory;
}

const root = (slug: string): string =>
  MEMORY_CATEGORIES.find((category) => category.slug === slug)?.id ?? '';

const DISH = root('prepared-meals-and-pizzas');
const INGREDIENT = root('canned-food-broths-and-creams');

/** The body of `GET /v1/baskets/:id`, out of the model, as far as the rows go. */
export function basketWire(basket: Basket): unknown {
  return {
    ...basket,
    products: [],
    scopes: [],
    categories: [...basket.categories].map(([id, name]) => ({ id, name })),
  };
}

export function describeBasketCategories(
  make: () => BasketCategoryContract
): void {
  describe('a row with no product and its category', () => {
    const soup = (
      memory: BasketMemory,
      listId: string,
      categoryId: string | null
    ): string => memory.holdTyped(listId, 'Soup', categoryId);

    const soups = (basket: Basket) =>
      basket.rows
        .filter((row) => row.content === 'Soup')
        .map((row) => ({
          categoryId: row.categoryId,
          stored: row.entries.map((entry) => entry.categoryId),
        }));

    it('is one row while no line of its name has one', async () => {
      const { memory, read } = make();
      soup(memory, 'list-weekly', null);
      soup(memory, 'list-groceries', null);

      const basket = await read();
      expect(soups(basket)).toEqual([
        { categoryId: null, stored: [null, null] },
      ]);
      expect(basket.categories.size).toBe(0);
    });

    it('is two rows when a line has one and another has none', async () => {
      const { memory, read } = make();
      soup(memory, 'list-weekly', DISH);
      soup(memory, 'list-groceries', null);

      const basket = await read();
      expect(soups(basket)).toEqual([
        { categoryId: DISH, stored: [DISH] },
        { categoryId: null, stored: [null] },
      ]);
      expect(basket.categories.get(DISH)).toBe('Prepared meals and pizzas');
    });

    it('is a row for each of two categories, and one more for a line with none', async () => {
      const { memory, read } = make();
      soup(memory, 'list-weekly', DISH);
      soup(memory, 'list-groceries', INGREDIENT);
      expect(soups(await read())).toEqual([
        { categoryId: DISH, stored: [DISH] },
        { categoryId: INGREDIENT, stored: [INGREDIENT] },
      ]);

      soup(memory, 'list-weekly', null);
      const basket = await read();
      expect(soups(basket)).toContainEqual({
        categoryId: null,
        stored: [null],
      });
      expect(soups(basket)).toHaveLength(3);
      expect([...basket.categories.keys()].sort()).toEqual(
        [DISH, INGREDIENT].sort()
      );
    });

    it('keeps the id of a category that left the tree, apart and with no name', async () => {
      const { memory, read } = make();
      soup(memory, 'list-weekly', 'c-gone');
      soup(memory, 'list-groceries', null);

      const basket = await read();
      expect(soups(basket)).toEqual([
        { categoryId: 'c-gone', stored: ['c-gone'] },
        { categoryId: null, stored: [null] },
      ]);
      expect(basket.categories.size).toBe(0);
    });
  });
}
