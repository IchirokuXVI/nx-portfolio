import { JwtService } from '@nestjs/jwt';
import { UnitOfMeasure } from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CATALOG_MIGRATIONS } from '../db/migrations';
import { categoryId } from '../db/taxonomy/ids';
import {
  Brand,
  CATALOG_ENTITIES,
  Category,
  Item,
  ProductGroup,
  SupermarketItem,
} from '../entities';
import { CatalogEventsPublisher } from '../events/catalog-events.publisher';
import { CatalogAuditService } from './catalog-audit.service';
import { CategoryService } from './category.service';
import { itemEanStoreOf } from './item-ean.store';
import { ItemService } from './item.service';
import { PlatformAdminService } from './platform-admin.service';
import { ProductGroupService } from './product-group.service';

/**
 * Products paged by `created` and `updated`, when many share one timestamp.
 *
 * The cursor carries the timestamp of the last row as a JS Date, which holds
 * milliseconds. The columns hold microseconds. A bulk write gives every row of
 * one statement the same timestamp, such as `13:06:13.971466`. The cursor then
 * said `13:06:13.971`, every remaining row of that timestamp compared greater
 * than it, and the next page came back empty. In production the listing
 * stopped at 15,000 of 22,209 products.
 *
 * Only a real Postgres can show this: the claim is about how a row comparison
 * treats a microsecond column against a millisecond cursor. The test gives
 * seven products one timestamp with nonzero microseconds, pages three at a
 * time and asserts every id appears exactly once.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --up
 *   LUNA_INTEGRATION=1 CATALOG_DB_URL=postgres://luna_catalog:luna_catalog@localhost:<port>/luna_catalog \
 *     npx nx run luna-shopper-backend-catalog:test-integration
 */
const SCHEMA = 'item_date_paging_test';
const OWNER = 'ac790000-0000-4000-a000-000000000002';

/** One timestamp for every row, with microseconds a JS Date cannot hold. */
const SHARED_TIMESTAMP = '2026-12-04 13:06:13.971466+00';

describeIntegration('item paging by date (real Postgres)', () => {
  let dataSource: DataSource;
  let items: ItemService;
  let created: string[];

  beforeAll(async () => {
    const url = requiredEnv('CATALOG_DB_URL');

    const bootstrap = new DataSource({ type: 'postgres', url });
    await bootstrap.initialize();
    await bootstrap.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await bootstrap.query(`CREATE SCHEMA "${SCHEMA}"`);
    await bootstrap.destroy();

    dataSource = new DataSource({
      type: 'postgres',
      url,
      schema: SCHEMA,
      entities: CATALOG_ENTITIES,
      migrations: CATALOG_MIGRATIONS,
      synchronize: false,
      // The scratch schema first, `public` behind it for `pg_trgm`: see the
      // search integration spec for that argument in full.
      extra: { options: `-c search_path=${SCHEMA},public` },
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    const admin = new PlatformAdminService(new JwtService(), {
      getOrThrow: () => ({ adminJwtPublicKey: '', serviceActorIds: [OWNER] }),
    } as never);
    const events = {
      itemGroupChanged: jest.fn(),
      productGroupDeleted: jest.fn(),
    } as unknown as CatalogEventsPublisher;
    const audit = new CatalogAuditService(dataSource);
    const groups = new ProductGroupService(
      dataSource.getRepository(ProductGroup),
      admin,
      audit,
      events
    );
    items = new ItemService(
      dataSource.getRepository(Item),
      dataSource.getRepository(ProductGroup),
      dataSource.getRepository(SupermarketItem),
      dataSource.getRepository(Brand),
      groups,
      admin,
      audit,
      events,
      new CategoryService(dataSource.getRepository(Category), admin, audit),
      itemEanStoreOf(dataSource)
    );

    created = [];
    for (let index = 0; index < 7; index += 1) {
      const item = await items.create({
        userId: OWNER,
        name: { en: `Product ${index}`, es: `Producto ${index}` },
        categoryIds: [categoryId('uncategorised')],
        defaultUnit: UnitOfMeasure.UNIT,
      });
      created.push(item.id);
    }
    // One statement, one timestamp, as a bulk import writes them.
    await dataSource.query(
      `UPDATE items SET "createdAt" = $1, "updatedAt" = $1 WHERE id = ANY($2)`,
      [SHARED_TIMESTAMP, created]
    );
  }, 120_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await dataSource.destroy();
    }
  });

  /** Every id across every page, three rows at a time, in the order served. */
  async function collect(order: 'created' | 'updated'): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 20; guard += 1) {
      const result = await items.search({
        userId: OWNER,
        order,
        limit: 3,
        cursor,
      });
      seen.push(...result.items.map((row) => row.id));
      if (result.nextCursor === null) {
        return seen;
      }
      cursor = result.nextCursor;
    }
    throw new Error('the listing never ran out of pages');
  }

  it.each(['created', 'updated'] as const)(
    'lists every product exactly once under %s when all share one timestamp',
    async (order) => {
      const seen = await collect(order);

      expect(seen).toHaveLength(created.length);
      expect([...seen].sort()).toEqual([...created].sort());
    }
  );
});
