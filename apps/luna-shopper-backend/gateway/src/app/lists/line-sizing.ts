import {
  ITEM_LOOKUP_LIMITS,
  ITEM_PATTERNS,
  type GetItemsRequest,
  type GetItemsResult,
  type ProductSizing,
} from '@portfolio/luna-shopper/contracts';
import type { NatsClient } from '../messaging/nats-client';

/**
 * The size fields of the products an add names (plan 0299, section 5.2).
 *
 * Core holds the lines and no catalog, so it cannot say what a pack or a piece
 * of a product holds. An add that meets a line of another unit converts with
 * what this reads, which the gateway sends beside the products.
 *
 * It refuses nothing. Any line counts in any unit (plan 0299 E1), and a
 * catalog that fails leaves the add as it is: core then converts nothing, and
 * an add that needed it is refused with `line_unit_differs`.
 *
 * A plain class over the client rather than a provider, so the controllers it
 * serves keep the constructors their specs build them with.
 */
export class LineSizing {
  constructor(private readonly nats: NatsClient) {}

  /**
   * The size fields of these products by id, or null when catalog failed or
   * there is none to ask about. A product catalog does not name is absent.
   */
  async sizingOf(
    itemIds: readonly string[]
  ): Promise<Map<string, ProductSizing> | null> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) {
      return null;
    }
    const sizing = new Map<string, ProductSizing>();
    for (let at = 0; at < ids.length; at += ITEM_LOOKUP_LIMITS.maxIds) {
      // No scopes, so catalog reads no price: the size fields are enough.
      const req: GetItemsRequest = {
        ids: ids.slice(at, at + ITEM_LOOKUP_LIMITS.maxIds),
      };
      try {
        const found = await this.nats.send<GetItemsResult>(
          ITEM_PATTERNS.getMany,
          req
        );
        if (!Array.isArray(found?.items)) {
          return null;
        }
        for (const item of found.items) {
          sizing.set(item.id, {
            defaultUnit: item.defaultUnit,
            unitSize: item.unitSize ?? null,
            approxWeight: item.approxWeight ?? null,
          });
        }
      } catch {
        return null;
      }
    }
    return sizing;
  }
}

/**
 * The part of a sizing read that is about these products, as the `sizing`
 * field of an add to core, or no field when nothing is known about any.
 */
export function sizingField(
  sizing: ReadonlyMap<string, ProductSizing> | null,
  itemIds: readonly string[] | undefined
): { sizing?: Record<string, ProductSizing> } {
  const known = (itemIds ?? []).flatMap((id) => {
    const found = sizing?.get(id);
    return found === undefined ? [] : [[id, found] as const];
  });
  return known.length > 0 ? { sizing: Object.fromEntries(known) } : {};
}
