import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { ApiUrl } from '../api-url';
import { TokenStore } from '../auth/token-store';
import { ListMemory } from '../lists/list-memory';
import { MembershipMemory } from '../memberships/membership-memory';
import { ZoneMemory } from '../zones/zone-memory';
import { LineMemory } from './line-memory';
import {
  describeLineCategoryContract,
  describeLineOrderContract,
  describeLineSameNameContract,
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

  it.each([
    [['cat-1', 'cat-2'], true],
    [['cat-1', null], true],
    [[null, null], false],
  ])(
    'asks over lines of a name in %j, with a new line on offer: %s (backend 0298)',
    async (categories, offered) => {
      const { service, listId } = await harness();
      for (const categoryId of categories) {
        const made = await service.addLine(listId, 'Soup');
        await service.updateLine(made.id, { categoryId });
      }
      await expect(
        service.addLineResult(listId, 'Soup', undefined, undefined, undefined, {
          askIfAmbiguous: true,
        })
      ).rejects.toMatchObject({
        code: 'line_add_needs_choice',
        details: { newLineOffered: offered },
      });
    }
  );

  it('makes a line with no category for "A new line" beside two that have one', async () => {
    const { service, listId } = await harness();
    for (const categoryId of ['cat-1', 'cat-2']) {
      const made = await service.addLine(listId, 'Soup');
      await service.updateLine(made.id, { categoryId });
    }
    const add = () =>
      service.addLineResult(listId, 'Soup', undefined, undefined, undefined, {
        newLine: true,
      });
    const made = await add();
    expect(made).toMatchObject({
      outcome: 'created',
      line: { categoryId: null },
    });
    expect(await add()).toMatchObject({
      outcome: 'alreadyOnList',
      line: { id: made.line.id },
    });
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
