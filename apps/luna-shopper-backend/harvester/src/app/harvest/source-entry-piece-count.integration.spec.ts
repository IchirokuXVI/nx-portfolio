import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ClientProxy } from '@nestjs/microservices';
import {
  CATEGORY_PATTERNS,
  ITEM_PATTERNS,
  PriceSourceKind,
  SourceEntryStatus,
  SUPERMARKET_PATTERNS,
  UnitOfMeasure,
} from '@portfolio/luna-shopper/contracts';
import { ERROR_CODES } from '@portfolio/luna-shopper/platform';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defer, from } from 'rxjs';
import { DataSource, type Repository } from 'typeorm';
// Catalog's own code, run in this process against catalog's own database,
// as `settle-across-services.integration.spec.ts` does. Catalog is an
// application and exports no library, so only a spec reaches across.
/* eslint-disable @nx/enforce-module-boundaries */
import { CatalogAuditService } from '../../../../catalog/src/app/catalog/catalog-audit.service';
import { CategoryService } from '../../../../catalog/src/app/catalog/category.service';
import { itemEanStoreOf } from '../../../../catalog/src/app/catalog/item-ean.store';
import { ItemService } from '../../../../catalog/src/app/catalog/item.service';
import { PlatformAdminService as CatalogGate } from '../../../../catalog/src/app/catalog/platform-admin.service';
import { ProductGroupService } from '../../../../catalog/src/app/catalog/product-group.service';
import { CATALOG_MIGRATIONS } from '../../../../catalog/src/app/db/migrations';
import {
  Brand,
  CATALOG_ENTITIES,
  Category,
  Item,
  ProductGroup,
  Supermarket,
  SupermarketItem,
} from '../../../../catalog/src/app/entities';
import type { CatalogEventsPublisher } from '../../../../catalog/src/app/events/catalog-events.publisher';
/* eslint-enable @nx/enforce-module-boundaries */
import {
  HARVESTER_ENTITIES,
  HarvestRun,
  SourceCatalogEntry,
  SourceEntryAvailability,
  SourceEntryPrice,
  SupermarketSource,
} from '../entities';
import { CatalogClient } from './catalog-client.service';
import type { PlatformAdminService } from './platform-admin.service';
import { SourceEntryAvailabilityWriter } from './source-entry-availability';
import { SourceEntrySettler } from './source-entry-settle';
import { SourceEntryPriceWriter } from './source-entry-write';
import { SourceEntryService } from './source-entry.service';
import type { SupermarketSourceService } from './supermarket-source.service';

/**
 * A product created from a queued row with the piece count the request
 * states (plan 0285, section 3), across the harvester and catalog.
 *
 * What a fake cannot prove: that the count reaches catalog beside the pack
 * count the row itself read (the fallback of plan 0162), and that catalog's
 * own check reads the product as it will be saved, so a count the row's pack
 * makes wrong is refused and nothing of the row is decided.
 *
 * **What is real.** `SourceEntryService` and `CatalogClient` over the
 * harvester's database, and catalog's `ItemService` over a schema this spec
 * migrates with catalog's own migrations. **What is not.** NATS: the client
 * hands each message to catalog's service for that pattern in this process,
 * as the settle spec beside this one does.
 *
 *   LUNA_INTEGRATION=1 \
 *   HARVESTER_DB_URL=postgres://luna_harvester:luna_harvester@localhost:<port>/luna_harvester \
 *   CATALOG_DB_URL=postgres://luna_catalog:luna_catalog@localhost:<port>/luna_catalog \
 *     npx nx run luna-shopper-backend-harvester:test-integration \
 *       --testFile=source-entry-piece-count.integration.spec.ts
 *
 * `CATALOG_DB_URL` is read from catalog's own `.env` when it is not exported.
 */
const SCHEMA = 'plan0285_piece_count_on_create';

/** The harvester, as catalog knows it. */
const HARVESTER = '28500000-0000-4000-b000-000000000001';
const OPERATOR = 'owner-1';
/** A chain nothing else in the harvester's database uses, so cleanup is exact. */
const CHAIN = '28500000-0000-4000-b000-0000000000c1';

