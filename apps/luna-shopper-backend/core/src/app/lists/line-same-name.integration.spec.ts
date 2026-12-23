import {
  BasketKind,
  BasketStatus,
  LINE_ITEM_SET_MAX,
  LineApprovalStatus,
  LineChangeKind,
  LineItemSource,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  SettlementOutcome,
  ZoneRole,
  ZoneStatus,
  type LineAddNeedsChoiceDetails,
} from '@portfolio/luna-shopper/contracts';
import { LineAddNeedsChoiceException } from '@portfolio/luna-shopper/platform';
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
  Basket,
  BasketTripRow,
  CORE_ENTITIES,
  LineComment,
  LineSettlement,
  ListAccess,
  ListLine,
  ListLineChange,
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

const announcer = fakeBasketAnnouncer();

/**
 * A rename can keep a taken name, and two lines merge by id (backend plan
 * 0293, section 1).
 *
 * Against Postgres, for the reasons `line-rename-merge.integration.spec.ts`
 * gives: rows move between tables under a lock, and two merges of one pair
 * only stay one answer because the list row is held.
 */
describeIntegration(
  'a taken name kept, and a merge by id (real Postgres)',
  () => {
    let dataSource: DataSource;
    let lines: LineService;
    const emit = jest.fn();

    const ids = {
      zone: '',
      list: '',
      other: '',
      owner: randomUUID(),
      writer: randomUUID(),
      reader: randomUUID(),
      decider: randomUUID(),
    };
    const WHOLE = randomUUID();
    const OAT = randomUUID();

    beforeAll(async () => {
      dataSource = new DataSource({
        type: 'postgres',
        url: requiredEnv('CORE_DB_URL'),
        entities: CORE_ENTITIES,
        synchronize: false,
      });
      await dataSource.initialize();

      const memberships = dataSource.getRepository(ZoneMembership);
      lines = new LineService(
        dataSource,
        dataSource.getRepository(ListLine),
        dataSource.getRepository(ListLineItem),
        dataSource.getRepository(ListLineGroupRemoval),
        dataSource.getRepository(LineSettlement),
        new ListAccessService(
          dataSource.getRepository(ShoppingList),
          dataSource.getRepository(ListAccess),
          dataSource.getRepository(ListLine),
          new ZoneAuthzService(memberships)
        ),
        fakeLineClaims().service,
        { emit } as never,
        new CoreAuditService(dataSource),
        new LineMergeService(new LineChangeRecorder()),
        new LineChangeRecorder(),
        announcer
      );

      const zone = await dataSource.getRepository(Zone).save(
        dataSource.getRepository(Zone).create({
          name: 'Same name zone',
          status: ZoneStatus.ACTIVE,
          ownerUserId: ids.owner,
          config: {},
        })
      );
      ids.zone = zone.id;

      const lists = dataSource.getRepository(ShoppingList);
      for (const [key, name] of [
        ['list', 'Groceries'],
        ['other', 'Pharmacy'],
      ] as const) {
        ids[key] = (
          await lists.save(
            lists.create({ zoneId: zone.id, name, createdByUserId: ids.owner })
          )
        ).id;
      }

      await memberships.save(
        memberships.create({
          zoneId: zone.id,
          userId: ids.owner,
          username: 'Owner',
          role: ZoneRole.OWNER,
          status: MembershipStatus.APPROVED,
        })
      );
      // The writer holds WRITE and not DECIDE, the decider holds both, and the
      // reader holds READ alone.
      for (const [userId, username, permissions] of [
        [ids.writer, 'Writer', [ListPermission.READ, ListPermission.WRITE]],
        [
          ids.decider,
          'Decider',
          [ListPermission.READ, ListPermission.WRITE, ListPermission.DECIDE],
        ],
        [ids.reader, 'Reader', [ListPermission.READ]],
      ] as const) {
        const membership = await memberships.save(
          memberships.create({
            zoneId: zone.id,
            userId,
            username,
            role: ZoneRole.MEMBER,
            status: MembershipStatus.APPROVED,
          })
        );
        await dataSource.getRepository(ListAccess).save(
          dataSource.getRepository(ListAccess).create({
            listId: ids.list,
            membershipId: membership.id,
            permissions: [...permissions],
          })
        );
      }
    });

    afterAll(async () => {
      if (ids.zone) {
        await dataSource
          .getRepository(Basket)
          .delete({ ownerUserId: ids.owner });
        // Memberships, lists, access rows and lines all cascade from the zone.
        await dataSource.getRepository(Zone).delete({ id: ids.zone });
      }
      await dataSource?.destroy();
    });

    beforeEach(async () => {
      emit.mockReset();
      announcer.reset();
      await dataSource.getRepository(Basket).delete({ ownerUserId: ids.owner });
      await dataSource.getRepository(ListLine).delete({ listId: ids.list });
      await dataSource.getRepository(ListLine).delete({ listId: ids.other });
      await dataSource
        .getRepository(ListLineChange)
        .delete({ listId: ids.list });
      await dataSource
        .getRepository(ShoppingList)
        .update({ id: ids.list }, { autoApproveLines: false });
    });

    /** A line; `position` 1 is the top of the list (backend plan 0296). */
    async function seedLine(seed: {
      content: string;
      position: number;
      quantity?: number;
      approvalStatus?: LineApprovalStatus;
      listId?: string;
      named?: boolean;
      unit?: 'UNIT' | 'GRAM';
    }): Promise<ListLine> {
      const repo = dataSource.getRepository(ListLine);
      const approved = seed.approvalStatus === LineApprovalStatus.APPROVED;
      return repo.save(
        repo.create({
          listId: seed.listId ?? ids.list,
          content: seed.content,
          quantity: seed.quantity ?? 1,
          position: seed.position,
          joinedAt: new Date(Date.UTC(2026, 0, 1) - seed.position * 1000),
          approvalStatus: seed.approvalStatus ?? LineApprovalStatus.PENDING,
          createdByUserId: ids.owner,
          approvedByUserId: approved ? ids.owner : null,
          named: seed.named ?? true,
          unit: seed.unit ?? 'UNIT',
          version: 1,
        })
      );
    }

    async function seedItems(lineId: string, itemIds: string[]): Promise<void> {
      await dataSource.getRepository(ListLineItem).insert(
        itemIds.map((itemId, position) => ({
          lineId,
          itemId,
          position,
          source: LineItemSource.USER,
        }))
      );
    }

    async function itemsOf(lineId: string): Promise<string[]> {
      const rows = await dataSource.getRepository(ListLineItem).find({
        where: { lineId },
        order: { position: 'ASC', id: 'ASC' },
      });
      return rows.map((row) => row.itemId);
    }

    /** The lines of the list, top first, as `[content, quantity, version]`. */
    async function stored(listId = ids.list) {
      const rows = await dataSource
        .getRepository(ListLine)
        .find({ where: { listId }, order: { position: 'ASC', id: 'ASC' } });
      return rows.map((line) => [line.content, line.quantity, line.version]);
    }

    async function changes(kind: LineChangeKind): Promise<number> {
      return dataSource
        .getRepository(ListLineChange)
        .count({ where: { listId: ids.list, kind } });
    }

    async function allChanges(): Promise<number> {
      return dataSource
        .getRepository(ListLineChange)
        .count({ where: { listId: ids.list } });
    }

    function merge(lineId: string, otherLineId: string, userId = ids.owner) {
      return lines.merge({ userId, lineId, otherLineId });
    }

    async function whileTheListIsHeld<T>(run: () => Promise<T>): Promise<T> {
      const runner = dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      await runner.query(
        'SELECT id FROM shopping_lists WHERE id = $1 FOR UPDATE',
        [ids.list]
      );
      const running = run();
      await new Promise((resolve) => setTimeout(resolve, 250));
      await runner.commitTransaction();
      await runner.release();
      return running;
    }

    describe('a rename with allowSameName', () => {
      it('keeps both lines, writes one RENAMED change, moves the version by one and announces line.updated alone (case 1)', async () => {
        await seedLine({ content: 'Milk', position: 1, quantity: 2 });
        const bread = await seedLine({ content: 'Bread', position: 2 });

        const view = await lines.update({
          userId: ids.owner,
          lineId: bread.id,
          content: 'milk',
          allowSameName: true,
        });

        expect(view.id).toBe(bread.id);
        expect(view.content).toBe('milk');
        expect(view.version).toBe(2);
        expect('absorbedLineId' in view).toBe(false);
        expect(await stored()).toEqual([
          ['Milk', 2, 1],
          ['milk', 1, 2],
        ]);
        expect(await changes(LineChangeKind.RENAMED)).toBe(1);
        expect(await allChanges()).toBe(1);
        expect(emit.mock.calls.map((call) => call[0])).toEqual([
          RealtimeEvent.LineUpdated,
        ]);
      });

      it('is refused with line_merge_required without the flag, and writes nothing (case 2)', async () => {
        const milk = await seedLine({
          content: 'Milk',
          position: 1,
          quantity: 2,
        });
        const bread = await seedLine({ content: 'Bread', position: 2 });

        await expect(
          lines.update({ userId: ids.owner, lineId: bread.id, content: 'milk' })
        ).rejects.toMatchObject({
          code: 'line_merge_required',
          details: { otherLineId: milk.id },
        });
        // Anything but a JSON true is no flag.
        await expect(
          lines.update({
            userId: ids.owner,
            lineId: bread.id,
            content: 'milk',
            allowSameName: 'true' as unknown as boolean,
          })
        ).rejects.toMatchObject({ code: 'line_merge_required' });

        expect(await stored()).toEqual([
          ['Milk', 2, 1],
          ['Bread', 1, 1],
        ]);
        expect(await allChanges()).toBe(0);
        expect(emit).not.toHaveBeenCalled();
      });

      it('puts an approved line back to pending for a plain writer (case 3)', async () => {
        await seedLine({ content: 'Milk', position: 1 });
        const bread = await seedLine({
          content: 'Bread',
          position: 2,
          approvalStatus: LineApprovalStatus.APPROVED,
        });

        const view = await lines.update({
          userId: ids.writer,
          lineId: bread.id,
          content: 'milk',
          allowSameName: true,
        });

        expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
        expect(view.approvedByUserId).toBeNull();
      });

      it('is refused beside confirmMerge true, and writes nothing (case 4)', async () => {
        await seedLine({ content: 'Milk', position: 1 });
        const bread = await seedLine({ content: 'Bread', position: 2 });

        await expect(
          lines.update({
            userId: ids.owner,
            lineId: bread.id,
            content: 'milk',
            allowSameName: true,
            confirmMerge: true,
          })
        ).rejects.toMatchObject({
          code: 'validation_failed',
          messageArgs: { field: 'allowSameName' },
        });

        expect(await stored()).toEqual([
          ['Milk', 1, 1],
          ['Bread', 1, 1],
        ]);
        expect(await allChanges()).toBe(0);
        expect(emit).not.toHaveBeenCalled();
      });
    });

    describe('a merge by id', () => {
      it('sums two lines of one name onto the one above on the list, with both sets of products, comments, settlements and trip rows, and one MERGED change (cases 5 and 9 of the targets)', async () => {
        const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
        const first = await seedLine({
          content: 'Milk',
          position: 1,
          quantity: 2,
        });
        const second = await seedLine({ content: 'milk', position: 2 });
        await seedItems(first.id, [a, b]);
        await seedItems(second.id, [b, c]);

        const baskets = dataSource.getRepository(Basket);
        const ended = await baskets.save(
          baskets.create({
            ownerUserId: ids.owner,
            name: 'Last week',
            status: BasketStatus.FINISHED,
            generatedAt: new Date(),
            kind: BasketKind.GENERATED,
            idempotencyKey: null,
          })
        );
        await dataSource.getRepository(BasketTripRow).insert([
          { basketId: ended.id, listId: ids.list, lineId: first.id, asked: 2 },
          { basketId: ended.id, listId: ids.list, lineId: second.id, asked: 3 },
        ]);
        for (const line of [first, second]) {
          await dataSource.getRepository(LineComment).save(
            dataSource.getRepository(LineComment).create({
              lineId: line.id,
              authorUserId: ids.owner,
              body: `about ${line.content}`,
              audioContentType: null,
              audioByteLength: null,
              audioDurationSeconds: null,
              transcription: null,
            })
          );
          await dataSource.getRepository(LineSettlement).save(
            dataSource.getRepository(LineSettlement).create({
              lineId: line.id,
              listId: ids.list,
              itemId: null,
              outcome: SettlementOutcome.BOUGHT,
              quantity: 1,
              applied: 1,
              settledByUserId: ids.owner,
              settledByParticipantId: null,
              settledAt: new Date(),
              revertedAt: null,
              basketId: ended.id,
            })
          );
        }

        // Addressed from the line below: the line above survives anyway.
        const view = await merge(second.id, first.id);

        expect(view.id).toBe(first.id);
        expect(view.absorbedLineId).toBe(second.id);
        expect(view.content).toBe('Milk');
        expect(view.quantity).toBe(3);
        expect(view.version).toBe(2);
        expect(await stored()).toEqual([['Milk', 3, 2]]);
        expect(await itemsOf(first.id)).toEqual([a, b, c]);
        expect(
          await dataSource
            .getRepository(LineComment)
            .count({ where: { lineId: first.id } })
        ).toBe(2);
        expect(
          await dataSource
            .getRepository(LineSettlement)
            .count({ where: { lineId: first.id } })
        ).toBe(2);
        const trip = await dataSource
          .getRepository(BasketTripRow)
          .find({ where: { basketId: ended.id } });
        expect(trip.map((row) => [row.lineId, row.asked])).toEqual([
          [first.id, 5],
        ]);
        expect(await changes(LineChangeKind.MERGED)).toBe(1);
        expect(await allChanges()).toBe(1);

        // The events of a confirmed rename, in its order (target 9).
        expect(emit.mock.calls.map((call) => call[0])).toEqual([
          RealtimeEvent.LineDeleted,
          RealtimeEvent.LineUpdated,
        ]);
        expect(emit.mock.calls[0][2]).toEqual({
          id: second.id,
          listId: ids.list,
        });
        expect(announcer.calls.linesChanged).toEqual([
          { listId: ids.list, lineIds: [second.id, first.id] },
        ]);
      });

      it('merges two lines whose names differ, since a person chose them (target 8)', async () => {
        const milk = await seedLine({ content: 'Milk', position: 1 });
        const oat = await seedLine({ content: 'Oat milk', position: 2 });

        const view = await merge(milk.id, oat.id);

        expect(view.id).toBe(milk.id);
        expect(view.content).toBe('Milk');
        expect(await stored()).toEqual([['Milk', 2, 2]]);
      });

      describe('a pending line into an approved one, by a caller the approval rule lets through', () => {
        it('a holder of DECIDE, and the survivor stays approved', async () => {
          const approved = await seedLine({
            content: 'Milk',
            position: 1,
            approvalStatus: LineApprovalStatus.APPROVED,
          });
          const pending = await seedLine({ content: 'milk', position: 2 });

          const view = await merge(pending.id, approved.id, ids.decider);

          expect(view.id).toBe(approved.id);
          expect(view.absorbedLineId).toBe(pending.id);
          expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
          expect(view.approvedByUserId).toBe(ids.owner);
          expect(await stored()).toEqual([['Milk', 2, 2]]);
        });

        it('a plain writer on a list that approves its own lines, and the survivor takes the approval of the line below', async () => {
          await dataSource
            .getRepository(ShoppingList)
            .update({ id: ids.list }, { autoApproveLines: true });
          const pending = await seedLine({ content: 'Milk', position: 1 });
          const approved = await seedLine({
            content: 'milk',
            position: 2,
            approvalStatus: LineApprovalStatus.APPROVED,
          });

          const view = await merge(approved.id, pending.id, ids.writer);

          expect(view.id).toBe(pending.id);
          expect(view.absorbedLineId).toBe(approved.id);
          expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
          expect(view.approvedByUserId).toBe(ids.owner);
          expect(await stored()).toEqual([['Milk', 2, 2]]);
        });
      });

      describe('the approval after a merge', () => {
        it('two approved lines merged by a plain writer stay approved', async () => {
          const first = await seedLine({
            content: 'Milk',
            position: 1,
            approvalStatus: LineApprovalStatus.APPROVED,
          });
          const second = await seedLine({
            content: 'milk',
            position: 2,
            approvalStatus: LineApprovalStatus.APPROVED,
          });

          const view = await merge(second.id, first.id, ids.writer);

          expect(view.id).toBe(first.id);
          expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
          expect(view.approvedByUserId).toBe(ids.owner);
          const row = await dataSource
            .getRepository(ListLine)
            .findOneByOrFail({ id: first.id });
          expect(row.approvalStatus).toBe(LineApprovalStatus.APPROVED);
        });

        it('two pending lines stay pending', async () => {
          const first = await seedLine({ content: 'Milk', position: 1 });
          const second = await seedLine({ content: 'milk', position: 2 });

          const view = await merge(first.id, second.id, ids.writer);

          expect(view.id).toBe(first.id);
          expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
          expect(view.approvedByUserId).toBeNull();
          const row = await dataSource
            .getRepository(ListLine)
            .findOneByOrFail({ id: first.id });
          expect(row.approvalStatus).toBe(LineApprovalStatus.PENDING);
        });
      });

      it('gives a survivor nobody named the name a person typed (case 6)', async () => {
        const product = await seedLine({
          content: 'Leche entera Hacendado',
          position: 1,
          named: false,
        });
        const typed = await seedLine({ content: 'Leche', position: 2 });
        await seedItems(product.id, [WHOLE]);

        const view = await merge(product.id, typed.id);

        expect(view.id).toBe(product.id);
        expect(view.content).toBe('Leche');
        expect(view.named).toBe(true);
      });

      it('keeps the survivor’s own name when it is named (case 6, the other half)', async () => {
        const typed = await seedLine({ content: 'Leche', position: 1 });
        const product = await seedLine({
          content: 'Leche entera Hacendado',
          position: 2,
          named: false,
        });

        const view = await merge(product.id, typed.id);

        expect(view.id).toBe(typed.id);
        expect(view.content).toBe('Leche');
      });

      describe('refuses, and leaves both lines as they were (case 7)', () => {
        async function pair(
          first: Partial<Parameters<typeof seedLine>[0]> = {},
          second: Partial<Parameters<typeof seedLine>[0]> = {}
        ) {
          return [
            await seedLine({ content: 'Milk', position: 1, ...first }),
            await seedLine({ content: 'milk', position: 2, ...second }),
          ];
        }

        async function untouched(expected: unknown[][]) {
          expect(await stored()).toEqual(expected);
          expect(await allChanges()).toBe(0);
          expect(emit).not.toHaveBeenCalled();
        }

        it('the same id two times, as a validation error', async () => {
          const [milk] = await pair();
          await expect(merge(milk.id, milk.id)).rejects.toMatchObject({
            code: 'validation_failed',
            messageArgs: { field: 'otherLineId' },
          });
          await untouched([
            ['Milk', 1, 1],
            ['milk', 1, 1],
          ]);
        });

        it('a line that does not exist, as not found', async () => {
          const [milk] = await pair();
          await expect(merge(milk.id, randomUUID())).rejects.toMatchObject({
            code: 'not_found',
          });
          await expect(merge(randomUUID(), milk.id)).rejects.toMatchObject({
            code: 'not_found',
          });
          await untouched([
            ['Milk', 1, 1],
            ['milk', 1, 1],
          ]);
        });

        it('a line of another list, as not found', async () => {
          const milk = await seedLine({ content: 'Milk', position: 1 });
          const elsewhere = await seedLine({
            content: 'Milk',
            position: 2,
            listId: ids.other,
          });
          await expect(merge(milk.id, elsewhere.id)).rejects.toMatchObject({
            code: 'not_found',
          });
          expect(await stored(ids.other)).toEqual([['Milk', 1, 1]]);
          await untouched([['Milk', 1, 1]]);
        });

        it('a REJECTED line, as not found', async () => {
          const [milk, rejected] = await pair(
            {},
            { approvalStatus: LineApprovalStatus.REJECTED }
          );
          await expect(merge(milk.id, rejected.id)).rejects.toMatchObject({
            code: 'not_found',
          });
          await untouched([
            ['Milk', 1, 1],
            ['milk', 1, 1],
          ]);
        });

        it('a deleted line, as not found', async () => {
          const [milk, deleted] = await pair();
          await dataSource
            .getRepository(ListLine)
            .softDelete({ id: deleted.id });
          await expect(merge(milk.id, deleted.id)).rejects.toMatchObject({
            code: 'not_found',
          });
          await expect(merge(deleted.id, milk.id)).rejects.toMatchObject({
            code: 'not_found',
          });
          await untouched([['Milk', 1, 1]]);
          const row = await dataSource
            .getRepository(ListLine)
            .findOne({ where: { id: deleted.id }, withDeleted: true });
          expect(row?.deletedAt).not.toBeNull();
          expect(row?.version).toBe(1);
        });

        it('a caller who may not edit the content, as forbidden', async () => {
          const [milk, other] = await pair();
          await expect(
            merge(milk.id, other.id, ids.reader)
          ).rejects.toMatchObject({ code: 'forbidden' });
          await untouched([
            ['Milk', 1, 1],
            ['milk', 1, 1],
          ]);
        });

        it('two units, as line_unit_differs', async () => {
          const [milk, grams] = await pair({}, { unit: 'GRAM', quantity: 500 });
          await expect(merge(milk.id, grams.id)).rejects.toMatchObject({
            code: 'line_unit_differs',
          });
          await untouched([
            ['Milk', 1, 1],
            ['milk', 500, 1],
          ]);
        });

        it('a pending line into an approved one by a plain writer, as line_merge_needs_approval, from either side', async () => {
          const [approved, pending] = await pair({
            approvalStatus: LineApprovalStatus.APPROVED,
          });
          await expect(
            merge(approved.id, pending.id, ids.writer)
          ).rejects.toMatchObject({ code: 'line_merge_needs_approval' });
          await expect(
            merge(pending.id, approved.id, ids.writer)
          ).rejects.toMatchObject({ code: 'line_merge_needs_approval' });
          await untouched([
            ['Milk', 1, 1],
            ['milk', 1, 1],
          ]);
        });

        it('too many products, as line_merge_too_many_products', async () => {
          const half = LINE_ITEM_SET_MAX / 2 + 1;
          const [milk, other] = await pair();
          await seedItems(
            milk.id,
            Array.from({ length: half }, () => randomUUID())
          );
          await seedItems(
            other.id,
            Array.from({ length: half }, () => randomUUID())
          );
          await expect(merge(milk.id, other.id)).rejects.toMatchObject({
            code: 'line_merge_too_many_products',
          });
          expect(await itemsOf(milk.id)).toHaveLength(half);
          expect(await itemsOf(other.id)).toHaveLength(half);
          await untouched([
            ['Milk', 1, 1],
            ['milk', 1, 1],
          ]);
        });
      });

      it('answers one of two merges of one pair at the same time, and the other is not found (case 8)', async () => {
        const milk = await seedLine({ content: 'Milk', position: 1 });
        const other = await seedLine({ content: 'milk', position: 2 });

        const results = await whileTheListIsHeld(() =>
          Promise.allSettled([
            merge(milk.id, other.id),
            merge(other.id, milk.id),
          ])
        );

        const answered = results.filter((r) => r.status === 'fulfilled');
        const refused = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected'
        );
        expect(answered).toHaveLength(1);
        expect(refused).toHaveLength(1);
        expect(refused[0].reason).toMatchObject({ code: 'not_found' });
        expect(await stored()).toEqual([['Milk', 2, 2]]);
        expect(await changes(LineChangeKind.MERGED)).toBe(1);
      });
    });

    describe('what two lines of one name meet elsewhere (case 9)', () => {
      it('a typed add of that name meets a line and makes no third one', async () => {
        await seedLine({ content: 'Milk', position: 1 });
        const bread = await seedLine({ content: 'Bread', position: 2 });
        await lines.update({
          userId: ids.owner,
          lineId: bread.id,
          content: 'milk',
          allowSameName: true,
        });

        const added = await lines.add({
          userId: ids.owner,
          listId: ids.list,
          content: 'MILK',
          quantity: 1,
        });

        expect(added.merged).toBe(true);
        expect((await stored()).map((row) => row[0])).toEqual(['Milk', 'milk']);
      });

      it('an add with askIfAmbiguous asks between two plain lines of that name, and a choice adds to the one chosen (plan 0300)', async () => {
        const above = await seedLine({ content: 'Milk', position: 1 });
        const below = await seedLine({ content: 'milk', position: 2 });
        const typed = { userId: ids.owner, listId: ids.list, content: 'MILK' };

        await expect(
          lines.add({ ...typed, askIfAmbiguous: true })
        ).rejects.toMatchObject({
          code: 'line_add_needs_choice',
          details: { newLineOffered: true },
        });
        expect(
          await lines.add({ ...typed, intoLineId: below.id })
        ).toMatchObject({
          outcome: 'RAISED',
          line: { id: below.id, quantity: below.quantity + 1 },
        });
        expect(
          (
            await dataSource
              .getRepository(ListLine)
              .findOneByOrFail({ id: above.id })
          ).quantity
        ).toBe(above.quantity);
      });

      it('an add with askIfAmbiguous still asks between two product lines of that name', async () => {
        const whole = await seedLine({
          content: 'Leche entera',
          position: 1,
          quantity: 0,
          named: false,
        });
        const oat = await seedLine({
          content: 'Avena',
          position: 2,
          quantity: 0,
          named: false,
        });
        await seedItems(whole.id, [WHOLE]);
        await seedItems(oat.id, [OAT]);
        for (const [line, item] of [
          [whole, WHOLE],
          [oat, OAT],
        ] as const) {
          await lines.update({
            userId: ids.owner,
            lineId: line.id,
            itemIds: [item],
          });
        }
        await lines.update({
          userId: ids.owner,
          lineId: oat.id,
          content: 'Leche entera',
          named: false,
          allowSameName: true,
        });

        const refused = await lines
          .add({
            userId: ids.owner,
            listId: ids.list,
            content: 'leche entera',
            askIfAmbiguous: true,
          })
          .catch((error: unknown) => error);

        expect(refused).toBeInstanceOf(LineAddNeedsChoiceException);
        const details = (refused as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails;
        expect(details.lines.map((line) => line.lineId).sort()).toEqual(
          [whole.id, oat.id].sort()
        );
        expect(details.newLineOffered).toBe(true);
        expect(await stored()).toHaveLength(2);
      });
    });
  }
);
