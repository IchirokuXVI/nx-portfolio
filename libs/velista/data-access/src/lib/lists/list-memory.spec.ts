import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import {
  type AddLineOptions,
  LINE_QUANTITY_MAX,
} from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { ApiUrl } from '../api-url';
import { TokenStore } from '../auth/token-store';
import { CatalogMemory } from '../catalog/catalog-memory';
import { CATALOG_SERVICE } from '../catalog/catalog-service';
import { GatewayError } from '../errors';
import { LineMemory } from '../lines/line-memory';
import { toAddChoice } from '../mapping/add-choice-mappers';
import { MembershipMemory } from '../memberships/membership-memory';
import { ZoneMemory } from '../zones/zone-memory';
import { ListMemory } from './list-memory';

/**
 * The four permission states, exercised where they are cheap (plan 0030, section 9).
 *
 * Against a real gateway each of these needs four accounts, a group and a share sheet.
 * Here each is a seeded access row, which is the entire argument for making the fake
 * **enforce** permissions rather than only store them. Two of the states, a `WRITE`-only
 * caller and a `DECIDE`-only caller, had never been rendered by anything before this
 * plan, so they are the ones with the most to say.
 *
 * The seeded caller owns `zone-flat` and is an ordinary member of `zone-parents`, which
 * is why every interesting list below is in the second one: staff hold all four on every
 * list in their zone by derivation, so a group they own can only ever show one state.
 */
async function build(): Promise<{ lists: ListMemory; lines: LineMemory }> {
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
      // Read by an add that meets a line of another unit (velista `0227`).
      { provide: CATALOG_SERVICE, useClass: CatalogMemory },
    ],
  }).compileComponents();

  return {
    lists: TestBed.inject(ListMemory),
    lines: TestBed.inject(LineMemory),
  };
}

/** The code a rejected call answered with, so a spec asserts on the code not the text. */
async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'no-failure';
  } catch (error) {
    return error instanceof GatewayError ? error.code : 'not-a-gateway-error';
  }
}

/** One list per permission state. `SEED_LIST_ACCESS` explains which is which. */
const OWNED_LIST = 'list-weekly';
const READ_ONLY = 'list-sunday';
const WRITE_ONLY = 'list-pantry';
const DECIDE_ONLY = 'list-market';
const LIST_ADMIN = 'list-freezer';

const MEMBER_ZONE = 'zone-parents';

