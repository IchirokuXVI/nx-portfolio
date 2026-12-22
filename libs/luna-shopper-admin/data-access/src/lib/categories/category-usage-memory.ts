import { Injectable } from '@angular/core';
import type { Wire } from '@portfolio/luna-shopper-admin/models';
import type { CategoryUsageServiceI } from './category-usage-service';

/** The lines that store each seeded root. A category not named has none. */
const LINES: Readonly<Record<string, number>> = {
  'cat_frozen-foods-and-ice-cream': 12,
  'cat_oils-sauces-and-spices': 1,
};

/** How many lines draw a category, out of memory. */
@Injectable({ providedIn: 'root' })
export class CategoryUsageMemory implements CategoryUsageServiceI {
  async usage(categoryId: string): Promise<Wire.AdminCoreCategoryUsageView> {
    return { categoryId, listLineCount: LINES[categoryId] ?? 0 };
  }
}
