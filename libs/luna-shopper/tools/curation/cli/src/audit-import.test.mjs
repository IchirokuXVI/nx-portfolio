import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AUDIT_IMPORT_KIND,
  GROUP,
  baseUnit,
  buildAuditImport,
  buildAuditImportMode,
  changeFileText,
  groupOf,
  perPieceSize,
  proposalFields,
} from './audit-import.mjs';

// Made up ids and names: nothing here names a real product.
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function row(n, over = {}) {
  return {
    id: id(n),
    nameEs: `Producto ${n}`,
    nameEn: `Product ${n}`,
    brand: 'Marca',
    size: 500,
    unit: 'GRAM',
    pack: null,
    categories: ['old'],
    ...over,
  };
}

function proposal(fid, change, rows, over = {}) {
  return { fid, kind: 'RENAME', verdict: 'ACCEPT', change, rows, ...over };
}

function build(
  proposals,
  { flags = {}, status = {}, owner = {}, items = null } = {}
) {
  return buildAuditImport({
    proposals,
    review: proposals.map((p) => ({
      fid: p.fid,
      review: { flags: flags[p.fid] ?? [] },
    })),
    recheck: proposals.map((p) => ({
      fid: p.fid,
      status: status[p.fid] ?? 'HOLDS',
    })),
    owner,
    items,
    builtAt: '2026-12-08T00:00:00.000Z',
  });
}

const ops = (lines, op) => lines.filter((l) => l.op === op);

test('each flag is in or out as section 1 says', () => {
  const p = (fid, over) =>
    proposal(fid, { categories: ['new'] }, [row(fid)], over);
  const g = (prop, flags = [], status = 'HOLDS', owner = {}) =>
    groupOf(prop, { flags, status, owner });
  assert.equal(g(p(1), ['drop']), GROUP.EXCLUDED);
  assert.equal(g(p(1), ['wrong', 'drop']), GROUP.EXCLUDED);
  assert.equal(g(p(1), ['leave']), GROUP.EXCLUDED);
  assert.equal(g(p(1), ['weight'], 'ALREADY_APPLIED'), GROUP.WEIGHT);
  assert.equal(g(p(1), [], 'ALREADY_APPLIED'), GROUP.APPLIED);
  assert.equal(g(p(1), ['conflict', 'broken', 'brand']), GROUP.BROKEN);
  assert.equal(g(p(1), ['conflict']), GROUP.CONFLICT);
  assert.equal(g(p(1, { verdict: 'UNVERIFIED' })), GROUP.UNVERIFIED);
  assert.equal(g(p(1, { kind: 'SPLIT' })), GROUP.SPLIT);
  assert.equal(g(p(1), ['brand']), GROUP.EDIT);
  assert.equal(g(p(1), ['confirmed']), GROUP.EDIT);
  assert.throws(() => g(p(1, { kind: 'DUPLICATE' })), /does not settle/);
});

test('the owner file overrides a flag', () => {
  const prop = proposal(1, { nameEs: 'Mal' }, [row(1)]);
  const amend = { proposals: { 1: { change: { nameEs: 'Bien' } } } };
  assert.equal(
    groupOf(prop, { flags: ['drop'], status: 'HOLDS', owner: amend }),
    GROUP.EDIT
  );
  const hold = { proposals: { 1: { hold: 'why' } } };
  assert.equal(
    groupOf(prop, { flags: [], status: 'HOLDS', owner: hold }),
    GROUP.OWNER_HELD
  );
  const merge = {
    merges: [{ proposals: [1], itemId: id(1), intoItemId: id(2) }],
  };
  assert.equal(
    groupOf(prop, {
      flags: ['weight'],
      status: 'ALREADY_APPLIED',
      owner: merge,
    }),
    GROUP.MERGE
  );

  const { lines } = build([prop], { flags: { 1: ['drop'] }, owner: amend });
  assert.deepEqual(ops(lines, 'edit')[0].fields.name.to, {
    es: 'Bien',
    en: 'Product 1',
  });
});