describe('ListMemory as a permission model', () => {
  describe('permissionsFor', () => {
    it('gives group staff all four, without a stored row', async () => {
      // Derived at check time and never written, so a promotion is instantly correct
      // everywhere (backend plan 0036, section 2.4).
      const { lists } = await build();

      expect([...lists.permissionsFor(OWNED_LIST)].sort()).toEqual([
        'DECIDE',
        'MANAGE',
        'READ',
        'WRITE',
      ]);
    });

    it('gives an ordinary member exactly their row', async () => {
      const { lists } = await build();

      expect(lists.permissionsFor(READ_ONLY)).toEqual(['READ']);
      expect(lists.permissionsFor(WRITE_ONLY)).toEqual(['READ', 'WRITE']);
      expect(lists.permissionsFor(DECIDE_ONLY)).toEqual(['READ', 'DECIDE']);
    });

    it('answers the empty set for a list it does not know', async () => {
      // A question, not a check: the checks are the ones that raise `not_found`.
      const { lists } = await build();

      expect(lists.permissionsFor('list-nowhere')).toEqual([]);
    });
  });

  describe('what MANAGE gates', () => {
    it('refuses a rename without it', async () => {
      const { lists } = await build();

      expect(await codeOf(lists.updateList(WRITE_ONLY, { name: 'x' }))).toBe(
        'forbidden'
      );
    });

    it('refuses reading the access table without it', async () => {
      // Who else can write to a list is governance, not content, so READ does not
      // include it (backend plan 0036, section 4.3).
      const { lists } = await build();

      expect(await codeOf(lists.getListAccess(READ_ONLY))).toBe('forbidden');
    });

    it('allows both for a list admin who is not group staff', async () => {
      const { lists } = await build();

      const updated = await lists.updateList(LIST_ADMIN, {
        autoApproveLines: true,
      });

      expect(updated.autoApproveLines).toBe(true);
      expect(await lists.getListAccess(LIST_ADMIN)).not.toHaveLength(0);
    });
  });

  describe('setListAccess, and who may grant what', () => {
    it('leaves a membership the payload does not name alone', async () => {
      // Not a whole-table replace, which is what it used to be: each entry states the
      // whole answer for that membership and nothing else (backend plan 0036, 5.2).
      const { lists } = await build();

      await lists.setListAccess(LIST_ADMIN, [
        { membershipId: 'm-parents-rosa', permissions: ['READ'] },
      ]);

      const entries = await lists.getListAccess(LIST_ADMIN);
      expect(
        entries.find((row) => row.membershipId === 'm-parents-me')?.permissions
      ).toEqual(['READ', 'WRITE', 'DECIDE', 'MANAGE']);
    });

    it('adds READ to any non-empty set it is given', async () => {
      const { lists } = await build();

      await lists.setListAccess(LIST_ADMIN, [
        { membershipId: 'm-parents-rosa', permissions: ['WRITE'] },
      ]);

      const entries = await lists.getListAccess(LIST_ADMIN);
      expect(
        entries.find((row) => row.membershipId === 'm-parents-rosa')
          ?.permissions
      ).toEqual(['READ', 'WRITE']);
    });

    it('deletes the row for an empty set, which is how access is revoked', async () => {
      const { lists } = await build();

      await lists.setListAccess(LIST_ADMIN, [
        { membershipId: 'm-parents-rosa', permissions: [] },
      ]);

      const entries = await lists.getListAccess(LIST_ADMIN);
      expect(entries.map((row) => row.membershipId)).toEqual(['m-parents-me']);
    });

    it('refuses an entry naming group staff, even from a staff caller', async () => {
      // Refused rather than dropped, so the caller is told rather than left believing
      // they did something. The row would be meaningless either way.
      const { lists } = await build();

      expect(
        await codeOf(
          lists.setListAccess(OWNED_LIST, [
            { membershipId: 'm-flat-toni', permissions: ['READ'] },
          ])
        )
      ).toBe('validation_failed');
    });

    it('refuses a MANAGE change made by a list admin who is not group staff', async () => {
      // A permission that can grant itself has no ceiling, so the bit stays the
      // group's (backend plan 0036, section 5.1).
      const { lists } = await build();

      expect(
        await codeOf(
          lists.setListAccess(LIST_ADMIN, [
            {
              membershipId: 'm-parents-rosa',
              permissions: ['READ', 'MANAGE'],
            },
          ])
        )
      ).toBe('forbidden');
    });

    it('refuses that caller clearing a row that holds MANAGE', async () => {
      // The interaction rule 5 would hide if the rules ran in the other order: clearing
      // a row that holds MANAGE is a MANAGE change.
      const { lists } = await build();
      await lists.setAccessFixture(LIST_ADMIN, [
        {
          membershipId: 'm-parents-me',
          permissions: ['READ', 'WRITE', 'DECIDE', 'MANAGE'],
        },
        {
          membershipId: 'm-parents-rosa',
          permissions: ['READ', 'MANAGE'],
        },
      ]);

      expect(
        await codeOf(
          lists.setListAccess(LIST_ADMIN, [
            { membershipId: 'm-parents-rosa', permissions: [] },
          ])
        )
      ).toBe('forbidden');
    });

    it('lets a group admin move the MANAGE bit', async () => {
      const { lists } = await build();

      await lists.setListAccess(OWNED_LIST, [
        { membershipId: 'm-flat-marta', permissions: ['MANAGE'] },
      ]);

      // A list admin has all the other permissions, so the mock stores what the
      // server would (backend plan 0036, section 2.2).
      const entries = await lists.getListAccess(OWNED_LIST);
      expect(
        entries.find((row) => row.membershipId === 'm-flat-marta')?.permissions
      ).toEqual(['READ', 'WRITE', 'DECIDE', 'MANAGE']);
    });
  });

  describe('creating a list writes the access it granted', () => {
    it('gives the creator all four and the group the other three', async () => {
      const { lists } = await build();

      const created = await lists.createList(MEMBER_ZONE, 'Picnic', true);
      const entries = await lists.getListAccess(created.id);

      expect(created.myPermissions).toEqual([
        'READ',
        'WRITE',
        'DECIDE',
        'MANAGE',
      ]);
      expect(
        entries.find((row) => row.membershipId === 'm-parents-rosa')
          ?.permissions
      ).toEqual(['READ', 'WRITE', 'DECIDE']);
      // Staff need no row: Mum and Dad hold everything by derivation.
      expect(entries.map((row) => row.membershipId).sort()).toEqual([
        'm-parents-me',
        'm-parents-rosa',
      ]);
    });

    it('keeps a private list to its creator', async () => {
      const { lists } = await build();

      const created = await lists.createList(MEMBER_ZONE, 'Secret', false);
      const entries = await lists.getListAccess(created.id);

      expect(entries.map((row) => row.membershipId)).toEqual(['m-parents-me']);
    });
  });

  describe('the caller sees their own permissions on every list it serves', () => {
    it('stamps myPermissions rather than reading it from the fixture', async () => {
      const { lists } = await build();

      const page = await lists.listLists(MEMBER_ZONE);
      const byId = new Map(
        page.items.map((row) => [row.id, row.myPermissions])
      );

      expect(byId.get(READ_ONLY)).toEqual(['READ']);
      expect(byId.get(WRITE_ONLY)).toEqual(['READ', 'WRITE']);
      expect(byId.get(DECIDE_ONLY)).toEqual(['READ', 'DECIDE']);
    });

    it('drops a list the caller has been revoked from', async () => {
      const { lists } = await build();
      await lists.setAccessFixture(READ_ONLY, []);

      const page = await lists.listLists(MEMBER_ZONE);

      expect(page.items.map((row) => row.id)).not.toContain(READ_ONLY);
    });
  });
});

