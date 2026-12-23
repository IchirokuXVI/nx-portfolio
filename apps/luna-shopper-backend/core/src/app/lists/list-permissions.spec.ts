import type { ConfigService } from '@nestjs/config';
import {
  LineApprovalStatus,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  SettlementOutcome,
  VOICE_COMMENT_CONTENT_TYPES,
  ZoneRole,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import type { DataSource } from 'typeorm';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import { fakeLineClaims } from '../baskets/line-claims.fake';
import type { ListAccess, ListLine } from '../entities';
import {
  LineComment,
  LineSettlement,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
} from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { fakeLineChanges } from './changes/line-change.fake';
import { CommentService } from './comment.service';
import { fakeGroupRemovals, fakeLineItems } from './line-items.fake';
import { LineMergeService } from './line-merge.service';
import { fakeLineSettlements } from './line-settlements.fake';
import { LineService } from './line.service';
import { ListAccessService } from './list-access.service';
import { SettlementService } from './settlement.service';

/**
 * Plan 0139 gave this service a basket announcer. Every write here is asserted
 * through the events it publishes, and the announcement is not one of them: it
 * is a nudge the basket rooms hear, tested in `basket-announcer.spec.ts`.
 */
const announcer = fakeBasketAnnouncer();

/**
 * The permission matrix (plan 0036, acceptance items 2 to 6).
 *
 * Everything a caller may do on a list is now one question asked of one resolver,
 * so this file is mostly a table: four permission sets crossed with the
 * operations of section 4's call site table. It is worth being a table rather
 * than a handful of representative cases, because the whole point of the plan is
 * that `WRITE` and `DECIDE` are independent, and independence is only visible in
 * the cells where one is present and the other is not.
 *
 * The doubles are hand rolled in the style of `list-create-sharing.spec.ts`: a
 * repository is an object with the two or three methods the code under test
 * calls, and nothing pretends to be TypeORM. A mock deep enough to fake a query
 * builder is a mock that can be made to agree with anything.
 */

const LIST_ID = 'l1';
const ZONE_ID = 'z1';
const USER_ID = 'u1';
const MEMBERSHIP_ID = 'm1';

interface World {
  listAccess: ListAccessService;
  lines: LineService;
  settlements: SettlementService;
  comments: CommentService;
  saved: Partial<ListLine>[];
  deleted: string[];
  events: { event: string; payload: unknown }[];
  list: ShoppingList;
}

/**
 * A world in which one caller holds `permissions` on one list.
 *
 * `role` is the caller's ZoneRole, which matters on its own: group staff hold all
 * four by derivation and never consult the row at all (plan 0036, section 2.4),
 * so the staff cases pass `permissions: null` to prove no row is read.
 */
function world(options: {
  permissions: ListPermission[] | null;
  role?: ZoneRole;
  status?: MembershipStatus;
  line?: Partial<ListLine>;
  autoApproveLines?: boolean;
  nextPosition?: number | null;
}): World {
  const list = {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Groceries',
    createdByUserId: 'somebody-else',
    autoApproveLines: options.autoApproveLines ?? false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  } as ShoppingList;

  const line = {
    id: 'li1',
    listId: LIST_ID,
    content: 'Tinned tomatoes',
    quantity: 3,
    itemSetHash: null,
    position: 10,
    approvalStatus: LineApprovalStatus.PENDING,
    createdByUserId: 'author',
    approvedByUserId: null,
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...options.line,
  } as ListLine;

  const saved: Partial<ListLine>[] = [];
  const deleted: string[] = [];
  const events: { event: string; payload: unknown }[] = [];

  const memberships = {
    findOne: async () =>
      ({
        id: MEMBERSHIP_ID,
        zoneId: ZONE_ID,
        userId: USER_ID,
        role: options.role ?? ZoneRole.MEMBER,
        status: options.status ?? MembershipStatus.APPROVED,
      }) as never,
  };

  const accessRepo = {
    findOne: async () =>
      options.permissions === null
        ? null
        : ({
            id: 'a1',
            listId: LIST_ID,
            membershipId: MEMBERSHIP_ID,
            permissions: options.permissions,
          } as ListAccess),
  };

  const lineRepo = {
    findOne: async () => line,
    find: async () => [line],
    create: (data: Partial<ListLine>) => ({ ...data }),
    save: async (row: Partial<ListLine>) => {
      // The timestamps the database would have stamped. `toLineView` reads them
      // on the way out, so a fake that omitted them would fail for a reason that
      // has nothing to do with permissions.
      const stored = {
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        ...row,
        id: row.id ?? 'li-new',
      };
      saved.push(stored);
      return stored;
    },
    delete: async ({ id }: { id: string }) => {
      deleted.push(id);
      return { affected: 1 };
    },
    // The two calls plan 0132's delete ends in: what the row is left saying, and
    // the one call that marks it. Neither is what this file asks about, and both
    // have to answer, or a delete never reaches the point the permission branch
    // above was deciding about.
    update: async () => ({ affected: 1 }),
    softDelete: async ({ id }: { id: string }) => {
      deleted.push(id);
      return { affected: 1 };
    },
    createQueryBuilder: () => {
      const qb = {
        select: () => qb,
        where: () => qb,
        andWhere: () => qb,
        getRawOne: async () => ({
          max: 42,
          next: options.nextPosition ?? null,
        }),
      };
      return qb;
    },
  };

  const listRepo = { findOne: async () => list };

  const listAccess = new ListAccessService(
    listRepo as never,
    accessRepo as never,
    lineRepo as never,
    new ZoneAuthzService(memberships as never)
  );

  // Plan 0048: the line's product set. This file is about who may do what, not
  // about products, but every write path now touches a set.
  const lineItems = fakeLineItems();
  // Plan 0070: a write to a subscribed line's set can leave a tombstone. No line
  // here is subscribed, so nothing lands in it, but the repository has to exist.
  const groupRemovals = fakeGroupRemovals();

  // What a settle writes (plan 0047). This file asks who may settle rather than
  // what the history says, but both services read the table back on their way
  // out: one to count what it just wrote, one for the indicators every line
  // carries. So it is the shared fake rather than a save-only stub.
  const settlementRows = fakeLineSettlements();
  const settlementRepo = settlementRows.repo;

  // Plan 0132: a delete empties the line's comments in the same transaction.
  // Nothing here leaves one, so the table is always already empty.
  const commentsOfDeletedLines = {
    delete: async () => ({ affected: 0 }),
  };

  const dataSource = {
    // The covering baskets a raise reads (plan 0276): none here.
    query: async () => [],
    transaction: async <T>(run: (m: unknown) => Promise<T>) =>
      run({
        // The covering baskets a raise reads (plan 0276): none here.
        query: async () => [],
        getRepository: (entity: unknown) => {
          // A deleted line's conversation goes with it (plan 0132). Bound by
          // name, because the line repository answering for it would count an
          // emptied comment table as a deleted line.
          if (entity === LineComment) {
            return commentsOfDeletedLines;
          }
          if (entity === ListLineGroupRemoval) {
            return groupRemovals.repo;
          }
          if (entity === ListLineItem) {
            return lineItems.repo;
          }
          // The list's own row, which a rename locks and reads again for its
          // `autoApproveLines` (plan 0112). Bound by name, because the line
          // repository answering for it hands back a line with no such field.
          if (entity === ShoppingList) {
            return listRepo;
          }
          return entity === LineSettlement ? settlementRepo : lineRepo;
        },
      }),
  } as unknown as DataSource;

  const publisher = {
    emit: (event: string, _zoneId: string, payload: unknown) =>
      events.push({ event, payload }),
    emitTo: (event: string, _audience: unknown, payload: unknown) =>
      events.push({ event, payload }),
  } as unknown as CoreEventsPublisher;

  const changes = fakeLineChanges();
  const lines = new LineService(
    dataSource,
    lineRepo as never,
    lineItems.repo as never,
    groupRemovals.repo as never,
    settlementRepo as never,
    listAccess,
    fakeLineClaims().service,
    publisher,
    // No operator write here, so nothing reaches the trail.
    {} as never,
    new LineMergeService(changes.recorder),
    // Every write records a change (plan 0138). A stand in, because this file is
    // about who may make each write rather than about what it wrote down.
    changes.recorder,
    announcer
  );

  const settlements = new SettlementService(
    dataSource,
    settlementRepo as never,
    listAccess,
    fakeLineClaims().service,
    publisher,
    announcer,
    fakeLineChanges().recorder
  );

  const commentRepo = {
    create: (data: unknown) => data,
    save: async (row: Record<string, unknown>) => ({
      ...row,
      id: 'c1',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    }),
  };
  // The audio repository and the config are both here for the constructor's sake:
  // nothing in this file leaves a voice comment, and the point of these specs is
  // who may do what rather than what a recording weighs.
  const audioRepo = {
    create: (data: unknown) => data,
    save: async (row: unknown) => row,
    findOne: async () => null,
  };
  const config = {
    getOrThrow: () => ({
      voiceComment: {
        maxBytes: 2 * 1024 * 1024,
        contentTypes: [...VOICE_COMMENT_CONTENT_TYPES],
      },
    }),
  } as unknown as ConfigService;

  const comments = new CommentService(
    commentRepo as never,
    audioRepo as never,
    dataSource,
    listAccess,
    publisher,
    config
  );

  return {
    listAccess,
    lines,
    settlements,
    comments,
    saved,
    deleted,
    events,
    list,
  };
}

const READ_ONLY = [ListPermission.READ];
const WRITER = [ListPermission.READ, ListPermission.WRITE];
const DECIDER = [ListPermission.READ, ListPermission.DECIDE];
const LIST_ADMIN = [ListPermission.READ, ListPermission.MANAGE];

describe('permissionsFor (plan 0036, section 4)', () => {
  it('gives a zone OWNER all four without reading a row', async () => {
    const w = world({ permissions: null, role: ZoneRole.OWNER });

    const permissions = await w.listAccess.permissionsFor(w.list, USER_ID);

    expect([...permissions].sort()).toEqual(
      [
        ListPermission.DECIDE,
        ListPermission.MANAGE,
        ListPermission.READ,
        ListPermission.WRITE,
      ].sort()
    );
  });

  it('gives a zone ADMIN the same, on a list they were never granted', async () => {
    // Acceptance 1: group admins are supposed to have full access to every list
    // in their zone, and used to have an odd subset of it instead.
    const w = world({ permissions: null, role: ZoneRole.ADMIN });

    expect(await w.listAccess.permissionsFor(w.list, USER_ID)).toEqual(
      new Set([
        ListPermission.READ,
        ListPermission.WRITE,
        ListPermission.DECIDE,
        ListPermission.MANAGE,
      ])
    );
  });

  it('gives a plain member exactly what their row holds', async () => {
    const w = world({ permissions: DECIDER });

    expect(await w.listAccess.permissionsFor(w.list, USER_ID)).toEqual(
      new Set(DECIDER)
    );
  });

  it('gives a member with no row nothing at all', async () => {
    const w = world({ permissions: null });

    expect(await w.listAccess.permissionsFor(w.list, USER_ID)).toEqual(
      new Set()
    );
  });

  it('no longer treats the list creator as a manager', async () => {
    // Plan 0036, section 2.5. The creator's power is an ordinary row now, so a
    // group admin can revoke it; deriving it from `createdByUserId` made it
    // exactly as irrevocable as staff status.
    const w = world({ permissions: null });
    w.list.createdByUserId = USER_ID;

    expect(await w.listAccess.permissionsFor(w.list, USER_ID)).toEqual(
      new Set()
    );
  });

  it('refuses a caller whose membership is not approved, before any of it', async () => {
    // The exception the frontend keys off to tell "you are not in this group"
    // apart from "you are, but not on this list".
    const w = world({
      permissions: LIST_ADMIN,
      status: MembershipStatus.PENDING,
    });

    await expect(
      w.listAccess.permissionsFor(w.list, USER_ID)
    ).rejects.toThrow();
  });
});

describe('a member holding {READ} (acceptance 2)', () => {
  it('may list the lines', async () => {
    const w = world({ permissions: READ_ONLY });
    await expect(
      w.listAccess.requireRead(LIST_ID, USER_ID)
    ).resolves.toBeDefined();
  });

  it('may not add a line', async () => {
    const w = world({ permissions: READ_ONLY });
    await expect(
      w.lines.add({ userId: USER_ID, listId: LIST_ID, content: 'Olive oil' })
    ).rejects.toThrow();
  });

  it('may not comment, which is the half that used to be wrong', async () => {
    // Plan 0036, section 1.4: commenting asked only for an approved zone
    // membership, so a reader could comment and so could somebody with no access
    // to the list at all. Read should mean read.
    const w = world({ permissions: READ_ONLY });
    await expect(
      w.comments.add({ userId: USER_ID, lineId: 'li1', body: 'no' })
    ).rejects.toThrow();
  });

  it('may still read the comments', async () => {
    const w = world({ permissions: READ_ONLY });
    await expect(
      w.listAccess.requireRead(LIST_ID, USER_ID)
    ).resolves.toBeDefined();
  });

  it('may edit no field of an approved line, which plan 0076 did not widen', async () => {
    // The plan opened a door for `WRITE` and for nobody else, so this is the
    // regression it is most able to cause.
    const w = world({
      permissions: READ_ONLY,
      line: { approvalStatus: LineApprovalStatus.APPROVED },
    });
    await expect(
      w.lines.update({ userId: USER_ID, lineId: 'li1', content: 'Passata' })
    ).rejects.toThrow(/write access/i);
    // Told that they cannot write, rather than that the quantity of an approved
    // line needs approval rights. The second is true of a writer and beside the
    // point for a reader, who is refused this line whatever its approval, so the
    // write check is asked first.
    await expect(
      w.lines.update({ userId: USER_ID, lineId: 'li1', quantity: 1 })
    ).rejects.toThrow(/write access/i);
  });
});

describe('a member holding {READ, WRITE} (acceptance 3)', () => {
  it('adds a line', async () => {
    const w = world({ permissions: WRITER });
    await expect(
      w.lines.add({ userId: USER_ID, listId: LIST_ID, content: 'Olive oil' })
    ).resolves.toBeDefined();
  });

  it('edits a pending line', async () => {
    const w = world({ permissions: WRITER });
    await expect(
      w.lines.update({ userId: USER_ID, lineId: 'li1', content: 'Passata' })
    ).resolves.toBeDefined();
  });

  it('deletes a rejected line', async () => {
    const w = world({
      permissions: WRITER,
      line: { approvalStatus: LineApprovalStatus.REJECTED },
    });
    await expect(
      w.lines.delete({ userId: USER_ID, lineId: 'li1' })
    ).resolves.toEqual({ id: 'li1' });
  });

  it('comments', async () => {
    const w = world({ permissions: WRITER });
    await expect(
      w.comments.add({ userId: USER_ID, lineId: 'li1', body: 'got it' })
    ).resolves.toBeDefined();
  });

  it('is refused when it approves a line', async () => {
    const w = world({ permissions: WRITER });
    await expect(
      w.lines.setApproval({
        userId: USER_ID,
        lineId: 'li1',
        approvalStatus: LineApprovalStatus.APPROVED,
      })
    ).rejects.toThrow();
  });

  it('says it bought something', async () => {
    // Plan 0131 reverses plan 0036 section 1.2 here and nowhere else. This case
    // asserted the refusal, as the stated cost of the migration: saying what
    // happened in the shop was DECIDE, so yesterday's WRITER needed it granting
    // once. Plan 0051 section 2 then let the same WRITER settle the same line
    // from a basket, so the refusal held on one screen and not the other.
    // Approving is still refused, which is the case above.
    const w = world({ permissions: WRITER });
    await expect(
      w.settlements.settle({
        userId: USER_ID,
        lineId: 'li1',
        outcome: SettlementOutcome.BOUGHT,
        unit: 'UNIT',
      })
    ).resolves.toBeDefined();
  });

  it('records that the shop did not have it, and moves nothing', async () => {
    const w = world({ permissions: WRITER });
    const { line, settlement } = await w.settlements.settle({
      userId: USER_ID,
      lineId: 'li1',
      outcome: SettlementOutcome.NOT_AVAILABLE,
      unit: 'UNIT',
    });
    expect(settlement.outcome).toBe(SettlementOutcome.NOT_AVAILABLE);
    // Nothing was bought, so nothing came off what the household still wants
    // (plan 0047, section 4).
    expect(settlement.quantity).toBe(0);
    expect(line.quantity).toBe(3);
  });

  it('fixes an approved line, and the fix puts it back to PENDING', async () => {
    // Plan 0076, section 2. The writer typed "Mile" and can correct it, and the
    // correction is what puts the line back in front of whoever approves.
    const w = world({
      permissions: WRITER,
      line: {
        approvalStatus: LineApprovalStatus.APPROVED,
        approvedByUserId: 'the-approver',
      },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Milk',
    });

    expect(view.content).toBe('Milk');
    expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
    expect(view.approvedByUserId).toBeNull();
  });

  it('bumps the version once on an edit that also reverts the approval', async () => {
    const w = world({
      permissions: WRITER,
      line: {
        approvalStatus: LineApprovalStatus.APPROVED,
        approvedByUserId: 'the-approver',
        version: 4,
      },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Milk',
    });

    expect(view.version).toBe(5);
  });

  it('keeps the approval when the list approves lines by itself', async () => {
    // Plan 0076, section 2.3: nothing re-reads the option after creation, so a
    // reversion here would strand the line awaiting an approval the list's owner
    // switched off.
    const w = world({
      permissions: WRITER,
      autoApproveLines: true,
      line: {
        approvalStatus: LineApprovalStatus.APPROVED,
        approvedByUserId: 'the-approver',
      },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Milk',
    });

    expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    expect(view.approvedByUserId).toBe('the-approver');
  });

  it("is refused when it changes an approved line's quantity, by that field's name", async () => {
    // Plan 0076, section 3. The message names the quantity rather than the line,
    // because the same caller editing the content instead is allowed.
    const w = world({
      permissions: WRITER,
      line: { approvalStatus: LineApprovalStatus.APPROVED },
    });
    await expect(
      w.lines.update({ userId: USER_ID, lineId: 'li1', quantity: 1 })
    ).rejects.toThrow(/quantity/i);
  });

  it('may not delete an approved line', async () => {
    const w = world({
      permissions: WRITER,
      line: { approvalStatus: LineApprovalStatus.APPROVED },
    });
    await expect(
      w.lines.delete({ userId: USER_ID, lineId: 'li1' })
    ).rejects.toThrow();
  });
});

describe('a member holding {READ, DECIDE} (acceptance 4)', () => {
  it('approves a line', async () => {
    const w = world({ permissions: DECIDER });
    const view = await w.lines.setApproval({
      userId: USER_ID,
      lineId: 'li1',
      approvalStatus: LineApprovalStatus.APPROVED,
    });
    expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    expect(view.approvedByUserId).toBe(USER_ID);
  });

  it('rejects a line', async () => {
    const w = world({ permissions: DECIDER });
    const view = await w.lines.setApproval({
      userId: USER_ID,
      lineId: 'li1',
      approvalStatus: LineApprovalStatus.REJECTED,
    });
    expect(view.approvalStatus).toBe(LineApprovalStatus.REJECTED);
  });

  it('is refused when it says the shop did not have it', async () => {
    // Plan 0131. Reporting a shop that had none is a settle, and a settle is a
    // write since that plan: this holder decides what the list asks for and does
    // not write the list. The case itself moved to the WRITER block above.
    const w = world({ permissions: DECIDER });
    await expect(
      w.settlements.settle({
        userId: USER_ID,
        lineId: 'li1',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        unit: 'UNIT',
      })
    ).rejects.toThrow(/write access to this list/);
  });

  it('comments', async () => {
    const w = world({ permissions: DECIDER });
    await expect(
      w.comments.add({ userId: USER_ID, lineId: 'li1', body: 'only one left' })
    ).resolves.toBeDefined();
  });

  it('changes an approved line quantity upward with no remainder', async () => {
    const w = world({
      permissions: DECIDER,
      line: { approvalStatus: LineApprovalStatus.APPROVED, quantity: 1 },
    });
    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      quantity: 3,
    });
    expect(view.quantity).toBe(3);
    expect(w.saved).toHaveLength(1);
  });

  it('is refused when it adds a line', async () => {
    const w = world({ permissions: DECIDER });
    await expect(
      w.lines.add({ userId: USER_ID, listId: LIST_ID, content: 'Olive oil' })
    ).rejects.toThrow();
  });

  it('is refused when it edits an unapproved line', async () => {
    const w = world({ permissions: DECIDER });
    await expect(
      w.lines.update({ userId: USER_ID, lineId: 'li1', content: 'Passata' })
    ).rejects.toThrow();
  });

  it("is refused when it changes an approved line's content", async () => {
    // This is the cell the file's opening paragraph is about, and plan 0076 did
    // not move it. It is refused not because the line is approved, which stopped
    // mattering with that plan, but because content is a writer's field on every
    // line and this caller holds no `WRITE`. Section 2.1's exemption is about the
    // reversion, and its argument (un-approve, edit, approve) needs a caller who
    // can make the edit at all: this one cannot, on a `PENDING` line either, per
    // the case above. The caller who edits an approved line's content without
    // un-approving it holds both permissions, which is the case below.
    const w = world({
      permissions: DECIDER,
      line: { approvalStatus: LineApprovalStatus.APPROVED },
    });

    await expect(
      w.lines.update({ userId: USER_ID, lineId: 'li1', content: 'Passata' })
    ).rejects.toThrow();
  });
});

