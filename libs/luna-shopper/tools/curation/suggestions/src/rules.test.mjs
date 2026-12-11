import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ISSUE_DETAIL_MAX,
  PACK_COUNT_MAX,
  PACK_COUNT_MIN,
  PIECE_COUNT_MAX,
  PIECE_COUNT_MIN,
  REASONING_MAX,
  SEARCH_TEXT_MAX,
  UNIT_BASES,
  WASH_WORDS,
  barcodesOf,
  brandKey,
  buildDecisionSchema,
  buildSystemPrompt,
  canonicalBrand,
  capSearchText,
  carriesBrand,
  carriesGlitch,
  carriesOnlyVolume,
  carriesSize,
  categoryVocabulary,
  endsInPack,
  findBrand,
  findCanonicalBrand,
  indexBrands,
  isWashFormat,
  loadPromptTemplate,
  loadUnits,
  normalizeName,
  printedUnit,
  privateLabelLines,
  productGtin,
  readGtin,
  sameBaseSize,
  sourceBrands,
  suggestBrandLabel,
  toBaseSize,
  toBaseUnit,
} from './rules.mjs';

function fixture(name) {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
  );
}

const BRANDS = fixture('brands.json').items;
const SUPERMARKETS = fixture('supermarkets.json').items;
const CATEGORY_TREE = fixture('categories.json').categories;

test('normalizeName folds case, accents and punctuation', () => {
  assert.equal(normalizeName('Leche Semidesnatada'), 'leche semidesnatada');
  assert.equal(normalizeName('ACEITE DE OLIVA'), 'aceite de oliva');
  assert.equal(normalizeName('Jamón Ibérico'), 'jamon iberico');
  assert.equal(normalizeName('Yogur, natural.'), 'yogur natural');
});

test('normalizeName collapses runs of separators', () => {
  assert.equal(normalizeName('  pan   de   molde  '), 'pan de molde');
});

test('normalizeName treats two spellings of one name alike', () => {
  assert.equal(normalizeName('Atún claro'), normalizeName('ATUN CLARO'));
});

test('carriesSize knows a printed size from a range name', () => {
  assert.equal(carriesSize('Leche entera 1 L'), true);
  assert.equal(carriesSize('Leche entera 1L'), true);
  assert.equal(carriesSize('Yogur natural pack 4 uds'), true);
  assert.equal(carriesSize('Aceite de oliva 0,4 kg'), true);
  assert.equal(carriesSize('Leche entera'), false);
  assert.equal(carriesSize('Pan de molde'), false);
});

test('carriesOnlyVolume knows a capacity from any other size', () => {
  assert.equal(carriesOnlyVolume('Caja de ordenación 30 L'), true);
  assert.equal(carriesOnlyVolume('Vaso 330 ml'), true);
  assert.equal(carriesOnlyVolume('Bolsas de basura 30L'), true);
  assert.equal(carriesOnlyVolume('Set 4 L x1 + 1 L x2 + 0,35 L x3'), true);
  assert.equal(carriesOnlyVolume('Bolsas de basura 30 L 20 uds'), false);
  assert.equal(carriesOnlyVolume('Arroz 1 kg'), false);
  assert.equal(carriesOnlyVolume('Leche entera'), false);
});

test('carriesBrand compares normalized tokens', () => {
  assert.equal(carriesBrand('Leche Hacendado entera', 'Hacendado'), true);
  assert.equal(carriesBrand('Leche entera', 'Hacendado'), false);
  assert.equal(carriesBrand('Queso Ifa Unnia curado', 'Ifa Unnia'), true);
  assert.equal(carriesBrand('Queso curado', 'Ifa Unnia'), false);
  assert.equal(carriesBrand('anything', ''), false);
});

test('carriesGlitch knows a broken word from a real one', () => {
  assert.equal(carriesGlitch('May1onesa'), true);
  assert.equal(carriesGlitch('Yogur de fres1a'), true);
  assert.equal(carriesGlitch('Beb1ida de avena'), true);

  assert.equal(carriesGlitch('Leche entera'), false);
  assert.equal(carriesGlitch('Omega 3'), false);
  assert.equal(carriesGlitch('Vitamina B12'), false);
  assert.equal(carriesGlitch('Agua H2O'), false);
  assert.equal(carriesGlitch('agua h2o'), false);
  assert.equal(carriesGlitch(null), false);
});

test('carriesGlitch leaves a shade code alone, which is not negotiable', () => {
  // A shade code is the only thing telling two shades of one line apart, and
  // rule 1 merges anything the name does not separate. A validator that
  // refused `n4N` would refuse every cosmetics row on the queue.
  assert.equal(carriesGlitch('Corrector Terracotta n4N'), false);
  assert.equal(carriesGlitch('Sombra dúo Monochrome n30'), false);
  assert.equal(
    carriesGlitch('Polvos compactos Terracotta Original n03'),
    false
  );
  assert.equal(carriesGlitch('Protector solar spf25'), false);
});

test('the prompt names the line rule, both domains, and the glitch code', () => {
  const template = loadPromptTemplate();
  // A line name and a shade code stay in the name and the brand leaves it.
  // One grocery example and two cosmetics ones, because the defect was
  // measured on both queues and reads differently on each.
  assert.match(template, /\+Proteínas/);
  assert.match(template, /Delicias del mar/);
  assert.match(template, /Monochrome n30/);
  assert.match(template, /Terracotta Original n03/);
  // Every code the validators can emit is named in the prompt, so a model can
  // read its answer against the list before it sends it.
  assert.match(template, /NAME_GLITCH/);
  // The two caps are stated in prose as well as in the schema, because a
  // schema `maxLength` is advice to some providers.
  assert.match(template, new RegExp(String(REASONING_MAX)));
  assert.match(template, new RegExp(String(ISSUE_DETAIL_MAX)));
});