test('a name of a proposal with several rows goes to its first row only', () => {
  const prop = proposal(1, { nameEs: 'Nuevo', brand: 'Otra' }, [
    row(1),
    row(2),
  ]);
  const { lines } = build([prop]);
  const [first, second] = ops(lines, 'edit');
  assert.deepEqual(first.fields.name.to, { es: 'Nuevo', en: 'Product 1' });
  assert.equal(first.fields.brand.to, 'Otra');
  assert.equal(second.fields.name, undefined);
  assert.equal(second.fields.brand.to, 'Otra');
});

test('a one half rename is completed from the row', () => {
  const fields = proposalFields({ nameEn: 'New' }, row(1), 0);
  assert.deepEqual(fields.name, { es: 'Producto 1', en: 'New' });
});

test('a LITER and a sized KILOGRAM are converted, and counted', () => {
  assert.deepEqual(baseUnit('LITER', 1.5), {
    unit: 'MILLILITER',
    size: 1500,
    rule: 'liter',
  });
  assert.deepEqual(baseUnit('KILOGRAM', 2), {
    unit: 'GRAM',
    size: 2000,
    rule: 'kilogram',
  });
  assert.deepEqual(baseUnit('KILOGRAM', null), {
    unit: 'KILOGRAM',
    size: null,
    rule: null,
  });
  const counters = {};
  assert.deepEqual(
    proposalFields({ unit: 'LITER', size: 1 }, row(1), 0, counters),
    {
      defaultUnit: 'MILLILITER',
      unitSize: 1000,
    }
  );
  // A KILOGRAM with no size in the proposal drops the row's size.
  assert.deepEqual(proposalFields({ unit: 'KILOGRAM' }, row(1), 0, counters), {
    defaultUnit: 'KILOGRAM',
    unitSize: null,
  });
  assert.deepEqual(counters, { liter: 1 });
});

test('a pack of 0 or 1 is no pack, and (none) is no brand', () => {
  const fields = proposalFields(
    { pack: 0, brand: '(none)' },
    row(1, { pack: 6 }),
    0
  );
  assert.deepEqual(fields, { brand: null, packCount: null });
  assert.equal(proposalFields({ pack: 1 }, row(1), 0).packCount, null);
});

test('a size per piece beside the pack every row holds is taken out', () => {
  const rows = [row(1, { size: 3960, unit: 'MILLILITER', pack: 12 })];
  assert.equal(perPieceSize({ size: 330 }, rows), true);
  assert.equal(perPieceSize({ size: 330, pack: 12 }, rows), false);
  assert.equal(perPieceSize({ size: 3000 }, rows), false);
  const held = proposal(1, { size: 330 }, rows, { kind: 'SIZE' });
  assert.equal(
    groupOf(held, { flags: [], status: 'HOLDS', owner: {} }),
    GROUP.PER_PIECE
  );
  // A rename beside it stays, without the size.
  const kept = proposal(2, { nameEs: 'Lata', size: 330, unit: 'MILLILITER' }, [
    row(2, rows[0]),
  ]);
  const { lines, summary } = build([kept]);
  assert.deepEqual(Object.keys(ops(lines, 'edit')[0].fields), ['name']);
  assert.equal(summary.unitRules.perPiece, 1);
});

test('a field whose from equals its to is dropped, and a product with none left is not written', () => {
  const { lines, summary } = build([
    proposal(1, { brand: 'MARCA', categories: ['old'] }, [row(1)]),
    proposal(2, { categories: ['new'] }, [row(2)]),
  ]);
  assert.deepEqual(
    ops(lines, 'edit').map((l) => l.itemId),
    [id(2)]
  );
  assert.equal(summary.byGroup[GROUP.NOTHING], 1);
});

test('two proposals of one product fold into one entry, and two values for one field refuse', () => {
  const { lines } = build([
    proposal(1, { categories: ['new'] }, [row(1)]),
    proposal(2, { nameEn: 'New' }, [row(1)]),
  ]);
  const [entry] = ops(lines, 'edit');
  assert.deepEqual(entry.proposals, [1, 2]);
  assert.deepEqual(Object.keys(entry.fields).sort(), ['categories', 'name']);
  assert.throws(
    () =>
      build([
        proposal(1, { categories: ['a'] }, [row(1)]),
        proposal(2, { categories: ['b'] }, [row(1)]),
      ]),
    /two values/
  );
});