describe('a member holding {READ, WRITE, DECIDE} (plan 0076, section 1)', () => {
  const WRITER_DECIDER = [
    ListPermission.READ,
    ListPermission.WRITE,
    ListPermission.DECIDE,
  ];

  it("changes an approved line's content, and it stays approved", async () => {
    // Plan 0076, section 2.1: the reversion would be ceremony for somebody who
    // can approve the line again in the next request, so they are exempt from it.
    const w = world({
      permissions: WRITER_DECIDER,
      line: {
        approvalStatus: LineApprovalStatus.APPROVED,
        approvedByUserId: 'the-approver',
      },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Passata',
    });

    expect(view.content).toBe('Passata');
    expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    expect(view.approvedByUserId).toBe('the-approver');
  });

  it("changes an approved line's quantity, which a writer alone may not", async () => {
    const w = world({
      permissions: WRITER_DECIDER,
      line: { approvalStatus: LineApprovalStatus.APPROVED, quantity: 1 },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      quantity: 3,
      content: 'Passata',
    });

    // Both fields in one request, which is the combination the quantity refusal
    // turns away for a writer holding no `DECIDE`.
    expect(view.quantity).toBe(3);
    expect(view.content).toBe('Passata');
    expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
  });
});

describe('a member holding {READ, MANAGE} (acceptance 5)', () => {
  it('edits the content of an approved line, and it stays approved', async () => {
    // Plan 0076, section 2.2: `MANAGE` does not grant approval, so a reversion
    // here would put the line into a state its holder cannot get it out of.
    const w = world({
      permissions: LIST_ADMIN,
      line: {
        approvalStatus: LineApprovalStatus.APPROVED,
        approvedByUserId: 'the-approver',
      },
    });
    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Passata',
    });
    expect(view.content).toBe('Passata');
    expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    expect(view.approvedByUserId).toBe('the-approver');
  });

  it('deletes an approved line', async () => {
    const w = world({
      permissions: LIST_ADMIN,
      line: { approvalStatus: LineApprovalStatus.APPROVED },
    });
    await expect(
      w.lines.delete({ userId: USER_ID, lineId: 'li1' })
    ).resolves.toEqual({ id: 'li1' });
  });
});