test('the brandKey copy answers every pair the contracts cases pin', () => {
  // The contracts function is TypeScript and this library is plain `.mjs` with
  // no build step, so the two are held together by this file rather than by an
  // import. A pair added on the backend side fails here until the copy agrees.
  const cases = JSON.parse(
    readFileSync(
      new URL(
        '../../../../contracts/src/lib/brands/brand-key.cases.json',
        import.meta.url
      ),
      'utf8'
    )
  );
  assert.ok(cases.length > 0);
  for (const [text, key] of cases) {
    assert.equal(brandKey(text), key, `brandKey(${JSON.stringify(text)})`);
  }
});

test('brandKey is not normalizeName, which is why the registry has its own', () => {
  assert.equal(brandKey('El Pozo'), brandKey('ElPozo'));
  assert.notEqual(normalizeName('El Pozo'), normalizeName('ElPozo'));
});

test('indexBrands keys the registry by brandKey', () => {
  const brands = indexBrands(BRANDS);
  assert.deepEqual(brands.get('hacendado'), {
    id: 'brand-hacendado',
    key: 'hacendado',
    label: 'Hacendado',
    privateLabelSupermarketId: 'sm-mercadona',
    // The fixture's older rows carry no such field, which is what a gateway
    // predating plan 0124 answers, and a row without it is an unlinked brand.
    canonicalBrandId: null,
  });
  assert.equal(brands.get('carbonell').privateLabelSupermarketId, null);
  assert.equal(brands.get('Hacendado'), undefined);
});

test('indexBrands keeps the link and looks a brand up by its id', () => {
  const brands = indexBrands(BRANDS);
  assert.equal(brands.get('deborah48h').canonicalBrandId, 'brand-deborah');
  assert.equal(brands.get('deborah').canonicalBrandId, null);
  // The second lookup, which is the one a link is resolved through: a link
  // names its target by id and nothing else in the run holds an id.
  assert.equal(brands.byId.get('brand-deborah'), brands.get('deborah'));
  assert.equal(brands.byId.get('nobody'), undefined);
});

test('indexBrands drops a row whose label has no key', () => {
  const brands = indexBrands([{ id: 'b1', key: null, label: '---' }]);
  assert.equal(brands.size, 0);
});

test('canonicalBrand answers one hop, and an unlinked brand is its own', () => {
  const brands = indexBrands(BRANDS);
  const spelling = brands.get('deborah48h');
  assert.equal(canonicalBrand(brands, spelling), brands.get('deborah'));
  assert.equal(findCanonicalBrand(brands, 'DEBORAH 48H').label, 'Deborah');

  // A row with no field at all, and a row whose field is null, both read as
  // the brand itself.
  assert.equal(
    canonicalBrand(brands, brands.get('hacendado')).key,
    'hacendado'
  );
  assert.equal(canonicalBrand(brands, brands.get('deborah')).key, 'deborah');
  assert.equal(canonicalBrand(brands, null), null);
  assert.equal(findCanonicalBrand(brands, '+Proteínas'), null);
});

test('canonicalBrand never walks a second hop', () => {
  // The backend refuses a link onto a linked brand under row locks (plan 0124
  // section 3), so a chain cannot exist. If one ever reached this snapshot it
  // is resolved once and left there, rather than followed into a loop.
  const brands = indexBrands([
    { id: 'b1', key: 'one', label: 'One', canonicalBrandId: 'b2' },
    { id: 'b2', key: 'two', label: 'Two', canonicalBrandId: 'b3' },
    { id: 'b3', key: 'three', label: 'Three', canonicalBrandId: 'b1' },
  ]);
  assert.equal(canonicalBrand(brands, brands.get('one')).key, 'two');
});

test('a link onto an id the snapshot does not hold reads as unlinked', () => {
  // The registry is read once and a person can link a brand a minute later, so
  // the id can name a row this snapshot never saw. The brand in hand is still
  // a registered brand, and losing it would be the worse answer.
  const brands = indexBrands([
    { id: 'b1', key: 'one', label: 'One', canonicalBrandId: 'written-later' },
  ]);
  assert.equal(canonicalBrand(brands, brands.get('one')).key, 'one');
  // And a row naming itself, which the backend's own check forbids.
  const self = indexBrands([
    { id: 'b1', key: 'one', label: 'One', canonicalBrandId: 'b1' },
  ]);
  assert.equal(canonicalBrand(self, self.get('one')).key, 'one');
});

test('the private label list holds canonical brands only', () => {
  const lines = privateLabelLines(
    indexBrands([
      ...BRANDS,
      {
        id: 'brand-hacendado-plus',
        key: 'hacendadoproteinas',
        label: 'Hacendado +Proteínas',
        // A linked brand owns no chain (plan 0124 section 2). This one carries
        // one anyway, so the filter is proven rather than the fixture.
        privateLabelSupermarketId: 'sm-mercadona',
        canonicalBrandId: 'brand-hacendado',
      },
    ]),
    SUPERMARKETS
  );
  assert.deepEqual(
    lines.map((entry) => entry.label),
    ['Hacendado', 'Ifa Unnia']
  );
});

test('findBrand still answers the row the spelling names, link or no link', () => {
  const brands = indexBrands(BRANDS);
  assert.equal(findBrand(brands, 'DEBORAH 48H').key, 'deborah48h');
});

test('the units come from the committed OpenAPI document', () => {
  assert.ok(loadUnits().includes('LITER'));
});

test('a document with no unit vocabulary names the command that regenerates it', () => {
  const empty = new URL('./fixtures/empty-openapi.json', import.meta.url);
  assert.throws(() => loadUnits(empty), /luna-shopper-backend-gateway:openapi/);
});

