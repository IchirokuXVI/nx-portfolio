import { inject } from '@angular/core';
import { CATEGORY_USAGE_SERVICE } from '@portfolio/luna-shopper-admin/data-access';
import type {
  Wire,
  WriteWarning,
  WriteWarnings,
} from '@portfolio/luna-shopper-admin/models';

type Category = Wire.CatalogCategoryView;

/**
 * What a category says before lines of shopping lists lose it (admin plan 0077).
 *
 * A line of a shopping list with no product stores the id of a root, in
 * another database. Delete the root, or put it inside another one, and each
 * of those lines reads "Unknown category". The operator is told how many and
 * may go on: nothing here refuses, and nor does the server.
 *
 * **A delete asks about every category, a root or not.** A line takes the id of
 * a root only, but a root that is moved inside another keeps its id, and so do
 * the lines that stored it. Until the delete, a move back to the top level
 * gives them their name again. After it nothing does.
 *
 * **A move asks about a root only.** The lines of a category inside another read
 * "Unknown category" already, wherever it goes.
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
    beforeDelete: linesOf,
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