describe('what one piece weighs is guarded as the quantity is (plan 0299 F6)', () => {
  const APPROVED = {
    approvalStatus: LineApprovalStatus.APPROVED,
    approvedByUserId: 'boss',
  };
  const estimate = { amount: 125, unit: 'GRAM' } as const;
  const both = [
    ['the quantity', { quantity: 5 }],
    ['the estimate', { pieceEstimate: estimate }],
    ['a cleared estimate', { pieceEstimate: null }],
  ] as const;

  const cases: [
    string,
    ListPermission[],
    Partial<ListLine>,
    'admits' | 'refuses',
  ][] = [
    ['a reader, pending', READ_ONLY, {}, 'refuses'],
    ['a reader, approved', READ_ONLY, APPROVED, 'refuses'],
    ['a writer, pending', WRITER, {}, 'admits'],
    ['a writer, approved', WRITER, APPROVED, 'refuses'],
    ['a decider, pending', DECIDER, {}, 'refuses'],
    ['a decider, approved', DECIDER, APPROVED, 'admits'],
    ['a list admin, pending', LIST_ADMIN, {}, 'admits'],
    ['a list admin, approved', LIST_ADMIN, APPROVED, 'admits'],
  ];

  for (const [name, permissions, line, answer] of cases) {
    it.each(both)(`${name}: ${answer} %s`, async (_field, edit) => {
      const w = world({ permissions, line });
      const asked = w.lines.update({ userId: USER_ID, lineId: 'li1', ...edit });

      if (answer === 'refuses') {
        await expect(asked).rejects.toBeInstanceOf(ForbiddenException);
        expect(w.saved).toEqual([]);
      } else {
        await expect(asked).resolves.toMatchObject({ id: 'li1' });
      }
    });
  }

  it('sets it, keeps it through a change of unit and of products, and clears it with null', async () => {
    const w = world({ permissions: LIST_ADMIN, line: { unit: 'UNIT' } });
    const update = (edit: object) =>
      w.lines.update({ userId: USER_ID, lineId: 'li1', ...edit });

    expect((await update({ pieceEstimate: estimate })).pieceEstimate).toEqual(
      estimate
    );
    expect((await update({ content: 'Onions' })).pieceEstimate).toEqual(
      estimate
    );
    expect(
      (await update({ unit: 'GRAM', quantity: 500, from: 3 })).pieceEstimate
    ).toEqual(estimate);
    expect(
      (await update({ itemIds: ['3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13'] }))
        .pieceEstimate
    ).toEqual(estimate);
    expect((await update({ pieceEstimate: null })).pieceEstimate).toBeNull();
  });

  it.each([
    { amount: 0, unit: 'GRAM' },
    { amount: 2, unit: 'UNIT' },
  ])('refuses %j and writes nothing', async (bad) => {
    const w = world({ permissions: LIST_ADMIN });

    await expect(
      w.lines.update({
        userId: USER_ID,
        lineId: 'li1',
        pieceEstimate: bad as never,
      })
    ).rejects.toBeInstanceOf(ValidationException);
    expect(w.saved).toEqual([]);
  });
});

