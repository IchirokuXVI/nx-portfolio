import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { AddLineOptions, ListPermission } from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { ApiUrl } from '../api-url';
import { TokenStore } from '../auth/token-store';
import { CatalogMemory } from '../catalog/catalog-memory';
import { CATALOG_SERVICE } from '../catalog/catalog-service';
import type { GatewayError } from '../errors';
import { ListMemory } from '../lists/list-memory';
import { MembershipMemory } from '../memberships/membership-memory';
import { ZoneMemory } from '../zones/zone-memory';
import { LineMemory } from './line-memory';
import {
  describeLineCategoryContract,
  describeLineOrderContract,
  describeLineProductChoiceContract,
  describeLineSameNameContract,
  describeLineTypedAddContract,
} from './line-service.shared-spec';

async function harness() {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideHttpClient(),
      ApiUrl,
      TokenStore,
      ZoneMemory,
      MembershipMemory,
      CatalogMemory,
      { provide: CATALOG_SERVICE, useExisting: CatalogMemory },
      ListMemory,
      LineMemory,
    ],
  }).compileComponents();

  // The seeded caller owns this list, so it writes, decides and settles there.
  return { service: TestBed.inject(LineMemory), listId: 'list-weekly' };
}

describeLineOrderContract('LineMemory', harness);
describeLineSameNameContract('LineMemory', harness);
describeLineCategoryContract('LineMemory', harness);
describeLineTypedAddContract('LineMemory', harness);
describeLineProductChoiceContract('LineMemory', harness);

describe('LineMemory: a choice obeys the rule of a changed amount (backend 0300)', () => {
  // The seeded caller makes the lines, which are approved, or wait when they are made
  // by a plain writer.
  async function soupAs(
    made: readonly ListPermission[],
    chosen: readonly ListPermission[],
    quantity = 1
  ) {
    const { service, listId } = await harness();
    const caller = jest.spyOn(TestBed.inject(ListMemory), 'permissionsFor');
    caller.mockReturnValue(made);
    const line = await service.addLine(listId, 'Soup', 1);
    // Set by the owner, so the line keeps its approval.
    caller.mockReturnValue(['READ', 'WRITE', 'DECIDE', 'MANAGE']);
    const { approvalStatus } = (await service.updateLine(line.id, { quantity }))
      .line;
    caller.mockReturnValue(chosen);
    const add = (options: AddLineOptions) =>
      service.addLineResult(
        listId,
        'soup',
        undefined,
        undefined,
        undefined,
        options
      );
    const asked = await add({ askIfAmbiguous: true }).catch(
      (error: GatewayError) =>
        (error.details as { lines: Record<string, unknown>[] }).lines[0]
    );
    // What the quantity route says to the same caller, which the choice agrees with.
    const chose = await add({ intoLineId: line.id });
    const changed = await service
      .updateLine(line.id, { quantity: chose.line.quantity + 1 })
      .then(
        () => true,
        (error: GatewayError) => error.code
      );
    return { approvalStatus, asked, chose, changed };
  }
  const OWNER: readonly ListPermission[] = [
    'READ',
    'WRITE',
    'DECIDE',
    'MANAGE',
  ];
  const WRITER: readonly ListPermission[] = ['READ', 'WRITE'];

  it('adds nothing to an approved line for a plain writer, and the question says so', async () => {
    const { approvalStatus, asked, chose, changed } = await soupAs(
      OWNER,
      WRITER
    );
    expect(approvalStatus).toBe('APPROVED');
    expect(asked).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      quantity: 1,
      resultingQuantity: 1,
    });
    expect(chose).toMatchObject({
      outcome: 'alreadyOnList',
      line: { quantity: 1, approvalStatus: 'APPROVED' },
    });
    expect(changed).toBe('forbidden');
  });

  it.each([
    ['an approved line, for one who decides', OWNER, [...WRITER, 'DECIDE'], 1],
    ['an approved line, for one who manages', OWNER, [...WRITER, 'MANAGE'], 1],
    ['a pending line, for a plain writer', WRITER, WRITER, 1],
    ['a line at 0, for a plain writer', OWNER, WRITER, 0],
  ] as const)('raises %s', async (_, made, chosen, quantity) => {
    const { approvalStatus, asked, chose } = await soupAs(
      made,
      chosen,
      quantity
    );
    expect(asked).toMatchObject({
      outcome: 'RAISED',
      resultingQuantity: quantity + 1,
    });
    expect(chose).toMatchObject({
      outcome: 'raised',
      // A raise moves no approval.
      line: { quantity: quantity + 1, approvalStatus },
    });
    expect(approvalStatus).toBe(made === OWNER ? 'APPROVED' : 'PENDING');
  });
});