test('the categories are the leaf slugs of the tree, grouped under their root', () => {
  // Shuffled, because the order is the tree's `position` and not the answer's.
  const { categories, categoryGroups } = categoryVocabulary(
    [...CATEGORY_TREE].reverse()
  );
  assert.deepEqual(categoryGroups.slice(0, 2), [
    {
      name: 'Eggs, milk, and butter',
      slugs: ['eggs', 'milk', 'butter-and-margarine'],
    },
    {
      name: 'Bakery',
      slugs: ['freshly-baked-bread', 'sliced-and-specialty-breads'],
    },
  ]);
  assert.deepEqual(
    categories,
    categoryGroups.flatMap((group) => group.slugs)
  );
  // A root holds no product (backend plan 0166, rule R2), so it is not a word
  // the model can answer.
  assert.equal(categories.includes('eggs-milk-and-butter'), false);
  assert.equal(categories.includes('uncategorised'), true);
});

test('a root with no leaf, and a leaf with no root, reach no prompt', () => {
  const { categoryGroups } = categoryVocabulary([
    {
      id: 'r1',
      parentId: null,
      slug: 'children',
      name: { es: 'Infantil' },
      position: 0,
    },
    {
      id: 'r2',
      parentId: null,
      slug: 'pets',
      name: { en: 'Pets' },
      position: 1,
    },
    {
      id: 'l1',
      parentId: 'r2',
      slug: 'dry-dog-food',
      name: { en: 'Dry dog food' },
      position: 0,
    },
    {
      id: 'l2',
      parentId: 'gone',
      slug: 'dry-cat-food',
      name: { en: 'Dry cat food' },
      position: 0,
    },
  ]);
  assert.deepEqual(categoryGroups, [{ name: 'Pets', slugs: ['dry-dog-food'] }]);
});

test('a tree with no leaf at all is refused before a run can start on it', () => {
  assert.throws(
    () => categoryVocabulary(CATEGORY_TREE.filter((row) => !row.parentId)),
    /answered no leaf category/
  );
  assert.throws(() => categoryVocabulary(undefined), /no leaf category/);
});