describe('the reminder needs WRITE and leaves the approval (plan 0301 F5)', () => {
  const APPROVED = {
    approvalStatus: LineApprovalStatus.APPROVED,
    approvedByUserId: 'boss',
  };
  const reminder = { days: 14, amount: 2 };
  const update = (w: World, edit: object = {}) =>
    w.lines.update({ userId: USER_ID, lineId: 'li1', reminder, ...edit });

  it.each([
    ['a reader', READ_ONLY, {}],
    ['a reader, approved', READ_ONLY, APPROVED],
    ['a decider', DECIDER, {}],
    // `DECIDE` alone reaches the quantity of an approved line and no more.
    ['a decider, approved', DECIDER, APPROVED],
  ])('refuses %s', async (_name, permissions, line) => {
    const w = world({ permissions, line });

    await expect(update(w)).rejects.toBeInstanceOf(ForbiddenException);
    expect(w.saved).toEqual([]);
  });

  it('lets a writer write it on an approved line, which stays approved', async () => {
    const view = await update(world({ permissions: WRITER, line: APPROVED }));

    expect(view.reminder).toEqual({ enabled: true, ...reminder });
    expect(view.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    expect(view.approvedByUserId).toBe('boss');
  });

  it('follows the rule of the other field beside one', async () => {
    const line = APPROVED;
    const named = await update(world({ permissions: WRITER, line }), {
      favoriteItemId: null,
    });
    expect(named.approvalStatus).toBe(LineApprovalStatus.PENDING);

    // A category alone leaves the approval, and so do the two together.
    const both = await update(world({ permissions: WRITER, line }), {
      categoryId: null,
    });
    expect(both.approvalStatus).toBe(LineApprovalStatus.APPROVED);
  });

  it('tells the zone and no basket, which shows no reminder', async () => {
    const w = world({ permissions: WRITER, line: APPROVED });
    announcer.reset();

    await update(w);

    expect(w.events).toEqual([
      {
        event: RealtimeEvent.LineUpdated,
        payload: expect.objectContaining({
          id: 'li1',
          reminder: { enabled: true, ...reminder },
        }),
      },
    ]);
    expect(announcer.calls.linesChanged).toEqual([]);
    expect(announcer.calls.linesMoved).toEqual([]);

    // Beside another field, the baskets read again as for any edit.
    await update(w, { favoriteItemId: null });
    expect(announcer.calls.linesChanged).toEqual([
      { listId: LIST_ID, lineIds: ['li1'] },
    ]);
  });

  it('leaves a rejected line rejected', async () => {
    const view = await update(
      world({
        permissions: WRITER,
        line: { approvalStatus: LineApprovalStatus.REJECTED },
      })
    );

    expect(view.approvalStatus).toBe(LineApprovalStatus.REJECTED);
  });
});

describe('deleting an approved line (plan 0196, section 4)', () => {
  // The refusal protects an agreement. On a list that approves lines by
  // itself nobody agreed to anything, so a writer deletes there. The table is
  // the two kinds of list crossed with the three callers who do not manage it.
  const APPROVED = { approvalStatus: LineApprovalStatus.APPROVED };
  const remove = (w: World) =>
    w.lines.delete({ userId: USER_ID, lineId: 'li1' });

  it('lets a writer delete it on a list that approves lines by itself', async () => {
    const w = world({
      permissions: WRITER,
      autoApproveLines: true,
      line: APPROVED,
    });

    await expect(remove(w)).resolves.toEqual({ id: 'li1' });
    expect(w.deleted).toContain('li1');
  });

  it('still refuses a writer on a list that asks for approval', async () => {
    const w = world({
      permissions: WRITER,
      autoApproveLines: false,
      line: APPROVED,
    });

    await expect(remove(w)).rejects.toThrow(/only an admin of this list/);
    expect(w.deleted).toEqual([]);
  });

  it('refuses a reader on both', async () => {
    for (const autoApproveLines of [true, false]) {
      const w = world({
        permissions: READ_ONLY,
        autoApproveLines,
        line: APPROVED,
      });

      await expect(remove(w)).rejects.toThrow();
      expect(w.deleted).toEqual([]);
    }
  });

  it('tells a reader on a list that approves by itself that it is write access they lack', async () => {
    const w = world({
      permissions: READ_ONLY,
      autoApproveLines: true,
      line: APPROVED,
    });

    await expect(remove(w)).rejects.toThrow(/write access to this list/);
  });

  it('refuses a decider without write on both', async () => {
    for (const autoApproveLines of [true, false]) {
      const w = world({
        permissions: DECIDER,
        autoApproveLines,
        line: APPROVED,
      });

      await expect(remove(w)).rejects.toThrow();
      expect(w.deleted).toEqual([]);
    }
  });

  it('refuses a decider without write on a pending line too', async () => {
    // `DECIDE` alone deletes nothing, whatever the list and the status.
    for (const autoApproveLines of [true, false]) {
      const w = world({ permissions: DECIDER, autoApproveLines });

      await expect(remove(w)).rejects.toThrow(/write access to this list/);
    }
  });

  it('changes nothing for a writer on a pending or a rejected line', async () => {
    for (const approvalStatus of [
      LineApprovalStatus.PENDING,
      LineApprovalStatus.REJECTED,
    ]) {
      const w = world({ permissions: WRITER, line: { approvalStatus } });

      await expect(remove(w)).resolves.toEqual({ id: 'li1' });
    }
  });

  it('changes nothing for a list admin, who deletes on both', async () => {
    for (const autoApproveLines of [true, false]) {
      const w = world({
        permissions: LIST_ADMIN,
        autoApproveLines,
        line: APPROVED,
      });

      await expect(remove(w)).resolves.toEqual({ id: 'li1' });
    }
  });
});

describe('editing a rejected line (acceptance 6, plan 0036 section 4.2)', () => {
  it('returns it to PENDING and clears its approver', async () => {
    const w = world({
      permissions: WRITER,
      line: {
        approvalStatus: LineApprovalStatus.REJECTED,
        approvedByUserId: 'the-rejecter',
      },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Passata',
    });

    expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
    expect(view.approvedByUserId).toBeNull();
  });

  it('does so on a quantity-only edit too', async () => {
    const w = world({
      permissions: WRITER,
      line: {
        approvalStatus: LineApprovalStatus.REJECTED,
        approvedByUserId: 'the-rejecter',
      },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      quantity: 1,
    });

    expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
  });

  it('does so on a list that auto approves, rather than going back to APPROVED', async () => {
    // Plan 0037, section 3: the option governs what a **new** line starts as, and
    // a rejection somebody made on purpose is not undone by a setting or an edit.
    const w = world({
      permissions: WRITER,
      autoApproveLines: true,
      line: { approvalStatus: LineApprovalStatus.REJECTED },
    });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      quantity: 1,
    });

    expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
  });

  it('leaves a pending line pending', async () => {
    const w = world({ permissions: WRITER });

    const view = await w.lines.update({
      userId: USER_ID,
      lineId: 'li1',
      content: 'Passata',
    });

    expect(view.approvalStatus).toBe(LineApprovalStatus.PENDING);
  });
});