/** Catalog's database, from the environment or from catalog's own `.env`. */
function catalogDbUrl(): string {
  const exported = process.env['CATALOG_DB_URL'];
  if (exported) {
    return exported;
  }
  const file = join(__dirname, '../../../../catalog/.env');
  const line = existsSync(file)
    ? /^CATALOG_DB_URL=(.+)$/m.exec(readFileSync(file, 'utf8'))
    : null;
  if (!line) {
    throw new Error(
      'CATALOG_DB_URL is not set and apps/luna-shopper-backend/catalog/.env ' +
        'does not state it. This spec runs catalog against its own database: ' +
        'run the slot script, or export the variable.'
    );
  }
  return line[1].trim();
}

describeIntegration(
  'a product created from a queued row states its piece count (real Postgres)',
  () => {
    let harvester: DataSource;
    let catalog: DataSource;
    let entries: Repository<SourceCatalogEntry>;
    let service: SourceEntryService;
    let leaf: string;

    beforeAll(async () => {
      // --- catalog: a schema of its own, migrated by catalog's migrations ---
      const url = catalogDbUrl();
      const bootstrap = new DataSource({ type: 'postgres', url });
      await bootstrap.initialize();
      await bootstrap.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await bootstrap.query(`CREATE SCHEMA "${SCHEMA}"`);
      await bootstrap.destroy();
      catalog = new DataSource({
        type: 'postgres',
        url,
        schema: SCHEMA,
        entities: CATALOG_ENTITIES,
        migrations: CATALOG_MIGRATIONS,
        synchronize: false,
        extra: { options: `-c search_path=${SCHEMA},public` },
      });
      await catalog.initialize();
      await catalog.runMigrations();

      // Catalog's own gate, knowing the harvester as a service.
      const gate = new CatalogGate(new JwtService(), {
        getOrThrow: () => ({
          adminJwtPublicKey: '',
          serviceActorIds: [HARVESTER],
        }),
      } as never);
      const events = {
        itemGroupChanged: jest.fn(),
        productGroupDeleted: jest.fn(),
      } as unknown as CatalogEventsPublisher;
      const audit = new CatalogAuditService(catalog);
      const categories = new CategoryService(
        catalog.getRepository(Category),
        gate,
        audit
      );
      const items = new ItemService(
        catalog.getRepository(Item),
        catalog.getRepository(ProductGroup),
        catalog.getRepository(SupermarketItem),
        catalog.getRepository(Brand),
        new ProductGroupService(
          catalog.getRepository(ProductGroup),
          gate,
          audit,
          events
        ),
        gate,
        audit,
        events,
        categories,
        itemEanStoreOf(catalog)
      );

      // A leaf of the seeded tree, named by slug as a decisions file names it.
      const [row] = (await catalog.query(
        `SELECT c."slug" FROM "categories" c
          WHERE NOT EXISTS (SELECT 1 FROM "categories" k WHERE k."parentId" = c."id")
          ORDER BY c."slug" LIMIT 1`
      )) as { slug: string }[];
      leaf = row.slug;

      // The chain, with no default scope: a bound row with no price is then
      // owed no offer (plan 0182), so the bind asks catalog nothing more.
      const supermarkets = catalog.getRepository(Supermarket);
      await supermarkets.save(
        supermarkets.create({ id: CHAIN, name: { en: 'Chain', es: 'Cadena' } })
      );

      // --- the wire: the real client, and catalog's services behind it ------
      type Handler = (payload: never) => Promise<unknown>;
      const handlers: Record<string, Handler> = {
        [CATEGORY_PATTERNS.tree]: (payload) => categories.tree(payload),
        [ITEM_PATTERNS.create]: (payload) => items.create(payload),
        [SUPERMARKET_PATTERNS.get]: async (payload: {
          supermarketId: string;
        }) => supermarkets.findOneByOrFail({ id: payload.supermarketId }),
      };
      const wire = {
        send: (pattern: string, record: { data: never }) =>
          defer(() => {
            const handler = handlers[pattern];
            if (!handler) {
              throw new Error(`This spec serves no ${pattern}.`);
            }
            return from(handler(record.data));
          }),
      } as unknown as ClientProxy;
      const client = new CatalogClient(wire, {
        getOrThrow: () => ({ actorId: HARVESTER }),
      } as unknown as ConfigService);

      // --- the harvester -----------------------------------------------------
      harvester = new DataSource({
        type: 'postgres',
        url: requiredEnv('HARVESTER_DB_URL'),
        entities: HARVESTER_ENTITIES,
        synchronize: false,
      });
      await harvester.initialize();
      entries = harvester.getRepository(SourceCatalogEntry);
      await clean();

      service = new SourceEntryService(
        entries,
        harvester.getRepository(SourceEntryPrice),
        harvester.getRepository(HarvestRun),
        client,
        // No source row: the chain's adapter is unknown, which changes
        // nothing for a request that names both languages.
        {
          findBySupermarket: async () => null,
        } as unknown as SupermarketSourceService,
        {
          requireAdmin: async () => OPERATOR,
        } as unknown as PlatformAdminService,
        new SourceEntryPriceWriter(client, entries),
        {} as unknown as ConfigService,
        new SourceEntryAvailabilityWriter(
          harvester.getRepository(SourceEntryAvailability),
          client
        ),
        new SourceEntrySettler(
          entries,
          harvester.getRepository(HarvestRun),
          harvester.getRepository(SupermarketSource),
          client
        )
      );
    }, 240_000);

    afterAll(async () => {
      if (harvester?.isInitialized) {
        await clean();
        await harvester.destroy();
      }
      if (catalog?.isInitialized) {
        await catalog.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
        await catalog.destroy();
      }
    });

    function clean() {
      return harvester.query(
        `DELETE FROM "source_catalog_entries" WHERE "supermarketId" = $1`,
        [CHAIN]
      );
    }

    let seq = 0;

    /** A queued row of 70 g that reads a pack of 2, with no price. */
    async function row(): Promise<string> {
      seq += 1;
      const saved = await entries.save(
        entries.create({
          supermarketId: CHAIN,
          externalId: `plan0285-${Date.now()}-${seq}`,
          sourceKind: PriceSourceKind.OFFICIAL_WEB,
          name: 'Caramelos de fresa',
          brand: null,
          ean: null,
          unitSize: 70,
          sizeUnit: UnitOfMeasure.GRAM,
          sizeFormat: '2 x 70 g',
          packCount: 2,
          categoryPath: [],
          status: SourceEntryStatus.UNRESOLVED,
        })
      );
      return saved.id;
    }

    const create = (entryId: string, pieceCount: number) =>
      service.createItem({
        userId: OPERATOR,
        entryId,
        name: { es: 'Caramelos de fresa', en: 'Strawberry candies' },
        categorySlugs: [leaf],
        pieceCount,
      });

    const stored = (itemId: string) =>
      catalog.query(
        `SELECT "unitSize", "defaultUnit", "packCount", "pieceCount"
           FROM "items" WHERE "id" = $1`,
        [itemId]
      ) as Promise<
        {
          unitSize: string;
          defaultUnit: string;
          packCount: number | null;
          pieceCount: number | null;
        }[]
      >;

    it('stores the pack the row read and the pieces the request states', async () => {
      const entryId = await row();

      const result = await create(entryId, 100);

      const itemId = result.createdItem?.id as string;
      expect(await stored(itemId)).toEqual([
        {
          unitSize: '70.0000',
          defaultUnit: UnitOfMeasure.GRAM,
          packCount: 2,
          pieceCount: 100,
        },
      ]);
      expect(result.entry.status).toBe(SourceEntryStatus.ACTIVE);
      expect(result.entry.itemId).toBe(itemId);
    }, 60_000);

    it('refuses a piece count not above the pack the row read, and decides nothing', async () => {
      const entryId = await row();
      const before = Number(
        (
          (await catalog.query(`SELECT count(*) AS n FROM "items"`)) as {
            n: string;
          }[]
        )[0].n
      );

      await expect(create(entryId, 2)).rejects.toMatchObject({
        code: ERROR_CODES.ITEM_PIECE_COUNT_NOT_ALLOWED,
      });

      expect(
        Number(
          (
            (await catalog.query(`SELECT count(*) AS n FROM "items"`)) as {
              n: string;
            }[]
          )[0].n
        )
      ).toBe(before);
      expect(await entries.findOneByOrFail({ id: entryId })).toMatchObject({
        status: SourceEntryStatus.UNRESOLVED,
        itemId: null,
      });
    }, 60_000);
  }
);
