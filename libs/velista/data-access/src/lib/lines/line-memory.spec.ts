import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { AddLineOptions } from '@portfolio/velista/models';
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

  describe('a typed add of a name the list holds (backend 0298)', () => {
    /** A list with a "Soup" for each category, and the add of one more. */
    async function soups(...categories: readonly (string | null)[]) {
      const { service, listId } = await harness();
      const held: string[] = [];
      for (const categoryId of categories) {
        // The bare create, which meets no line of the name.
        const made = await service.addLine(listId, 'Soup', 1);
        await service.updateLine(made.id, { categoryId });
        held.push(made.id);
      }
      const add = (options: AddLineOptions) =>
        service.addLineResult(
          listId,
          'Soup',
          undefined,
          undefined,
          undefined,
          options
        );
      const stored = async () =>
        (await service.listLines(listId)).items
          .filter((line) => line.content === 'Soup')
          .map((line) => [line.id, line.categoryId, line.quantity])
          .sort();
      return { held, add, stored };
    }

    it.each([[[null]], [['cat-dairy']], [['cat-other']]])(
      'meets the one line of the name, stored in %j, and writes nothing',
      async (categories) => {
        const { held, add, stored } = await soups(...categories);
        const before = await stored();

        expect(await add({ askIfAmbiguous: true })).toMatchObject({
          outcome: 'alreadyOnList',
          line: { id: held[0], categoryId: categories[0] },
        });
        expect(await stored()).toEqual(before);
      }
    );

    it.each([
      [['cat-dairy', 'cat-other']],
      [['cat-other', 'cat-third']],
      [[null, null]],
      [['cat-dairy', 'cat-dairy']],
      [[null, 'cat-dairy']],
      [[null, 'cat-other']],
    ])(
      'asks over lines in %j, with no new line on offer',
      async (categories) => {
        const { add, stored } = await soups(...categories);
        const before = await stored();

        await expect(add({ askIfAmbiguous: true })).rejects.toMatchObject({
          code: 'line_add_needs_choice',
          details: {
            newLineOffered: false,
            lines: expect.arrayContaining(
              categories.map((categoryId) =>
                expect.objectContaining({ categoryId })
              )
            ),
          },
        });
        expect(await stored()).toEqual(before);
      }
    );

    it('makes no second line for "A new line" beside one with a category', async () => {
      const { held, add, stored } = await soups('cat-dairy');

      expect(await add({ newLine: true })).toMatchObject({
        outcome: 'alreadyOnList',
        line: { id: held[0] },
      });
      expect(await stored()).toHaveLength(1);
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
