import {
  brandKey,
  type CreateItemInput,
  type ItemView,
  type UpdateItemInput,
} from '@portfolio/luna-shopper/contracts';
import {
  AuditImportRefusal,
  classifyEdit,
  codeOf,
  parseAuditImportArgs,
  parseChangeFile,
  runAuditImport,
  splitMarker,
  updateEntry,
  WRITE_BATCH,
  type AuditCatalogPort,
  type BrandRead,
  type ChangeFile,
  type EditLine,
  type MergeLine,
  type SplitLine,
} from './audit-import';

/**
 * Release task 0010 of backend plan 0284, against a fake catalog.
 *
 * Every id and name here is made up. The fake keeps products in memory,
 * compares an `expect` as catalog does (name by both halves, brand by key,
 * numbers as numbers, categories in order), refuses an unregistered brand,
 * and answers a refusal in the shape NATS delivers it: `{ error, message }`.
 */

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function product(n: number, over: Partial<ItemView> = {}): ItemView {
  return {
    id: id(n),
    name: { es: `Producto ${n}`, en: `Product ${n}` },
    brand: 'Marca',
    imageUrl: null,
    imageSource: null,
    imageSupermarketId: null,
    ownImageUrl: null,
    images: [],
    sku: null,
    ean: null,
    eans: [],
    unitSize: 500,
    approxWeight: null,
    quantityStep: null,
    packCount: null,
    pieceCount: null,
    categories: [{ slug: 'old' }],
    defaultUnit: 'GRAM',
    productGroupId: null,
    ...over,
  } as unknown as ItemView;
}

function refusal(code: string, details?: Record<string, unknown>) {
  return { error: { code, status: 409, details }, message: code };
}

interface FakeOptions {
  /** Throw this, once, on the n-th call of updateMany (1 based). */
  failUpdate?: { call: number; error: unknown; apply?: boolean };
  /** Products that refuse any update with this code. */
  refuseItems?: Map<string, string>;
  /** Pairs merge refuses on its dry run. */
  refuseMerge?: string;
}

class FakeCatalog implements AuditCatalogPort {
  items = new Map<string, ItemView>();
  brands = new Map<string, BrandRead>();
  updateCalls: UpdateItemInput[][] = [];
  creates: CreateItemInput[] = [];
  markers = new Map<string, string>();
  merges: {
    itemId: string;
    intoItemId: string;
    dryRun: boolean;
    allowSecondArticle: boolean;
  }[] = [];
  writes = 0;
  private calls = 0;

  constructor(
    items: ItemView[],
    brands: string[] = ['Marca', 'Otra'],
    private readonly options: FakeOptions = {}
  ) {
    for (const item of items) this.items.set(item.id, structuredClone(item));
    brands.forEach((label, index) => this.addBrand(label, `b-${index}`));
  }

  addBrand(
    label: string,
    brandId: string,
    canonicalBrandId: string | null = null
  ) {
    const key = brandKey(label) as string;
    this.brands.set(key, { id: brandId, key, label, canonicalBrandId });
  }

  async getMany(ids: string[]) {
    return ids.flatMap((i) =>
      this.items.has(i) ? [structuredClone(this.items.get(i) as ItemView)] : []
    );
  }

  async updateMany(entries: UpdateItemInput[]) {
    this.calls += 1;
    this.updateCalls.push(entries);
    const fail = this.options.failUpdate;
    if (fail && fail.call === this.calls) {
      if (fail.apply) this.apply(entries);
      throw fail.error;
    }
    const failures: { itemId: string; fields: { field: string }[] }[] = [];
    for (const entry of entries) {
      const refused = this.options.refuseItems?.get(entry.itemId);
      if (refused) throw refusal(refused);
      if (entry.brand && !this.brands.has(brandKey(entry.brand) as string)) {
        throw refusal('brand_unregistered');
      }
      const item = this.items.get(entry.itemId) as ItemView;
      const fields: { field: string }[] = [];
      for (const [field, value] of Object.entries(entry.expect ?? {})) {
        if (!this.holds(item, field, value)) fields.push({ field });
      }
      if (fields.length) failures.push({ itemId: entry.itemId, fields });
    }
    if (failures.length) {
      throw refusal('item_expectation_failed', { failures });
    }
    this.apply(entries);
  }

