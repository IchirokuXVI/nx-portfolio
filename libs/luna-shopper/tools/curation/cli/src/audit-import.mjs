/**
 * The change file of release task 0010 (backend plan 0284, section 2).
 *
 * `--build-audit-import` reads the catalog audit of 2026-10-27 (its
 * proposals), the owner's review of 2026-11-03, the recheck of 2026-12-04
 * against production, and an owner decisions file written once by hand. It
 * writes one JSON lines file that the harvester's `audit-import.js` reads on
 * each cluster, and prints a summary of counts. It reads files only and makes
 * no request.
 *
 * Every proposal lands in exactly one group of `GROUP`, in the order
 * `groupOf` checks them. Only four groups reach the file: `edit`, `brand
 * edit` (an edit whose brand the file registers first), `split` and `merge`.
 * The rest are counted, never written.
 *
 * Zero npm dependencies, as every file of the CLI.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { brandKey } from '../../suggestions/src/rules.mjs';

export const AUDIT_IMPORT_KIND = 'catalog-audit-import';
export const AUDIT_DATE = '2026-10-27';

/** What happens to one proposal (plan 0284, section 1). */
export const GROUP = Object.freeze({
  EDIT: 'edit',
  BRAND_EDIT: 'brand edit',
  SPLIT: 'split',
  MERGE: 'merge',
  EXCLUDED: 'excluded by the owner',
  WEIGHT: 'applied by task 0006',
  APPLIED: 'already on production',
  UNVERIFIED: 'unverified, held',
  CONFLICT: 'two values for one field, held',
  BROKEN: 'one name for several rows, held',
  OWNER_HELD: 'held by the owner',
  PER_PIECE: 'a size per piece beside a pack count, held',
  NOTHING: 'nothing to write',
});

/** The flags of the review that keep a proposal out (section 1). */
const EXCLUDING_FLAGS = new Set(['drop', 'wrong', 'leave']);

/** The fields of a proposal's `change` that an edit carries. */
const NAME_HALVES = { nameEs: 'es', nameEn: 'en' };

/** A uuid, which is all a product id may be. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Reading the inputs
// ---------------------------------------------------------------------------

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${what} at ${path}: ${error.message}`);
  }
}

/** The proposals of a file that holds a list, or `{ proposals: [...] }`. */
function proposalList(value, what) {
  const list = Array.isArray(value) ? value : value?.proposals;
  if (!Array.isArray(list)) {
    throw new Error(`${what} holds no list of proposals.`);
  }
  return list;
}

/** Reads the four inputs from disk. */
export function readAuditInputs({ proposals, review, recheck, owner }) {
  return {
    proposals: proposalList(readJson(proposals, 'the proposals'), 'proposals'),
    review: proposalList(readJson(review, 'the review'), 'the review'),
    recheck: recheck
      ? proposalList(readJson(recheck, 'the recheck'), 'the recheck')
      : [],
    owner: readJson(owner, 'the owner decisions'),
  };
}

// ---------------------------------------------------------------------------
// Values (section 2.2)
// ---------------------------------------------------------------------------