describe('LineMemory refuses what the server would refuse', () => {
  describe('a WRITE-only caller', () => {
    it('may add a line', async () => {
      const { lines } = await build();

      const line = await lines.addLine(WRITE_ONLY, 'Chorizo', 1);

      expect(line.content).toBe('Chorizo');
    });

    it('may not move a quantity, which is what DECIDE is for', async () => {
      const { lines } = await build();

      // The reel's write, which is a change of demand: what the household asks
      // for is what it agreed to, and moving it needs the permission that
      // agreed (backend plan 0076, section 4.1).
      expect(await codeOf(lines.addQuantity('ln-p-01', 1))).toBe('forbidden');
    });

    it('may say a line was bought, which is a write since plan 0131', async () => {
      // Backend plan 0131. It was `DECIDE` here until then, and the same caller
      // already settled the same line from the basket screen, so the refusal
      // held on one surface and not the other.
      const { lines } = await build();

      const { settlement } = await lines.settle('ln-p-01', 'BOUGHT');

      expect(settlement.outcome).toBe('BOUGHT');
    });

    it('may not approve anything', async () => {
      const { lines } = await build();

      expect(await codeOf(lines.setApproval('ln-p-03', 'APPROVED'))).toBe(
        'forbidden'
      );
    });

    it('may edit an unapproved line and not an approved one', async () => {
      const { lines } = await build();

      const { line: edited } = await lines.updateLine('ln-p-03', {
        quantity: 6,
      });
      expect(edited.quantity).toBe(6);

      expect(await codeOf(lines.updateLine('ln-p-02', { quantity: 2 }))).toBe(
        'forbidden'
      );
    });

    it('puts a rejected line back to PENDING when it is edited', async () => {
      // What makes a rejection a conversation rather than a dead end (backend plan
      // 0036, section 4.2). It happens on any edit, including a quantity-only one.
      const { lines } = await build();

      const { line: edited } = await lines.updateLine('ln-p-04', {
        quantity: 2,
      });

      expect(edited.approvalStatus).toBe('PENDING');
      expect(edited.approvedByUserId).toBeNull();
    });

    it('gets an APPROVED line with no approver on an auto-approving list', async () => {
      // Rule 2 of backend plan 0037 section 2, reachable on its own only here: this
      // caller cannot decide, and the list is configured not to ask.
      const { lines } = await build();

      const line = await lines.addLine(WRITE_ONLY, 'Paprika', 1);

      expect(line.approvalStatus).toBe('APPROVED');
      expect(line.approvedByUserId).toBeNull();
    });
  });

  describe('a DECIDE-only caller', () => {
    it('may not add a line', async () => {
      const { lines } = await build();

      expect(await codeOf(lines.addLine(DECIDE_ONLY, 'Chorizo', 1))).toBe(
        'forbidden'
      );
    });

    it('may move a quantity, approve, and turn one down', async () => {
      const { lines } = await build();

      expect((await lines.addQuantity('ln-m-01', 2)).quantity).toBe(5);
      expect(
        (await lines.setApproval('ln-m-03', 'APPROVED')).approvalStatus
      ).toBe('APPROVED');
      expect(
        (await lines.setApproval('ln-m-03', 'REJECTED')).approvalStatus
      ).toBe('REJECTED');
    });

    it('may not say a line was bought, because that is a write', async () => {
      // The other half of the reversal in backend plan 0131. Deciding what the
      // household asks for is not the same as writing down what happened in a
      // shop, and this caller does the first and not the second.
      const { lines } = await build();

      expect(await codeOf(lines.settle('ln-m-01', 'BOUGHT'))).toBe('forbidden');
    });

    it('may change an approved line’s quantity and nothing else about it', async () => {
      const { lines } = await build();

      expect(
        (await lines.updateLine('ln-m-01', { quantity: 4 })).line.quantity
      ).toBe(4);
      expect(
        await codeOf(lines.updateLine('ln-m-01', { content: 'Passata' }))
      ).toBe('forbidden');
    });

    it('may not edit an unapproved line at all, having no WRITE', async () => {
      const { lines } = await build();

      expect(await codeOf(lines.updateLine('ln-m-03', { quantity: 2 }))).toBe(
        'forbidden'
      );
    });

    it('writes one row when it lowers an approved quantity, and no remainder', async () => {
      // **Plan 0037's remainder split is retired** (backend plan 0047). It used to
      // write the shortfall to a second `NOT_AVAILABLE` line; with no trip status that
      // row would be an ordinary approved line at the shortfall quantity, which the
      // list would immediately count as wanted again. What a shopper found is a
      // settlement now, and lowering a quantity is the primary gesture on the page
      // rather than a report from a shop.
      const { lines } = await build();

      await lines.updateLine('ln-m-01', { quantity: 1 });
      const page = await lines.listLines(DECIDE_ONLY);

      expect(page.items).toHaveLength(4);
      expect(page.items.find((row) => row.id === 'ln-m-01')?.quantity).toBe(1);
    });

    it('does not split when the quantity went up either', async () => {
      const { lines } = await build();

      await lines.updateLine('ln-m-01', { quantity: 5 });
      const page = await lines.listLines(DECIDE_ONLY);

      expect(page.items).toHaveLength(4);
    });

    it('accepts a quantity of zero, which is stocked rather than refused', async () => {
      // The floor moved to zero with the trip status (backend plan 0047). Zero is the
      // household saying it is stocked, not an empty line waiting to be deleted, so it
      // is the ordinary end of the reel and no longer a validation failure.
      const { lines } = await build();

      expect(
        (await lines.updateLine('ln-m-01', { quantity: 0 })).line.quantity
      ).toBe(0);
    });

    it('still refuses a quantity past the ceiling', async () => {
      const { lines } = await build();

      expect(
        await codeOf(
          lines.updateLine('ln-m-01', { quantity: LINE_QUANTITY_MAX + 1 })
        )
      ).toBe('validation_failed');
    });
  });

  describe('a read-only caller', () => {
    it('reads every line', async () => {
      const { lines } = await build();

      expect((await lines.listLines(READ_ONLY)).items).toHaveLength(9);
    });

    it('writes nothing at all', async () => {
      const { lines } = await build();

      expect(await codeOf(lines.addLine(READ_ONLY, 'Mint', 1))).toBe(
        'forbidden'
      );
      expect(await codeOf(lines.addQuantity('ln-s-03', 1))).toBe('forbidden');
      expect(await codeOf(lines.settle('ln-s-03', 'BOUGHT'))).toBe('forbidden');
      expect(await codeOf(lines.deleteLine('ln-s-03'))).toBe('forbidden');
    });
  });

  describe('a group admin', () => {
    it('adds a line that is already approved, by them', async () => {
      // Rule 1 of backend plan 0037 section 2, and the fix for the approve button that
      // used to flash on the adder's own line.
      const { lines } = await build();

      const line = await lines.addLine(OWNED_LIST, 'Halloumi', 1);

      expect(line.approvalStatus).toBe('APPROVED');
      expect(line.approvedByUserId).not.toBeNull();
    });

    it('edits and deletes an approved line, which MANAGE alone reaches', async () => {
      const { lines } = await build();

      expect(
        (await lines.updateLine('ln-w-01', { content: 'Rye loaf' })).line
          .content
      ).toBe('Rye loaf');
      expect(await lines.deleteLine('ln-w-01')).toBe('ln-w-01');
    });
  });

  describe('deleting a line (backend plan 0196, section 4)', () => {
    /** The read only list, with the caller made a writer who does not decide. */
    async function writerOnSunday() {
      const built = await build();
      built.lists.setAccessFixture(READ_ONLY, [
        { membershipId: 'm-parents-me', permissions: ['READ', 'WRITE'] },
      ]);
      return built;
    }

    it('lets a writer delete an approved line on a list that approves lines by itself', async () => {
      // `list-pantry` asks nobody. Nobody agreed to `ln-p-02`, so a writer who
      // deletes it undoes no agreement.
      const { lines } = await build();

      expect(await lines.deleteLine('ln-p-02')).toBe('ln-p-02');
      expect(
        (await lines.listLines(WRITE_ONLY)).items.map((row) => row.id)
      ).not.toContain('ln-p-02');
    });

    it('refuses a writer an approved line on a list that asks first', async () => {
      const { lines } = await writerOnSunday();

      expect(await codeOf(lines.deleteLine('ln-s-03'))).toBe('forbidden');
      expect((await lines.listLines(READ_ONLY)).items).toHaveLength(9);
    });

    it('lets that writer delete a line that still waits', async () => {
      const { lines } = await writerOnSunday();
      const waiting = await lines.addLine(READ_ONLY, 'Mint', 1);
      expect(waiting.approvalStatus).toBe('PENDING');

      expect(await lines.deleteLine(waiting.id)).toBe(waiting.id);
    });

    it('still refuses somebody who decides and does not write', async () => {
      const { lines } = await build();

      expect(await codeOf(lines.deleteLine('ln-m-01'))).toBe('forbidden');
      expect(await codeOf(lines.deleteLine('ln-m-03'))).toBe('forbidden');
    });
  });

  describe('the lines that hold one product (backend plan 0196, section 3)', () => {
    const MILK = 'item-milk-hacendado';

    /** The fixture with three more lines that hold the milk, one in each state. */
    async function stocked() {
      const built = await build();
      const market = (await built.lines.listLines(DECIDE_ONLY)).items;
      built.lines.setLines(
        DECIDE_ONLY,
        market.map((row) =>
          row.id === 'ln-m-02' ? row : { ...row, itemIds: [MILK] }
        )
      );
      return built;
    }

    it('answers every list the caller can read, with or without such a line', async () => {
      const { lines } = await build();

      const answer = await lines.linesHoldingItem(MILK);

      // Six lists in the two groups the caller is approved in and shares lists
      // with. Only one of them holds the milk, and the other five are answered too.
      expect(answer.lists.map((list) => list.listId).sort()).toEqual([
        'list-cleaning',
        'list-freezer',
        'list-market',
        'list-pantry',
        'list-sunday',
        'list-weekly',
      ]);
      expect(answer.lines.map((line) => line.listId)).toEqual(['list-weekly']);
      expect(answer.hasMore).toBe(false);
    });

    it('says what the caller may do on each list, and names its group', async () => {
      const { lines } = await build();

      const { lists } = await lines.linesHoldingItem(MILK);

      expect(lists.find((list) => list.listId === WRITE_ONLY)).toEqual({
        listId: 'list-pantry',
        zoneId: 'zone-parents',
        name: 'Pantry top up',
        zoneName: "Mum and Dad's",
        autoApproveLines: true,
        permissions: ['READ', 'WRITE'],
      });
      expect(
        lists.find((list) => list.listId === READ_ONLY)?.permissions
      ).toEqual(['READ']);
    });

    it('answers a line at zero, with its id, its name and its quantity', async () => {
      // `listsHoldingItem` leaves a settled line out, because it has stopped
      // asking for the product. A stepper starts at zero and still needs the line.
      const { lines } = await build();

      const answer = await lines.linesHoldingItem(MILK);

      expect(answer.lines).toEqual([
        {
          lineId: 'ln-w-02',
          listId: 'list-weekly',
          name: 'Milk',
          quantity: 0,
          unit: 'UNIT',
          pending: false,
          itemIds: ['item-milk-hacendado', 'item-milk-pascual'],
        },
      ]);
    });

    it('answers a line that waits, and leaves a rejected one out', async () => {
      const { lines } = await stocked();

      const answer = await lines.linesHoldingItem(MILK);

      expect(
        answer.lines
          .filter((line) => line.listId === DECIDE_ONLY)
          .map((line) => [line.lineId, line.quantity, line.pending])
      ).toEqual([
        ['ln-m-01', 3, false],
        ['ln-m-03', 1, true],
      ]);
    });

    it('leaves out a list the caller has been revoked from, with its lines', async () => {
      const { lists, lines } = await stocked();
      lists.setAccessFixture(DECIDE_ONLY, []);

      const answer = await lines.linesHoldingItem(MILK);

      expect(answer.lists.map((list) => list.listId)).not.toContain(
        DECIDE_ONLY
      );
      expect(answer.lines.map((line) => line.listId)).toEqual(['list-weekly']);
    });

    it('refuses to look for no product', async () => {
      const { lines } = await build();

      expect(await codeOf(lines.linesHoldingItem(''))).toBe(
        'validation_failed'
      );
    });
  });

  it('answers not_found for a list the caller cannot see at all', async () => {
    // Before `forbidden`, matching core, so the difference between the two never leaks
    // the existence of a list in a zone the caller is not in.
    const { lines } = await build();

    expect(await codeOf(lines.listLines('list-nowhere'))).toBe('not_found');
  });
});