test('the system prompt carries the rules, both vocabularies and the labels', () => {
  const prompt = buildSystemPrompt({
    ...categoryVocabulary(CATEGORY_TREE),
    units: ['LITER', 'UNIT'],
    brands: indexBrands(BRANDS),
    supermarkets: SUPERMARKETS,
  });
  assert.match(prompt, /## Category vocabulary/);
  assert.match(
    prompt,
    /- Eggs, milk, and butter: `eggs`, `milk`, `butter-and-margarine`/
  );
  assert.match(prompt, /- Other: `uncategorised`/);
  assert.match(prompt, /## Unit vocabulary/);
  assert.match(prompt, /- `LITER`/);
  assert.match(prompt, /## Known private labels/);
  assert.match(prompt, /`Hacendado` belongs to Mercadona/);
  // The six naming rules the validators enforce come from the markdown file.
  assert.match(prompt, /rule/i);
  // The registry itself is not in here, only the private labels of it. A brand
  // with no chain is a line the model is billed for on every row and does not
  // need: the library resolves the brand and the packet carries the answer.
  assert.doesNotMatch(prompt, /Pascual/);
});

test('the prompt names brandMatches and the range rule', () => {
  const template = loadPromptTemplate();
  assert.match(template, /entry\.brandMatches/);
  assert.match(template, /write its `label` as `item\.brand`/);
  // The single field is gone from the packet, so the prompt must not name it.
  assert.doesNotMatch(template, /brandMatch\b(?!es)/);
  assert.match(template, /BRAND_UNREGISTERED/);
  assert.match(template, /BRAND_DIFFERS_FROM_SOURCE/);
  // A range is never a brand, which is the defect the registry was built for.
  assert.match(template, /A range, a flavour or a claim is never a brand/);
});

test('the prompt says a printed brand can name several brands, chosen by the product (backend plan 0178)', () => {
  const template = loadPromptTemplate();
  assert.match(template, /`entry\.brandMatches` can hold several brands/);
  assert.match(template, /Choose by the product's type/);
  // The way out when the product does not say which, so the model is not left
  // guessing between two registered brands.
  assert.match(
    template,
    /If the product does not\s+tell you which, answer `REVIEW`/
  );
});

test('sourceBrands answers the key’s own brand, then each homonym the snapshot holds', () => {
  const brands = indexBrands([
    { id: 'b1', key: 'poseidon', label: 'Poseidon' },
    { id: 'b2', key: 'poseidonfood', label: 'Poseidon Food' },
    { id: 'b3', key: 'deborah', label: 'Deborah' },
    {
      id: 'b4',
      key: 'deborah48h',
      label: 'DEBORAH 48H',
      canonicalBrandId: 'b3',
    },
  ]);
  const labels = (entry) =>
    sourceBrands(brands, entry).map(({ brand, printedAs }) => [
      brand.label,
      printedAs,
    ]);

  assert.deepEqual(labels({ brand: 'Poseidón' }), [['Poseidon', null]]);
  assert.deepEqual(
    labels({
      brand: 'Poseidón',
      brandMatches: [
        { key: 'poseidonfood', label: 'Poseidon Food' },
        { key: 'poseidon', label: 'Poseidon' },
      ],
    }),
    [
      ['Poseidon', null],
      ['Poseidon Food', null],
    ]
  );
  // The printed spelling keeps `printedAs`, and a homonym never carries one.
  assert.deepEqual(
    labels({
      brand: 'DEBORAH 48H',
      brandMatches: [{ key: 'poseidonfood', label: 'Poseidon Food' }],
    }),
    [
      ['Deborah', 'DEBORAH 48H'],
      ['Poseidon Food', null],
    ]
  );
  // Nothing printed, nothing registered, a field of the wrong shape: no brand.
  assert.deepEqual(labels({ brand: null }), []);
  assert.deepEqual(labels({ brand: 'Otra', brandMatches: 'poseidon' }), []);
  assert.deepEqual(
    labels({ brand: 'Otra', brandMatches: [{ key: 'unknown' }, null] }),
    []
  );
  assert.deepEqual(labels(null), []);
});

test('the prompt names printedAs and what a linked spelling leaves behind', () => {
  const template = loadPromptTemplate();
  // A packet field the prompt does not name is a field the model ignores, so
  // the pair is pinned here as `brandMatches` itself is.
  assert.match(template, /`printedAs` on a brand of `entry\.brandMatches`/);
  assert.match(template, /BRAND_IS_LINKED/);
  // The half of the instruction that is not "write the label": what the
  // spelling adds stays in the name, which is what makes the second attempt
  // able to answer differently from the first.
  assert.match(template, /keep what the spelling adds/);
  assert.match(template, /48H/);
});

test('the decision schema takes its enums from the same two vocabularies', () => {
  const schema = buildDecisionSchema({
    categories: ['milk', 'oils'],
    units: ['LITER', 'UNIT'],
  });

  assert.deepEqual(schema.properties.decision.enum, [
    'LINK',
    'CREATE',
    'REVIEW',
  ]);
  // A category the catalog does not have cannot be answered at all, rather
  // than being described in prose and refused after the fact.
  // Neither vocabulary admits `null`: a required field whose type admits
  // `null` is satisfied by `null`, and the checker refuses both of them null.
  // A product with no printed size is sold by the piece, so its unit is UNIT
  // and only `unitSize` stays nullable.
  // A CREATE names one or more leaf slugs (backend plan 0166).
  const slugs = schema.properties.item.properties.categorySlugs;
  assert.equal(slugs.type, 'array');
  assert.equal(slugs.minItems, 1);
  assert.deepEqual(slugs.items.enum, ['milk', 'oils']);
  assert.deepEqual(schema.properties.item.properties.defaultUnit.enum, [
    'LITER',
    'UNIT',
  ]);
  assert.deepEqual(schema.properties.item.properties.unitSize.type, [
    'number',
    'null',
  ]);
  assert.deepEqual(schema.required, [
    'decision',
    'confidence',
    'issues',
    'reasoning',
  ]);
});

test('the decision schema leaves the semantics to the validators', () => {
  const schema = buildDecisionSchema({
    categories: ['milk'],
    units: ['UNIT'],
  });

  // The root stays the object it has always been, so an engine that reads no
  // `anyOf` is exactly as well off as it was before the alternatives existed.
  for (const field of ['itemId', 'itemRef', 'item']) {
    assert.ok(!schema.required.includes(field), field);
  }
  // The id a LINK names still has to be one of the candidates this row was
  // offered, and nothing expressible here can say so.
  assert.equal(JSON.stringify(schema).includes('candidate'), false);
});

// ---------------------------------------------------------------------------
// The four shapes a decision can take (plan 0003)
// ---------------------------------------------------------------------------

/**
 * The keywords the schema is allowed to use.
 *
 * This is the real constraint and not a stylistic one: the schema is converted
 * to a grammar by llama.cpp on the Ollama path, and that converter understands
 * a subset of JSON Schema. `if`/`then` is the obvious way to write a
 * discriminated shape and is not in the subset, which is why the alternatives
 * are an `anyOf`. Asserting the keyword set is how a later edit that reaches
 * for an unsupported one is caught here rather than by a run that quietly
 * stops constraining anything.
 */
const ALLOWED_KEYWORDS = new Set([
  'anyOf',
  'const',
  'enum',
  'items',
  'maxLength',
  'maximum',
  // llama.cpp turns an array's bounds into a repetition, and Anthropic's
  // structured outputs take a `minItems` of 0 or 1. The category list of a
  // CREATE is the one array bounded, at one (backend plan 0166).
  'minItems',
  'minimum',
  'properties',
  'required',
  'type',
]);

function keywordsOf(schema, found = new Set()) {
  if (!schema || typeof schema !== 'object') {
    return found;
  }
  if (Array.isArray(schema)) {
    for (const entry of schema) {
      keywordsOf(entry, found);
    }
    return found;
  }
  for (const [key, value] of Object.entries(schema)) {
    found.add(key);
    // Under `properties` the keys are field names rather than keywords.
    if (key === 'properties') {
      for (const child of Object.values(value ?? {})) {
        keywordsOf(child, found);
      }
      continue;
    }
    if (key === 'required' || key === 'enum') {
      continue;
    }
    keywordsOf(value, found);
  }
  return found;
}

/**
 * A validator for exactly the keywords above, and no more.
 *
 * Hand written rather than pulled from npm, because this library has no npm
 * dependencies and because the subset is the point: a validator that supported
 * more than the grammar converter does would pass documents the real run
 * cannot enforce.
 */
function validates(schema, value) {
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.some((alternative) => validates(alternative, value));
  }
  if ('const' in schema) {
    return value === schema.const;
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.includes(value);
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const actual =
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : typeof value === 'number'
          ? 'number'
          : typeof value;
  if (schema.type !== undefined && !types.includes(actual)) {
    return false;
  }
  if (actual === 'string' && typeof schema.maxLength === 'number') {
    return value.length <= schema.maxLength;
  }
  if (actual === 'array') {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return false;
    }
    return (
      !schema.items || value.every((entry) => validates(schema.items, entry))
    );
  }
  if (actual !== 'object') {
    return true;
  }
  for (const field of schema.required ?? []) {
    if (!(field in value)) {
      return false;
    }
  }
  for (const [field, child] of Object.entries(schema.properties ?? {})) {
    if (field in value && !validates(child, value[field])) {
      return false;
    }
  }
  return true;
}

const SCHEMA = buildDecisionSchema({
  categories: ['milk', 'plant-based-drinks-and-horchata'],
  units: ['LITER', 'UNIT'],
});

const CREATE = {
  decision: 'CREATE',
  item: {
    nameEs: 'Leche entera',
    nameEn: 'Whole milk',
    brand: 'Hacendado',
    unitSize: 1,
    defaultUnit: 'LITER',
    categorySlugs: ['milk'],
    ean: null,
  },
  confidence: 0.95,
  issues: [],
  reasoning: 'Rule 1: no candidate is the same format.',
};

test('the schema uses only keywords the grammar converter understands', () => {
  const used = [...keywordsOf(SCHEMA)].filter(
    (keyword) => !ALLOWED_KEYWORDS.has(keyword)
  );
  assert.deepEqual(used, []);
});

test('every decision the checker accepts is a decision the schema allows', () => {
  assert.equal(validates(SCHEMA, CREATE), true);
  assert.equal(
    validates(SCHEMA, {
      decision: 'LINK',
      itemId: 'i1',
      confidence: 0.97,
      issues: [],
      reasoning: 'Rule 1: same brand, same format.',
    }),
    true
  );
  assert.equal(
    validates(SCHEMA, {
      decision: 'LINK',
      itemRef: 'ref-e1',
      confidence: 0.97,
      issues: [],
      reasoning: 'Rule 1: the product this run created two rows ago.',
    }),
    true
  );
  assert.equal(
    validates(SCHEMA, {
      decision: 'REVIEW',
      confidence: 0.5,
      issues: [{ code: 'FORMAT_UNKNOWN', detail: 'No size anywhere.' }],
      reasoning: 'Rule 1 cannot be tested.',
    }),
    true
  );
});

test('a CREATE carrying no item is not a document the schema allows', () => {
  // This is the whole of plan 0003's largest lever. The schema used to type
  // `item` as `["object", "null"]` and leave it optional, so a CREATE with a
  // null item was a legal token stream, and the decider refused it one request
  // later as `a CREATE needs an "item" object`.
  assert.equal(validates(SCHEMA, { ...CREATE, item: null }), false);
  const { item, ...withoutItem } = CREATE;
  assert.ok(item);
  assert.equal(validates(SCHEMA, withoutItem), false);

  // The fields the checker refuses a CREATE without are required here too,
  // for the same reason and at the same cost. `nameEn` is one of them since
  // backend plan 0184.
  for (const field of ['nameEs', 'nameEn', 'categorySlugs', 'defaultUnit']) {
    const stripped = { ...CREATE.item };
    delete stripped[field];
    assert.equal(
      validates(SCHEMA, { ...CREATE, item: stripped }),
      false,
      field
    );
  }
});

test('a CREATE names one or more leaf slugs, and nothing else', () => {
  const withSlugs = (categorySlugs) => ({
    ...CREATE,
    item: { ...CREATE.item, categorySlugs },
  });
  assert.equal(
    validates(SCHEMA, withSlugs(['milk', 'plant-based-drinks-and-horchata'])),
    true
  );
  assert.equal(validates(SCHEMA, withSlugs([])), false);
  assert.equal(validates(SCHEMA, withSlugs('milk')), false);
  assert.equal(validates(SCHEMA, withSlugs(['DAIRY'])), false);
});

test('a half filled item is refused by the loose root, with no alternation', () => {
  // The claude engine never sees the alternatives: the Messages API refuses an
  // `anyOf` at the top level of a tool schema, so `claude-cli.mjs` strips it.
  // The loose root is therefore the whole of what holds sonnet to a shape, and
  // 26 of 80 SuperCash rows were re-asked for `a CREATE needs
  // "item.defaultUnit"` before it required anything.
  const { anyOf, ...root } = SCHEMA;
  assert.ok(anyOf);

  assert.equal(validates(root, CREATE), true);
  for (const field of ['nameEs', 'nameEn', 'categorySlugs', 'defaultUnit']) {
    const stripped = { ...CREATE.item };
    delete stripped[field];
    assert.equal(validates(root, { ...CREATE, item: stripped }), false, field);
  }

  // `item` stays nullable at the root, because the root describes a LINK and a
  // REVIEW too and neither carries one. `required` applies to an object, so a
  // null item is left alone.
  assert.equal(
    validates(root, {
      decision: 'REVIEW',
      item: null,
      confidence: 0.5,
      issues: [],
      reasoning: 'Rule 1 cannot be tested.',
    }),
    true
  );

  // Required and nullable is not required. Sonnet low answered
  // `unitSize: null, defaultUnit: null` on 15 of 80 sizeless SuperCash rows
  // while the unit was required but nullable, and every one was re-asked.
  // The loose root refuses a null unit, and a null size stays allowed.
  assert.equal(
    validates(root, { ...CREATE, item: { ...CREATE.item, defaultUnit: null } }),
    false
  );
  assert.equal(
    validates(root, { ...CREATE, item: { ...CREATE.item, unitSize: null } }),
    true
  );

  // The two halves agree by construction: every alternative that carries an
  // item requires the same three fields and types them the same way.
  for (const alternative of anyOf) {
    const item = alternative.properties.item;
    if (item) {
      assert.deepEqual(item.required, SCHEMA.properties.item.required);
      assert.deepEqual(item.properties, SCHEMA.properties.item.properties);
      assert.equal(item.type, 'object');
    }
  }
});

test('a LINK naming no target is not a document the schema allows', () => {
  const link = {
    decision: 'LINK',
    confidence: 0.97,
    issues: [],
    reasoning: 'Rule 1.',
  };
  assert.equal(validates(SCHEMA, link), false);
  assert.equal(validates(SCHEMA, { ...link, itemId: null }), false);
  assert.equal(validates(SCHEMA, { ...link, itemRef: null }), false);
});

test('the schema caps the two fields that are billed on every row', () => {
  assert.equal(SCHEMA.properties.reasoning.maxLength, REASONING_MAX);
  assert.equal(
    SCHEMA.properties.issues.items.properties.detail.maxLength,
    ISSUE_DETAIL_MAX
  );
  assert.equal(
    validates(SCHEMA, { ...CREATE, reasoning: 'x'.repeat(REASONING_MAX + 1) }),
    false
  );
  assert.equal(
    validates(SCHEMA, {
      ...CREATE,
      issues: [{ code: 'X', detail: 'y'.repeat(ISSUE_DETAIL_MAX + 1) }],
    }),
    false
  );
});

// ---------------------------------------------------------------------------
// Plan 0006
// ---------------------------------------------------------------------------

test('capSearchText cuts at the last word boundary within 120 characters', () => {
  assert.equal(SEARCH_TEXT_MAX, 120);
  assert.equal(capSearchText('leche entera 1 l'), 'leche entera 1 l');

  const words = Array.from({ length: 40 }, (_, i) => `palabra${i}`).join(' ');
  const cut = capSearchText(words);
  assert.ok(cut.length <= 120, `${cut.length} characters`);
  // Whole words only: the cut is a prefix of the text that ends on a word.
  assert.ok(words.startsWith(cut));
  assert.equal(words[cut.length], ' ');

  // Exactly the cap is left alone, and a boundary right after it is used.
  const exact = `${'a'.repeat(59)} ${'b'.repeat(60)}`;
  assert.equal(capSearchText(exact), exact);
  assert.equal(capSearchText(`${exact} c`), exact);

  // One word longer than the cap has no boundary and is cut where it falls.
  assert.equal(capSearchText('x'.repeat(300)), 'x'.repeat(120));
  assert.equal(capSearchText(null), '');
});

test('printedUnit reads the unit a sizeFormat ends in', () => {
  assert.deepEqual(printedUnit('kg'), { unit: 'KILOGRAM', factor: 1 });
  assert.deepEqual(printedUnit('420 g'), { unit: 'GRAM', factor: 1 });
  assert.deepEqual(printedUnit('6x200ml'), { unit: 'MILLILITER', factor: 1 });
  assert.deepEqual(printedUnit('33 cl'), { unit: 'MILLILITER', factor: 10 });
  assert.deepEqual(printedUnit('1 L'), { unit: 'LITER', factor: 1 });
  assert.deepEqual(printedUnit('ud'), { unit: 'UNIT', factor: 1 });
  assert.deepEqual(printedUnit('KILOGRAM'), { unit: 'KILOGRAM', factor: 1 });
  assert.equal(printedUnit('m'), null);
  assert.equal(printedUnit('Paquete'), null);
  assert.equal(printedUnit(null), null);
});

test('every catalog unit has a base, and 420 g is 0.42 kg', () => {
  for (const unit of loadUnits()) {
    assert.ok(UNIT_BASES[unit], `${unit} has no base`);
  }
  const grams = toBaseSize(420, 'GRAM');
  const kilos = toBaseSize(0.42, 'KILOGRAM');
  assert.deepEqual(grams, { family: 'weight', value: 420 });
  assert.ok(sameBaseSize(grams, kilos));
  assert.ok(!sameBaseSize(grams, toBaseSize(0.5, 'KILOGRAM')));
  assert.ok(!sameBaseSize(toBaseSize(1, 'LITER'), toBaseSize(1000, 'GRAM')));
  // A product of doubles that is not exactly the number it reads as.
  assert.ok(
    sameBaseSize(toBaseSize(0.29, 'LITER', 1), toBaseSize(290, 'MILLILITER'))
  );
  assert.equal(toBaseSize(1, 'METER'), null);
  assert.equal(toBaseSize(null, 'GRAM'), null);
});

test('the pack count bounds are the ones the gateway enforces (backend plan 0177)', () => {
  // Read from the committed OpenAPI document, which is generated from the
  // contracts, so the copy in `rules.mjs` cannot drift from them unnoticed.
  const doc = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../../apps/luna-shopper-backend/gateway/docs/openapi.json',
        import.meta.url
      ),
      'utf8'
    )
  );
  const packCount =
    doc.components.schemas['harvest.SourceCatalogEntryView'].properties
      .packCount;
  assert.equal(packCount.minimum, PACK_COUNT_MIN);
  assert.equal(packCount.maximum, PACK_COUNT_MAX);
});

