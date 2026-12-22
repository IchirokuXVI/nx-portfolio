import { inject } from '@angular/core';
import { CATEGORY_USAGE_SERVICE } from '@portfolio/luna-shopper-admin/data-access';
import type {
  Wire,
  WriteWarning,
  WriteWarnings,
} from '@portfolio/luna-shopper-admin/models';

type Category = Wire.CatalogCategoryView;

/**
 * What a root category says before it stops being one (admin plan 0077).
 *
 * A line of a shopping list with no product stores the id of a root, in
 * another database. Delete the root, or put it inside another one, and each
 * of those lines reads "Unknown category". The operator is told how many and
 * may go on: nothing here refuses, and nor does the server.
 *
 * A category inside another is on no line, so nothing is asked about it.
 *
 * Called in an injection context.
 */
export function categoryWarnings(): Required<WriteWarnings<Category>> {
  const service = inject(CATEGORY_USAGE_SERVICE);

  const linesOf = async (row: Category): Promise<WriteWarning | null> => {
    try {
      const { listLineCount: count } = await service.usage(row.id);
      return count === 0
        ? null
        : { key: 'catalog.categories.lines.known', args: { count } };
    } catch {
      return { key: 'catalog.categories.lines.unread' };
    }
  };
  const isRoot = (row: Category) => (row.parentId ?? null) === null;

  return {
    async beforeDelete(row) {
      return isRoot(row) ? linesOf(row) : null;
    },
    async beforeSave(row, input) {
      const moves = isRoot(row) && typeof input['parentId'] === 'string';
      const warned = moves ? await linesOf(row) : null;
      return warned === null
        ? null
        : {
            ...warned,
            heading: 'catalog.categories.move.heading',
            confirm: 'catalog.categories.move.confirm',
          };
    },
  };
}