describe('LineMemory keeps the two rules of backend 0207 (velista 0144)', () => {
  it('names a line added with no flag, and keeps false only with a product', async () => {
    const { lines } = await build();

    expect((await lines.addLine(OWNED_LIST, 'Paella rice', 1)).named).toBe(
      true
    );
    expect(
      (await lines.addLine(OWNED_LIST, 'Arroz', 1, ['item-rice'], false)).named
    ).toBe(false);
    // Rule 1: a line with no product is named, whatever the add says.
    expect(
      (await lines.addLine(OWNED_LIST, 'Saffron', 1, [], false)).named
    ).toBe(true);
  });

  it('names a line on a write of its words, and takes the name away on request', async () => {
    const { lines } = await build();
    const made = await lines.addLine(
      OWNED_LIST,
      'Arroz',
      1,
      ['item-rice'],
      false
    );

    // Rule 2: words with no flag name the line.
    const renamed = await lines.updateLine(made.id, {
      content: 'Rice for paella',
    });
    expect(renamed.line.named).toBe(true);

    const cleared = await lines.updateLine(made.id, {
      named: false,
      content: 'Arroz',
    });
    expect(cleared.line).toMatchObject({ named: false, content: 'Arroz' });

    // The flag alone leaves the words as they are.
    await lines.updateLine(made.id, { content: 'Rice' });
    const flagOnly = await lines.updateLine(made.id, { named: false });
    expect(flagOnly.line).toMatchObject({ named: false, content: 'Rice' });

    // Rule 1: emptying the products names the line.
    const freed = await lines.updateLine(made.id, { itemIds: [] });
    expect(freed.line.named).toBe(true);
  });
});