test('the decision schema lets a CREATE state a pack count, and does not require one', () => {
  const schema = buildDecisionSchema({ categories: ['milk'], units: ['UNIT'] });
  const create = schema.anyOf.find(
    (shape) => shape.properties.decision.const === 'CREATE'
  );
  for (const item of [schema.properties.item, create.properties.item]) {
    assert.deepEqual(item.properties.packCount, {
      type: ['integer', 'null'],
      minimum: PACK_COUNT_MIN,
      maximum: PACK_COUNT_MAX,
    });
    assert.equal(item.required.includes('packCount'), false);
  }
});

test('the prompt names the fields backend plan 0177 added', () => {
  const template = loadPromptTemplate();
  assert.match(template, /entry\.sizeUnit/);
  assert.match(template, /entry\.packCount/);
  assert.match(template, /item\.packCount/);
  assert.match(template, /candidate of 160 g with `packCount` 16/);
});

/** A file of the workspace, read as text, from this directory. */
function workspaceText(path) {
  return readFileSync(
    new URL(`../../../../../../${path}`, import.meta.url),
    'utf8'
  );
}

test('the piece count bounds are the contract constants (plan 0007)', () => {
  const messages = workspaceText(
    'libs/luna-shopper/contracts/src/lib/messages/catalog.messages.ts'
  );
  const constant = (name) =>
    Number(new RegExp(`export const ${name} = (\\d+);`).exec(messages)?.[1]);
  assert.equal(constant('PIECE_COUNT_MIN'), PIECE_COUNT_MIN);
  assert.equal(constant('PIECE_COUNT_MAX'), PIECE_COUNT_MAX);
  // And the route a decision is sent through bounds it the same way.
  const doc = JSON.parse(
    workspaceText('apps/luna-shopper-backend/gateway/docs/openapi.json')
  );
  const pieceCount =
    doc.components.schemas.CreateItemFromEntryDto.properties.pieceCount;
  assert.equal(pieceCount.minimum, PIECE_COUNT_MIN);
  assert.equal(pieceCount.maximum, PIECE_COUNT_MAX);
});

