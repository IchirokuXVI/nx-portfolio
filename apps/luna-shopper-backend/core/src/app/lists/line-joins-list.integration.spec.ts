import {
  LineApprovalStatus,
  type LineView,
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import { fakeLineClaims } from '../baskets/line-claims.fake';
import {
  CORE_ENTITIES,
  LineSettlement,
  ListAccess,
  ListLine,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { LineChangeRecorder } from './changes/line-change.recorder';
import { LineMergeService } from './line-merge.service';
import { LineService } from './line.service';
import { ListAccessService } from './list-access.service';

/**
 * A line that joins a list goes to the top (backend plan 0296, section 1).
 *
 * Against Postgres, because the claims are about an order: the index, the
 * `(joinedAt, id)` cursor and what three digits of a `timestamptz(3)` hold
 * are facts about the database, not about a sorted array.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 4 --services core
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:43311/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=line-joins-list.integration.spec.ts
 *
 * The buys and their undo are in `settle-keeps-line.integration.spec.ts` and
 * `basket-applied.integration.spec.ts`, beside the services that make them,
 * and the migration is in `line-joined-at.migration.integration.spec.ts`.
 */
describeIntegration(
  'a line that joins a list goes to the top (real Postgres)',
  () => {
    let dataSource: DataSource;
    let lines: LineService;
    const emitted: { event: RealtimeEvent; payload: LineView }[] = [];

    const ids = { zone: '', list: '', owner: randomUUID() };
    const LONG_AGO = Date.parse('2026-01-01T00:00:00.000Z');

    beforeAll(async () => {
      dataSource = new DataSource({
        type: 'postgres',
        url: requiredEnv('CORE_DB_URL'),
        entities: CORE_ENTITIES,
        synchronize: false,
      });
      await dataSource.initialize();

      const membershipRepo = dataSource.getRepository(ZoneMembership);
      const listAccess = new ListAccessService(
        dataSource.getRepository(ShoppingList),
        dataSource.getRepository(ListAccess),
        dataSource.getRepository(ListLine),
        new ZoneAuthzService(membershipRepo)
      );

      lines = new LineService(
        dataSource,
        dataSource.getRepository(ListLine),
        dataSource.getRepository(ListLineItem),
        dataSource.getRepository(ListLineGroupRemoval),
        dataSource.getRepository(LineSettlement),
        listAccess,
        fakeLineClaims().service,
        {
          emit: (event: RealtimeEvent, _zoneId: string, payload: LineView) =>
            emitted.push({ event, payload }),
        } as never,
        new CoreAuditService(dataSource),
        new LineMergeService(new LineChangeRecorder()),
        new LineChangeRecorder(),
        fakeBasketAnnouncer()
      );

      const zone = await dataSource.getRepository(Zone).save(
        dataSource.getRepository(Zone).create({
          name: 'Join Zone',
          status: ZoneStatus.ACTIVE,
          ownerUserId: ids.owner,
          config: {},
        })
      );
      ids.zone = zone.id;
      await membershipRepo.save(
        membershipRepo.create({
          zoneId: zone.id,
          userId: ids.owner,
          username: 'Owner',
          role: ZoneRole.OWNER,
          status: MembershipStatus.APPROVED,
        })
      );
      const list = await dataSource.getRepository(ShoppingList).save(
        dataSource.getRepository(ShoppingList).create({
          zoneId: zone.id,
          name: 'Groceries',
          createdByUserId: ids.owner,
        })
      );
      ids.list = list.id;
    });

    afterAll(async () => {
      if (ids.zone) {
        await dataSource.getRepository(Zone).delete({ id: ids.zone });
      }
      await dataSource?.destroy();
    });

    beforeEach(async () => {
      await dataSource.getRepository(ListLine).delete({ listId: ids.list });
      emitted.length = 0;
    });

    /**
     * A line written straight to the table, joined `secondsAgo` before
     * {@link LONG_AGO}, so the newest of several seeds is the one with the
     * smallest number.
     */
    async function seed(
      content: string,
      quantity: number,
      secondsAgo: number,
      position = secondsAgo
    ): Promise<ListLine> {
      const repo = dataSource.getRepository(ListLine);
      return repo.save(
        repo.create({
          listId: ids.list,
          content,
          quantity,
          position,
          joinedAt: new Date(LONG_AGO - secondsAgo * 1000),
          approvalStatus: LineApprovalStatus.APPROVED,
          createdByUserId: ids.owner,
          version: 1,
        })
      );
    }

    /** The list as a reader with no order is served it. */
    async function contents(order?: string): Promise<string[]> {
      const page = await lines.list({
        userId: ids.owner,
        listId: ids.list,
        limit: 100,
        ...(order ? { order } : {}),
      });
      return page.items.map((line) => line.content);
    }

    const joinedAtOf = async (id: string) =>
      (
        await dataSource.getRepository(ListLine).findOneByOrFail({ id })
      ).joinedAt.getTime();

    it('reads a single add first on a list of three (spec 1)', async () => {
      await seed('Bread', 1, 3);
      await seed('Eggs', 1, 2);
      await seed('Rice', 1, 1);

      const { line } = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'Milk',
      });

      expect(await contents()).toEqual(['Milk', 'Rice', 'Eggs', 'Bread']);
      // The answer and the event both carry it (spec 12).
      expect(line.joinedAt).toEqual(expect.any(String));
      const added = emitted.find((e) => e.event === RealtimeEvent.LineAdded);
      expect(added?.payload.joinedAt).toBe(line.joinedAt);
    });

    it('reads a batch of three above the old lines, in the order given (spec 2)', async () => {
      await seed('Bread', 1, 2);
      await seed('Eggs', 1, 1);

      await lines.addMany({
        userId: ids.owner,
        listId: ids.list,
        items: [{ content: 'Milk' }, { content: 'Tea' }, { content: 'Salt' }],
      });

      expect(await contents()).toEqual([
        'Milk',
        'Tea',
        'Salt',
        'Eggs',
        'Bread',
      ]);
    });

    it('moves a line first on a step from 0 to 1, and not on a step from 1 to 2 (spec 3)', async () => {
      const milk = await seed('Milk', 0, 5);
      await seed('Bread', 1, 1);

      const stepped = await lines.addQuantity({
        userId: ids.owner,
        lineId: milk.id,
        delta: 1,
        unit: 'UNIT',
      });
      expect(await contents()).toEqual(['Milk', 'Bread']);
      // The answer of a step and its event carry it (spec 12).
      const joined = await joinedAtOf(milk.id);
      expect(stepped.joinedAt).toBe(new Date(joined).toISOString());
      const updated = emitted.find(
        (e) => e.event === RealtimeEvent.LineUpdated
      );
      expect(updated?.payload.joinedAt).toBe(stepped.joinedAt);

      await lines.addQuantity({
        userId: ids.owner,
        lineId: milk.id,
        delta: 1,
        unit: 'UNIT',
      });
      expect(await joinedAtOf(milk.id)).toBe(joined);
    });

    it('moves a line on an amount set from 0 to 3, and not from 2 to 3 (spec 4)', async () => {
      const milk = await seed('Milk', 0, 5);
      const eggs = await seed('Eggs', 2, 4);
      await seed('Bread', 1, 1);

      await lines.update({ userId: ids.owner, lineId: milk.id, quantity: 3 });
      expect(await contents()).toEqual(['Milk', 'Bread', 'Eggs']);

      await lines.update({ userId: ids.owner, lineId: eggs.id, quantity: 3 });
      expect(await joinedAtOf(eggs.id)).toBe(LONG_AGO - 4000);
    });

    it('moves a hidden line at 0 that a typed add lands on, and not a line at 2 (spec 5)', async () => {
      const milk = await seed('Milk', 0, 5);
      const eggs = await seed('Eggs', 2, 4);
      await seed('Bread', 1, 1);

      const raised = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'milk',
      });
      expect(raised.outcome).toBe('RAISED');
      expect(raised.line.id).toBe(milk.id);
      expect(await contents()).toEqual(['Milk', 'Bread', 'Eggs']);
      // The answer of an add carries it (spec 12).
      expect(raised.line.joinedAt).toBe(
        new Date(await joinedAtOf(milk.id)).toISOString()
      );

      const met = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'Eggs',
      });
      expect(met.line.id).toBe(eggs.id);
      expect(await joinedAtOf(eggs.id)).toBe(LONG_AGO - 4000);
    });

    it('gives a line at 0 merged with a line at 2 the joinedAt of the line at 2 (spec 8)', async () => {
      // Oat is first on the list and at 0; Milk is lower and asks for 2. The
      // rename merges them, and the merged line keeps Milk's place, the one a
      // person could see.
      const oat = await seed('Oat', 0, 1);
      const milk = await seed('Milk', 2, 5);
      await seed('Bread', 1, 3);

      const merged = await lines.update({
        userId: ids.owner,
        lineId: oat.id,
        content: 'Milk',
        confirmMerge: true,
      });

      // Oat was first on the list, so it survives and carries the merge.
      expect(merged.id).toBe(oat.id);
      expect(merged.absorbedLineId).toBe(milk.id);
      expect(await joinedAtOf(oat.id)).toBe(LONG_AGO - 5000);
      // The answer of a merge carries it (spec 12).
      expect(merged.joinedAt).toBe(new Date(LONG_AGO - 5000).toISOString());
      expect(await contents()).toEqual(['Bread', 'Milk']);
    });

    it('walks five lines once each in joined order, two of them in one millisecond (spec 9)', async () => {
      const seeded = [
        await seed('A', 1, 1),
        await seed('B', 1, 2),
        await seed('C', 1, 2),
        await seed('D', 1, 3),
        await seed('E', 1, 4),
      ];
      // The two of one millisecond read by id descending.
      const [b, c] = [seeded[1], seeded[2]].sort((x, y) =>
        x.id > y.id ? -1 : 1
      );
      const expected = ['A', b.content, c.content, 'D', 'E'];

      const walked: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const read = await lines.list({
          userId: ids.owner,
          listId: ids.list,
          limit: 2,
          order: 'joined',
          ...(cursor ? { cursor } : {}),
        });
        walked.push(...read.items.map((line) => line.content));
        if (!read.nextCursor) {
          break;
        }
        cursor = read.nextCursor;
      }

      expect(walked).toEqual(expected);
      // And the default is that order.
      expect(await contents()).toEqual(expected);
    });

    it('still answers order=position by position ascending (spec 10)', async () => {
      // Positions that disagree with the joined order.
      await seed('First by position', 1, 1, 30);
      await seed('Second by position', 1, 2, 10);
      await seed('Third by position', 1, 3, 20);

      expect(await contents('position')).toEqual([
        'Second by position',
        'Third by position',
        'First by position',
      ]);
    });

    it('lands an add on the line first on the list of two of one name (spec 11)', async () => {
      // Two lines of one name, which plan 0091 migrated without merging. The
      // add used to land on the lower position; it lands on the line a person
      // sees first now (backend plan 0296 D3; the owner, 2026-12-18).
      const older = await seed('Milk', 0, 9, 1);
      const newer = await seed('Milk', 0, 2, 2);

      const raised = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'Milk',
      });

      expect(raised.line.id).toBe(newer.id);
      expect(
        (
          await dataSource
            .getRepository(ListLine)
            .findOneByOrFail({ id: older.id })
        ).quantity
      ).toBe(0);
    });
  }
);