describe('LineMemory mirrors where an add lands (backend 0228, 0260, 0300)', () => {
  /** The refusal an add answered, or null when it landed. */
  async function refusalOf(
    added: Promise<unknown>
  ): Promise<GatewayError | null> {
    try {
      await added;
      return null;
    } catch (error) {
      return error instanceof GatewayError ? error : null;
    }
  }

  /** Two lines that hold a product under one name, on the owned list, both at zero. */
  async function twoMilks() {
    const built = await build();
    const whole = await built.lines.addLine(
      OWNED_LIST,
      'Leche entera',
      0,
      ['item-milk-a'],
      false
    );
    const other = await built.lines.addLine(
      OWNED_LIST,
      'Leche entera',
      0,
      ['item-milk-b'],
      false
    );
    return { ...built, whole, other };
  }

  it('shows the one line that holds a product under the typed name, unchanged', async () => {
    const { lines } = await build();
    const milk = await lines.addLine(
      OWNED_LIST,
      'Leche entera',
      2,
      ['item-milk-a'],
      false
    );

    const result = await lines.addLineResult(
      OWNED_LIST,
      'leche ENTERA',
      undefined,
      undefined,
      undefined,
      { askIfAmbiguous: true }
    );

    expect(result).toEqual({
      line: expect.objectContaining({ id: milk.id, quantity: 2, version: 1 }),
      merged: true,
      outcome: 'alreadyOnList',
      alreadyOnList: [expect.objectContaining({ id: milk.id })],
    });
  });

  it('meets a product add on its identity and the lines that hold it, never on the name alone (backend 0260)', async () => {
    const { lines } = await build();
    // A free text line of the name, and a line of the name holding another product.
    await lines.addLine(OWNED_LIST, 'Leche entera', 2);
    await lines.addLine(OWNED_LIST, 'Leche entera', 0, ['item-milk-b'], false);

    const result = await lines.addLineResult(
      OWNED_LIST,
      'Leche entera',
      1,
      ['item-milk-a'],
      false,
      { askIfAmbiguous: true }
    );

    // Neither is a match, so the add makes its own line.
    expect(result.outcome).toBe('created');
    expect(result.line.itemIds).toEqual(['item-milk-a']);

    // The same product again meets that line, whatever name it is sent under.
    const again = await lines.addLineResult(
      OWNED_LIST,
      'Whole milk',
      1,
      ['item-milk-a'],
      false,
      { askIfAmbiguous: true }
    );
    expect(again.outcome).toBe('alreadyOnList');
    expect(again.line.id).toBe(result.line.id);
  });

  it('keeps a free text line in grams in grams, as the server allows since 2026-11-17', async () => {
    const { lines } = await build();
    const made = await lines.addLine(
      OWNED_LIST,
      'Queso de la feria',
      undefined,
      [],
      undefined,
      undefined,
      'GRAM'
    );
    expect(made).toMatchObject({ itemIds: [], quantity: 25, unit: 'GRAM' });

    // A typed add of the same name meets it and raises it in its own unit.
    await lines.updateLine(made.id, { quantity: 0 });
    const met = await lines.addLineResult(OWNED_LIST, 'Queso de la feria');
    expect(met.line).toMatchObject({ id: made.id, quantity: 25, unit: 'GRAM' });
  });

  it('raises a line at zero by one step of its own unit', async () => {
    const { lines } = await build();
    const bananas = await lines.addLine(
      OWNED_LIST,
      'Plátanos',
      0,
      ['item-bananas'],
      false,
      undefined,
      'GRAM'
    );

    const result = await lines.addLineResult(OWNED_LIST, 'plátanos');

    expect(result.outcome).toBe('raised');
    expect(result.line).toMatchObject({
      id: bananas.id,
      quantity: 25,
      unit: 'GRAM',
    });
  });

  it('asks which line when two at zero hold a product under the name, in list order', async () => {
    const { lines, whole, other } = await twoMilks();

    let refusal: unknown = null;
    try {
      await lines.addLineResult(
        OWNED_LIST,
        'Leche entera',
        undefined,
        undefined,
        undefined,
        {
          askIfAmbiguous: true,
        }
      );
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(GatewayError);
    const failure = refusal as GatewayError;
    expect(failure.code).toBe('line_add_needs_choice');
    expect(failure.status).toBe(409);
    expect(
      (failure.details?.['lines'] as { lineId: string; unit: string }[]).map(
        ({ lineId, unit }) => ({ lineId, unit })
      )
      // In list order, newest join first since velista `0223`: `other` was made
      // after `whole`, so it is drawn above it.
    ).toEqual([
      { lineId: other.id, unit: 'UNIT' },
      { lineId: whole.id, unit: 'UNIT' },
    ]);
  });

  it('asks also when one of them is asked for, and says what choosing each does (backend 0300)', async () => {
    const { lines, whole, other } = await twoMilks();
    await lines.updateLine(other.id, { quantity: 3 });

    const failure = await refusalOf(
      lines.addLineResult(
        OWNED_LIST,
        'Leche entera',
        undefined,
        undefined,
        undefined,
        { askIfAmbiguous: true }
      )
    );

    expect(failure?.code).toBe('line_add_needs_choice');
    // In list order: the raise from 0 to 3 made `other` join again, so it is first
    // (velista `0223`).
    expect(failure?.details?.['lines']).toEqual([
      expect.objectContaining({
        lineId: other.id,
        quantity: 3,
        outcome: 'RAISED',
        resultingQuantity: 4,
      }),
      expect.objectContaining({
        lineId: whole.id,
        quantity: 0,
        outcome: 'RAISED',
        resultingQuantity: 1,
      }),
    ]);
  });

  it('asks about a chosen product that two lines hold, and offers no new line for it', async () => {
    const { lines } = await build();
    const first = await lines.addLine(OWNED_LIST, 'Pan', 0, ['item-bread']);
    const second = await lines.addLine(OWNED_LIST, 'Pan de molde', 2, [
      'item-bread',
      'item-toast',
    ]);

    const failure = await refusalOf(
      lines.addLineResult(
        OWNED_LIST,
        'Pan',
        1,
        ['item-bread'],
        false,
        { askIfAmbiguous: true },
        'UNIT'
      )
    );
    expect(
      (failure?.details?.['lines'] as { lineId: string }[]).map(
        (line) => line.lineId
      )
      // In list order, the newer line first (velista `0223`).
    ).toEqual([second.id, first.id]);

    // newLine beside products is the gateway's 400 (backend 0260, rule 7).
    expect(
      await codeOf(
        lines.addLineResult(
          OWNED_LIST,
          'Pan',
          1,
          ['item-bread'],
          false,
          { newLine: true },
          'UNIT'
        )
      )
    ).toBe('validation_failed');

    // Choosing the line above zero adds what the add states (backend `0300`, rule 4).
    const raised = await lines.addLineResult(
      OWNED_LIST,
      'Pan',
      1,
      ['item-bread'],
      false,
      { intoLineId: second.id },
      'UNIT'
    );
    expect(raised).toMatchObject({
      outcome: 'raised',
      line: { id: second.id, quantity: 3, version: 2 },
    });
  });

  it('lands on the first line when nobody can be asked, raises it at zero and shows it above (backend 0300, rule 9)', async () => {
    const { lines, whole, other } = await twoMilks();

    // In list order, the newer line first (velista `0223`).
    const raised = await lines.addLineResult(OWNED_LIST, 'Leche entera');
    expect(raised).toMatchObject({
      outcome: 'raised',
      line: { id: other.id, quantity: 1 },
    });

    const met = await lines.addLineResult(OWNED_LIST, 'Leche entera');
    expect(met).toMatchObject({
      outcome: 'alreadyOnList',
      line: { id: other.id, quantity: 1 },
    });
    expect(met.alreadyOnList.map((line) => line.id)).toEqual([
      other.id,
      whole.id,
    ]);
  });

  it('refuses a chosen line the add does not meet', async () => {
    const { lines, whole } = await twoMilks();
    const bread = await lines.addLine(OWNED_LIST, 'Pan', 0, ['item-bread']);

    expect(
      await codeOf(
        lines.addLineResult(
          OWNED_LIST,
          'Leche entera',
          undefined,
          undefined,
          undefined,
          { intoLineId: bread.id }
        )
      )
    ).toBe('not_found');
    expect(whole.quantity).toBe(0);
  });

  it('raises the line the person chose, and makes one when they asked for a new one', async () => {
    const { lines, other } = await twoMilks();

    const into = await lines.addLineResult(
      OWNED_LIST,
      'Leche entera',
      undefined,
      undefined,
      undefined,
      { intoLineId: other.id }
    );
    expect(into).toEqual({
      line: expect.objectContaining({ id: other.id, quantity: 1 }),
      merged: true,
      outcome: 'raised',
      alreadyOnList: [],
    });

    const fresh = await lines.addLineResult(
      OWNED_LIST,
      'Leche entera',
      undefined,
      undefined,
      undefined,
      { newLine: true }
    );
    expect(fresh.merged).toBe(false);
    expect(fresh.outcome).toBe('created');
    expect(fresh.line).toMatchObject({ quantity: 1, unit: 'UNIT' });
  });

  it('refuses a chosen line that is not on the list', async () => {
    const { lines } = await build();

    expect(
      await codeOf(
        lines.addLineResult(OWNED_LIST, 'Leche', 1, undefined, undefined, {
          intoLineId: 'line-nowhere',
        })
      )
    ).toBe('not_found');
  });

  it('passes over a turned down free text line of the name, as the server does', async () => {
    const { lines } = await build();
    const refused = await lines.addLine(OWNED_LIST, 'Garbanzos tostados', 1);
    await lines.setApproval(refused.id, 'REJECTED');

    const result = await lines.addLineResult(
      OWNED_LIST,
      'garbanzos tostados',
      undefined,
      undefined,
      undefined,
      { askIfAmbiguous: true }
    );

    expect(result.merged).toBe(false);
    expect(result.line.id).not.toBe(refused.id);
  });

  it('lets a free text line of the name take the add before anything else', async () => {
    const { lines } = await twoMilks();
    const typed = await lines.addLine(OWNED_LIST, 'Leche entera', 1);

    const result = await lines.addLineResult(
      OWNED_LIST,
      'Leche entera',
      undefined,
      undefined,
      undefined,
      { newLine: true }
    );

    expect(result).toEqual({
      line: expect.objectContaining({ id: typed.id, quantity: 1 }),
      merged: true,
      outcome: 'alreadyOnList',
      alreadyOnList: [expect.objectContaining({ id: typed.id })],
    });
  });

  it('makes a product on no line at one step of its unit (backend 0260, A2)', async () => {
    const { lines } = await build();

    const result = await lines.addLineResult(
      OWNED_LIST,
      'Plátanos',
      undefined,
      ['item-bananas'],
      false,
      undefined,
      'GRAM'
    );

    expect(result.outcome).toBe('created');
    expect(result.line).toMatchObject({ quantity: 25, unit: 'GRAM' });
  });

  it('shows a line of several products that holds the product, and refuses another unit', async () => {
    const { lines } = await build();
    const fruit = await lines.addLine(OWNED_LIST, 'Fruta', 2, [
      'item-bananas',
      'item-apples',
    ]);

    const met = await lines.addLineResult(
      OWNED_LIST,
      'Plátanos',
      1,
      ['item-bananas'],
      false
    );
    expect(met.outcome).toBe('alreadyOnList');
    expect(met.line).toMatchObject({ id: fruit.id, quantity: 2 });

    let refusal: unknown = null;
    try {
      await lines.addLineResult(
        OWNED_LIST,
        'Plátanos',
        25,
        ['item-bananas'],
        false,
        undefined,
        'GRAM'
      );
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: 'line_unit_differs',
      details: {
        line: { lineId: fruit.id, content: 'Fruta', unit: 'UNIT', quantity: 2 },
        unit: 'GRAM',
        index: null,
      },
    });
  });

  it('lets a later line in the add’s own unit take it over an earlier one of another unit', async () => {
    const { lines } = await build();
    // "Leche" counts pieces first; "Desayuno" holds milk by the millilitre later.
    await lines.addLine(OWNED_LIST, 'Leche', 2, ['item-milk']);
    const breakfast = await lines.addLine(
      OWNED_LIST,
      'Desayuno',
      500,
      ['item-milk', 'item-bread'],
      undefined,
      undefined,
      'MILLILITER'
    );

    const met = await lines.addLineResult(
      OWNED_LIST,
      'Leche',
      25,
      ['item-milk'],
      false,
      undefined,
      'MILLILITER'
    );

    expect(met.outcome).toBe('alreadyOnList');
    expect(met.alreadyOnList.map((line) => line.id)).toEqual([breakfast.id]);
    expect(met.line).toMatchObject({ quantity: 500, unit: 'MILLILITER' });
  });
});

