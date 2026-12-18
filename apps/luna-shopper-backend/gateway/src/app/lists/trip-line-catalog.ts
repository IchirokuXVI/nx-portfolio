import { Logger } from '@nestjs/common';
import {
  ITEM_LOOKUP_LIMITS,
  ITEM_PATTERNS,
  SUPERMARKET_LOCATION_PATTERNS,
  type GetItemsRequest,
  type GetItemsResult,
  type ShopsByIdRequest,
  type ShopsByIdView,
  type TripBuyShopView,
  type TripLineView,
} from '@portfolio/luna-shopper/contracts';
import type { NatsClient } from '../messaging/nats-client';

/**
 * The catalog half of one old buy of a line (plan 0295, target 6), composed
 * here as the recent shops read composes its shops.
 *
 * Core answers each buy with the id of its shop and of its product, and with
 * the names left null. This names the shops and puts today's photo on each
 * product. **Catalog that does not answer costs nothing but the names**: a
 * failed read is logged and the body is served as core gave it, so a shop
 * keeps its id with null names and a product has no photo.
 *
 * A plain class built by its controller, as `LineUnitCheck` is: it holds the
 * NATS client and nothing else, so it needs no provider.
 */
export class TripLineCatalog {
  private readonly log = new Logger(TripLineCatalog.name);

  constructor(private readonly nats: NatsClient) {}

  async compose(view: TripLineView): Promise<TripLineView> {
    const shopIds = unique(
      view.buys.flatMap((buy) => (buy.shop ? [buy.shop.id] : []))
    );
    const itemIds = unique(
      view.buys.flatMap((buy) => (buy.itemId ? [buy.itemId] : []))
    ).slice(0, ITEM_LOOKUP_LIMITS.maxIds);

    // One after the other, as every composed read here does: two requests in
    // flight at once hold two NATS replies for one answer.
    const shops = await this.shops(shopIds);
    const photos = await this.photos(itemIds);

    return {
      ...view,
      buys: view.buys.map((buy) => ({
        ...buy,
        imageUrl: buy.itemId ? (photos.get(buy.itemId) ?? null) : null,
        shop: buy.shop ? (shops.get(buy.shop.id) ?? buy.shop) : null,
      })),
    };
  }

  private async shops(ids: string[]): Promise<Map<string, TripBuyShopView>> {
    if (ids.length === 0) {
      return new Map();
    }
    try {
      // No profile: `inProfile` is not drawn here, and the shops are named
      // the same against any profile.
      const req: ShopsByIdRequest = {
        supermarketLocationIds: ids,
        profilePostalCodes: [],
      };
      const named = await this.nats.send<ShopsByIdView>(
        SUPERMARKET_LOCATION_PATTERNS.shopsById,
        req
      );
      return new Map(
        named.shops.map((shop) => [
          shop.id,
          {
            id: shop.id,
            name: shop.label,
            address: shop.address,
            supermarketName: shop.supermarketName,
            supermarketLogoUrl: shop.supermarketLogoUrl,
          },
        ])
      );
    } catch (error) {
      this.log.warn(
        `The shops of an old buy were not named: ${messageOf(error)}`
      );
      return new Map();
    }
  }

  private async photos(ids: string[]): Promise<Map<string, string | null>> {
    if (ids.length === 0) {
      return new Map();
    }
    try {
      const req: GetItemsRequest = { ids };
      const found = await this.nats.send<GetItemsResult>(
        ITEM_PATTERNS.getMany,
        req
      );
      return new Map(found.items.map((item) => [item.id, item.imageUrl]));
    } catch (error) {
      this.log.warn(
        `The photos of an old buy were not read: ${messageOf(error)}`
      );
      return new Map();
    }
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
