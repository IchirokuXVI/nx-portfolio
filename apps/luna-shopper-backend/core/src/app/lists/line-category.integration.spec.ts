import {
  LineApprovalStatus,
  LineChangeKind,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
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
  ListLineChange,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
  Zone,
  ZoneMembership,
} from '../entities';
import { MembershipService } from '../zones/membership.service';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { ZoneCountsService } from '../zones/zone-counts.service';
import { ZoneInviteLinkJoinService } from '../zones/zone-invite-link-join.service';
import { ZoneInviteLinkService } from '../zones/zone-invite-link.service';
import { LineChangeRecorder } from './changes/line-change.recorder';
import { LineMergeService } from './line-merge.service';
import { LineService } from './line.service';
import { ListAccessService } from './list-access.service';
import { SharedListGrantService } from './shared-list-grant.service';

/**
 * A line has a category (backend plan 0297, section 1), against Postgres.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 7 --services core
 *   LUNA_INTEGRATION=1 LUNA_REQUIRE_STACK=1 \
 *     CORE_DB_URL=postgres://luna_core:luna_core@localhost:43611/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=line-category.integration.spec.ts
 *
 * Everything goes through the real `LineService`. The list does not approve
 * lines by itself, because the approval rule is one of the claims.
 */
describeIntegration('the category of a line (real Postgres)', () => {
  let dataSource: DataSource;
  let lines: LineService;
  const emit = jest.fn();
  const announcer = fakeBasketAnnouncer();

  const ids = {
    zone: '',
    list: '',
    owner: randomUUID(),
    writer: randomUUID(),
    reader: randomUUID(),
    decider: randomUUID(),
  };
  // Catalog ids are opaque to core, so any uuid is a category or a product.
  const [BAKERY, DAIRY] = [randomUUID(), randomUUID()];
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

    const zones = dataSource.getRepository(Zone);
    ids.zone = (
      await zones.save(
        zones.create({
          name: 'Category Zone',
          status: ZoneStatus.ACTIVE,
          ownerUserId: ids.owner,
          config: {},
        })
      )
    ).id;
    const lists = dataSource.getRepository(ShoppingList);
    ids.list = (
      await lists.save(
        lists.create({
          zoneId: ids.zone,
          name: 'Groceries',
          createdByUserId: ids.owner,
          autoApproveLines: false,
        })
      )
    ).id;

    await memberships.save(
      memberships.create({
        zoneId: ids.zone,
        userId: ids.owner,
        username: 'Owner',
        role: ZoneRole.OWNER,
        status: MembershipStatus.APPROVED,
      })
    );
    const members: [string, string, ListPermission[]][] = [
      ['Writer', ids.writer, [ListPermission.READ, ListPermission.WRITE]],
      ['Reader', ids.reader, [ListPermission.READ]],
      ['Decider', ids.decider, [ListPermission.READ, ListPermission.DECIDE]],
    ];
    for (const [username, userId, permissions] of members) {
      const member = await memberships.save(
        memberships.create({
          zoneId: ids.zone,
          userId,
          username,
          role: ZoneRole.MEMBER,
          status: MembershipStatus.APPROVED,
        })
      );
      await dataSource.getRepository(ListAccess).save(
        dataSource.getRepository(ListAccess).create({
          listId: ids.list,
          membershipId: member.id,
          permissions,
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
    emit.mockReset();
    announcer.reset();
  });

  /** The row as Postgres holds it. */
  async function row(lineId: string): Promise<{
    categoryId: string | null;
    approvalStatus: LineApprovalStatus;
    version: number;
  }> {
    const [found] = await dataSource.query(
      `SELECT "categoryId", "approvalStatus", "version"
         FROM "list_lines" WHERE "id" = $1`,
      [lineId]
    );
    return found;
  }

  /** The history of a line, oldest first, without its first row. */
  async function historyOf(lineId: string): Promise<ListLineChange[]> {
    const rows = await dataSource.getRepository(ListLineChange).find({
      where: { lineId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    expect(rows[0].kind).toBe(LineChangeKind.ADDED);
    return rows.slice(1);
  }

  const add = (
    fields: Omit<Parameters<LineService['add']>[0], 'userId' | 'listId'>
  ) => lines.add({ userId: ids.owner, listId: ids.list, ...fields });

  const update = (
    lineId: string,
    fields: Omit<Parameters<LineService['update']>[0], 'userId' | 'lineId'>,
    userId = ids.owner
  ) => lines.update({ userId, lineId, ...fields });

  /** A line the owner added, which is approved because the owner decides. */
  async function approvedLine(categoryId?: string): Promise<string> {
    const { line } = await add({ content: 'Bread', categoryId });
    expect(line.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    emit.mockReset();
    announcer.reset();
    return line.id;
  }

  it('is a nullable uuid column that says what it holds', async () => {
    const [column] = await dataSource.query(
      `SELECT data_type, is_nullable, column_default,
              col_description('list_lines'::regclass, ordinal_position) AS comment
         FROM information_schema.columns
        WHERE table_name = 'list_lines' AND column_name = 'categoryId'`
    );
    expect(column).toEqual({
      data_type: 'uuid',
      is_nullable: 'YES',
      column_default: null,
      comment: expect.stringContaining('root category of the catalog'),
    });
  });

  describe('the add', () => {
    it('stores a category, on the row, the answer, the read and the event', async () => {
      const { line } = await add({ content: 'Bread', categoryId: BAKERY });

      expect(line.categoryId).toBe(BAKERY);
      expect((await row(line.id)).categoryId).toBe(BAKERY);
      const page = await lines.list({ userId: ids.owner, listId: ids.list });
      expect(page.items.map((item) => item.categoryId)).toEqual([BAKERY]);
      expect(emit.mock.calls[0][0]).toBe(RealtimeEvent.LineAdded);
      expect(emit.mock.calls[0][2]).toEqual(line);
    });

    it('stores null for an absent category and for a null one', async () => {
      for (const fields of [
        { content: 'Bread' },
        { content: 'Eggs', categoryId: null },
      ]) {
        const { line } = await add(fields);

        expect(line.categoryId).toBeNull();
        expect((await row(line.id)).categoryId).toBeNull();
      }
    });

    it('never changes the category a line stores (plan 0300)', async () => {
      const lineId = await approvedLine(BAKERY);

      // No category stated: the line of the name is met as it is.
      const met = await add({ content: 'Bread' });
      expect(met.outcome).toBe('ALREADY_ON_LIST');
      expect(met.line).toMatchObject({ id: lineId, categoryId: BAKERY });

      await update(lineId, { quantity: 0 });
      const raised = await add({ content: 'Bread' });
      expect(raised.outcome).toBe('RAISED');
      expect(raised.line).toMatchObject({ id: lineId, categoryId: BAKERY });

      // Another one stated makes no line while one of the name is there.
      const other = await add({ content: 'Bread', categoryId: DAIRY });
      expect(other).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: lineId, categoryId: BAKERY },
      });
      expect((await row(lineId)).categoryId).toBe(BAKERY);
    });

    it('writes no category on a line that stores none (plan 0300, rule 11)', async () => {
      const lineId = await approvedLine();

      const met = await add({ content: 'Bread', categoryId: DAIRY });

      expect(met).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: lineId, categoryId: null },
      });
      expect(await row(lineId)).toMatchObject({ categoryId: null, version: 1 });
      expect(emit.mock.calls).toHaveLength(0);

      await update(lineId, { quantity: 0 });
      const raised = await add({ content: 'Bread', categoryId: DAIRY });
      expect(raised).toMatchObject({
        outcome: 'RAISED',
        line: { id: lineId, categoryId: null },
      });
      expect((await row(lineId)).categoryId).toBeNull();
    });

    it('refuses a value that is not a uuid and writes nothing', async () => {
      const refused = {
        code: 'validation_failed',
        messageArgs: { field: 'categoryId' },
      };
      await expect(
        add({ content: 'Bread', categoryId: 'bakery' })
      ).rejects.toMatchObject(refused);
      await expect(
        lines.addMany({
          userId: ids.owner,
          listId: ids.list,
          items: [{ content: 'Eggs' }, { content: 'Bread', categoryId: 'x' }],
        })
      ).rejects.toMatchObject(refused);
      expect(
        await dataSource.getRepository(ListLine).countBy({ listId: ids.list })
      ).toBe(0);
    });
  });

  it('addMany stores the category of a created item and leaves a met line alone', async () => {
    const met = await approvedLine(BAKERY);

    const results = await lines.addMany({
      userId: ids.owner,
      listId: ids.list,
      items: [
        { content: 'Milk', categoryId: DAIRY },
        { content: 'Bread', categoryId: DAIRY },
        { content: 'Eggs' },
      ],
    });

    expect(
      results.map(({ outcome, line }) => [outcome, line.categoryId])
    ).toEqual([
      ['CREATED', DAIRY],
      ['ALREADY_ON_LIST', BAKERY],
      ['CREATED', null],
    ]);
    expect((await row(results[0].line.id)).categoryId).toBe(DAIRY);
    expect((await row(met)).categoryId).toBe(BAKERY);
  });

  describe('the edit', () => {
    it('sets it, keeps it when it is not stated, and clears it on null', async () => {
      const lineId = await approvedLine();

      expect((await update(lineId, { categoryId: BAKERY })).categoryId).toBe(
        BAKERY
      );
      expect((await row(lineId)).categoryId).toBe(BAKERY);

      // A rename is another path through the service than a quantity.
      await update(lineId, { quantity: 3 });
      await update(lineId, { content: 'Rye bread' });
      expect((await row(lineId)).categoryId).toBe(BAKERY);

      expect(
        (await update(lineId, { categoryId: null })).categoryId
      ).toBeNull();
      expect((await row(lineId)).categoryId).toBeNull();
    });

    it('sets it beside a rename', async () => {
      const lineId = await approvedLine();

      await update(lineId, { content: 'Rye bread', categoryId: BAKERY });

      expect((await row(lineId)).categoryId).toBe(BAKERY);
    });

    it('refuses a value that is not a uuid', async () => {
      const lineId = await approvedLine(BAKERY);

      await expect(
        update(lineId, { categoryId: 'dairy' })
      ).rejects.toBeInstanceOf(ValidationException);
      expect((await row(lineId)).categoryId).toBe(BAKERY);
    });

    it('keeps it when a product is added to the line', async () => {
      const lineId = await approvedLine(BAKERY);

      const view = await update(lineId, { itemIds: [OAT] });

      expect(view).toMatchObject({ itemIds: [OAT], categoryId: BAKERY });
      expect((await row(lineId)).categoryId).toBe(BAKERY);
    });

    it('leaves an approved line approved when a writer changes the category alone, and a new name asks again', async () => {
      const lineId = await approvedLine();

      const view = await update(lineId, { categoryId: BAKERY }, ids.writer);
      expect(view).toMatchObject({
        categoryId: BAKERY,
        approvalStatus: LineApprovalStatus.APPROVED,
        approvedByUserId: ids.owner,
      });
      expect((await row(lineId)).approvalStatus).toBe(
        LineApprovalStatus.APPROVED
      );

      await update(lineId, { content: 'Rye bread' }, ids.writer);
      expect((await row(lineId)).approvalStatus).toBe(
        LineApprovalStatus.PENDING
      );
    });

    it('asks again when the category comes with another field', async () => {
      const lineId = await approvedLine();

      await update(
        lineId,
        { categoryId: BAKERY, preferredSupermarketId: randomUUID() },
        ids.writer
      );

      expect(await row(lineId)).toMatchObject({
        categoryId: BAKERY,
        approvalStatus: LineApprovalStatus.PENDING,
      });
    });

    it('leaves a rejected line rejected', async () => {
      const lineId = await approvedLine();
      await lines.setApproval({
        userId: ids.owner,
        lineId,
        approvalStatus: LineApprovalStatus.REJECTED,
      });

      await update(lineId, { categoryId: BAKERY }, ids.writer);

      expect(await row(lineId)).toMatchObject({
        categoryId: BAKERY,
        approvalStatus: LineApprovalStatus.REJECTED,
      });
    });

    it('is refused without WRITE, to a reader and to somebody who only decides', async () => {
      const lineId = await approvedLine(BAKERY);

      for (const userId of [ids.reader, ids.decider]) {
        for (const categoryId of [DAIRY, null]) {
          await expect(
            update(lineId, { categoryId }, userId)
          ).rejects.toBeInstanceOf(ForbiddenException);
        }
      }
      expect(await row(lineId)).toMatchObject({
        categoryId: BAKERY,
        version: 1,
      });
    });

    it('announces the whole line and has every basket read again', async () => {
      const lineId = await approvedLine();

      const view = await update(lineId, { categoryId: BAKERY });
      expect(emit.mock.calls).toHaveLength(1);
      expect(emit.mock.calls[0][0]).toBe(RealtimeEvent.LineUpdated);
      expect(emit.mock.calls[0][2]).toEqual(view);
      expect(view).toMatchObject({ content: 'Bread', categoryId: BAKERY });

      // A quantity alone would only send the numbers.
      await update(lineId, { quantity: 4, categoryId: DAIRY });
      expect(announcer.calls.linesMoved).toEqual([]);
      expect(announcer.calls.linesChanged).toEqual([
        { listId: ids.list, lineIds: [lineId] },
        { listId: ids.list, lineIds: [lineId] },
      ]);
    });
  });

  describe('the history of the line (D3, as the owner changed it)', () => {
    /** The columns of a row that moved a category and nothing else. */
    const moved = (
      categoryIdBefore: string | null,
      categoryIdAfter: string | null,
      actorUserId: string
    ) => ({
      kind: LineChangeKind.CATEGORY_CHANGED,
      categoryIdBefore,
      categoryIdAfter,
      actorUserId,
      actorParticipantId: null,
      basketId: null,
      contentBefore: null,
      contentAfter: null,
      quantityBefore: null,
      quantityAfter: null,
      approvalBefore: null,
      approvalAfter: null,
    });

    it('names who set it, who changed it and who cleared it, from what and to what', async () => {
      const lineId = await approvedLine();

      await update(lineId, { categoryId: BAKERY }, ids.writer);
      await update(lineId, { categoryId: DAIRY });
      await update(lineId, { categoryId: null }, ids.writer);

      const history = await historyOf(lineId);
      expect(history).toHaveLength(3);
      expect(history[0]).toMatchObject(moved(null, BAKERY, ids.writer));
      expect(history[1]).toMatchObject(moved(BAKERY, DAIRY, ids.owner));
      expect(history[2]).toMatchObject(moved(DAIRY, null, ids.writer));
      expect((await row(lineId)).approvalStatus).toBe(
        LineApprovalStatus.APPROVED
      );
    });

    it('says nothing for a category that is what it was', async () => {
      const lineId = await approvedLine();

      await update(lineId, { categoryId: null });
      await update(lineId, { categoryId: BAKERY });
      await update(lineId, { categoryId: BAKERY });

      expect(await historyOf(lineId)).toHaveLength(1);
    });

    it('is one row with the other fields of the same edit', async () => {
      const lineId = await approvedLine();

      await update(lineId, { content: 'Rye bread', categoryId: BAKERY });

      const history = await historyOf(lineId);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        kind: LineChangeKind.RENAMED,
        contentAfter: 'Rye bread',
        categoryIdBefore: null,
        categoryIdAfter: BAKERY,
      });
    });

    it('starts with the category of the add, which writes no row of its own', async () => {
      const lineId = await approvedLine(BAKERY);

      const rows = await dataSource
        .getRepository(ListLineChange)
        .findBy({ lineId });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: LineChangeKind.ADDED,
        categoryIdBefore: null,
        categoryIdAfter: BAKERY,
      });
    });

    it('ends with the category the line had when it was deleted', async () => {
      const lineId = await approvedLine(BAKERY);

      await lines.delete({ userId: ids.owner, lineId });

      expect(await historyOf(lineId)).toEqual([
        expect.objectContaining({
          kind: LineChangeKind.DELETED,
          categoryIdBefore: BAKERY,
          categoryIdAfter: null,
        }),
      ]);
    });
  });

  /**
   * A guest is an account of the kind `TEMPORARY`. Core is never told the kind:
   * it reads the account id and the membership, which are all a guest is here.
   * So the membership is made as a guest gets one, by a join with an invite
   * link. The kind itself is the gateway's, in `line-category-guest.http.spec.ts`.
   */
  describe('a guest of the zone', () => {
    const guest = randomUUID();

    async function setPermissions(permissions: ListPermission[]) {
      const member = await dataSource
        .getRepository(ZoneMembership)
        .findOneByOrFail({ zoneId: ids.zone, userId: guest });
      await dataSource
        .getRepository(ListAccess)
        .update({ listId: ids.list, membershipId: member.id }, { permissions });
    }

    beforeAll(async () => {
      const memberships = dataSource.getRepository(ZoneMembership);
      const authz = new ZoneAuthzService(memberships);
      const events = {
        emit: () => undefined,
        emitTo: () => undefined,
        emitToUsers: () => undefined,
      } as never;
      const audit = new CoreAuditService(dataSource);
      const counts = new ZoneCountsService(memberships, events);
      const link = await new ZoneInviteLinkService(
        dataSource,
        dataSource.getRepository(Zone),
        authz,
        events,
        audit
      ).create({ userId: ids.owner, zoneId: ids.zone });

      // The join grants the lists that are shared with the zone.
      const lists = dataSource.getRepository(ShoppingList);
      await lists.update({ id: ids.list }, { sharedWithZone: true });
      await new ZoneInviteLinkJoinService(
        dataSource,
        new MembershipService(
          dataSource,
          memberships,
          authz,
          new SharedListGrantService(),
          counts,
          events,
          audit,
          announcer
        ),
        counts,
        events
      ).join({
        userId: guest,
        inviteToken: link.token as string,
        username: 'Gus',
      });
      await lists.update({ id: ids.list }, { sharedWithZone: false });
    });

    it('changes the category with WRITE, and the history names the guest', async () => {
      await setPermissions([ListPermission.READ, ListPermission.WRITE]);
      const lineId = await approvedLine(BAKERY);

      const view = await update(lineId, { categoryId: DAIRY }, guest);

      expect(view).toMatchObject({
        categoryId: DAIRY,
        approvalStatus: LineApprovalStatus.APPROVED,
      });
      expect((await row(lineId)).categoryId).toBe(DAIRY);
      expect(await historyOf(lineId)).toEqual([
        expect.objectContaining({
          kind: LineChangeKind.CATEGORY_CHANGED,
          categoryIdBefore: BAKERY,
          categoryIdAfter: DAIRY,
          actorUserId: guest,
        }),
      ]);
    });

    it('is refused with READ alone, and nothing is written', async () => {
      await setPermissions([ListPermission.READ]);
      const lineId = await approvedLine(BAKERY);

      await expect(
        update(lineId, { categoryId: DAIRY }, guest)
      ).rejects.toMatchObject({ code: 'forbidden' });

      expect(await row(lineId)).toMatchObject({
        categoryId: BAKERY,
        version: 1,
      });
      expect(await historyOf(lineId)).toEqual([]);
    });
  });

  describe('a rename onto a name the list holds (D7)', () => {
    /** What is on the list, by name, then category. */
    const onList = async () =>
      (
        await dataSource.getRepository(ListLine).findBy({ listId: ids.list })
      ).map((line) => [line.id, line.content, line.categoryId]);

    const asksToMerge = (otherLineId: string) => ({
      code: 'line_merge_required',
      details: { otherLineId, otherContent: 'Sopa' },
    });

    it.each([
      ['none', null, 'Dairy', DAIRY],
      ['Dairy', DAIRY, 'none', null],
      ['Dairy', DAIRY, 'Bakery', BAKERY],
    ])(
      'leaves two lines and asks nothing: %s, onto a name held under another',
      async (_renamed, mine, _held, theirs) => {
        const held = (await add({ content: 'Sopa', categoryId: theirs })).line;
        const renamed = (await add({ content: 'Sopas', categoryId: mine }))
          .line;

        const answer = await update(renamed.id, { content: 'Sopa' });

        expect(answer.absorbedLineId).toBeUndefined();
        expect(answer).toMatchObject({ id: renamed.id, categoryId: mine });
        expect(await onList()).toEqual(
          expect.arrayContaining([
            [held.id, 'Sopa', theirs],
            [renamed.id, 'Sopa', mine],
          ])
        );
        expect(await onList()).toHaveLength(2);
      }
    );

    it('leaves two lines when the caller confirmed a merge, since none is on offer', async () => {
      await add({ content: 'Sopa', categoryId: DAIRY });
      const renamed = (await add({ content: 'Sopas' })).line;

      await update(renamed.id, { content: 'Sopa', confirmMerge: true });

      expect(await onList()).toHaveLength(2);
    });

    it.each([
      ['none', null],
      ['Dairy', DAIRY],
    ])(
      'asks and then merges when both store %s, and the line above survives',
      async (_name, categoryId) => {
        const held = (await add({ content: 'Sopa', categoryId, quantity: 2 }))
          .line;
        const renamed = (
          await add({ content: 'Sopas', categoryId, quantity: 3 })
        ).line;

        await expect(
          update(renamed.id, { content: 'Sopa' })
        ).rejects.toMatchObject(asksToMerge(held.id));
        expect(await onList()).toHaveLength(2);

        const merged = await update(renamed.id, {
          content: 'Sopa',
          confirmMerge: true,
        });
        // The newer line is first on the list, so it survives.
        expect(merged).toMatchObject({
          id: renamed.id,
          absorbedLineId: held.id,
          quantity: 5,
          categoryId,
        });
        expect(await onList()).toEqual([[renamed.id, 'Sopa', categoryId]]);
      }
    );

    it('keeps both lines of one category with allowSameName, as before', async () => {
      await add({ content: 'Sopa', categoryId: DAIRY });
      const renamed = (await add({ content: 'Sopas', categoryId: DAIRY })).line;

      await update(renamed.id, { content: 'Sopa', allowSameName: true });

      expect(await onList()).toHaveLength(2);
    });

    it('passes over the line of another category and meets the one of its own', async () => {
      const own = (await add({ content: 'Sopa', categoryId: BAKERY })).line;
      const between = (await add({ content: 'Caldo', categoryId: DAIRY })).line;
      await update(between.id, { content: 'Sopa' });
      const renamed = (await add({ content: 'Sopas', categoryId: BAKERY }))
        .line;

      await expect(
        update(renamed.id, { content: 'Sopa' })
      ).rejects.toMatchObject(asksToMerge(own.id));
    });

    /**
     * An edit of a category takes the lock of the line and not of the list, so
     * it can commit between the read that found the line and the lock on it. A
     * second connection holds that edit open until the rename waits on the row.
     */
    describe('while an edit of the category of the line it found is open', () => {
      async function renameDuring(
        renamedId: string,
        heldId: string,
        categoryId: string | null
      ) {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        try {
          await runner.startTransaction();
          await runner.query(
            `UPDATE "list_lines" SET "categoryId" = $2 WHERE "id" = $1`,
            [heldId, categoryId]
          );
          const [{ pid }] = await runner.query(
            `SELECT pg_backend_pid() AS pid`
          );
          const renaming = Promise.allSettled([
            update(renamedId, { content: 'Sopa' }),
          ]);
          const deadline = Date.now() + 10_000;
          let waiting = 0;
          while (waiting === 0 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            [{ n: waiting }] = await dataSource.query(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE $1::int = ANY (pg_blocking_pids(pid))`,
              [pid]
            );
          }
          await runner.commitTransaction();
          const [result] = await renaming;
          expect(waiting).toBe(1);
          return result;
        } finally {
          if (runner.isTransactionActive) {
            await runner.rollbackTransaction();
          }
          await runner.release();
        }
      }

      it('asks nothing when the line stores another category by then', async () => {
        const held = (await add({ content: 'Sopa', categoryId: DAIRY })).line;
        const renamed = (await add({ content: 'Sopas', categoryId: DAIRY }))
          .line;

        const result = await renameDuring(renamed.id, held.id, BAKERY);

        expect(result).toMatchObject({
          status: 'fulfilled',
          value: { id: renamed.id, content: 'Sopa', categoryId: DAIRY },
        });
        expect(await onList()).toEqual(
          expect.arrayContaining([
            [held.id, 'Sopa', BAKERY],
            [renamed.id, 'Sopa', DAIRY],
          ])
        );
        expect(await onList()).toHaveLength(2);
      });

      it('goes on to the line below that stores the same category', async () => {
        const below = (await add({ content: 'Sopa', categoryId: DAIRY })).line;
        const held = (await add({ content: 'Caldo', categoryId: DAIRY })).line;
        await update(held.id, { content: 'Sopa', allowSameName: true });
        const renamed = (await add({ content: 'Sopas', categoryId: DAIRY }))
          .line;

        const result = await renameDuring(renamed.id, held.id, null);

        expect(result).toMatchObject({
          status: 'rejected',
          reason: asksToMerge(below.id),
        });
        expect(await onList()).toHaveLength(3);
      });
    });

    it('goes by the category the same request states', async () => {
      const held = (await add({ content: 'Sopa', categoryId: DAIRY })).line;
      const renamed = (await add({ content: 'Sopas' })).line;

      // None becomes Dairy, so the two are the same thing.
      await expect(
        update(renamed.id, { content: 'Sopa', categoryId: DAIRY })
      ).rejects.toMatchObject(asksToMerge(held.id));
      expect((await row(renamed.id)).categoryId).toBeNull();

      // Dairy becomes none, so they are not.
      await update(renamed.id, { categoryId: DAIRY });
      const answer = await update(renamed.id, {
        content: 'Sopa',
        categoryId: null,
      });
      expect(answer.absorbedLineId).toBeUndefined();
      expect(await onList()).toHaveLength(2);
    });

    it('counts in another unit only when the category is the same', async () => {
      await add({
        content: 'Sopa',
        categoryId: DAIRY,
        unit: 'GRAM',
        quantity: 500,
      });
      const other = (await add({ content: 'Sopas' })).line;
      const same = (await add({ content: 'Sopitas', categoryId: DAIRY })).line;

      await update(other.id, { content: 'Sopa' });
      await expect(update(same.id, { content: 'Sopa' })).rejects.toMatchObject({
        code: 'line_unit_differs',
      });
    });

    describe('with a product on either side, whose stored category is hidden', () => {
      it('asks when the line that holds the name has one', async () => {
        const held = (
          await add({ content: 'Sopa', categoryId: DAIRY, itemIds: [OAT] })
        ).line;
        const renamed = (await add({ content: 'Sopas', categoryId: BAKERY }))
          .line;

        await expect(
          update(renamed.id, { content: 'Sopa' })
        ).rejects.toMatchObject(asksToMerge(held.id));
      });

      it('asks when the renamed line has one, or takes one in the same edit', async () => {
        const held = (await add({ content: 'Sopa', categoryId: DAIRY })).line;
        const product = (await add({ content: 'Sopas', itemIds: [OAT] })).line;
        const plain = (await add({ content: 'Sopitas' })).line;

        await expect(
          update(product.id, { content: 'Sopa' })
        ).rejects.toMatchObject(asksToMerge(held.id));
        await expect(
          update(plain.id, { content: 'Sopa', itemIds: [OAT] })
        ).rejects.toMatchObject(asksToMerge(held.id));

        const merged = await update(product.id, {
          content: 'Sopa',
          confirmMerge: true,
        });
        expect(merged).toMatchObject({
          absorbedLineId: held.id,
          itemIds: [OAT],
          categoryId: DAIRY,
        });
      });

      it('goes by the category when the same edit takes the product away', async () => {
        await add({ content: 'Sopa', categoryId: DAIRY });
        const renamed = (await add({ content: 'Sopas', itemIds: [OAT] })).line;

        const answer = await update(renamed.id, {
          content: 'Sopa',
          itemIds: [],
        });

        expect(answer.absorbedLineId).toBeUndefined();
        expect(await onList()).toHaveLength(2);
      });
    });

    it('a rename of several lines of one list folds each category by itself', async () => {
      const held = (await add({ content: 'Sopa', categoryId: DAIRY })).line;
      const plain = (await add({ content: 'Sopas' })).line;
      const dairy = (await add({ content: 'Sopitas', categoryId: DAIRY })).line;
      const bakery = (await add({ content: 'Caldo', categoryId: BAKERY })).line;

      const outcome = await dataSource.transaction(async (manager) => {
        const locked = await lines.lockListsForRename(manager, [ids.list]);
        const plan = await lines.planListRename(
          manager,
          locked.get(ids.list) as ShoppingList,
          [plain.id, dairy.id, bakery.id],
          'Sopa',
          new Set([ListPermission.MANAGE]),
          { userId: ids.owner, participantId: null, basketId: null }
        );
        expect(plan.collision).toMatchObject({ otherContent: 'Sopa' });
        expect(plan.steps.filter((step) => step.kind === 'merge')).toEqual([
          {
            kind: 'merge',
            renamedId: dairy.id,
            survivorId: dairy.id,
            absorbedId: held.id,
          },
        ]);
        return lines.writeListRename(manager, plan);
      });

      expect(outcome.absorbedLineIds).toEqual([held.id]);
      const left = await onList();
      expect(left).toHaveLength(3);
      expect(left).toEqual(
        expect.arrayContaining([
          [plain.id, 'Sopa', null],
          [dairy.id, 'Sopa', DAIRY],
          [bakery.id, 'Sopa', BAKERY],
        ])
      );
    });
  });

  it('a merge keeps the category of the survivor, else takes the other one', async () => {
    const older = (await add({ content: 'Bread', categoryId: BAKERY })).line;
    // The newer line is first on the list, so it survives.
    const newer = (await add({ content: 'Loaf' })).line;

    const merged = await lines.merge({
      userId: ids.owner,
      lineId: older.id,
      otherLineId: newer.id,
    });

    expect(merged).toMatchObject({
      id: newer.id,
      absorbedLineId: older.id,
      categoryId: BAKERY,
    });

    const third = (await add({ content: 'Bun', categoryId: DAIRY })).line;
    const again = await lines.merge({
      userId: ids.owner,
      lineId: newer.id,
      otherLineId: third.id,
    });
    expect(again).toMatchObject({ id: third.id, categoryId: DAIRY });
    expect((await row(third.id)).categoryId).toBe(DAIRY);
  });
});