describe('LineMemory converts an add between units (velista 0227, criterion 9; backend 0299 E5)', () => {
  /** Rice sold by the kilo, on a line of its own that counts pieces. */
  async function pieces(quantity: number, grams: number | null) {
    const built = await build();
    const made = await built.lines.addLine(
      OWNED_LIST,
      'Arroz suelto',
      quantity,
      ['item-rice-loose']
    );
    if (grams !== null) {
      await built.lines.updateLine(made.id, {
        pieceEstimate: { amount: grams, unit: 'GRAM' },
      });
    }
    return { ...built, made };
  }
  const addGrams = (lines: LineMemory, quantity?: number) =>
    lines.addLineResult(
      OWNED_LIST,
      'Arroz redondo a granel',
      quantity,
      ['item-rice-loose'],
      false,
      undefined,
      'GRAM'
    );

  it('refuses an add nothing converts', async () => {
    const { lines } = await pieces(2, null);
    expect(await codeOf(addGrams(lines, 500))).toBe('line_unit_differs');
  });

  it('takes no units on a line that is wanted', async () => {
    const { lines, made } = await pieces(2, 125);
    const met = await addGrams(lines, 500);
    expect(met.outcome).toBe('alreadyOnList');
    expect(met.line).toMatchObject({ id: made.id, quantity: 2, unit: 'UNIT' });
  });

  it('raises a line at nothing by the amount in its own unit, rounded up', async () => {
    const { lines, made } = await pieces(0, 125);
    const met = await addGrams(lines, 501);
    expect(met.outcome).toBe('raised');
    expect(met.line).toMatchObject({ id: made.id, quantity: 5, unit: 'UNIT' });
  });

  it('raises by one step when the add states no amount', async () => {
    const { lines } = await pieces(0, 125);
    expect((await addGrams(lines)).line).toMatchObject({ quantity: 1 });
  });

  it('writes on a chosen line above 0 the number the question promised (backend 0299, section 5.3; 0300)', async () => {
    const { lines, made } = await pieces(2, 125);
    const second = await lines.addLine(OWNED_LIST, 'Arroz de sobra', 1, [
      'item-rice-loose',
    ]);
    await lines.updateLine(second.id, {
      pieceEstimate: { amount: 250, unit: 'GRAM' },
    });
    const add = (options: AddLineOptions) =>
      lines.addLineResult(
        OWNED_LIST,
        'Arroz redondo a granel',
        500,
        ['item-rice-loose'],
        false,
        options,
        'GRAM'
      );

    const asked = await add({ askIfAmbiguous: true }).catch(
      (error: unknown) => error
    );
    const choice = toAddChoice(asked);
    const promised = new Map(
      choice?.lines.map((line) => [line.lineId, line.resultingQuantity])
    );
    // 500 g is four pieces of 125 g and two of 250 g.
    expect(promised).toEqual(
      new Map([
        [made.id, 6],
        [second.id, 3],
      ])
    );

    for (const id of [made.id, second.id]) {
      const met = await add({ intoLineId: id });
      expect(met.outcome).toBe('raised');
      expect(met.line).toMatchObject({
        id,
        quantity: promised.get(id),
        unit: 'UNIT',
      });
    }
  });

  it('refuses an estimate the server refuses, and clears one on null', async () => {
    const { lines, made } = await pieces(1, 125);
    for (const amount of [0, 1.5, 100000]) {
      expect(
        await codeOf(
          lines.updateLine(made.id, { pieceEstimate: { amount, unit: 'GRAM' } })
        )
      ).toBe('validation_failed');
    }
    const cleared = await lines.updateLine(made.id, { pieceEstimate: null });
    expect(cleared.line.pieceEstimate).toBeNull();
  });

  it('keeps the estimate through a change of unit (F5)', async () => {
    const { lines, made } = await pieces(1, 125);
    const moved = await lines.updateLine(made.id, {
      quantity: 1000,
      unit: 'GRAM',
    });
    expect(moved.line.pieceEstimate).toEqual({ amount: 125, unit: 'GRAM' });
  });
});