test('the decision schema lets a CREATE state a piece count, bounded, and does not require one', () => {
  const schema = buildDecisionSchema({ categories: ['milk'], units: ['UNIT'] });
  const create = schema.anyOf.find(
    (shape) => shape.properties.decision.const === 'CREATE'
  );
  for (const item of [schema.properties.item, create.properties.item]) {
    assert.deepEqual(item.properties.pieceCount, {
      type: ['integer', 'null'],
      minimum: PIECE_COUNT_MIN,
      maximum: PIECE_COUNT_MAX,
    });
    assert.equal(item.required.includes('pieceCount'), false);
  }
});

test('the wash words are the ones the contracts read as no size (plan 0007)', () => {
  const source = workspaceText(
    'libs/luna-shopper/contracts/src/lib/units/source-size.ts'
  );
  const body = /const PRINTED_BRAND_CLAIMS[^=]*= new Set\(\[([^\]]*)\]\)/.exec(
    source
  )?.[1];
  assert.ok(body, 'source-size.ts holds PRINTED_BRAND_CLAIMS');
  const words = [...body.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual([...WASH_WORDS].sort(), words.sort());
});

test('isWashFormat reads the last word of a printed format', () => {
  for (const format of [
    '40 lavados',
    '2x40 lavados',
    '44 Lavados.',
    '1 lavado',
  ]) {
    assert.equal(isWashFormat(format), true, format);
  }
  for (const format of [
    '40 lavados 2 l',
    '2 l',
    'lavado a mano 500 g',
    null,
    '',
  ]) {
    assert.equal(isWashFormat(format), false, String(format));
  }
});