describe('LineMemory: the reminder as the server keeps it (backend 0301)', () => {
  it('starts automatic, writes only the keys it was sent, and keeps the approval', async () => {
    const { service, listId } = await harness();
    const { id, reminder } = await service.addLine(listId, 'Contract salt', 1);
    expect(reminder).toEqual({ enabled: true, days: null, amount: null });

    const lists = TestBed.inject(ListMemory);
    jest.spyOn(lists, 'permissionsFor').mockReturnValue(['READ', 'WRITE']);
    await service.updateLine(id, { reminder: { days: 14 } });
    const both = await service.updateLine(id, { reminder: { amount: 3 } });

    expect(both.line).toMatchObject({
      reminder: { enabled: true, days: 14, amount: 3 },
      approvalStatus: 'APPROVED',
    });
  });

  it('refuses a value out of range', async () => {
    const { service, listId } = await harness();
    const { id } = await service.addLine(listId, 'Contract salt', 1);

    for (const reminder of [
      { days: 0 },
      { days: 366 },
      { days: 1.5 },
      { amount: 0 },
    ]) {
      await expect(service.updateLine(id, { reminder })).rejects.toMatchObject({
        status: 400,
      });
    }
  });

  it('drops the amount when the unit changes, and keeps the time', async () => {
    const { service, listId } = await harness();
    const { id } = await service.addLine(listId, 'Contract salt', 1);
    await service.updateLine(id, { reminder: { days: 14, amount: 3 } });

    const turned = await service.updateLine(id, {
      quantity: 500,
      unit: 'GRAM',
    });

    expect(turned.line.reminder).toEqual({
      enabled: true,
      days: 14,
      amount: null,
    });
  });

  it("keeps the survivor's own reminder in a merge", async () => {
    const { service, listId } = await harness();
    const gone = await service.addLine(listId, 'Contract salt', 1);
    const kept = await service.addLine(listId, 'Contract pepper', 1);
    await service.updateLine(gone.id, { reminder: { days: 14 } });

    const merged = await service.mergeLines(gone.id, kept.id);

    expect(merged.line).toMatchObject({
      id: kept.id,
      reminder: { enabled: true, days: null, amount: null },
    });
  });
});

describe('LineMemory: the category as the server keeps it (backend 0297)', () => {
  it("gives a merged line the survivor's category, else the other line's", async () => {
    const { service, listId } = await harness();
    const older = await service.addLine(listId, 'Contract saffron', 1);
    const newer = await service.addLine(listId, 'Contract cumin', 1);
    await service.updateLine(older.id, { categoryId: 'cat-old' });

    // The newer line is drawn above and survives, with no category of its own.
    const taken = await service.mergeLines(older.id, newer.id);
    expect(taken.line).toMatchObject({ id: newer.id, categoryId: 'cat-old' });

    const third = await service.addLine(listId, 'Contract thyme', 1);
    await service.updateLine(third.id, { categoryId: 'cat-new' });
    const kept = await service.mergeLines(newer.id, third.id);
    expect(kept.line).toMatchObject({ id: third.id, categoryId: 'cat-new' });
  });

  it('keeps the approval on an edit of the category alone, and not on a new name', async () => {
    const { service, listId } = await harness();
    const { id } = await service.addLine(listId, 'Contract saffron', 1);

    // From here the caller writes and does not decide. No seeded list has that and
    // asks for approval, so the permissions are stated.
    const lists = TestBed.inject(ListMemory);
    expect(lists.listById(listId)?.autoApproveLines).toBe(false);
    jest.spyOn(lists, 'permissionsFor').mockReturnValue(['READ', 'WRITE']);

    const placed = await service.updateLine(id, { categoryId: 'cat-1' });
    expect(placed.line).toMatchObject({
      categoryId: 'cat-1',
      approvalStatus: 'APPROVED',
    });

    const renamed = await service.updateLine(id, { content: 'Contract cumin' });
    expect(renamed.line.approvalStatus).toBe('PENDING');
  });
});