/** A trimmed text, or null when it holds nothing. */
function text(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** The audit's brand label as catalog stores it: `(none)` is no brand. */
export function brandValue(value) {
  const label = text(value);
  return label === null || label === '(none)' ? null : label;
}

/** A pack count as the route takes it: 0 and 1 are no pack (section 2.2). */
export function packValue(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const number = Number(value);
  return number <= 1 ? null : number;
}

/** Whether two values of one field are one value, as catalog compares them. */
export function sameField(field, a, b) {
  switch (field) {
    case 'name':
      return text(a?.es) === text(b?.es) && text(a?.en) === text(b?.en);
    case 'brand':
      return brandKey(a) === brandKey(b);
    case 'categories':
      return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
    default:
      return (a ?? null) === (b ?? null);
  }
}

/** What the audit read of one row, in the fields of an edit. */
export function rowState(row) {
  return {
    name: { es: text(row.nameEs), en: text(row.nameEn) },
    brand: brandValue(row.brand),
    unitSize: row.size ?? null,
    defaultUnit: row.unit ?? null,
    packCount: packValue(row.pack),
    categories: [...(row.categories ?? [])],
  };
}

/**
 * The base unit rules (plan 0237, section 2.3): a `LITER` becomes
 * `MILLILITER` times 1,000, a sized `KILOGRAM` becomes `GRAM` times 1,000,
 * and a `KILOGRAM` with no size in the proposal drops the row's size. Answers
 * the converted unit and size, and which rule applied.
 */
export function baseUnit(unit, size) {
  if (unit === 'LITER') {
    return {
      unit: 'MILLILITER',
      size: size === null ? null : size * 1000,
      rule: 'liter',
    };
  }
  if (unit === 'KILOGRAM' && size !== null) {
    return { unit: 'GRAM', size: size * 1000, rule: 'kilogram' };
  }
  return { unit, size, rule: null };
}

/**
 * The fields one proposal sets on one of its rows, as `to` values. A name
 * goes to the first row only (section 2.2, the trap the review found); a
 * change of one half takes the other from the row (R17).
 */
export function proposalFields(change, row, rowIndex, counters = {}) {
  const fields = {};
  const halves = Object.keys(NAME_HALVES).filter((key) => key in change);
  if (halves.length > 0 && rowIndex === 0) {
    const name = { es: text(row.nameEs), en: text(row.nameEn) };
    for (const key of halves) {
      name[NAME_HALVES[key]] = text(change[key]);
    }
    if (name.es === null || name.en === null) {
      throw new Error('A name of the file would have an empty half.');
    }
    fields.name = name;
  }
  if ('brand' in change) {
    fields.brand = brandValue(change.brand);
  }
  if ('categories' in change) {
    fields.categories = [...change.categories];
  }
  if ('pack' in change) {
    fields.packCount = packValue(change.pack);
  }
  if ('size' in change || 'unit' in change) {
    const unit = 'unit' in change ? change.unit : row.unit;
    let size = 'size' in change ? change.size : row.size;
    if (unit === 'KILOGRAM' && !('size' in change)) {
      size = null;
    }
    const converted = baseUnit(unit, size ?? null);
    if (converted.rule) {
      counters[converted.rule] = (counters[converted.rule] ?? 0) + 1;
    }
    if ('unit' in change || converted.unit !== row.unit) {
      fields.defaultUnit = converted.unit;
    }
    if ('size' in change || converted.size !== (row.size ?? null)) {
      fields.unitSize = converted.size;
    }
  }
  return fields;
}

/**
 * Whether a size change is the misreading the audit's own report strips: a
 * size per piece beside the pack count every row already holds, where the
 * stored size is the content of the whole pack (plan 0162). The report
 * stripped it only when the proposal named the pack too.
 */
export function perPieceSize(change, rows) {
  if (change.size === null || change.size === undefined || 'pack' in change) {
    return false;
  }
  return rows.every(
    (row) =>
      row.size !== null &&
      row.pack !== null &&
      row.pack > 1 &&
      Math.abs(row.size - change.size * row.pack) <= row.size * 0.02
  );
}

/**
 * A change with the size per piece taken out, as the audit's report takes it
 * out: the size, and the unit when every row holds that unit already. The
 * rest of the change (a rename, say) stays.
 */
export function withoutPerPieceSize(change, rows) {
  const rest = { ...change };
  delete rest.size;
  if ('unit' in rest && rows.every((row) => row.unit === rest.unit)) {
    delete rest.unit;
  }
  return rest;
}

/** The change an edit carries for one proposal: the owner's, or the stored one. */
export function changeOf(proposal, owner) {
  const word = owner.proposals?.[String(proposal.fid)];
  if (word?.change) {
    return word.change;
  }
  const change = proposal.change ?? {};
  return perPieceSize(change, proposal.rows)
    ? withoutPerPieceSize(change, proposal.rows)
    : change;
}

// ---------------------------------------------------------------------------
// Groups (section 1)
// ---------------------------------------------------------------------------

/** The owner's word on one proposal, or null. */
function ownerOn(owner, fid) {
  return owner.proposals?.[String(fid)] ?? null;
}

/** The merge of the owner file that names a proposal, or null. */
function mergeOf(owner, fid) {
  return (owner.merges ?? []).find((m) => m.proposals?.includes(fid)) ?? null;
}

/**
 * The group of one proposal. The owner file comes first: a proposal it names
 * overrides its flags (section 2.1). Then the flags, the recheck, the verdict
 * and the kind.
 */
export function groupOf(proposal, { flags, status, owner }) {
  const word = ownerOn(owner, proposal.fid);
  if (mergeOf(owner, proposal.fid)) {
    return GROUP.MERGE;
  }
  if (word?.exclude) {
    return GROUP.EXCLUDED;
  }
  if (word?.hold) {
    return GROUP.OWNER_HELD;
  }
  if (word?.change) {
    return GROUP.EDIT;
  }
  if (flags.some((flag) => EXCLUDING_FLAGS.has(flag))) {
    return GROUP.EXCLUDED;
  }
  if (flags.includes('weight')) {
    return GROUP.WEIGHT;
  }
  if (status === 'ALREADY_APPLIED') {
    return GROUP.APPLIED;
  }
  if (flags.includes('broken')) {
    return GROUP.BROKEN;
  }
  if (flags.includes('conflict')) {
    return GROUP.CONFLICT;
  }
  if (proposal.verdict === 'UNVERIFIED') {
    return GROUP.UNVERIFIED;
  }
  if (proposal.kind === 'SPLIT') {
    return GROUP.SPLIT;
  }
  if (proposal.kind === 'DUPLICATE') {
    // A duplicate the owner did not name as a merge is not settled.
    throw new Error(
      `Proposal ${proposal.fid} is a duplicate that the owner decisions file does not settle.`
    );
  }
  const change = proposal.change ?? {};
  if (
    perPieceSize(change, proposal.rows) &&
    Object.keys(withoutPerPieceSize(change, proposal.rows)).length === 0
  ) {
    return GROUP.PER_PIECE;
  }
  return GROUP.EDIT;
}

// ---------------------------------------------------------------------------
// The build (sections 2.2 and 2.3)
// ---------------------------------------------------------------------------

function identityOf(state) {
  return { name: { ...state.name }, brand: state.brand };
}

/** The key two products may not share once the file is applied (A6). */
function endKey(state) {
  return [
    brandKey(state.brand) ?? '',
    (state.name.es ?? '').toLowerCase(),
    state.unitSize ?? '',
    state.defaultUnit ?? '',
    state.packCount ?? '',
  ].join('|');
}

/**
 * Builds the change file. Pure: the inputs as read, and the time to stamp.
 *
 * Answers `{ lines, summary }`, where `lines` are the objects of the file in
 * order (the header first) and `summary` holds the counts.
 */
export function buildAuditImport({
  proposals,
  review,
  recheck = [],
  owner,
  items = null,
  builtAt = new Date().toISOString(),
}) {
  const flagsOf = new Map(
    review.map((p) => [p.fid, p.review?.flags ?? p.flags ?? []])
  );
  const statusOf = new Map(recheck.map((p) => [p.fid, p.status]));
  const groups = new Map();
  const counters = {};
  const placed = new Map();

  for (const proposal of proposals) {
    const group = groupOf(proposal, {
      flags: flagsOf.get(proposal.fid) ?? [],
      status: statusOf.get(proposal.fid) ?? null,
      owner,
    });
    placed.set(proposal.fid, group);
    groups.set(group, [...(groups.get(group) ?? []), proposal]);
  }

  // Edits, folded per product (plan 0237, section 2.5).
  const products = new Map();
  for (const proposal of groups.get(GROUP.EDIT) ?? []) {
    const change = changeOf(proposal, owner);
    if (change !== proposal.change && !ownerOn(owner, proposal.fid)?.change) {
      counters.perPiece = (counters.perPiece ?? 0) + 1;
    }
    proposal.rows.forEach((row, index) => {
      const fields = proposalFields(change, row, index, counters);
      if (!UUID.test(row.id)) {
        throw new Error(`Proposal ${proposal.fid} names a row with no id.`);
      }
      const entry = products.get(row.id) ?? {
        itemId: row.id,
        from: rowState(row),
        to: {},
        proposals: [],
      };
      for (const [field, value] of Object.entries(fields)) {
        if (field in entry.to && !sameField(field, entry.to[field], value)) {
          throw new Error(
            `Two proposals of the file give one field of one product two values (proposals ${entry.proposals.join(', ')} and ${proposal.fid}). The owner decisions file has to settle them.`
          );
        }
        entry.to[field] = value;
      }
      if (!entry.proposals.includes(proposal.fid)) {
        entry.proposals.push(proposal.fid);
      }
      products.set(row.id, entry);
    });
  }

  const brandLines = (owner.brands ?? []).map((brand) => ({
    op: 'brand',
    label: brand.label,
    canonicalLabel: brand.canonicalLabel ?? null,
  }));
  const registered = new Set(brandLines.map((b) => brandKey(b.label)));

  const editLines = [];
  let nothing = 0;
  for (const entry of products.values()) {
    const fields = {};
    for (const [field, to] of Object.entries(entry.to)) {
      const from = entry.from[field];
      if (!sameField(field, from, to)) {
        fields[field] = { from, to };
      }
    }
    if (Object.keys(fields).length === 0) {
      nothing += 1;
      continue;
    }
    editLines.push({
      op: 'edit',
      itemId: entry.itemId,
      fields,
      identity: identityOf(entry.from),
      proposals: entry.proposals,
    });
  }
  // A proposal whose every product ends with nothing to write.
  const editProposals = new Set(editLines.flatMap((l) => l.proposals));
  for (const proposal of groups.get(GROUP.EDIT) ?? []) {
    if (!editProposals.has(proposal.fid)) {
      placed.set(proposal.fid, GROUP.NOTHING);
    }
  }
  // An edit that needs a brand: the review flagged its brand as missing from
  // the registry, or the brand it writes is one this file registers.
  for (const proposal of groups.get(GROUP.EDIT) ?? []) {
    if (!editProposals.has(proposal.fid)) {
      continue;
    }
    const to = brandValue(changeOf(proposal, owner).brand);
    if (
      (flagsOf.get(proposal.fid) ?? []).includes('brand') ||
      (to !== null && registered.has(brandKey(to)))
    ) {
      placed.set(proposal.fid, GROUP.BRAND_EDIT);
    }
  }

  // Splits (section 3.3).
  const splitLines = [];
  for (const proposal of groups.get(GROUP.SPLIT) ?? []) {
    const variants = proposal.change?.split ?? [];
    if (proposal.rows.length !== 1 || variants.length < 2) {
      throw new Error(
        `Proposal ${proposal.fid} is a split the builder cannot read: one row and two variants at least.`
      );
    }
    const keep = owner.splits?.[String(proposal.fid)]?.keep ?? 0;
    if (!Number.isInteger(keep) || keep < 0 || keep >= variants.length) {
      throw new Error(
        `The owner file keeps variant ${keep} of split ${proposal.fid}, which lists ${variants.length}.`
      );
    }
    const row = proposal.rows[0];
    // An edit of the same product runs first (phase 2). One that renames it
    // would fight the split for the name, so the owner has to settle it. Any
    // other field is fine, and the identity the split expects is the brand
    // the edit writes.
    const edit = editLines.find((l) => l.itemId === row.id);
    if (edit?.fields.name) {
      throw new Error(
        `Proposal ${proposal.fid} splits a product that an edit of the file renames too.`
      );
    }
    const identity = identityOf(rowState(row));
    if (edit?.fields.brand) {
      identity.brand = edit.fields.brand.to;
    }
    const names = variants.map((v) => ({
      es: text(v.nameEs),
      en: text(v.nameEn),
    }));
    splitLines.push({
      op: 'split',
      itemId: row.id,
      identity,
      keep: names[keep],
      create: names.filter((_, index) => index !== keep),
      proposals: [proposal.fid],
    });
  }

  // Merges (section 3.4). The identity of a product an edit renames is the
  // name the edit writes, because phase 2 runs before phase 4.
  const mergeLines = [];
  const merged = new Set();
  for (const merge of owner.merges ?? []) {
    for (const id of [merge.itemId, merge.intoItemId]) {
      if (!UUID.test(id ?? '')) {
        throw new Error(
          'A merge of the owner file names a product with no id.'
        );
      }
    }
    const identities = {};
    for (const id of [merge.itemId, merge.intoItemId]) {
      const given = merge.identities?.[id];
      const row = proposals
        .filter((p) => merge.proposals.includes(p.fid))
        .flatMap((p) => p.rows)
        .find((r) => r.id === id);
      const base = given
        ? {
            name: { es: text(given.name?.es), en: text(given.name?.en) },
            brand: brandValue(given.brand),
          }
        : row
          ? identityOf(rowState(row))
          : null;
      if (!base) {
        throw new Error(
          `The merge of proposals ${merge.proposals.join(', ')} names a product that no proposal holds and the owner file gives no identity for.`
        );
      }
      const edit = editLines.find((l) => l.itemId === id);
      identities[id] = {
        name: edit?.fields.name?.to ?? base.name,
        brand: edit?.fields.brand ? edit.fields.brand.to : base.brand,
      };
    }
    merged.add(merge.itemId);
    mergeLines.push({
      op: 'merge',
      itemId: merge.itemId,
      intoItemId: merge.intoItemId,
      identities,
      allowSecondArticle: merge.allowSecondArticle === true,
      proposals: [...merge.proposals],
    });
  }

  // No two products end equal (section 2.2, check A6).
  const ends = new Map();
  const endOf = (id) => {
    const edit = products.get(id);
    if (edit) {
      return { ...edit.from, ...edit.to };
    }
    return null;
  };
  const changedIds = new Set(editLines.map((l) => l.itemId));
  const candidates = new Map();
  for (const id of changedIds) {
    candidates.set(id, endOf(id));
  }
  if (items) {
    for (const item of items) {
      if (!candidates.has(item.id)) {
        candidates.set(item.id, {
          name: { es: text(item.name?.es), en: text(item.name?.en) },
          brand: brandValue(item.brand),
          unitSize: item.unitSize ?? null,
          defaultUnit: item.defaultUnit ?? null,
          packCount: item.packCount ?? null,
        });
      }
    }
  }
  const equalPairs = [];
  for (const [id, state] of candidates) {
    if (merged.has(id)) {
      continue;
    }
    const key = endKey(state);
    const other = ends.get(key);
    if (other !== undefined && (changedIds.has(id) || changedIds.has(other))) {
      equalPairs.push([other, id]);
    }
    if (other === undefined) {
      ends.set(key, id);
    }
  }
  // Only a pair the file makes counts. A pair that is equal on both sides
  // today, before the file, is not the file's doing.
  const madeEqual = equalPairs.filter(([a, b]) => {
    if (!items) {
      return true;
    }
    const now = new Map(items.map((item) => [item.id, item]));
    const before = (id) => {
      const item = now.get(id);
      return item
        ? endKey({
            name: { es: text(item.name?.es) },
            brand: brandValue(item.brand),
            unitSize: item.unitSize ?? null,
            defaultUnit: item.defaultUnit ?? null,
            packCount: item.packCount ?? null,
          })
        : null;
    };
    return before(a) === null || before(a) !== before(b);
  });
  if (madeEqual.length > 0) {
    const fids = new Set(
      madeEqual.flatMap((pair) =>
        pair.flatMap((id) => products.get(id)?.proposals ?? [])
      )
    );
    const error = new Error(
      `${madeEqual.length} pair(s) of products would end with the same brand, Spanish name, size, unit and pack count (proposals ${[...fids].sort((x, y) => x - y).join(', ')}). The owner rule says such a pair is a merge, so the owner decisions file has to name it.`
    );
    error.pairs = madeEqual;
    throw error;
  }

  const counts = {
    brand: brandLines.length,
    edit: editLines.length,
    split: splitLines.length,
    merge: mergeLines.length,
  };
  const header = {
    header: true,
    kind: AUDIT_IMPORT_KIND,
    audit: AUDIT_DATE,
    builtAt,
    counts,
  };

  const byGroup = {};
  for (const group of placed.values()) {
    byGroup[group] = (byGroup[group] ?? 0) + 1;
  }
  const editedProducts = editLines.length;
  const multi = editLines.filter((l) => l.proposals.length > 1).length;
  return {
    lines: [header, ...brandLines, ...editLines, ...splitLines, ...mergeLines],
    summary: {
      proposals: proposals.length,
      byGroup,
      counts,
      editedProducts,
      productsInSeveralProposals: multi,
      productsWithNothingToWrite: nothing,
      unitRules: counters,
    },
  };
}

/** The file as text: one JSON object a line, ending with a newline. */
export function changeFileText(lines) {
  return lines.map((line) => JSON.stringify(line)).join('\n') + '\n';
}

/** The summary as the terminal prints it: counts only. */
export function summaryText(summary) {
  const rows = [
    `proposals ${summary.proposals}`,
    ...Object.entries(summary.byGroup)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([group, count]) => `  ${group}: ${count}`),
    `file: ${Object.entries(summary.counts)
      .map(([op, count]) => `${op} ${count}`)
      .join(', ')}`,
    `edited products ${summary.editedProducts}, in two or more proposals ${summary.productsInSeveralProposals}, with nothing left to write ${summary.productsWithNothingToWrite}`,
    `unit rules applied: liter ${summary.unitRules.liter ?? 0}, kilogram ${summary.unitRules.kilogram ?? 0}`,
    `sizes per piece taken out of a proposal that carries more: ${summary.unitRules.perPiece ?? 0}`,
  ];
  return rows.join('\n') + '\n';
}

/**
 * `--build-audit-import` (plan 0284, section 2.1). Reads the inputs, writes
 * the file, prints the summary. Answers the exit code.
 */
export function buildAuditImportMode({ flags, stdout, write = writeFileSync }) {
  const need = (name) => {
    const value = flags[name];
    if (typeof value !== 'string') {
      throw new Error(`--build-audit-import needs --${name} <file>.`);
    }
    return value;
  };
  const inputs = readAuditInputs({
    proposals: need('proposals'),
    review: need('review'),
    recheck: typeof flags.recheck === 'string' ? flags.recheck : null,
    owner: need('owner'),
  });
  const items =
    typeof flags.items === 'string'
      ? readJson(flags.items, 'the product dump')
      : null;
  const { lines, summary } = buildAuditImport({ ...inputs, items });
  const out = need('out');
  write(out, changeFileText(lines));
  stdout.write(summaryText(summary));
  stdout.write(`wrote ${out}\n`);
  return 0;
}