test('the prompt names the piece count, the wash rule and both new codes (plan 0007)', () => {
  const template = loadPromptTemplate();
  assert.match(template, /item\.pieceCount/);
  assert.match(template, /`pieceCount`/);
  assert.match(template, /PIECE_COUNT_NOT_ALLOWED/);
  assert.match(template, /WASH_AS_SIZE/);
  assert.match(template, /A wash is never the size/);
  assert.match(template, /`2x40 lavados` is not a pack of 2/);
  assert.match(template, /candidate of 35 g with `pieceCount` 50/);
  // The four rows of backend plan 0278.
  assert.match(template, /A tray of 4 burgers/);
  assert.match(template, /A bag of 50 candies/);
  assert.match(template, /2 bags of 35 g holding 100 candies/);
  assert.match(template, /6 cartons of 1 L/);
  // A count the model can place is no forced review.
  assert.match(
    template,
    /a bag of candies is a `CREATE` with a\s+`pieceCount`, not a `REVIEW`/
  );
  // The old meaning of the pack count is gone.
  assert.doesNotMatch(template, /number of pieces in the pack/);
  assert.doesNotMatch(template, /If the entry states\s+the number of pieces/);
});

test('suggestBrandLabel keeps a mixed case spelling and title cases capitals', () => {
  assert.equal(suggestBrandLabel(['HACENDADO', 'Hacendado']), 'Hacendado');
  assert.equal(suggestBrandLabel(['EL POZO']), 'El Pozo');
  assert.equal(suggestBrandLabel(['DEBORAH 48H']), 'Deborah 48H');
  assert.equal(suggestBrandLabel(['ColaCao', 'COLACAO']), 'ColaCao');
  assert.equal(suggestBrandLabel([]), null);
});

test('the prompt names the fields and codes plan 0006 added', () => {
  const template = loadPromptTemplate();
  assert.match(template, /entry\.sharedEan/);
  assert.match(template, /SHARED_EAN/);
  assert.match(template, /LINK_TARGET_NOT_SHOWN/);
  assert.match(template, /LINK_TARGET_MISSING/);
  assert.match(template, /420 g and 0\.42 kg are one format/);
});

// ---------------------------------------------------------------------------
// Base units (backend plan 0183)
// ---------------------------------------------------------------------------

test('toBaseUnit states a size in grams, millilitres or a count', () => {
  // The same table `source-size.spec.ts` holds the contracts function to.
  for (const [size, unit, unitSize, base] of [
    [0.25, 'KILOGRAM', 250, 'GRAM'],
    [1.5, 'LITER', 1500, 'MILLILITER'],
    [0.4636, 'KILOGRAM', 463.6, 'GRAM'],
    [500, 'GRAM', 500, 'GRAM'],
    [330, 'MILLILITER', 330, 'MILLILITER'],
    [16, 'UNIT', 16, 'UNIT'],
    [6, 'PACK', 6, 'UNIT'],
    [null, 'KILOGRAM', null, 'KILOGRAM'],
    [null, 'LITER', null, 'MILLILITER'],
    [undefined, 'PACK', null, 'UNIT'],
  ]) {
    assert.deepEqual(toBaseUnit(size, unit), { unitSize, unit: base });
  }
});

test('toBaseUnit answers a unit it does not know as it came', () => {
  assert.deepEqual(toBaseUnit(2, 'BOTTLE'), { unitSize: 2, unit: 'BOTTLE' });
});

