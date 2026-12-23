import { inject } from '@angular/core';
import type { Wire } from '@portfolio/luna-shopper-admin/models';
import { serviceToken } from '@portfolio/shared/data-access';
import { CategoryUsageMemory } from './category-usage-memory';

/** What the shopping lists know about a category (backend plan 0297, D8). */
export interface CategoryUsageServiceI {
  /**
   * How many lines of shopping lists draw this category. A category no line
   * stores answers 0.
   */
  usage(categoryId: string): Promise<Wire.AdminCoreCategoryUsageView>;
}

/**
 * Inject THIS token, never a concrete class.
 *
 * The default is the in memory implementation. `app-providers.ts` binds the
 * HTTP one beside the `HttpClient` it depends on.
 */
export const CATEGORY_USAGE_SERVICE = serviceToken<CategoryUsageServiceI>(
  'CATEGORY_USAGE_SERVICE',
  () => inject(CategoryUsageMemory)
);
