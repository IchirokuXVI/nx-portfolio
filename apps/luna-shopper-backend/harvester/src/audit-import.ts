import 'reflect-metadata';

import { ClientProxyFactory, Transport } from '@nestjs/microservices';
import {
  BRAND_PATTERNS,
  brandKey,
  ITEM_PATTERNS,
  type BrandPage,
  type CreateItemsResult,
  type FindItemCreatedFromEntryResult,
  type GetItemsResult,
  type MergeItemResult,
  type RegisterBrandsResult,
} from '@portfolio/luna-shopper/contracts';
import { readFileSync } from 'node:fs';
import { firstValueFrom, timeout } from 'rxjs';
import {
  describe,
  parseAuditImportArgs,
  parseChangeFile,
  runAuditImport,
  type AuditCatalogPort,
} from './app/release-tasks/audit-import';

/**
 * How long one catalog answer may take. A batch of 100 edits and a merge with
 * its moves are the longest, and both are one transaction.
 */
const ASK_TIMEOUT_MS = 120_000;

/**
 * The harvester's one off command of backend plan 0284, INSIDE the image.
 *
 * `webpack.config.js` emits it as `audit-import.js` beside `main.js`, and
 * release task 0010 pipes its change file into `kubectl exec -i
 * deploy/luna-shopper-backend-harvester -- node audit-import.js`. It speaks to
 * catalog over NATS as the harvester's service actor, the way `kilo-pieces.ts`
 * does, and to nothing else.
 *
 *   node audit-import.js --count < changes.jsonl
 *       prints `<phase> <class> <n>` for each phase (brand, edit, split,
 *       merge) and each class (missing, merged, identity, already, conflict,
 *       apply). Writes nothing.
 *
 *   node audit-import.js --max-brand N --max-edit N --max-split N --max-merge N
 *       counts, refuses before any write when an `apply` is above its
 *       ceiling, then writes phase by phase and prints `<phase> written <n>`,
 *       `<phase> refused <n>` with one line per refusal code, and `<phase>
 *       found <class> <n>` for what the write itself found moved.
 *
 *   node audit-import.js --verify < changes.jsonl
 *       the count, then one line per change with the product id, its class and
 *       its values. Only a person runs it, over SSH: it prints ids.
 *
 * It needs NATS_URL and HARVESTER_ACTOR_ID, which the pod already has.
 */
async function run(): Promise<number> {
  const options = parseAuditImportArgs(process.argv.slice(2));
  const file = parseChangeFile(readFileSync(0, 'utf8'));
  const natsUrl = process.env['NATS_URL'];
  const actor = process.env['HARVESTER_ACTOR_ID'];
  if (!natsUrl || !actor) {
    throw new Error(
      'NATS_URL and HARVESTER_ACTOR_ID must both be set. Inside a pod they ' +
        'arrive from the Secret of the environment through _env.tpl, and ' +
        'catalog knows the actor through SERVICE_ACTOR_IDS.'
    );
  }

  const client = ClientProxyFactory.create({
    transport: Transport.NATS,
    options: { servers: [natsUrl] },
  });
  const send = <T>(subject: string, payload: Record<string, unknown>) =>
    firstValueFrom(
      client.send<T>(subject, payload).pipe(timeout(ASK_TIMEOUT_MS))
    );
  const findBrand = async (label: string) => {
    const key = brandKey(label);
    const page = await send<BrandPage>(BRAND_PATTERNS.list, {
      userId: actor,
      query: label,
      limit: 100,
    });
    const found = page.items.find((brand) => brand.key === key);
    return found
      ? {
          id: found.id,
          key: found.key,
          label: found.label,
          canonicalBrandId: found.canonicalBrandId,
        }
      : null;
  };
  const catalog: AuditCatalogPort = {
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
      if (refused?.reason) {
        throw { code: refused.reason.code };
      }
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

  try {
    await client.connect();
    return await runAuditImport(
      { catalog, log: (line) => console.log(line) },
      file,
      options
    );
  } finally {
    await client.close();
  }
}

run().then(
  (code) => process.exit(code),
  (err) => {
    // A class name and a code, never a message that could quote a product.
    console.error(describe(err));
    process.exit(1);
  }
);
