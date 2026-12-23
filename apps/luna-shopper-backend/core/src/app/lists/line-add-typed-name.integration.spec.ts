import {
  LINE_QUANTITY_MAX,
  LineApprovalStatus,
  ListPermission,
  MembershipStatus,
  UnitOfMeasure,
  ZoneRole,
  ZoneStatus,
  type LineAddNeedsChoiceDetails,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  LineAddNeedsChoiceException,
  LineUnitDiffersException,
  NotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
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
 * A typed name meets the line that holds that product, on real Postgres (plan
 * 0228, progress evidence).
 *
 * **Two adds of one typed name, racing on a list with one candidate at zero,
 * write one raise.** The first raises the line and the second meets it wanted
 * and writes nothing (plan 0260 R2, A1). Both answer `merged: true` with that
 * line, the list still holds one row of the name, and its quantity is the one
 * step of the raise. A mock has no row and no lock, so two adds that overlap
 * can only be run here.
 *
 * **An add that meets a wanted line leaves the row byte for byte** (plan
 * 0260, section 7.1): quantity, version and `updatedAt` as they were, and no
 * `list_line_changes` row. A mock can only say `save` was not called.
 *
 * **A product add finds the held line of its unit** beside an identity line of
 * another unit (the owner, 2026-11-12), through the product rows of the list,
 * and a batch that would create one product in two units is refused as the
 * second of two single adds is.
 *
 * The rest are the reads a mock cannot prove: the products in the refusal's
 * `details` come from an `In` query, and a chosen line of another list or a
 * deleted one is kept out by the repository read itself.
 */
describeIntegration(
  'a typed name meets its product line (real Postgres)',
  () => {
    const announcer = fakeBasketAnnouncer();
    let dataSource: DataSource;
    let lines: LineService;

    const ids = {
      zone: '',
      list: '',
      other: '',
      owner: randomUUID(),
      /** WRITE and neither DECIDE nor MANAGE (plan 0300, rule 5). */
      writer: randomUUID(),
      /** WRITE and DECIDE. */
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

      const membershipRepo = dataSource.getRepository(ZoneMembership);
      const listAccess = new ListAccessService(
        dataSource.getRepository(ShoppingList),
        // The caller is the zone OWNER, whose permissions are derived from the
        // role and never stored (plan 0036, section 2.4).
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
        { emit: jest.fn() } as never,
        new CoreAuditService(dataSource),
        new LineMergeService(new LineChangeRecorder()),
        new LineChangeRecorder(),
        announcer
      );

      const zones = dataSource.getRepository(Zone);
      const zone = await zones.save(
        zones.create({
          name: 'Typed name zone',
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

      const lists = dataSource.getRepository(ShoppingList);
      ids.list = (
        await lists.save(
          lists.create({
            zoneId: zone.id,
            name: 'Groceries',
            createdByUserId: ids.owner,
          })
        )
      ).id;
      ids.other = (
        await lists.save(
          lists.create({
            zoneId: zone.id,
            name: 'Pharmacy',
            createdByUserId: ids.owner,
          })
        )
      ).id;

      const write = [ListPermission.READ, ListPermission.WRITE];
      for (const [userId, username, permissions] of [
        [ids.writer, 'Writer', write],
        [ids.decider, 'Decider', [...write, ListPermission.DECIDE]],
      ] as const) {
        const member = await membershipRepo.save(
          membershipRepo.create({
            zoneId: zone.id,
            userId,
            username,
            role: ZoneRole.MEMBER,
            status: MembershipStatus.APPROVED,
          })
        );
        const access = dataSource.getRepository(ListAccess);
        await access.save(
          access.create({
            listId: ids.list,
            membershipId: member.id,
            permissions: [...permissions],
          })
        );
      }
    });

    afterAll(async () => {
      if (ids.zone) {
        // Memberships, lists, access rows and lines all cascade from the zone.
        await dataSource.getRepository(Zone).delete({ id: ids.zone });
      }
      await dataSource?.destroy();
    });

    beforeEach(async () => {
      await dataSource.getRepository(ListLine).delete({ listId: ids.list });
      await dataSource.getRepository(ListLine).delete({ listId: ids.other });
    });

    /** A product line, made the way a list page makes one. */
    async function productLine(
      content: string,
      itemId: string,
      listId = ids.list
    ): Promise<string> {
      const { line } = await lines.add({
        userId: ids.owner,
        listId,
        content,
        itemIds: [itemId],
        quantity: 1,
      });
      return line.id;
    }

    /**
     * Makes these lines read in this order, the first at the top of the list,
     * whatever millisecond their adds fell in. A line made later joins above
     * one made earlier (backend plan 0296, target 2), and two adds of one
     * millisecond would otherwise read by id.
     */
    async function readInOrder(...lineIds: string[]): Promise<void> {
      for (const [index, id] of lineIds.entries()) {
        await dataSource
          .getRepository(ListLine)
          .update(
            { id },
            { joinedAt: new Date(Date.UTC(2026, 0, 1) - index * 1000) }
          );
      }
    }

    /** Lowers a line to zero by hand, as a buy or an edit to 0 leaves it. */
    async function keep(lineId: string): Promise<void> {
      await dataSource
        .getRepository(ListLine)
        .update({ id: lineId }, { quantity: 0 });
    }

    /** How many change records name the line (plan 0138). */
    async function changesOf(lineId: string): Promise<number> {
      const [row] = await dataSource.query(
        'SELECT count(*)::int AS "count" FROM list_line_changes WHERE "lineId" = $1',
        [lineId]
      );
      return (row as { count: number }).count;
    }

    /** Every line of the list, deleted ones included, by position. */
    async function stored(listId = ids.list): Promise<ListLine[]> {
      return dataSource.getRepository(ListLine).find({
        where: { listId },
        withDeleted: true,
        order: { position: 'ASC' },
      });
    }

    /**
     * Holds the list row locked while both adds arrive, then lets go, so the
     * overlap is a property of the test and not of the machine (the reason
     * `line-quantity-delta.integration.spec.ts` gives).
     */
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

    it('raises the one kept product line once from two racing adds of its name, and creates nothing', async () => {
      const milk = await productLine('Leche entera', WHOLE);
      await keep(milk);

      const results = await whileTheListIsHeld(() =>
        Promise.all([
          lines.add({
            userId: ids.owner,
            listId: ids.list,
            content: 'leche entera',
            quantity: 3,
            askIfAmbiguous: true,
          }),
          lines.add({
            userId: ids.owner,
            listId: ids.list,
            content: 'LECHE ENTERA',
            quantity: 3,
          }),
        ])
      );

      expect(results.map((result) => result.merged)).toEqual([true, true]);
      expect(results.map((result) => result.line.id)).toEqual([milk, milk]);
      // Whichever took the lock first raised the line; the other met it
      // wanted and added nothing (plan 0260 R2, A1).
      expect(results.map((result) => result.outcome).sort()).toEqual([
        'ALREADY_ON_LIST',
        'RAISED',
      ]);
      const rows = await stored();
      expect(rows).toHaveLength(1);
      expect(rows[0].quantity).toBe(3);
      expect(rows[0].content).toBe('Leche entera');
    });

    it('leaves a wanted weighed product line byte for byte beside an open typed add, and raises it from zero to 25 (plan 0260)', async () => {
      const { line: bananas } = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'Platanos',
        itemIds: [WHOLE],
        unit: 'GRAM',
        quantity: 750,
      });
      const before = (await stored())[0];
      const changesBefore = await changesOf(bananas.id);

      const met = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'platanos',
        quantity: 2,
        unit: 'UNIT',
      });

      expect(met).toMatchObject({
        merged: true,
        outcome: 'ALREADY_ON_LIST',
        line: { id: bananas.id, quantity: 750, unit: 'GRAM' },
      });
      expect(met.alreadyOnList.map((line) => line.id)).toEqual([bananas.id]);
      const after = (await stored())[0];
      expect(after.quantity).toBe(before.quantity);
      expect(after.version).toBe(before.version);
      expect(after.updatedAt.toISOString()).toBe(
        before.updatedAt.toISOString()
      );
      expect(await changesOf(bananas.id)).toBe(changesBefore);
      expect(await stored()).toHaveLength(1);

      await keep(bananas.id);
      const raised = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'platanos',
      });

      expect(raised).toMatchObject({
        outcome: 'RAISED',
        line: { id: bananas.id, quantity: 25, unit: 'GRAM' },
      });
      expect((await stored())[0].quantity).toBe(25);
      expect(await changesOf(bananas.id)).toBe(changesBefore + 1);
    });

    it('asks which line, naming each with its products, when two kept lines hold a product', async () => {
      const whole = await productLine('Leche entera', WHOLE);
      const oat = await productLine('Leche entera', OAT);
      // Both at zero, so the add would write a raise (plan 0260 R3).
      await keep(whole);
      await keep(oat);
      // Oat was made last, so it is first on the list.
      await readInOrder(oat, whole);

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
      // In list order, the line made last first (backend plan 0296).
      expect(details.lines.map((line) => [line.lineId, line.itemIds])).toEqual([
        [oat, [OAT]],
        [whole, [WHOLE]],
      ]);
      // The refusal wrote nothing.
      expect((await stored()).map((row) => row.quantity)).toEqual([0, 0]);

      // The person's answer raises the line they chose.
      const answered = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'leche entera',
        intoLineId: oat,
      });
      expect(answered).toMatchObject({
        merged: true,
        outcome: 'RAISED',
        line: { id: oat },
      });
      expect((await stored()).map((row) => row.quantity)).toEqual([0, 1]);
    });

    it('refuses a chosen line of another list, or a deleted one, and creates nothing', async () => {
      const elsewhere = await productLine('Leche entera', WHOLE, ids.other);
      const gone = await productLine('Leche entera', OAT);
      await dataSource.getRepository(ListLine).softDelete({ id: gone });

      for (const intoLineId of [elsewhere, gone, randomUUID()]) {
        await expect(
          lines.add({
            userId: ids.owner,
            listId: ids.list,
            content: 'Leche entera',
            intoLineId,
          })
        ).rejects.toBeInstanceOf(NotFoundException);
      }

      expect((await stored()).map((row) => row.id)).toEqual([gone]);
      expect((await stored(ids.other)).map((row) => row.quantity)).toEqual([1]);
    });

    // The owner's ruling of 2026-11-12 ("only"): the identity line counts in
    // another unit, and the line of the add's unit that holds the product is
    // found by the read of `findLinesHolding`, which has to run before the
    // refusal does.
    it('lands a product add on the held line of its unit beside an identity line of another unit', async () => {
      const leche = await productLine('Leche', WHOLE);
      const { line: desayuno } = await lines.add({
        userId: ids.owner,
        listId: ids.list,
        content: 'Desayuno',
        itemIds: [WHOLE, OAT],
        unit: 'MILLILITER',
        quantity: 300,
      });
      const before = (await stored()).find((row) => row.id === desayuno.id);
      const milk = {
        userId: ids.owner,
        listId: ids.list,
        content: 'Leche',
        itemIds: [WHOLE],
        unit: 'MILLILITER' as const,
      };

      const met = await lines.add(milk);
      const [batched] = await lines.addMany({
        userId: ids.owner,
        listId: ids.list,
        items: [milk],
      });

      for (const answer of [met, batched]) {
        expect(answer).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: desayuno.id, quantity: 300, unit: 'MILLILITER' },
        });
        expect(answer.alreadyOnList.map((line) => line.id)).toEqual([
          desayuno.id,
        ]);
      }
      const after = (await stored()).find((row) => row.id === desayuno.id);
      expect(after?.version).toBe(before?.version);
      expect((await stored()).map((row) => row.id)).toEqual([
        leche,
        desayuno.id,
      ]);

      await keep(desayuno.id);
      const raised = await lines.add(milk);

      expect(raised).toMatchObject({
        outcome: 'RAISED',
        line: { id: desayuno.id, quantity: 25, unit: 'MILLILITER' },
      });
      expect((await stored()).map((row) => row.quantity)).toEqual([1, 25]);
    });

    // The owner's ruling of 2026-11-16: two or more matches are never guessed
    // between, wanted and kept alike.
    describe('two or more matches (the owner, 2026-11-16)', () => {
      it('asks about a kept line and a wanted one, each with what choosing it does, and writes nothing (rule 4)', async () => {
        const whole = await productLine('Leche entera', WHOLE);
        const oat = await productLine('Leche entera', OAT);
        await keep(whole);
        await readInOrder(oat, whole);
        const before = await stored();

        const refused = await lines
          .add({
            userId: ids.owner,
            listId: ids.list,
            content: 'leche entera',
            quantity: 2,
            askIfAmbiguous: true,
          })
          .catch((error: unknown) => error);

        expect(refused).toBeInstanceOf(LineAddNeedsChoiceException);
        const details = (refused as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails;
        expect(
          details.lines.map((line) => ({
            lineId: line.lineId,
            itemIds: line.itemIds,
            quantity: line.quantity,
            unit: line.unit,
            outcome: line.outcome,
            resultingQuantity: line.resultingQuantity,
          }))
          // In list order, the line made last first (backend plan 0296).
        ).toEqual([
          {
            lineId: oat,
            itemIds: [OAT],
            quantity: 1,
            unit: 'UNIT',
            outcome: 'RAISED',
            resultingQuantity: 3,
          },
          {
            lineId: whole,
            itemIds: [WHOLE],
            quantity: 0,
            unit: 'UNIT',
            outcome: 'RAISED',
            resultingQuantity: 2,
          },
        ]);
        const after = await stored();
        expect(after.map((row) => [row.quantity, row.version])).toEqual(
          before.map((row) => [row.quantity, row.version])
        );
        expect(await changesOf(whole)).toBe(1);
        expect(await changesOf(oat)).toBe(1);
      });

      it('raises the first kept match of a batch item and leaves the other (plan 0300, rule 10)', async () => {
        const whole = await productLine('Leche entera', WHOLE);
        const oat = await productLine('Leche entera', OAT);
        await keep(whole);
        await keep(oat);
        await readInOrder(oat, whole);

        const [result] = await lines.addMany({
          userId: ids.owner,
          listId: ids.list,
          items: [{ content: 'LECHE ENTERA', quantity: 3 }],
        });

        expect(result).toMatchObject({
          merged: true,
          outcome: 'RAISED',
          // The first line met, in list order (backend plan 0296).
          line: { id: oat, quantity: 3 },
          alreadyOnList: [],
        });
        const after = await stored();
        expect(after).toHaveLength(2);
        expect(after.find((row) => row.id === whole)?.quantity).toBe(0);
        expect(await changesOf(whole)).toBe(1);
        expect(await changesOf(oat)).toBe(2);
      });

      it('takes intoLineId on a product add: the amount it states goes onto the match chosen, kept or wanted (plan 0300, rule 13)', async () => {
        const { line: leche } = await lines.add({
          userId: ids.owner,
          listId: ids.list,
          content: 'Leche',
          itemIds: [WHOLE],
          unit: 'MILLILITER',
          quantity: 500,
        });
        const { line: desayuno } = await lines.add({
          userId: ids.owner,
          listId: ids.list,
          content: 'Desayuno',
          itemIds: [WHOLE, OAT],
          unit: 'MILLILITER',
          quantity: 300,
        });
        await keep(leche.id);
        await readInOrder(desayuno.id, leche.id);
        const milk = {
          userId: ids.owner,
          listId: ids.list,
          content: 'Leche',
          itemIds: [WHOLE],
          unit: 'MILLILITER' as const,
          quantity: 200,
        };

        const asked = await lines
          .add({ ...milk, askIfAmbiguous: true })
          .catch((error: unknown) => error);
        expect(asked).toBeInstanceOf(LineAddNeedsChoiceException);
        expect(
          (
            (asked as LineAddNeedsChoiceException)
              .details as unknown as LineAddNeedsChoiceDetails
          ).lines.map((line) => [
            line.lineId,
            line.outcome,
            line.resultingQuantity,
          ])
          // In list order, the line made last first (backend plan 0296).
        ).toEqual([
          [desayuno.id, 'RAISED', 500],
          [leche.id, 'RAISED', 200],
        ]);

        const wanted = await lines.add({ ...milk, intoLineId: desayuno.id });
        const raised = await lines.add({ ...milk, intoLineId: leche.id });

        expect(wanted).toMatchObject({
          outcome: 'RAISED',
          line: {
            id: desayuno.id,
            quantity: 500,
            version: desayuno.version + 1,
          },
        });
        expect(raised).toMatchObject({
          outcome: 'RAISED',
          line: { id: leche.id, quantity: 200, unit: 'MILLILITER' },
        });
        expect((await stored()).map((row) => row.quantity)).toEqual([200, 500]);
      });

      describe('onto a line of pieces that converts (plan 0299, sections 5.2 and 5.3)', () => {
        /** Two pieces of 125 g of a product sold by the kilo. */
        async function pieces(content = 'Jamón serrano'): Promise<string> {
          const id = await productLine(content, WHOLE);
          await dataSource
            .getRepository(ListLine)
            .update(
              { id },
              { quantity: 2, pieceEstimate: 125, pieceEstimateUnit: 'GRAM' }
            );
          return id;
        }
        const inGrams = (intoLineId: string, quantity?: number) =>
          lines.add({
            userId: ids.owner,
            listId: ids.list,
            content: 'Jamón',
            itemIds: [WHOLE],
            unit: 'GRAM',
            quantity,
            sizing: {
              [WHOLE]: {
                defaultUnit: UnitOfMeasure.KILOGRAM,
                unitSize: null,
                approxWeight: null,
              },
            },
            intoLineId,
          });

        /**
         * Clears the estimate in a transaction that commits once the add waits
         * for the lock of the line, so the add has read the old estimate.
         */
        async function whileTheEstimateIsCleared<T>(
          lineId: string,
          run: () => Promise<T>
        ): Promise<T> {
          const runner = dataSource.createQueryRunner();
          await runner.connect();
          await runner.startTransaction();
          try {
            const [{ pid }] = await runner.query(
              'SELECT pg_backend_pid() AS pid'
            );
            await runner.query(
              'UPDATE list_lines SET "pieceEstimate" = NULL, "pieceEstimateUnit" = NULL WHERE id = $1',
              [lineId]
            );
            const running = run();
            // Handled here too, so a refusal before the wait below ends is not
            // an unhandled rejection.
            running.catch(() => undefined);
            let waits = false;
            for (let tries = 0; !waits && tries < 100; tries += 1) {
              await new Promise((resolve) => setTimeout(resolve, 50));
              const [row] = await dataSource.query(
                'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))) AS waits',
                [pid]
              );
              waits = row.waits;
            }
            expect(waits).toBe(true);
            await runner.commitTransaction();
            return await running;
          } finally {
            if (runner.isTransactionActive) {
              await runner.rollbackTransaction();
            }
            await runner.release();
          }
        }

        it('adds 0 for a quantity of 0, and writes nothing', async () => {
          const ham = await pieces();
          const [before] = await stored();

          expect(await inGrams(ham, 0)).toMatchObject({
            outcome: 'ALREADY_ON_LIST',
            line: { id: ham, quantity: 2, version: before.version },
          });
          expect(await stored()).toEqual([before]);
        });

        // A line of the add's own name is locked by the read that finds it,
        // and a line of another name only once it is chosen.
        it.each(['Jamón', 'Jamón serrano'])(
          'refuses a stated amount when the estimate of "%s" is cleared before the lock, and writes nothing',
          async (content) => {
            const ham = await pieces(content);
            const changes = await changesOf(ham);
            const [before] = await stored();

            const refused = await whileTheEstimateIsCleared(ham, () =>
              inGrams(ham, 500)
            ).catch((error: unknown) => error);

            expect(refused).toBeInstanceOf(LineUnitDiffersException);
            expect(refused).toMatchObject({
              details: { line: { lineId: ham, quantity: 2 }, unit: 'GRAM' },
            });
            const [after] = await stored();
            expect(after).toMatchObject({
              quantity: 2,
              version: before.version,
              pieceEstimate: null,
            });
            expect(await changesOf(ham)).toBe(changes);
          }
        );

        it('adds one step in the same race when the add states no amount', async () => {
          const ham = await pieces();

          expect(
            await whileTheEstimateIsCleared(ham, () => inGrams(ham))
          ).toMatchObject({
            outcome: 'RAISED',
            line: { id: ham, unit: 'UNIT', quantity: 3 },
          });
        });
      });

      it('refuses newLine on a product add under newLine, and writes nothing (rule 7)', async () => {
        await productLine('Leche entera', WHOLE);

        const refused = await lines
          .add({
            userId: ids.owner,
            listId: ids.list,
            content: 'Leche entera',
            itemIds: [WHOLE],
            newLine: true,
          })
          .catch((error: unknown) => error);

        expect(refused).toBeInstanceOf(ValidationException);
        expect(refused).toMatchObject({ messageArgs: { field: 'newLine' } });
        expect((await stored()).map((row) => row.quantity)).toEqual([1]);
      });
    });

    describe('a typed name asks, and a choice adds (plan 0300)', () => {
      const DISH = randomUUID();
      const INGREDIENT = randomUUID();
      const THIRD = randomUUID();

      /** A line with no product, whatever else the list holds of the name. */
      async function textLine(
        categoryId: string | null,
        quantity = 1
      ): Promise<string> {
        const repo = dataSource.getRepository(ListLine);
        const saved = await repo.save(
          repo.create({
            listId: ids.list,
            content: 'Sopa',
            quantity,
            position: 0,
            createdByUserId: ids.owner,
            approvalStatus: LineApprovalStatus.APPROVED,
            categoryId,
          })
        );
        return saved.id;
      }
      const add = (fields: Partial<Parameters<LineService['add']>[0]> = {}) =>
        lines.add({
          userId: ids.owner,
          listId: ids.list,
          content: 'sopa',
          ...fields,
        });
      const askedOf = async (
        fields: Partial<Parameters<LineService['add']>[0]>
      ): Promise<LineAddNeedsChoiceDetails> => {
        const refused = await add(fields).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(LineAddNeedsChoiceException);
        return (refused as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails;
      };
      const rowOf = (id: string) =>
        dataSource.getRepository(ListLine).findOneByOrFail({ id });

      /** What the list held before, to prove a refusal wrote nothing. */
      const snapshot = async () =>
        (await stored()).map((row) => [
          row.id,
          row.quantity,
          row.categoryId,
          row.version,
        ]);

      it('asks about one line, with its category and what a choice makes of it, and writes nothing', async () => {
        const dish = await textLine(DISH);
        const before = await snapshot();

        const asked = await askedOf({ askIfAmbiguous: true });

        expect(asked.lines).toHaveLength(1);
        expect(asked.lines[0]).toMatchObject({
          lineId: dish,
          categoryId: DISH,
          quantity: 1,
          outcome: 'RAISED',
          resultingQuantity: 2,
        });
        expect(asked.newLineOffered).toBe(true);
        expect(await snapshot()).toEqual(before);
        expect(await changesOf(dish)).toBe(0);
      });

      it('asks nothing about one line that holds a product', async () => {
        const product = await productLine('Sopa', WHOLE);
        expect(await add({ askIfAmbiguous: true })).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: product, quantity: 1 },
        });
        await keep(product);
        expect(await add({ askIfAmbiguous: true })).toMatchObject({
          outcome: 'RAISED',
          line: { id: product, quantity: 1 },
        });
      });

      it('asks about a product line and plain ones, in list order', async () => {
        const dish = await textLine(DISH);
        const raw = await textLine(INGREDIENT, 0);
        const product = await productLine('Sopa', WHOLE);
        await readInOrder(product, dish, raw);

        const asked = await askedOf({
          askIfAmbiguous: true,
          categoryId: THIRD,
        });

        expect(
          asked.lines.map((one) => [
            one.lineId,
            one.categoryId,
            one.outcome,
            one.resultingQuantity,
          ])
        ).toEqual([
          [product, null, 'RAISED', 2],
          [dish, DISH, 'RAISED', 2],
          [raw, INGREDIENT, 'RAISED', 1],
        ]);
        expect(asked.newLineOffered).toBe(true);
      });

      it('raises a chosen line, and leaves its category whatever the add states', async () => {
        const dish = await textLine(DISH);
        announcer.reset();

        expect(
          await add({ intoLineId: dish, categoryId: INGREDIENT })
        ).toMatchObject({
          outcome: 'RAISED',
          merged: true,
          line: { id: dish, quantity: 2, categoryId: DISH },
        });
        expect(await rowOf(dish)).toMatchObject({
          quantity: 2,
          categoryId: DISH,
          version: 2,
          approvalStatus: LineApprovalStatus.APPROVED,
        });
        expect(await changesOf(dish)).toBe(1);
        expect(announcer.calls.linesChanged).toEqual([
          { listId: ids.list, lineIds: [dish] },
        ]);
      });

      it('raises a chosen product line and a chosen line at zero, and leaves a full one', async () => {
        const product = await productLine('Sopa', WHOLE);
        const kept = await textLine(DISH, 0);
        const full = await textLine(null, LINE_QUANTITY_MAX);

        expect(await add({ intoLineId: product })).toMatchObject({
          outcome: 'RAISED',
          line: { id: product, quantity: 2, itemIds: [WHOLE] },
        });
        expect(await add({ intoLineId: kept })).toMatchObject({
          outcome: 'RAISED',
          line: { id: kept, quantity: 1 },
        });
        expect(await add({ intoLineId: full })).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: full, quantity: LINE_QUANTITY_MAX, version: 1 },
        });
        expect(await changesOf(full)).toBe(0);
      });

      it('writes nothing for a writer who chooses an approved line, as the quantity route refuses them (rule 5)', async () => {
        const dish = await textLine(DISH);
        const before = await snapshot();
        announcer.reset();

        const asked = await askedOf({
          userId: ids.writer,
          askIfAmbiguous: true,
        });
        expect(asked.lines[0]).toMatchObject({
          lineId: dish,
          approvalStatus: LineApprovalStatus.APPROVED,
          quantity: 1,
          outcome: 'ALREADY_ON_LIST',
          resultingQuantity: 1,
        });
        expect(
          await add({ userId: ids.writer, intoLineId: dish, quantity: 500 })
        ).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          merged: true,
          line: { id: dish, quantity: 1, version: 1 },
        });
        await expect(
          lines.addQuantity({
            userId: ids.writer,
            lineId: dish,
            delta: 1,
            unit: 'UNIT',
          })
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(await snapshot()).toEqual(before);
        expect(await changesOf(dish)).toBe(0);
        expect(announcer.calls.linesChanged).toEqual([]);
      });

      it.each([
        ['a DECIDE holder, on an approved line', 'decider', 'APPROVED'],
        ['a writer, on a pending line', 'writer', 'PENDING'],
      ] as const)(
        'raises the chosen line for %s, and its approval stays (rule 5)',
        async (_, who, status) => {
          const approvalStatus = LineApprovalStatus[status];
          const dish = await textLine(DISH);
          await dataSource
            .getRepository(ListLine)
            .update({ id: dish }, { approvalStatus });
          const userId = ids[who];

          const asked = await askedOf({ userId, askIfAmbiguous: true });
          expect(asked.lines[0]).toMatchObject({
            outcome: 'RAISED',
            resultingQuantity: 2,
          });
          expect(await add({ userId, intoLineId: dish })).toMatchObject({
            outcome: 'RAISED',
            line: { id: dish, quantity: 2, approvalStatus },
          });
          expect(await rowOf(dish)).toMatchObject({
            quantity: 2,
            approvalStatus,
          });
          expect(await changesOf(dish)).toBe(1);
        }
      );

      it('raises an approved line at zero for a writer, asked and chosen (rule 5)', async () => {
        const kept = await textLine(DISH, 0);
        const userId = ids.writer;

        const asked = await askedOf({ userId, askIfAmbiguous: true });
        expect(asked.lines[0]).toMatchObject({
          outcome: 'RAISED',
          resultingQuantity: 1,
        });
        expect(await add({ userId, intoLineId: kept })).toMatchObject({
          outcome: 'RAISED',
          line: { quantity: 1, approvalStatus: LineApprovalStatus.APPROVED },
        });
      });

      it('writes nothing for a choice of quantity 0', async () => {
        const dish = await textLine(DISH);
        const before = await snapshot();
        announcer.reset();

        expect(await add({ intoLineId: dish, quantity: 0 })).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: dish, quantity: 1, version: 1 },
        });
        expect(await snapshot()).toEqual(before);
        expect(await changesOf(dish)).toBe(0);
        expect(announcer.calls.linesChanged).toEqual([]);
      });

      it.each([
        ['a category beside a line with none', null, 'DISH'],
        ['none beside a line in a category', 'DISH', null],
      ])('makes a new line in %s', async (_, stored0, stated0) => {
        const idOf = (name: string | null) => (name === null ? null : DISH);
        await textLine(idOf(stored0));

        expect(
          await add({ newLine: true, categoryId: idOf(stated0) })
        ).toMatchObject({
          outcome: 'CREATED',
          line: { categoryId: idOf(stated0), quantity: 1 },
        });
        expect(await stored()).toHaveLength(2);
      });

      it('refuses a new line in a category the name already stores, none included, and writes nothing', async () => {
        const dish = await textLine(DISH);
        const none = await textLine(null, 0);
        const before = await snapshot();

        for (const [categoryId, lineId] of [
          [DISH, dish],
          [null, none],
        ] as const) {
          await expect(
            add({ newLine: true, categoryId })
          ).rejects.toMatchObject({
            code: 'line_category_taken',
            details: { lineId, categoryId },
          });
        }
        expect(await snapshot()).toEqual(before);
      });

      it('never refuses a new line that states no category field', async () => {
        await textLine(DISH);
        await productLine('Sopa', WHOLE);

        const made = await add({ newLine: true });
        expect(made).toMatchObject({
          outcome: 'CREATED',
          line: { categoryId: null, itemIds: [] },
        });
        expect(await add({ newLine: true })).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: made.line.id, quantity: 1 },
        });
        await keep(made.line.id);
        expect(await add({ newLine: true })).toMatchObject({
          outcome: 'RAISED',
          line: { id: made.line.id, quantity: 1 },
        });
        expect(await stored()).toHaveLength(3);
      });

      it('makes one line of two racing new lines in one category, and refuses the other', async () => {
        await textLine(null);

        const answers = await whileTheListIsHeld(() =>
          Promise.allSettled([
            add({ newLine: true, categoryId: DISH }),
            add({ newLine: true, categoryId: DISH }),
          ])
        );

        expect(answers.map((answer) => answer.status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        expect(
          answers.find((answer) => answer.status === 'rejected')
        ).toMatchObject({ reason: { code: 'line_category_taken' } });
        expect(
          (await stored()).filter((row) => row.categoryId === DISH)
        ).toHaveLength(1);
      });

      it.each(['single', 'batch'])(
        'lands on one line when nobody can be asked, and never writes a category (%s)',
        async (kind) => {
          const send = async (categoryId?: string) =>
            kind === 'single'
              ? add({ categoryId })
              : (
                  await lines.addMany({
                    userId: ids.owner,
                    listId: ids.list,
                    items: [{ content: 'sopa', categoryId }],
                  })
                )[0];
          const dish = await textLine(DISH);
          const raw = await textLine(INGREDIENT);
          await readInOrder(dish, raw);

          // Every line stores a category: the first in list order.
          expect(await send()).toMatchObject({
            outcome: 'ALREADY_ON_LIST',
            line: { id: dish },
          });
          // The stated category picks the line.
          expect(await send(INGREDIENT)).toMatchObject({
            outcome: 'ALREADY_ON_LIST',
            line: { id: raw },
          });
          // The first at zero is raised.
          await keep(dish);
          expect(await send()).toMatchObject({
            outcome: 'RAISED',
            line: { id: dish, quantity: 1, categoryId: DISH },
          });
          // The same add sent again meets it and writes nothing.
          const raised = await snapshot();
          expect(await send()).toMatchObject({
            outcome: 'ALREADY_ON_LIST',
            line: { id: dish, quantity: 1 },
          });
          expect(await snapshot()).toEqual(raised);
          expect(await changesOf(dish)).toBe(1);

          // The line with no category comes first once there is one.
          const none = await textLine(null);
          await readInOrder(dish, raw, none);
          const met = await send(THIRD);
          expect(met).toMatchObject({
            outcome: 'ALREADY_ON_LIST',
            line: { id: none, categoryId: null },
          });
          expect(met.alreadyOnList.map((line) => line.id)).toEqual([
            dish,
            raw,
            none,
          ]);
          expect(await rowOf(none)).toMatchObject({
            categoryId: null,
            version: 1,
          });
          expect(await stored()).toHaveLength(3);
        }
      );
    });

    it('refuses a batch that would create one product in two units under two names, as two single adds refuse the second', async () => {
      const items = [
        {
          content: 'Leche',
          itemIds: [WHOLE],
          unit: 'MILLILITER' as const,
        },
        { content: 'Milk', itemIds: [WHOLE], unit: 'UNIT' as const },
      ];

      const refused = await lines
        .addMany({ userId: ids.owner, listId: ids.list, items })
        .catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ValidationException);
      expect(refused).toMatchObject({ messageArgs: { field: 'items' } });
      expect(await stored()).toEqual([]);

      await lines.add({ userId: ids.owner, listId: ids.list, ...items[0] });
      await expect(
        lines.add({ userId: ids.owner, listId: ids.list, ...items[1] })
      ).rejects.toBeInstanceOf(LineUnitDiffersException);
      expect(await stored()).toHaveLength(1);
    });
  }
);