test('the prompt names the base unit rule, its code, and what is not a size', () => {
  const template = loadPromptTemplate();
  assert.match(template, /NOT_A_BASE_UNIT/);
  assert.match(template, /Never write `LITER` or `PACK`/);
  assert.match(template, /0\.25 kg is 250 `GRAM`/);
  assert.match(template, /1\.5 l is 1500 `MILLILITER`/);
  // A product sold by weight is the one thing a kilogram is still written for.
  assert.match(template, /`KILOGRAM` is only for a product sold by weight/);
  // The capacity of a container is how big the object is, never its size.
  assert.match(template, /A dimension or a capacity is never the size/);
  assert.match(template, /a bottle sold empty/);
});

// ---------------------------------------------------------------------------
// What a created product must carry (backend plan 0184)
// ---------------------------------------------------------------------------

test('the readGtin copy answers every pair the contracts cases pin', () => {
  // The contracts function is TypeScript and this library is plain `.mjs` with
  // no build step, so the two are held together by this file rather than by an
  // import. A pair added on the backend side fails here until the copy agrees.
  const cases = JSON.parse(
    readFileSync(
      new URL(
        '../../../../contracts/src/lib/barcodes/gtin.cases.json',
        import.meta.url
      ),
      'utf8'
    )
  );
  assert.ok(cases.length > 0);
  for (const [text, reading] of cases) {
    assert.deepEqual(
      readGtin(text),
      reading,
      `readGtin(${JSON.stringify(text)})`
    );
  }
  assert.deepEqual(readGtin(undefined), { kind: 'INVALID', reason: 'EMPTY' });
});

test('productGtin answers a real barcode and nothing else', () => {
  assert.equal(productGtin(' 4006381333931 '), '4006381333931');
  assert.equal(productGtin('96385074'), '96385074');
  assert.equal(productGtin('2204500000000'), null);
  assert.equal(productGtin('84100100012'), null);
  assert.equal(productGtin(null), null);
});

test('endsInPack reads the last word, whatever follows it', () => {
  for (const name of [
    'Cerveza pack',
    'Cerveza PACK',
    'Cerveza (pack)',
    'pack',
  ]) {
    assert.equal(endsInPack(name), true, name);
  }
  for (const name of [
    'Backpack',
    'Pack de cervezas',
    'Cerveza packs',
    '',
    null,
  ]) {
    assert.equal(endsInPack(name), false, String(name));
  }
});

test('the schema types nameEn as a string that is never null', () => {
  // Required and nullable is not required: a `null` satisfies it, and the
  // checker refuses a CREATE whose nameEn is null.
  const nulled = { ...CREATE, item: { ...CREATE.item, nameEn: null } };
  assert.equal(validates(SCHEMA, nulled), false);
  const { anyOf, ...root } = SCHEMA;
  assert.ok(anyOf);
  assert.equal(validates(root, nulled), false);
});

test('the prompt says nameEn is always written and that a name never says pack', () => {
  const template = loadPromptTemplate();
  assert.match(template, /`item\.nameEn` is\s+always written/);
  assert.match(template, /stay as printed in both languages/);
  assert.match(template, /NAME_EN_MISSING/);
  assert.match(template, /A name never says `pack`/);
  assert.match(template, /The pack count carries it/);
  // The old permission to answer null is gone.
  assert.doesNotMatch(template, /else null\.\n- `item\.brand`/);
  assert.doesNotMatch(template, /when you are confident of the translation/);
});

// ---------------------------------------------------------------------------
// A product has more than one barcode (backend plan 0185)
// ---------------------------------------------------------------------------

test('barcodesOf lists every barcode of a product, the first one leading', () => {
  assert.deepEqual(
    barcodesOf({ ean: '8402001002083', eans: ['8402001002083', '96385074'] }),
    ['8402001002083', '96385074']
  );
  // A view that lists no `eans` answers the one barcode it has.
  assert.deepEqual(barcodesOf({ ean: '96385074' }), ['96385074']);
  assert.deepEqual(barcodesOf({ ean: null, eans: [] }), []);
  assert.deepEqual(barcodesOf(null), []);
  // An old in-store code on `ean` that is in no list is still a code the
  // product carries, so a row printing it is not told the product lacks it.
  assert.deepEqual(barcodesOf({ ean: '2204500000000', eans: ['96385074'] }), [
    '96385074',
    '2204500000000',
  ]);
});

test('the prompt says a product can hold several barcodes, and what EAN_CONFLICT now means', () => {
  const template = loadPromptTemplate();
  assert.match(
    template,
    /A candidate's `eans` lists every barcode the product holds/
  );
  assert.match(
    template,
    /A different\s+barcode alone does not make a second product/
  );
  assert.match(
    template,
    /`EAN_CONFLICT`: a `LINK` onto a product while another product holds the entry's barcode/
  );
  // The old rule, that a different barcode is a conflict by itself, is gone.
  assert.doesNotMatch(
    template,
    /a `LINK` onto a product carrying a different barcode/
  );
});

test('the prompt says what every shelf of an entry is, and that none is a category of ours (backend plan 0268)', () => {
  const template = loadPromptTemplate();
  assert.match(
    template,
    /`entry\.categoryPaths` lists every shelf the chain files the product under/
  );
  assert.match(template, /never a category of ours/);
});

test('the prompt says a weight range printed beside a price is for a person to check (owner decision 144)', () => {
  const template = loadPromptTemplate();
  // A packet field the prompt does not name is a field the model ignores, so
  // the paragraph is pinned here as `brandMatches` itself is.
  assert.match(template, /`entry\.extra\.priceBasisToReview`, when present/);
  assert.match(
    template,
    /The range is not the format of the product and not the weight\s+of one piece/
  );
  assert.match(
    template,
    /Answer\s+`REVIEW`, so a person checks what the price is/
  );
});
