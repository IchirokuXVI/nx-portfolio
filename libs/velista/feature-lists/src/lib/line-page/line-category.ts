import {
  computed,
  effect,
  inject,
  untracked,
  type Signal,
} from '@angular/core';
import { CategoryStore } from '@portfolio/velista/data-access';
import {
  categoryParents,
  lineCategoryLabel,
  type Line,
  type LineCategoryLabel,
  type LineCategoryVm,
  type ListAbilitiesVm,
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

/** What the category a line stores is called, in this language. */
export type CategoryLabelOf = (
  categoryId: string | null,
  locale: string
) => LineCategoryLabel;

/**
 * The names of the root categories, for a screen that draws the category of a line.
 *
 * The tree is read only for a line that needs it: one with no product, and with a
 * category to name. Call from a constructor or a field initializer.
 */
export function watchCategoryLabels(
  line: Signal<Line | undefined>
): CategoryLabelOf {
  const categories = inject(CategoryStore);
  const parents = computed(() =>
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

  return (categoryId, locale) =>
    lineCategoryLabel(categoryId, { parents: parents(), locale });
}

/**
 * The category row of a line with no product (velista `0225`, targets 4, 5 and 9). It
 * has no value while nobody can name the category the line stores.
 */
export function lineCategoryRow(
  line: Pick<Line, 'categoryId'>,
  input: {
    readonly categoryLabelOf: CategoryLabelOf;
    readonly canSetCategory: boolean;
    readonly locale: string;
    readonly translate: (key: string) => string;
  }
): LineCategoryVm {
  return {
    name: lineCategoryText(
      input.categoryLabelOf(line.categoryId, input.locale),
      input.translate
    ),
    canChange: input.canSetCategory,
  };
}

/** A category in words, or null while nobody can name it. */
export function lineCategoryText(
  label: LineCategoryLabel,
  translate: (key: string) => string
): string | null {
  switch (label.kind) {
    case 'none':
      return translate('list.page.categoryNone');
    case 'unknown':
      return translate('list.page.categoryUnknown');
    case 'named':
      return label.name;
    case 'unread':
      return null;
  }
}
