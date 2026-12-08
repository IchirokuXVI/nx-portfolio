import {
  ClientProxyFactory,
  Transport,
  type ClientProxy,
} from '@nestjs/microservices';
import {
  BRAND_PATTERNS,
  brandKey,
  ITEM_PATTERNS,
  type BrandPage,
  type CreateItemsResult,
  type FindItemCreatedFromEntryResult,
  type GetItemsResult,
  type ItemView,
  type MergeItemResult,
  type RegisterBrandsResult,
} from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  runAuditImport,
  type AuditCatalogPort,
  type ChangeFile,
} from './audit-import';

/**
 * Release task 0010 of backend plan 0284, against a real catalog on real
 * Postgres.
 *
 * The unit spec answers with a fake, so only this file proves the messages:
 * the shape a refusal arrives in over NATS, the `expect` catalog compares,
 * `requireRegisteredBrands`, a create's `createdFromEntry` read back by
 * `item.findCreatedFromEntry`, a spelling linked by `brand.update`, and a
 * `catalog_audit` row per write that names the harvester's actor.
 *
 * It needs a catalog service listening on NATS, which the integration step of
 * the pull request workflow does not start (it runs before the services), so
 * it runs only where AUDIT_IMPORT_CATALOG is set. A Luna slot is enough:
 *
 *   LUNA_INTEGRATION=1 AUDIT_IMPORT_CATALOG=1 \
 *     NATS_URL=nats://localhost:<slot nats> HARVESTER_ACTOR_ID=<slot actor> \
 *     CATALOG_DB_URL=postgres://...<slot catalog db> \
 *     npx nx run luna-shopper-backend-harvester:test-integration \
 *     --testFile=audit-import.integration.spec.ts
 */

const withCatalog = process.env['AUDIT_IMPORT_CATALOG']
  ? describeIntegration
  : describe.skip;

/** A category every migrated catalog holds (the taxonomy is a migration). */
const CATEGORY = 'deodorants';