test('two products that would end equal refuse the build', () => {
  assert.throws(
    () =>
      build([proposal(1, { nameEs: 'Producto 2' }, [row(1)])], {
        items: [
          {
            id: id(2),
            name: { es: 'Producto 2' },
            brand: 'Marca',
            unitSize: 500,
            defaultUnit: 'GRAM',
            packCount: null,
          },
        ],
      }),
    /would end with the same brand/
  );
  // Equal before the file too: not the file's doing.
  const items = [1, 2].map((n) => ({
    id: id(n),
    name: { es: 'Igual' },
    brand: 'Marca',
    unitSize: 500,
    defaultUnit: 'GRAM',
    packCount: null,
  }));
  build([proposal(1, { categories: ['new'] }, [row(1, { nameEs: 'Igual' })])], {
    items,
  });
});

test('a split keeps its first variant on the original, and a merge carries both identities', () => {
  const split = proposal(
    1,
    {
      split: [
        { nameEs: 'Rojo', nameEn: 'Red' },
        { nameEs: 'Azul', nameEn: 'Blue' },
      ],
    },
    [row(1)],
    { kind: 'SPLIT' }
  );
  const dup = proposal(2, {}, [row(2), row(3)], { kind: 'DUPLICATE' });
  const owner = {
    merges: [
      {
        proposals: [2],
        itemId: id(3),
        intoItemId: id(2),
        allowSecondArticle: true,
      },
    ],
    brands: [{ label: 'Nueva' }, { label: 'Vieja', canonicalLabel: 'Nueva' }],
  };
  const { lines } = build([split, dup], { owner });
  assert.deepEqual(ops(lines, 'split')[0], {
    op: 'split',
    itemId: id(1),
    identity: { name: { es: 'Producto 1', en: 'Product 1' }, brand: 'Marca' },
    keep: { es: 'Rojo', en: 'Red' },
    create: [{ es: 'Azul', en: 'Blue' }],
    proposals: [1],
  });
  const [merge] = ops(lines, 'merge');
  assert.equal(merge.allowSecondArticle, true);
  assert.deepEqual(Object.keys(merge.identities).sort(), [id(2), id(3)]);
  assert.deepEqual(ops(lines, 'brand'), [
    { op: 'brand', label: 'Nueva', canonicalLabel: null },
    { op: 'brand', label: 'Vieja', canonicalLabel: 'Nueva' },
  ]);
});

test('the header counts agree with the lines, and the file is one object a line', () => {
  const { lines } = build(
    [proposal(1, { categories: ['new'] }, [row(1), row(2)])],
    {
      owner: { brands: [{ label: 'Nueva' }] },
    }
  );
  const [header] = lines;
  assert.equal(header.kind, AUDIT_IMPORT_KIND);
  assert.deepEqual(header.counts, { brand: 1, edit: 2, split: 0, merge: 0 });
  const text = changeFileText(lines);
  assert.equal(text.split('\n').length, lines.length + 1);
  assert.ok(text.endsWith('\n'));
  assert.ok(!text.includes('\r'));
});

test('the mode writes the file and prints counts only', () => {
  const written = {};
  const out = [];
  const files = {
    'p.json': [proposal(1, { categories: ['new'] }, [row(1)])],
    'r.json': { proposals: [{ fid: 1, review: { flags: [] } }] },
    'o.json': {},
  };
  // The mode reads from disk: hand it files through a temporary directory.
  const tmp = mkdtempSync(join(tmpdir(), 'audit-import-'));
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(`${tmp}/${name}`, JSON.stringify(value));
  }
  buildAuditImportMode({
    flags: {
      proposals: `${tmp}/p.json`,
      review: `${tmp}/r.json`,
      owner: `${tmp}/o.json`,
      out: `${tmp}/c.jsonl`,
    },
    stdout: { write: (t) => out.push(t) },
    write: (path, text) => (written[path] = text),
  });
  assert.ok(written[`${tmp}/c.jsonl`].startsWith('{"header":true'));
  const printed = out.join('');
  assert.ok(!printed.includes('Producto'));
  assert.ok(!printed.includes(id(1)));
  assert.match(printed, /file: brand 0, edit 1, split 0, merge 0/);
  rmSync(tmp, { recursive: true, force: true });
});
