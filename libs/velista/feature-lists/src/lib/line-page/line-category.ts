import {
  computed,
  effect,
  inject,
  untracked,
  type Signal,
} from '@angular/core';
import { CategoryStore } from '@portfolio/velista/data-access';
import {
  catalogName,
  categoryParents,
  lineCategoryName,
  type Line,
  type LineCategoryVm,
  type ListAbilitiesVm,
  type LocalizedName,
} from '@portfolio/velista/models';

/**
 * Whether this reader may put this line in a category (velista `0225`): a line with
 * no product, whose category nothing else decides, and write access to the list. A
 * guest with write access may, as a member does (the owner, 2026-12-22).
 *
 * The one condition of the row on the line page, the row in the line sheet and the
 * category sheet itself, whose URL can be opened with no row pressed.
 */
export function canSetLineCategory(
  line: Pick<Line, 'itemIds'>,
  abilities: ListAbilitiesVm
): boolean {
  return (
    line.itemIds.length === 0 && (abilities.canWrite || abilities.canManage)
  );
}

/** Names a category: null for none, `undefined` while nobody can say. */
export type CategoryNameOf = (
  categoryId: string | null
) => LocalizedName | null | undefined;

/**
 * The names of the root categories, for a screen that draws the category of a line.
 *
 * The tree is read only for a line that needs it: one with no product, and with a
 * category to name. Call from a constructor or a field initializer.
 */
export function watchCategoryNames(
  line: Signal<Line | undefined>
): CategoryNameOf {
  const categories = inject(CategoryStore);
  const roots = computed(() =>
    categories.loaded() ? categoryParents(categories.tree()) : null
  );

  effect(() => {
    const held = line();
    if (
      held !== undefined &&
      held.itemIds.length === 0 &&
      held.categoryId !== null
    ) {
      untracked(() => void categories.ensure());
    }
  });

  return (categoryId) => lineCategoryName(categoryId, roots());
}

/** The category row of a line with no product (velista `0225`, targets 4, 5 and 9). */
export function lineCategoryRow(
  line: Pick<Line, 'categoryId'>,
  input: {
    readonly categoryNameOf: CategoryNameOf;
    readonly canSetCategory: boolean;
    readonly locale: string;
    readonly translate: (key: string) => string;
  }
): LineCategoryVm {
  const name = input.categoryNameOf(line.categoryId);
  return {
    name:
      name === undefined
        ? null
        : name === null
          ? input.translate('list.page.categoryNone')
          : catalogName(name, input.locale),
    canChange: input.canSetCategory,
  };
}