  private holds(item: ItemView, field: string, value: unknown): boolean {
    switch (field) {
      case 'name': {
        const v = value as { es?: string; en?: string };
        return item.name.es === v.es && item.name.en === v.en;
      }
      case 'brand':
        return brandKey(item.brand) === brandKey(value as string | null);
      case 'categorySlugs':
        return (
          JSON.stringify(item.categories.map((c) => c.slug)) ===
          JSON.stringify(value)
        );
      default:
        return (item as unknown as Record<string, unknown>)[field] === value;
    }
  }

  private apply(entries: UpdateItemInput[]) {
    for (const entry of entries) {
      this.writes += 1;
      const item = this.items.get(entry.itemId) as ItemView;
      for (const [field, value] of Object.entries(entry)) {
        if (field === 'itemId' || field === 'expect') continue;
        if (field === 'categorySlugs') {
          item.categories = (value as string[]).map((slug) => ({
            slug,
          })) as ItemView['categories'];
        } else {
          (item as unknown as Record<string, unknown>)[field] = value;
        }
      }
    }
  }

  async createMany(inputs: CreateItemInput[]) {
    const made: ItemView[] = [];
    for (const input of inputs) {
      this.creates.push(input);
      this.writes += 1;
      const item = product(9000 + this.items.size, {
        name: input.name,
        brand: input.brand ?? null,
        categories: (input.categorySlugs ?? []).map((slug) => ({
          slug,
        })) as ItemView['categories'],
      });
      this.items.set(item.id, item);
      if (input.createdFromEntry)
        this.markers.set(input.createdFromEntry, item.id);
      made.push(item);
    }
    return made;
  }

  async findCreatedFromEntry(marker: string) {
    const found = this.markers.get(marker);
    return found ? structuredClone(this.items.get(found) as ItemView) : null;
  }

  async findBrand(label: string) {
    return this.brands.get(brandKey(label) as string) ?? null;
  }

  async registerBrand(label: string) {
    this.writes += 1;
    this.addBrand(label, `b-new-${this.brands.size}`);
  }

  async createSpelling(label: string, canonicalBrandId: string) {
    this.writes += 1;
    this.addBrand(label, `b-new-${this.brands.size}`, canonicalBrandId);
  }

  async linkSpelling(brandId: string, canonicalBrandId: string) {
    this.writes += 1;
    for (const brand of this.brands.values()) {
      if (brand.id === brandId) brand.canonicalBrandId = canonicalBrandId;
    }
  }

  async merge(req: {
    itemId: string;
    intoItemId: string;
    dryRun: boolean;
    allowSecondArticle: boolean;
  }) {
    this.merges.push(req);
    if (this.options.refuseMerge) throw refusal(this.options.refuseMerge);
    if (!req.dryRun) {
      this.writes += 1;
      (this.items.get(req.itemId) as ItemView).mergedInto = req.intoItemId;
    }
    return {} as never;
  }
}

function edit(
  n: number,
  fields: EditLine['fields'],
  over: Partial<EditLine> = {}
): EditLine {
  return {
    op: 'edit',
    itemId: id(n),
    fields,
    identity: {
      name: { es: `Producto ${n}`, en: `Product ${n}` },
      brand: 'Marca',
    },
    proposals: [n],
    ...over,
  };
}

const recat = (n: number) =>
  edit(n, { categories: { from: ['old'], to: ['new'] } });

function file(over: Partial<ChangeFile> = {}): ChangeFile {
  return { brands: [], edits: [], splits: [], merges: [], ...over };
}

const MAX = { brand: 100, edit: 100, split: 100, merge: 100 };