withCatalog('release task 0010, the audit import (real catalog)', () => {
  let client: ClientProxy;
  let catalogDb: DataSource;
  let actor: string;
  let catalog: AuditCatalogPort;
  const run = randomUUID().slice(0, 8);

  const send = async <T>(subject: string, payload: Record<string, unknown>) => {
    const { firstValueFrom } = await import('rxjs');
    return firstValueFrom(client.send<T>(subject, payload));
  };

  beforeAll(async () => {
    actor = requiredEnv('HARVESTER_ACTOR_ID');
    client = ClientProxyFactory.create({
      transport: Transport.NATS,
      options: { servers: [requiredEnv('NATS_URL')] },
    });
    await client.connect();
    catalogDb = new DataSource({
      type: 'postgres',
      url: requiredEnv('CATALOG_DB_URL'),
      entities: [],
      synchronize: false,
    });
    await catalogDb.initialize();
    const findBrand = async (label: string) => {
      const page = await send<BrandPage>(BRAND_PATTERNS.list, {
        userId: actor,
        query: label,
        limit: 100,
      });
      const found = page.items.find((b) => b.key === brandKey(label));
      return found
        ? {
            id: found.id,
            key: found.key,
            label: found.label,
            canonicalBrandId: found.canonicalBrandId,
          }
        : null;
    };
    catalog = {
      getMany: async (ids) =>
        (await send<GetItemsResult>(ITEM_PATTERNS.getMany, { ids })).items,
      updateMany: async (items) => {
        await send(ITEM_PATTERNS.updateMany, {
          userId: actor,
          items,
          requireRegisteredBrands: true,
        });
      },
      createMany: async (items) =>
        (
          await send<CreateItemsResult>(ITEM_PATTERNS.createMany, {
            userId: actor,
            items,
          })
        ).items,
      findCreatedFromEntry: async (createdFromEntry) =>
        (
          await send<FindItemCreatedFromEntryResult>(
            ITEM_PATTERNS.findCreatedFromEntry,
            { userId: actor, createdFromEntry }
          )
        ).item,
      findBrand,
      registerBrand: async (label) => {
        const { results } = await send<RegisterBrandsResult>(
          BRAND_PATTERNS.registerMany,
          { userId: actor, brands: [{ label }] }
        );
        const refused = results.find((r) => r.reason !== null);
        if (refused?.reason) throw { code: refused.reason.code };
      },
      createSpelling: async (label, canonicalBrandId) => {
        await send(BRAND_PATTERNS.create, {
          userId: actor,
          label,
          canonicalBrandId,
        });
      },
      linkSpelling: async (brandId, canonicalBrandId) => {
        await send(BRAND_PATTERNS.update, {
          userId: actor,
          brandId,
          canonicalBrandId,
        });
      },
      merge: (req) =>
        send<MergeItemResult>(ITEM_PATTERNS.merge, { userId: actor, ...req }),
    };
  }, 60_000);

  afterAll(async () => {
    await client?.close();
    if (catalogDb?.isInitialized) await catalogDb.destroy();
  });

  async function seed(names: string[], brand: string): Promise<ItemView[]> {
    return catalog.createMany(
      names.map((es) => ({
        name: { es, en: `${es} en` },
        brand,
        unitSize: 50,
        defaultUnit: 'MILLILITER' as never,
        categorySlugs: [CATEGORY],
      }))
    );
  }

  it('writes a file of each op once, then finds every change already there', async () => {
    const oldBrand = `Vieja ${run}`;
    const newBrand = `Nueva ${run}`;
    const spelling = `Viejisima ${run}`;
    await catalog.registerBrand(oldBrand);
    await catalog.registerBrand(spelling);
    const [edited, splitOne, mergedOne, survivor, moved] = await seed(
      [
        `Editado ${run}`,
        `Rojo o azul ${run}`,
        `Doble ${run}`,
        `Doble bis ${run}`,
        `Movido ${run}`,
      ],
      oldBrand
    );
    const identity = (item: ItemView) => ({
      name: { es: item.name.es as string, en: item.name.en as string },
      brand: oldBrand,
    });
    const file: ChangeFile = {
      brands: [
        { op: 'brand', label: newBrand, canonicalLabel: null },
        { op: 'brand', label: spelling, canonicalLabel: newBrand },
      ],
      edits: [
        {
          op: 'edit',
          itemId: edited.id,
          fields: {
            name: {
              from: identity(edited).name,
              to: { es: `Editado nuevo ${run}`, en: `Edited ${run}` },
            },
            brand: { from: oldBrand, to: newBrand },
            unitSize: { from: 50, to: 75 },
          },
          identity: identity(edited),
          proposals: [1],
        },
        {
          op: 'edit',
          itemId: moved.id,
          fields: { unitSize: { from: 50, to: 75 } },
          identity: identity(moved),
          proposals: [2],
        },
      ],
      splits: [
        {
          op: 'split',
          itemId: splitOne.id,
          identity: identity(splitOne),
          keep: { es: `Rojo ${run}`, en: `Red ${run}` },
          create: [{ es: `Azul ${run}`, en: `Blue ${run}` }],
          proposals: [3],
        },
      ],
      merges: [
        {
          op: 'merge',
          itemId: mergedOne.id,
          intoItemId: survivor.id,
          identities: {
            [mergedOne.id]: identity(mergedOne),
            [survivor.id]: identity(survivor),
          },
          allowSecondArticle: false,
          proposals: [4],
        },
      ],
    };
    // The second edit's product moves after the count: it is not written.
    await send(ITEM_PATTERNS.update, {
      userId: actor,
      itemId: moved.id,
      unitSize: 60,
    });

    const first: string[] = [];
    await runAuditImport({ catalog, log: (l) => first.push(l) }, file, {
      mode: 'write',
      max: { brand: 2, edit: 2, split: 1, merge: 1 },
    });
    expect(first).toEqual(
      expect.arrayContaining([
        'brand written 2',
        'edit written 1',
        'edit conflict 1',
        'split written 1',
      ])
    );
    // A service may not merge today: the dry run is refused and nothing is sent.
    const merged = first.includes('merge written 1');
    if (!merged) expect(first).toContain('merge refused forbidden 1');

    const [after] = await catalog.getMany([edited.id]);
    expect(after).toMatchObject({
      name: { es: `Editado nuevo ${run}` },
      brand: newBrand,
      unitSize: 75,
    });
    const [movedAfter] = await catalog.getMany([moved.id]);
    expect(movedAfter.unitSize).toBe(60);
    const variant = await catalog.findCreatedFromEntry(
      `audit-import-0010:${splitOne.id}:1`
    );
    expect(variant).toMatchObject({
      name: { es: `Azul ${run}` },
      brand: oldBrand,
      unitSize: 50,
    });
    expect((await catalog.findBrand(spelling))?.canonicalBrandId).toBe(
      (await catalog.findBrand(newBrand))?.id
    );

    const audited = (await catalogDb.query(
      `SELECT count(*)::int AS n FROM "catalog_audit" WHERE "actorId" = $1 AND "entityId" = ANY($2)`,
      [actor, [edited.id, splitOne.id, moved.id]]
    )) as { n: number }[];
    // Three creates of the seed, the move made by hand, the edit and the
    // rename of the split.
    expect(audited[0].n).toBe(6);

    const second: string[] = [];
    await runAuditImport({ catalog, log: (l) => second.push(l) }, file, {
      mode: 'count',
    });
    expect(second).toEqual(
      expect.arrayContaining([
        'brand apply 0',
        'brand already 2',
        'edit apply 0',
        'edit already 1',
        'edit conflict 1',
        'split apply 0',
        'split already 1',
        `merge apply ${merged ? 0 : 1}`,
      ])
    );
  }, 120_000);
});
