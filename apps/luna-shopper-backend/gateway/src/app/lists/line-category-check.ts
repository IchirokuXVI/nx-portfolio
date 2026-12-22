import { Logger } from '@nestjs/common';
import {
  CATEGORY_PATTERNS,
  type CategoryTreeRequest,
  type CategoryTreeView,
} from '@portfolio/luna-shopper/contracts';
import {
  CatalogUnavailableException,
  getRequestContext,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import type { NatsClient } from '../messaging/nats-client';

/**
 * The category a line is allowed (backend plan 0297, target 4).
 *
 * Core stores the id it is told and never reads the catalog, so the gateway
 * refuses an id that is not a root category before it forwards the write. The
 * three adds and the edit all ask here.
 *
 * - **A write that states no category asks nothing.** Null states none: it is
 *   no category on an add and a clear on an edit.
 * - **An unknown id and the id of a child get one answer**,
 *   `validation_failed` naming `categoryId`.
 * - **A catalog that does not answer refuses the write** with 503
 *   `catalog_unavailable`, as `assertKnownChain` does for a chain. This is the
 *   opposite of `LineUnitCheck`, because a wrong id would stay on the line.
 *
 * A plain class over the client rather than a provider, as `LineUnitCheck` is:
 * the controllers keep the constructors their specs build them with.
 */
export class LineCategoryCheck {
  private readonly log = new Logger(LineCategoryCheck.name);

  constructor(private readonly nats: NatsClient) {}

  /**
   * Refuse each stated id that is not a root category. One read of the tree
   * for every id, so a batch add costs one round trip.
   */
  async assertRoots(
    userId: string,
    categoryIds: readonly (string | null | undefined)[]
  ): Promise<void> {
    const stated = categoryIds.filter(
      (id): id is string => id !== undefined && id !== null
    );
    if (stated.length === 0) {
      return;
    }
    const roots = await this.rootIds(userId);
    if (stated.some((id) => !roots.has(id))) {
      throw new ValidationException('categoryId must be a root category', {
        messageArgs: { field: 'categoryId' },
      });
    }
  }

  private async rootIds(userId: string): Promise<ReadonlySet<string>> {
    const req: CategoryTreeRequest = { userId };
    try {
      const tree = await this.nats.send<CategoryTreeView>(
        CATEGORY_PATTERNS.tree,
        req
      );
      return new Set(
        tree.categories
          .filter((category) => category.parentId === null)
          .map((category) => category.id)
      );
    } catch (error) {
      this.log.warn(
        `Line category: catalog could not answer the category tree (correlation ${getRequestContext()?.correlationId ?? 'none'}): ${(error as Error).message}`
      );
      throw new CatalogUnavailableException(
        'The catalog could not be reached to check the category'
      );
    }
  }
}