describe('the whole call site table (plan 0036, section 4)', () => {
  /** One row per operation: what it needs, and a caller who has it and one who does not. */
  const cases: {
    operation: string;
    needs: ListPermission;
    run: (w: World) => Promise<unknown>;
  }[] = [
    {
      operation: 'line.add',
      needs: ListPermission.WRITE,
      run: (w) =>
        w.lines.add({ userId: USER_ID, listId: LIST_ID, content: 'Olive oil' }),
    },
    {
      operation: 'line.reorder',
      needs: ListPermission.WRITE,
      run: (w) =>
        w.lines.reorder({
          userId: USER_ID,
          listId: LIST_ID,
          orderedLineIds: [],
        }),
    },
    {
      // `WRITE` since plan 0131: one rule now answers for the list page and the
      // basket, which settled the same line behind the owner's `WRITE` already.
      operation: 'line.settle',
      needs: ListPermission.WRITE,
      run: (w) =>
        w.settlements.settle({
          userId: USER_ID,
          lineId: 'li1',
          outcome: SettlementOutcome.BOUGHT,
          unit: 'UNIT',
        }),
    },
    {
      operation: 'line.setApproval',
      needs: ListPermission.DECIDE,
      run: (w) =>
        w.lines.setApproval({
          userId: USER_ID,
          lineId: 'li1',
          approvalStatus: LineApprovalStatus.APPROVED,
        }),
    },
  ];

  for (const testCase of cases) {
    it(`${testCase.operation} needs ${testCase.needs}`, async () => {
      await expect(
        testCase.run(
          world({ permissions: [ListPermission.READ, testCase.needs] })
        )
      ).resolves.toBeDefined();

      await expect(
        testCase.run(world({ permissions: READ_ONLY }))
      ).rejects.toThrow();
    });

    it(`${testCase.operation} admits a group admin with no row`, async () => {
      await expect(
        testCase.run(world({ permissions: null, role: ZoneRole.ADMIN }))
      ).resolves.toBeDefined();
    });
  }
});