async function run(
  catalog: FakeCatalog,
  f: ChangeFile,
  mode: 'count' | 'write' | 'verify' = 'write',
  max = MAX
) {
  const lines: string[] = [];
  const options = mode === 'write' ? { mode, max } : { mode };
  await runAuditImport(
    { catalog, log: (l) => lines.push(l) },
    f,
    options as never
  );
  return lines;
}

const countOf = (lines: string[], phase: string, klass: string) =>
  Number(
    lines
      .find((l) => l.startsWith(`${phase} ${klass} `))
      ?.split(' ')
      .at(-1)
  );

describe('release task 0010, the catalog audit import (plan 0284)', () => {
  describe('the classes of section 3.2', () => {
    it('puts one product in each class, in the order of the table', () => {
      const line = edit(1, { unitSize: { from: 500, to: 250 } });
      expect(classifyEdit(line, undefined).klass).toBe('missing');
      // Merged wins over a changed identity.
      expect(
        classifyEdit(
          line,
          product(1, {
            mergedInto: id(2),
            name: { es: 'Otro' },
          } as Partial<ItemView>)
        ).klass
      ).toBe('merged');
      expect(classifyEdit(line, product(1, { brand: 'Otra' })).klass).toBe(
        'identity'
      );
      expect(classifyEdit(line, product(1, { unitSize: 250 })).klass).toBe(
        'already'
      );
      expect(classifyEdit(line, product(1, { unitSize: 300 })).klass).toBe(
        'conflict'
      );
      expect(classifyEdit(line, product(1)).klass).toBe('apply');
    });

    it('compares as catalog does: halves trimmed, brand by key, numbers as numbers', () => {
      const line = edit(1, { packCount: { from: null, to: 6 } });
      const item = product(1, {
        name: { es: ' Producto 1 ', en: 'Product 1' },
        brand: 'MARCA',
        packCount: '6' as unknown as number,
      });
      expect(classifyEdit(line, item).klass).toBe('already');
    });

    it('takes the name the edit writes, or a split writes, as the same identity', () => {
      const line = edit(1, {
        name: {
          from: { es: 'Producto 1', en: 'Product 1' },
          to: { es: 'Nuevo', en: 'New' },
        },
      });
      expect(
        classifyEdit(line, product(1, { name: { es: 'Nuevo', en: 'New' } }))
          .klass
      ).toBe('already');
      const brandOnly = edit(1, { brand: { from: 'Marca', to: 'Otra' } });
      expect(
        classifyEdit(
          brandOnly,
          product(1, { name: { es: 'Mitad', en: 'Half' }, brand: 'Otra' }),
          new Map(),
          { es: 'Mitad', en: 'Half' }
        ).klass
      ).toBe('already');
    });

    it('sends only the fields that hold from, under an expect of from and the identity', () => {
      const line = edit(1, {
        unitSize: { from: 500, to: 250 },
        categories: { from: ['old'], to: ['new'] },
      });
      const item = product(1, {
        categories: [{ slug: 'new' }] as ItemView['categories'],
      });
      const { klass, send } = classifyEdit(line, item);
      expect(klass).toBe('apply');
      expect(send).toEqual(['unitSize']);
      expect(updateEntry(line, item, send)).toEqual({
        itemId: id(1),
        unitSize: 250,
        expect: {
          name: { es: 'Producto 1', en: 'Product 1' },
          brand: 'Marca',
          unitSize: 500,
        },
      });
    });
  });

  describe('the write of section 3.2', () => {
    it('sends the other three again when an expectation fails on two of five', async () => {
      const catalog = new FakeCatalog([1, 2, 3, 4, 5].map((n) => product(n)));
      // Two products move after the phase read them and before its write.
      const write = catalog.updateMany.bind(catalog);
      let moved = false;
      catalog.updateMany = async (entries) => {
        if (!moved) {
          moved = true;
          (catalog.items.get(id(2)) as ItemView).categories = [
            { slug: 'other' },
          ] as ItemView['categories'];
          (catalog.items.get(id(4)) as ItemView).brand = 'Otra';
        }
        return write(entries);
      };
      const lines = await run(
        catalog,
        file({ edits: [1, 2, 3, 4, 5].map(recat) })
      );
      expect(countOf(lines, 'edit', 'written')).toBe(3);
      expect(lines).toContain('edit found conflict 1');
      expect(lines).toContain('edit found identity 1');
      expect(catalog.updateCalls.map((c) => c.length)).toEqual([5, 3]);
    });

    it('isolates the refused product of a batch of eight', async () => {
      const ns = [1, 2, 3, 4, 5, 6, 7, 8];
      const catalog = new FakeCatalog(
        ns.map((n) => product(n)),
        ['Marca'],
        {
          refuseItems: new Map([[id(6), 'item_unit_not_base']]),
        }
      );
      const lines = await run(catalog, file({ edits: ns.map(recat) }));
      expect(countOf(lines, 'edit', 'written')).toBe(7);
      expect(lines).toContain('edit refused item_unit_not_base 1');
      expect((catalog.items.get(id(6)) as ItemView).categories[0].slug).toBe(
        'old'
      );
    });

    it('reads back after a lost answer and never sends a landed product twice', async () => {
      const catalog = new FakeCatalog(
        [1, 2].map((n) => product(n)),
        ['Marca'],
        {
          failUpdate: {
            call: 1,
            error: new Error('Timeout has occurred'),
            apply: true,
          },
        }
      );
      const lines = await run(catalog, file({ edits: [1, 2].map(recat) }));
      expect(countOf(lines, 'edit', 'written')).toBe(2);
      // One request, which landed: the read back found both written.
      expect(catalog.updateCalls).toHaveLength(1);
      expect(catalog.writes).toBe(2);
    });

    it('refuses before any write when a ceiling is below the count', async () => {
      const catalog = new FakeCatalog(
        [1, 2].map((n) => product(n)),
        ['Marca']
      );
      await expect(
        run(
          catalog,
          file({
            brands: [{ op: 'brand', label: 'Nueva', canonicalLabel: null }],
            edits: [1, 2].map(recat),
          }),
          'write',
          {
            ...MAX,
            edit: 1,
          }
        )
      ).rejects.toBeInstanceOf(AuditImportRefusal);
      expect(catalog.writes).toBe(0);
    });

    it('sends batches of at most a hundred, with the brand registered first', async () => {
      const ns = Array.from({ length: WRITE_BATCH + 5 }, (_, i) => i + 1);
      const catalog = new FakeCatalog(
        ns.map((n) => product(n)),
        ['Marca']
      );
      const lines = await run(
        catalog,
        file({
          brands: [{ op: 'brand', label: 'Nueva', canonicalLabel: null }],
          edits: ns.map((n) =>
            edit(n, { brand: { from: 'Marca', to: 'Nueva' } })
          ),
        }),
        'write',
        { ...MAX, edit: 1000 }
      );
      expect(catalog.updateCalls.map((c) => c.length)).toEqual([
        WRITE_BATCH,
        5,
      ]);
      expect(countOf(lines, 'brand', 'written')).toBe(1);
      expect(countOf(lines, 'edit', 'written')).toBe(ns.length);
    });
  });

  describe('brands, splits and merges', () => {
    it('links a spelling, and an edit of that spelling is the same identity', async () => {
      const catalog = new FakeCatalog(
        [product(1, { brand: 'Vieja' })],
        ['Vieja']
      );
      const lines = await run(
        catalog,
        file({
          brands: [
            { op: 'brand', label: 'Buena', canonicalLabel: null },
            { op: 'brand', label: 'Vieja', canonicalLabel: 'Buena' },
          ],
          edits: [
            edit(
              1,
              { categories: { from: ['old'], to: ['new'] } },
              {
                identity: {
                  name: { es: 'Producto 1', en: 'Product 1' },
                  brand: 'Vieja',
                },
              }
            ),
          ],
        })
      );
      expect(countOf(lines, 'brand', 'written')).toBe(2);
      expect((await catalog.findBrand('Vieja'))?.canonicalBrandId).toBe(
        (await catalog.findBrand('Buena'))?.id
      );
      expect(countOf(lines, 'edit', 'written')).toBe(1);
      // Read as linked, the product's brand is the same identity.
      (catalog.items.get(id(1)) as ItemView).brand = 'Buena';
      expect(
        countOf(
          await run(
            catalog,
            file({
              brands: [
                { op: 'brand', label: 'Buena', canonicalLabel: null },
                { op: 'brand', label: 'Vieja', canonicalLabel: 'Buena' },
              ],
              edits: [
                edit(
                  1,
                  { categories: { from: ['old'], to: ['new'] } },
                  {
                    identity: {
                      name: { es: 'Producto 1', en: 'Product 1' },
                      brand: 'Vieja',
                    },
                  }
                ),
              ],
            }),
            'count'
          ),
          'edit',
          'already'
        )
      ).toBe(1);
    });

    const split: SplitLine = {
      op: 'split',
      itemId: id(1),
      identity: {
        name: { es: 'Vaso rojo o azul', en: 'Red or blue glass' },
        brand: 'Marca',
      },
      keep: { es: 'Vaso rojo', en: 'Red glass' },
      create: [{ es: 'Vaso azul', en: 'Blue glass' }],
      proposals: [1],
    };

    it('creates the variants with a marker, renames the original, and finds it all on a second run', async () => {
      const catalog = new FakeCatalog([
        product(1, {
          name: { es: 'Vaso rojo o azul', en: 'Red or blue glass' },
        }),
      ]);
      const lines = await run(catalog, file({ splits: [split] }));
      expect(countOf(lines, 'split', 'written')).toBe(1);
      expect(catalog.creates).toHaveLength(1);
      expect(catalog.creates[0]).toMatchObject({
        brand: 'Marca',
        unitSize: 500,
        defaultUnit: 'GRAM',
        categorySlugs: ['old'],
        createdFromEntry: splitMarker(split, 0),
      });
      expect((catalog.items.get(id(1)) as ItemView).name).toEqual(split.keep);
      const again = await run(catalog, file({ splits: [split] }));
      expect(countOf(again, 'split', 'already')).toBe(1);
      expect(catalog.creates).toHaveLength(1);
    });

    it('uses a variant an earlier run made, and does not create it again', async () => {
      const catalog = new FakeCatalog([
        product(1, {
          name: { es: 'Vaso rojo o azul', en: 'Red or blue glass' },
        }),
      ]);
      await catalog.createMany([
        {
          name: { es: 'Vaso azul', en: 'Blue glass' },
          defaultUnit: 'GRAM' as never,
          createdFromEntry: splitMarker(split, 0),
        },
      ]);
      catalog.creates = [];
      const lines = await run(catalog, file({ splits: [split] }));
      expect(countOf(lines, 'split', 'written')).toBe(1);
      expect(catalog.creates).toHaveLength(0);
      expect((catalog.items.get(id(1)) as ItemView).name).toEqual(split.keep);
    });

    const merge: MergeLine = {
      op: 'merge',
      itemId: id(1),
      intoItemId: id(2),
      identities: {
        [id(1)]: {
          name: { es: 'Producto 1', en: 'Product 1' },
          brand: 'Marca',
        },
        [id(2)]: {
          name: { es: 'Producto 2', en: 'Product 2' },
          brand: 'Marca',
        },
      },
      allowSecondArticle: true,
      proposals: [1],
    };

    it('merges after a dry run, and finds the merge on a second run', async () => {
      const catalog = new FakeCatalog([product(1), product(2)]);
      const lines = await run(catalog, file({ merges: [merge] }));
      expect(countOf(lines, 'merge', 'written')).toBe(1);
      expect(catalog.merges.map((m) => m.dryRun)).toEqual([true, false]);
      expect(catalog.merges[0].allowSecondArticle).toBe(true);
      const again = await run(catalog, file({ merges: [merge] }), 'count');
      expect(countOf(again, 'merge', 'already')).toBe(1);
    });

    it('never sends a merge its dry run refused', async () => {
      const catalog = new FakeCatalog([product(1), product(2)], ['Marca'], {
        refuseMerge: 'forbidden',
      });
      const lines = await run(catalog, file({ merges: [merge] }));
      expect(lines).toContain('merge refused forbidden 1');
      expect(catalog.merges.map((m) => m.dryRun)).toEqual([true]);
      expect((catalog.items.get(id(1)) as ItemView).mergedInto).toBeUndefined();
    });
  });

  describe('what it prints', () => {
    it('prints counts only in a count and in a write, and ids only in a verify', async () => {
      const make = () => new FakeCatalog([1, 2, 3].map((n) => product(n)));
      const f = file({ edits: [1, 2, 3].map(recat) });
      const printed = [
        ...(await run(make(), f, 'count')),
        ...(await run(make(), f)),
      ];
      for (const line of printed) {
        expect(line).toMatch(/^[a-z]+ [a-z]+( [a-z_]+)? \d+$/);
        expect(line).not.toContain('Producto');
        expect(line).not.toContain('00000000');
      }
      const verify = await run(make(), f, 'verify');
      expect(verify.some((line) => line.includes(id(1)))).toBe(true);
    });
  });

  describe('the file and the arguments', () => {
    const header = (counts: Record<string, number>) =>
      JSON.stringify({ header: true, kind: 'catalog-audit-import', counts });

    it('reads a file whose header counts its lines', () => {
      const text = [
        header({ brand: 1, edit: 1, split: 0, merge: 0 }),
        JSON.stringify({ op: 'brand', label: 'Nueva', canonicalLabel: null }),
        JSON.stringify(recat(1)),
      ].join('\r\n');
      const parsed = parseChangeFile(text);
      expect(parsed.brands).toHaveLength(1);
      expect(parsed.edits).toHaveLength(1);
    });

    it('refuses a header that miscounts, lines out of order, and a line with no id', () => {
      expect(() =>
        parseChangeFile(header({ brand: 1, edit: 0, split: 0, merge: 0 }))
      ).toThrow(AuditImportRefusal);
      expect(() =>
        parseChangeFile(
          [
            header({ brand: 1, edit: 1, split: 0, merge: 0 }),
            JSON.stringify(recat(1)),
            JSON.stringify({ op: 'brand', label: 'X', canonicalLabel: null }),
          ].join('\n')
        )
      ).toThrow(/order/);
      expect(() =>
        parseChangeFile(
          [
            header({ brand: 0, edit: 1, split: 0, merge: 0 }),
            JSON.stringify({ ...recat(1), itemId: 'nope' }),
          ].join('\n')
        )
      ).toThrow(/no id/);
      expect(() => parseChangeFile('{"kind":"other"}')).toThrow(
        AuditImportRefusal
      );
    });

    it('takes --count, --verify, or every ceiling', () => {
      expect(parseAuditImportArgs(['--count'])).toEqual({ mode: 'count' });
      expect(parseAuditImportArgs(['--verify'])).toEqual({ mode: 'verify' });
      expect(
        parseAuditImportArgs([
          '--max-brand',
          '1',
          '--max-edit',
          '2',
          '--max-split',
          '3',
          '--max-merge',
          '4',
        ])
      ).toEqual({
        mode: 'write',
        max: { brand: 1, edit: 2, split: 3, merge: 4 },
      });
      expect(() => parseAuditImportArgs(['--max-brand', '1'])).toThrow(
        AuditImportRefusal
      );
    });

    it('reads a refusal code in the shape NATS delivers it, and in the bare shape', () => {
      expect(codeOf(refusal('forbidden'))).toBe('forbidden');
      expect(codeOf({ code: 'item_expectation_failed' })).toBe(
        'item_expectation_failed'
      );
      expect(codeOf(new Error('Timeout has occurred'))).toBeNull();
    });
  });
});
