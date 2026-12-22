import {
  LineApprovalStatus,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource, type DeepPartial } from 'typeorm';
import { CORE_ENTITIES, ListLine, ShoppingList, Zone } from '../entities';
import { AdminCategoryUsageService } from './admin-category-usage.service';
import type { CorePlatformAdminService } from './platform-admin.service';

/**
 * How many lines draw a category (backend plan 0297, D8), against Postgres.
 *
 * What it must not count is the claim: a line with a product hides the
 * category it stores, and a deleted line is drawn nowhere.
 */
describeIntegration('category usage (real Postgres)', () => {
  const ADMIN = { userId: 'admin-1', adminToken: 'good' };
  const [DAIRY, BAKERY] = [randomUUID(), randomUUID()];

  let dataSource: DataSource;
  const requireAdmin = jest.fn(async () => 'admin-1');
  let service: AdminCategoryUsageService;
  const zoneIds: string[] = [];

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: requiredEnv('CORE_DB_URL'),
      entities: CORE_ENTITIES,
      synchronize: false,
    });
    await dataSource.initialize();
    service = new AdminCategoryUsageService(dataSource, {
      requireAdmin,
    } as unknown as CorePlatformAdminService);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      for (const id of zoneIds) {
        await dataSource.getRepository(Zone).delete({ id });
      }
      await dataSource.destroy();
    }
  });

  /** One list of a household of its own, holding these lines. */
  async function household(lines: DeepPartial<ListLine>[]): Promise<void> {
    const owner = randomUUID();
    const zones = dataSource.getRepository(Zone);
    const zone = await zones.save(
      zones.create({
        name: 'Usage Zone',
        status: ZoneStatus.ACTIVE,
        ownerUserId: owner,
        config: {},
      })
    );
    zoneIds.push(zone.id);
    const lists = dataSource.getRepository(ShoppingList);
    const list = await lists.save(
      lists.create({
        zoneId: zone.id,
        name: 'Groceries',
        createdByUserId: owner,
        autoApproveLines: true,
      })
    );
    const repo = dataSource.getRepository(ListLine);
    for (const [position, line] of lines.entries()) {
      await repo.save(
        repo.create({
          listId: list.id,
          content: `Line ${position}`,
          quantity: 1,
          position,
          createdByUserId: owner,
          approvalStatus: LineApprovalStatus.APPROVED,
          ...line,
        })
      );
    }
  }

  it('counts the lines with no product across households, whatever their amount or approval', async () => {
    await household([
      { categoryId: DAIRY },
      { categoryId: DAIRY, quantity: 0 },
      { categoryId: BAKERY },
      {},
      // Hidden behind its product.
      { categoryId: DAIRY, itemSetHash: 'a'.repeat(64) },
      // Drawn nowhere.
      { categoryId: DAIRY, deletedAt: new Date() },
    ]);
    await household([
      { categoryId: DAIRY, approvalStatus: LineApprovalStatus.REJECTED },
    ]);

    expect(await service.usage({ ...ADMIN, categoryId: DAIRY })).toEqual({
      categoryId: DAIRY,
      listLineCount: 3,
    });
    expect(
      (await service.usage({ ...ADMIN, categoryId: BAKERY })).listLineCount
    ).toBe(1);
  });

  it('answers 0 for a category no line stores', async () => {
    const categoryId = randomUUID();

    expect(await service.usage({ ...ADMIN, categoryId })).toEqual({
      categoryId,
      listLineCount: 0,
    });
  });

  it('refuses a value that is not a uuid', async () => {
    await expect(
      service.usage({ ...ADMIN, categoryId: 'dairy' })
    ).rejects.toMatchObject({
      code: 'validation_failed',
      messageArgs: { field: 'categoryId' },
    });
  });

  it('asks for an operator before it reads', async () => {
    requireAdmin.mockRejectedValueOnce(new Error('not an operator'));

    await expect(
      service.usage({ ...ADMIN, categoryId: DAIRY })
    ).rejects.toThrow('not an operator');
  });
});
