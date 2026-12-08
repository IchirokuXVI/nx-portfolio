import {
  brandKey,
  type CreateItemInput,
  type ItemView,
  type LocalizedText,
  type MergeItemResult,
  type UnitOfMeasure,
  type UpdateItemInput,
} from '@portfolio/luna-shopper/contracts';

/**
 * Release task 0010 of backend plan 0284: the catalog audit of 2026-10-27,
 * imported from one change file that the repository pins.
 *
 * The file names every change with the values the audit read (`from`) and
 * the values to write (`to`). On each cluster this sorts every change by what
 * that cluster holds now, and it writes only the changes whose products still
 * hold what the audit read. Every write is an ordinary catalog message with
 * the harvester's actor, and every edit carries an `expect`, so a product that
 * moved between the read and the write is refused by catalog itself.
 *
 * Four phases, in this order: brands (3.1), field edits (3.2), splits (3.3),
 * merges (3.4). A phase reads again after the phase before it wrote.
 *
 * **It prints counts only.** A workflow prints its output, and the
 * repository's Actions logs are public, so no product id and no name reaches
 * stdout or stderr. `--verify` is the one exception, and only a person runs
 * it, over SSH.
 */

// ---------------------------------------------------------------------------
// The change file (plan 0284, section 2.3)
// ---------------------------------------------------------------------------

export const AUDIT_IMPORT_KIND = 'catalog-audit-import';

export type Phase = 'brand' | 'edit' | 'split' | 'merge';
export const PHASES: Phase[] = ['brand', 'edit', 'split', 'merge'];

/** The fields an edit carries, by the name an `expect` gives them. */
export type EditField =
  | 'name'
  | 'brand'
  | 'unitSize'
  | 'defaultUnit'
  | 'packCount'
  | 'categories';

const EDIT_FIELDS: EditField[] = [
  'name',
  'brand',
  'unitSize',
  'defaultUnit',
  'packCount',
  'categories',
];

export interface Identity {
  name: LocalizedText;
  brand: string | null;
}

export interface BrandLine {
  op: 'brand';
  label: string;
  canonicalLabel: string | null;
}

export interface EditLine {
  op: 'edit';
  itemId: string;
  fields: Partial<Record<EditField, { from: unknown; to: unknown }>>;
  identity: Identity;
  proposals: number[];
}

export interface SplitLine {
  op: 'split';
  itemId: string;
  identity: Identity;
  keep: LocalizedText;
  create: LocalizedText[];
  proposals: number[];
}

export interface MergeLine {
  op: 'merge';
  itemId: string;
  intoItemId: string;
  identities: Record<string, Identity>;
  allowSecondArticle: boolean;
  proposals: number[];
}

export type ChangeLine = BrandLine | EditLine | SplitLine | MergeLine;

export interface ChangeFile {
  brands: BrandLine[];
  edits: EditLine[];
  splits: SplitLine[];
  merges: MergeLine[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Thrown for a file this command will not run. Its message names no product. */
export class AuditImportRefusal extends Error {}

/**
 * Reads the change file. Refuses a file whose header is not this task's,
 * whose counts disagree with its lines, or whose lines are not in the order
 * of the phases. The message never quotes a line.
 */
export function parseChangeFile(text: string): ChangeFile {
  const rows = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (rows.length === 0) {
    throw new AuditImportRefusal('The change file is empty.');
  }
  const parse = (row: string, index: number) => {
    try {
      return JSON.parse(row) as Record<string, unknown>;
    } catch {
      throw new AuditImportRefusal(
        `Line ${index + 1} of the change file is not JSON.`
      );
    }
  };
  const header = parse(rows[0], 0);
  if (header['header'] !== true || header['kind'] !== AUDIT_IMPORT_KIND) {
    throw new AuditImportRefusal(
      `The change file's first line is not a ${AUDIT_IMPORT_KIND} header.`
    );
  }
  const file: ChangeFile = { brands: [], edits: [], splits: [], merges: [] };
  let phase = 0;
  rows.slice(1).forEach((row, i) => {
    const line = parse(row, i + 1) as unknown as ChangeLine;
    const at = PHASES.indexOf(line.op as Phase);
    if (at < 0) {
      throw new AuditImportRefusal(
        `Line ${i + 2} of the change file has no op this command knows.`
      );
    }
    if (at < phase) {
      throw new AuditImportRefusal(
        `Line ${i + 2} of the change file is out of the order of the phases.`
      );
    }
    phase = at;
    switch (line.op) {
      case 'brand':
        if (typeof line.label !== 'string' || brandKey(line.label) === null) {
          throw new AuditImportRefusal(`Line ${i + 2} names no brand label.`);
        }
        file.brands.push(line);
        break;
      case 'edit':
        requireIds(i + 2, [line.itemId]);
        file.edits.push(line);
        break;
      case 'split':
        requireIds(i + 2, [line.itemId]);
        file.splits.push(line);
        break;
      case 'merge':
        requireIds(i + 2, [line.itemId, line.intoItemId]);
        file.merges.push(line);
        break;
    }
  });
  const counts = (header['counts'] ?? {}) as Record<string, unknown>;
  const held: Record<Phase, number> = {
    brand: file.brands.length,
    edit: file.edits.length,
    split: file.splits.length,
    merge: file.merges.length,
  };
  for (const name of PHASES) {
    if (counts[name] !== held[name]) {
      throw new AuditImportRefusal(
        `The change file's header counts ${String(counts[name])} ${name} lines, and the file holds ${held[name]}.`
      );
    }
  }
  return file;
}

function requireIds(lineNumber: number, ids: unknown[]): void {
  if (!ids.every((id) => typeof id === 'string' && UUID.test(id))) {
    throw new AuditImportRefusal(
      `Line ${lineNumber} of the change file names a product with no id.`
    );
  }
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export type Ceilings = Record<Phase, number>;

export type AuditImportOptions =
  | { mode: 'count' }
  | { mode: 'verify' }
  | { mode: 'write'; max: Ceilings };

/**
 * `--count`, `--verify`, or the write run with every ceiling. A write run
 * with a ceiling missing is a refusal: the ceilings are the second lock.
 */
export function parseAuditImportArgs(argv: string[]): AuditImportOptions {
  if (argv.includes('--count')) {
    return { mode: 'count' };
  }
  if (argv.includes('--verify')) {
    return { mode: 'verify' };
  }
  const max = {} as Ceilings;
  for (const phase of PHASES) {
    const flag = `--max-${phase}`;
    const at = argv.indexOf(flag);
    const value = at >= 0 ? argv[at + 1] : undefined;
    if (value === undefined || !/^\d+$/.test(value)) {
      throw new AuditImportRefusal(
        `Pass --count, --verify, or every ceiling: ${flag} is '${value ?? ''}', which is not a number.`
      );
    }
    max[phase] = Number(value);
  }
  return { mode: 'write', max };
}

// ---------------------------------------------------------------------------
// The catalog it speaks to
// ---------------------------------------------------------------------------

export interface BrandRead {
  id: string;
  key: string;
  label: string;
  canonicalBrandId: string | null;
}

/** What the command asks of catalog. `main` binds it to NATS. */
export interface AuditCatalogPort {
  /** At most 500 ids. An id catalog does not know is absent. */
  getMany(ids: string[]): Promise<ItemView[]>;
  /** With `requireRegisteredBrands: true`. All or nothing. */
  updateMany(items: UpdateItemInput[]): Promise<void>;
  createMany(items: CreateItemInput[]): Promise<ItemView[]>;
  findCreatedFromEntry(marker: string): Promise<ItemView | null>;
  /** The registered brand whose key is this label's key, or null. */
  findBrand(label: string): Promise<BrandRead | null>;
  registerBrand(label: string): Promise<void>;
  /** A new spelling linked to its brand. */
  createSpelling(label: string, canonicalBrandId: string): Promise<void>;
  linkSpelling(brandId: string, canonicalBrandId: string): Promise<void>;
  merge(req: {
    itemId: string;
    intoItemId: string;
    dryRun: boolean;
    allowSecondArticle: boolean;
  }): Promise<MergeItemResult>;
}

export interface AuditImportPorts {
  catalog: AuditCatalogPort;
  log: (line: string) => void;
}

/** How many products one `item.getMany` asks for. */
export const READ_PAGE = 500;
/** How many entries one `item.updateMany` sends (section 3.2). */
export const WRITE_BATCH = 100;
/** How many lost answers in a row a phase takes before it stops. */
export const MAX_LOST_ROUNDS = 3;

export const EXPECTATION_FAILED = 'item_expectation_failed';

// ---------------------------------------------------------------------------
// Classes (section 3.2, the replay's of CLI plan 0006)
// ---------------------------------------------------------------------------

export type ChangeClass =
  | 'missing'
  | 'merged'
  | 'identity'
  | 'already'
  | 'conflict'
  | 'apply';

/** The classes, in the order the table of section 3.2 checks them. */
export const CLASSES: ChangeClass[] = [
  'missing',
  'merged',
  'identity',
  'already',
  'conflict',
  'apply',
];

/** What a write phase ends with, beside the classes it read. */
export type Outcome = 'written' | 'refused';

/** A trimmed text, or null. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * The spellings the file links, as brand key to the key of its brand. A
 * product whose brand the file linked answers the brand's label afterwards,
 * and that is the same brand, not a changed identity.
 */
export type SpellingMap = Map<string, string>;

export function spellingsOf(brands: BrandLine[]): SpellingMap {
  const map: SpellingMap = new Map();
  for (const line of brands) {
    const from = brandKey(line.label);
    const to = brandKey(line.canonicalLabel);
    if (from !== null && to !== null) {
      map.set(from, to);
    }
  }
  return map;
}

/** Two brands as catalog compares them: by key, through the file's links. */
export function sameBrand(
  a: unknown,
  b: unknown,
  spellings: SpellingMap = new Map()
): boolean {
  const key = (value: unknown) => {
    const k = brandKey(typeof value === 'string' ? value : null);
    return k === null ? null : (spellings.get(k) ?? k);
  };
  return key(a) === key(b);
}

export function sameName(a: unknown, b: unknown): boolean {
  const left = (a ?? {}) as Partial<LocalizedText>;
  const right = (b ?? {}) as Partial<LocalizedText>;
  return text(left.es) === text(right.es) && text(left.en) === text(right.en);
}

/** What a product holds in one field, in the shape the file writes. */
export function readField(item: ItemView, field: EditField): unknown {
  switch (field) {
    case 'name':
      return item.name;
    case 'brand':
      return item.brand ?? null;
    case 'unitSize':
      return numberOrNull(item.unitSize);
    case 'defaultUnit':
      return item.defaultUnit ?? null;
    case 'packCount':
      return numberOrNull(item.packCount);
    case 'categories':
      return (item.categories ?? []).map((category) => category.slug);
  }
}

/** Two values of one field, compared as catalog compares them. */
export function sameValue(
  field: EditField,
  a: unknown,
  b: unknown,
  spellings: SpellingMap = new Map()
): boolean {
  switch (field) {
    case 'name':
      return sameName(a, b);
    case 'brand':
      return sameBrand(a, b, spellings);
    case 'unitSize':
    case 'packCount':
      return numberOrNull(a) === numberOrNull(b);
    case 'categories': {
      const left = Array.isArray(a) ? a.map(String) : [];
      const right = Array.isArray(b) ? b.map(String) : [];
      return (
        left.length === right.length &&
        left.every((slug, index) => slug === right[index])
      );
    }
    default:
      return (a ?? null) === (b ?? null);
  }
}

export function sameIdentity(
  identity: Identity,
  item: ItemView,
  spellings: SpellingMap = new Map()
): boolean {
  return (
    sameName(identity.name, item.name) &&
    sameBrand(identity.brand, item.brand, spellings)
  );
}

/** One edit, judged against what the product holds (section 3.2). Pure. */
export function classifyEdit(
  line: EditLine,
  item: ItemView | undefined,
  spellings: SpellingMap = new Map(),
  /** The name a split of this file gives the product after the edit. */
  splitName?: LocalizedText
): { klass: ChangeClass; send: EditField[] } {
  if (!item) {
    return { klass: 'missing', send: [] };
  }
  if (item.mergedInto) {
    return { klass: 'merged', send: [] };
  }
  // The identity is the name and brand the audit read, or the ones this edit
  // writes: an earlier run of the task renamed the product, and that is the
  // same product (rule 2 of the README, safe to run again).
  const nameHolds =
    sameName(line.identity.name, item.name) ||
    (line.fields.name !== undefined &&
      sameName(line.fields.name.to, item.name)) ||
    (splitName !== undefined && sameName(splitName, item.name));
  const brandHolds =
    sameBrand(line.identity.brand, item.brand, spellings) ||
    (line.fields.brand !== undefined &&
      sameBrand(line.fields.brand.to, item.brand, spellings));
  if (!nameHolds || !brandHolds) {
    return { klass: 'identity', send: [] };
  }
  const send: EditField[] = [];
  let neither = false;
  for (const field of EDIT_FIELDS) {
    const change = line.fields[field];
    if (!change) {
      continue;
    }
    // A field is compared as catalog stores it, with no link of the file: a
    // brand the file links is the same identity, but not yet the value.
    const held = readField(item, field);
    if (sameValue(field, held, change.to)) {
      continue;
    }
    if (sameValue(field, held, change.from)) {
      send.push(field);
    } else {
      neither = true;
    }
  }
  if (neither) {
    return { klass: 'conflict', send: [] };
  }
  return send.length === 0
    ? { klass: 'already', send }
    : { klass: 'apply', send };
}

/**
 * One entry of `item.updateMany`: each field still holding `from`, set to
 * `to`, under an `expect` of its `from`, and the product's name and brand as
 * it was read and found to be the identity.
 */
export function updateEntry(
  line: EditLine,
  item: ItemView,
  send: EditField[]
): UpdateItemInput {
  const entry: Record<string, unknown> = { itemId: line.itemId };
  const expect: Record<string, unknown> = {
    name: wireName(item.name),
    brand: item.brand ?? null,
  };
  for (const field of send) {
    const change = line.fields[field];
    if (!change) {
      continue;
    }
    if (field === 'categories') {
      entry['categorySlugs'] = change.to;
      expect['categorySlugs'] = change.from;
    } else if (field === 'name') {
      entry['name'] = wireName(change.to);
      expect['name'] = wireName(change.from);
    } else {
      entry[field] = change.to;
      expect[field] = change.from;
    }
  }
  entry['expect'] = expect;
  return entry as unknown as UpdateItemInput;
}

/** A name as the route takes it: both halves, trimmed, an empty half left out. */
function wireName(value: unknown): LocalizedText {
  const name = (value ?? {}) as Partial<LocalizedText>;
  const out: Record<string, string> = {};
  const es = text(name.es);
  const en = text(name.en);
  if (es !== null) out['es'] = es;
  if (en !== null) out['en'] = en;
  return out as unknown as LocalizedText;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The problem of a catalog refusal. Over NATS it arrives as a plain object,
 * `{ error: <problem>, message }`, and a fake may hand the problem itself.
 */
function problemOf(error: unknown): Record<string, unknown> | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const inner = (error as { error?: unknown }).error;
  if (inner && typeof inner === 'object' && 'code' in inner) {
    return inner as Record<string, unknown>;
  }
  return 'code' in error ? (error as Record<string, unknown>) : null;
}

/** The code of a catalog refusal, or null for anything else. */
export function codeOf(error: unknown): string | null {
  const code = problemOf(error)?.['code'];
  return typeof code === 'string' && /^[a-z0-9_]+$/.test(code) ? code : null;
}

/** The products an `item_expectation_failed` names, with their fields. */
function failuresOf(error: unknown): { itemId: string; fields: string[] }[] {
  const details = problemOf(error)?.['details'] as
    | { failures?: unknown }
    | undefined;
  const failures = Array.isArray(details?.failures) ? details.failures : [];
  return failures.flatMap((failure: unknown) => {
    const f = failure as { itemId?: unknown; fields?: unknown };
    if (typeof f.itemId !== 'string') {
      return [];
    }
    const fields = Array.isArray(f.fields)
      ? f.fields.map((m: { field?: unknown }) => String(m?.field))
      : [];
    return [{ itemId: f.itemId, fields }];
  });
}

/**
 * What the command prints for an error it cannot place: its class name and
 * its code, never its message, which can quote a product.
 */
export function describe(error: unknown): string {
  if (error instanceof AuditImportRefusal) {
    return error.message;
  }
  const code = codeOf(error);
  const name =
    error instanceof Error
      ? error.name
      : typeof error === 'object'
        ? 'refusal'
        : 'error';
  return code ? `${name} ${code}` : name;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

async function readItems(
  catalog: AuditCatalogPort,
  ids: string[]
): Promise<Map<string, ItemView>> {
  const unique = [...new Set(ids)];
  const found = new Map<string, ItemView>();
  for (let at = 0; at < unique.length; at += READ_PAGE) {
    const page = unique.slice(at, at + READ_PAGE);
    for (const item of await catalog.getMany(page)) {
      found.set(item.id, item);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// The count (every phase, against what the cluster holds now)
// ---------------------------------------------------------------------------

export interface Judged<L> {
  line: L;
  klass: ChangeClass;
  /** Edits: the fields to send. */
  send?: EditField[];
  /** Splits: the variants an earlier run made, by index of `create`. */
  made?: (ItemView | null)[];
  /** Brands: what to do for an `apply`. */
  brand?: { kind: 'register' } | { kind: 'link'; brandId: string | null };
  /** Edits: the product as the judgement read it, whose name and brand the `expect` states. */
  item?: ItemView;
}

export function splitMarker(line: SplitLine, index: number): string {
  return `audit-import-0010:${line.itemId}:${index + 1}`;
}

async function judgeBrands(
  catalog: AuditCatalogPort,
  lines: BrandLine[]
): Promise<Judged<BrandLine>[]> {
  const judged: Judged<BrandLine>[] = [];
  const registering = new Set<string>();
  for (const line of lines) {
    const found = await catalog.findBrand(line.label);
    if (line.canonicalLabel === null) {
      if (found) {
        judged.push({ line, klass: 'already' });
      } else {
        judged.push({ line, klass: 'apply', brand: { kind: 'register' } });
        registering.add(brandKey(line.label) as string);
      }
      continue;
    }
    const canonical = await catalog.findBrand(line.canonicalLabel);
    const canonicalKey = brandKey(line.canonicalLabel) as string;
    if (!canonical && !registering.has(canonicalKey)) {
      judged.push({ line, klass: 'missing' });
    } else if (found && canonical && found.canonicalBrandId === canonical.id) {
      judged.push({ line, klass: 'already' });
    } else if (found && found.canonicalBrandId !== null) {
      // A spelling of another brand already: the file does not move it.
      judged.push({ line, klass: 'conflict' });
    } else {
      judged.push({
        line,
        klass: 'apply',
        brand: { kind: 'link', brandId: found?.id ?? null },
      });
    }
  }
  return judged;
}

async function judgeEdits(
  catalog: AuditCatalogPort,
  lines: EditLine[],
  spellings: SpellingMap,
  splits: SplitLine[] = []
): Promise<Judged<EditLine>[]> {
  const items = await readItems(
    catalog,
    lines.map((l) => l.itemId)
  );
  const keeps = new Map(splits.map((s) => [s.itemId, s.keep]));
  return lines.map((line) => {
    const { klass, send } = classifyEdit(
      line,
      items.get(line.itemId),
      spellings,
      keeps.get(line.itemId)
    );
    return { line, klass, send, item: items.get(line.itemId) };
  });
}

async function judgeSplits(
  catalog: AuditCatalogPort,
  lines: SplitLine[],
  spellings: SpellingMap,
  edits: EditLine[] = []
): Promise<Judged<SplitLine>[]> {
  const items = await readItems(
    catalog,
    lines.map((l) => l.itemId)
  );
  // A split's identity holds the brand an edit of phase 2 writes. Before
  // that phase ran (a count), the brand the edit reads stands for it.
  const brandEdits = new Map(
    edits
      .filter((e) => e.fields.brand)
      .map((e) => [e.itemId, e.fields.brand as { from: unknown; to: unknown }])
  );
  const judged: Judged<SplitLine>[] = [];
  for (const line of lines) {
    const item = items.get(line.itemId);
    if (!item) {
      judged.push({ line, klass: 'missing' });
      continue;
    }
    if (item.mergedInto) {
      judged.push({ line, klass: 'merged' });
      continue;
    }
    const kept = sameName(line.keep, item.name);
    const edit = brandEdits.get(line.itemId);
    const brandHolds =
      sameBrand(line.identity.brand, item.brand, spellings) ||
      (edit !== undefined &&
        sameBrand(edit.to, line.identity.brand, spellings) &&
        sameBrand(edit.from, item.brand, spellings));
    if (!(kept || sameName(line.identity.name, item.name)) || !brandHolds) {
      judged.push({ line, klass: 'identity' });
      continue;
    }
    const made: (ItemView | null)[] = [];
    for (let index = 0; index < line.create.length; index++) {
      made.push(await catalog.findCreatedFromEntry(splitMarker(line, index)));
    }
    const complete = kept && made.every((m) => m !== null);
    judged.push({ line, klass: complete ? 'already' : 'apply', made });
  }
  return judged;
}

async function judgeMerges(
  catalog: AuditCatalogPort,
  lines: MergeLine[],
  spellings: SpellingMap
): Promise<Judged<MergeLine>[]> {
  const items = await readItems(
    catalog,
    lines.flatMap((l) => [l.itemId, l.intoItemId])
  );
  return lines.map((line) => {
    const merged = items.get(line.itemId);
    const into = items.get(line.intoItemId);
    if (!merged || !into) {
      return { line, klass: 'missing' };
    }
    if (merged.mergedInto === line.intoItemId && !into.mergedInto) {
      return { line, klass: 'already' };
    }
    if (merged.mergedInto || into.mergedInto) {
      return { line, klass: 'merged' };
    }
    const same = [merged, into].every((item) => {
      const identity = line.identities[item.id];
      return identity ? sameIdentity(identity, item, spellings) : false;
    });
    return { line, klass: same ? 'apply' : 'identity' };
  });
}

/** Every class of every phase, counted. */
export type Counts = Record<Phase, Record<ChangeClass, number>>;

function tally<L>(judged: Judged<L>[]): Record<ChangeClass, number> {
  const counts = Object.fromEntries(CLASSES.map((c) => [c, 0])) as Record<
    ChangeClass,
    number
  >;
  for (const j of judged) {
    counts[j.klass] += 1;
  }
  return counts;
}

/** The lines `--count` prints: `<phase> <class> <n>`, every one, zeros too. */
export function countLines(counts: Counts): string[] {
  return PHASES.flatMap((phase) =>
    CLASSES.map((klass) => `${phase} ${klass} ${counts[phase][klass]}`)
  );
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

interface PhaseResult {
  written: number;
  refused: Map<string, number>;
  /** Classes the write itself found, after the count. */
  late: Partial<Record<ChangeClass, number>>;
}

function newResult(): PhaseResult {
  return { written: 0, refused: new Map(), late: {} };
}

function refuse(result: PhaseResult, code: string | null): void {
  const key = code ?? 'unknown';
  result.refused.set(key, (result.refused.get(key) ?? 0) + 1);
}

function lateClass(result: PhaseResult, klass: ChangeClass): void {
  result.late[klass] = (result.late[klass] ?? 0) + 1;
}

/**
 * Runs the command. Answers the exit code: 0 when every phase ended, which
 * includes changes counted and not written; 1 is thrown, never answered.
 */
export async function runAuditImport(
  ports: AuditImportPorts,
  file: ChangeFile,
  options: AuditImportOptions
): Promise<number> {
  const { catalog, log } = ports;
  const spellings = spellingsOf(file.brands);

  const judged = {
    brand: await judgeBrands(catalog, file.brands),
    edit: await judgeEdits(catalog, file.edits, spellings, file.splits),
    split: await judgeSplits(catalog, file.splits, spellings, file.edits),
    merge: await judgeMerges(catalog, file.merges, spellings),
  };
  const counts: Counts = {
    brand: tally(judged.brand),
    edit: tally(judged.edit),
    split: tally(judged.split),
    merge: tally(judged.merge),
  };
  for (const line of countLines(counts)) {
    log(line);
  }

  if (options.mode === 'verify') {
    for (const phase of PHASES) {
      for (const j of judged[phase] as Judged<ChangeLine>[]) {
        log(`verify ${verifyLine(phase, j)}`);
      }
    }
    return 0;
  }
  if (options.mode === 'count') {
    return 0;
  }

  refuseAboveCeilings(counts, options.max);

  // Phase 1. Brands first, so that an edit's brand is registered.
  const brands = newResult();
  for (const j of judged.brand.filter((j) => j.klass === 'apply')) {
    try {
      await writeBrand(catalog, j);
      brands.written += 1;
    } catch (error) {
      const code = codeOf(error);
      if (code === null) {
        throw error;
      }
      refuse(brands, code);
    }
  }
  report(log, 'brand', brands);

  // Phase 2. Read again: a link of phase 1 moved products to their brand.
  const edits = await judgeEdits(catalog, file.edits, spellings, file.splits);
  reread(log, counts, 'edit', edits, options.max);
  const editResult = await writeEdits(catalog, edits, spellings);
  report(log, 'edit', editResult);

  // Phase 3. Read again: an edit of phase 2 may have given a split its brand.
  const splits = await judgeSplits(catalog, file.splits, spellings);
  reread(log, counts, 'split', splits, options.max);
  const splitResult = newResult();
  for (const j of splits.filter((j) => j.klass === 'apply')) {
    try {
      await writeSplit(catalog, j);
      splitResult.written += 1;
    } catch (error) {
      const code = codeOf(error);
      if (code === null) {
        throw error;
      }
      refuse(splitResult, code);
    }
  }
  report(log, 'split', splitResult);

  // Phase 4.
  const merges = await judgeMerges(catalog, file.merges, spellings);
  reread(log, counts, 'merge', merges, options.max);
  const mergeResult = newResult();
  for (const j of merges.filter((j) => j.klass === 'apply')) {
    await writeMerge(catalog, j, mergeResult);
  }
  report(log, 'merge', mergeResult);
  return 0;
}

/** Refuses before any write of a phase whose `apply` is above its ceiling. */
function refuseAboveCeilings(
  counts: Counts,
  max: Ceilings,
  only?: Phase
): void {
  const above = PHASES.filter(
    (phase) =>
      (only === undefined || phase === only) && counts[phase].apply > max[phase]
  );
  if (above.length > 0) {
    throw new AuditImportRefusal(
      `Refused before ${only ? `the ${only} phase` : 'any write'}: ` +
        above
          .map(
            (phase) =>
              `${counts[phase].apply} ${phase} changes to apply, above ${max[phase]}`
          )
          .join('; ') +
        '.'
    );
  }
}

/**
 * A phase read again just before its write: prints `<phase> now <class> <n>`
 * for each class that holds a change, and refuses above the ceiling again,
 * because what the phase before wrote can move a change between classes.
 */
function reread<L>(
  log: (line: string) => void,
  counts: Counts,
  phase: Phase,
  judged: Judged<L>[],
  max: Ceilings
): void {
  const now = tally(judged);
  for (const klass of CLASSES) {
    if (now[klass] > 0) {
      log(`${phase} now ${klass} ${now[klass]}`);
    }
  }
  refuseAboveCeilings({ ...counts, [phase]: now }, max, phase);
}

function report(
  log: (line: string) => void,
  phase: Phase,
  result: PhaseResult
): void {
  log(`${phase} written ${result.written}`);
  const refused = [...result.refused.values()].reduce((a, b) => a + b, 0);
  log(`${phase} refused ${refused}`);
  for (const [code, count] of [...result.refused.entries()].sort()) {
    log(`${phase} refused ${code} ${count}`);
  }
  for (const [klass, count] of Object.entries(result.late)) {
    log(`${phase} found ${klass} ${count}`);
  }
}

/** One line of `--verify`: the product, its class and its values. */
function verifyLine(phase: Phase, j: Judged<ChangeLine>): string {
  const line = j.line;
  switch (line.op) {
    case 'brand':
      return `${phase} ${j.klass} ${JSON.stringify({ label: line.label, canonicalLabel: line.canonicalLabel })}`;
    case 'edit':
      return `${phase} ${line.itemId} ${j.klass} ${JSON.stringify(line.fields)}`;
    case 'split':
      return `${phase} ${line.itemId} ${j.klass} ${JSON.stringify({ keep: line.keep, create: line.create })}`;
    case 'merge':
      return `${phase} ${line.itemId} ${j.klass} ${JSON.stringify({ intoItemId: line.intoItemId })}`;
  }
}

// ---------------------------------------------------------------------------
// Phase 1
// ---------------------------------------------------------------------------

async function writeBrand(
  catalog: AuditCatalogPort,
  j: Judged<BrandLine>
): Promise<void> {
  if (j.brand?.kind === 'register') {
    await catalog.registerBrand(j.line.label);
    return;
  }
  const canonical = await catalog.findBrand(j.line.canonicalLabel as string);
  if (!canonical) {
    throw { code: 'not_found' };
  }
  const brandId = j.brand?.kind === 'link' ? j.brand.brandId : null;
  if (brandId === null) {
    await catalog.createSpelling(j.line.label, canonical.id);
  } else {
    await catalog.linkSpelling(brandId, canonical.id);
  }
}

// ---------------------------------------------------------------------------
// Phase 2
// ---------------------------------------------------------------------------

async function writeEdits(
  catalog: AuditCatalogPort,
  judged: Judged<EditLine>[],
  spellings: SpellingMap
): Promise<PhaseResult> {
  const result = newResult();
  // The products as the judgement read them, and found to be the identity:
  // never a later read, which would carry a change made in between into the
  // `expect` and let it through.
  const pending = judged.filter((j) => j.klass === 'apply' && j.item);
  const items = new Map(
    pending.map((j) => [j.line.itemId, j.item as ItemView])
  );
  for (let at = 0; at < pending.length; at += WRITE_BATCH) {
    await sendBatch(
      catalog,
      pending.slice(at, at + WRITE_BATCH),
      items,
      spellings,
      result
    );
  }
  return result;
}

/**
 * One batch, with the refusals of section 3.2: an expectation failure drops
 * the products it names and sends the rest again; any other refusal splits
 * the batch in halves until the refused product is alone; a lost answer reads
 * back and sends again only what has not landed.
 */
async function sendBatch(
  catalog: AuditCatalogPort,
  batch: Judged<EditLine>[],
  items: Map<string, ItemView>,
  spellings: SpellingMap,
  result: PhaseResult,
  lostRounds = 0
): Promise<void> {
  let rest = batch;
  while (rest.length > 0) {
    const entries = rest.map((j) =>
      updateEntry(j.line, items.get(j.line.itemId) as ItemView, j.send ?? [])
    );
    try {
      await catalog.updateMany(entries);
      result.written += rest.length;
      return;
    } catch (error) {
      const code = codeOf(error);
      if (code === EXPECTATION_FAILED) {
        const failures = failuresOf(error);
        const named = new Map(failures.map((f) => [f.itemId, f.fields]));
        if (named.size === 0) {
          // A failure that names nobody cannot be narrowed: split instead.
          await splitBatch(
            catalog,
            rest,
            items,
            spellings,
            result,
            code,
            lostRounds
          );
          return;
        }
        for (const j of rest) {
          const fields = named.get(j.line.itemId);
          if (fields) {
            lateClass(
              result,
              fields.some((f) => f === 'name' || f === 'brand')
                ? 'identity'
                : 'conflict'
            );
          }
        }
        rest = rest.filter((j) => !named.has(j.line.itemId));
        continue;
      }
      if (code !== null) {
        await splitBatch(
          catalog,
          rest,
          items,
          spellings,
          result,
          code,
          lostRounds
        );
        return;
      }
      // A lost answer: what landed holds its `to` now.
      if (lostRounds + 1 >= MAX_LOST_ROUNDS) {
        throw new AuditImportRefusal(
          `The edit phase lost ${MAX_LOST_ROUNDS} answers in a row and stopped. Each batch is one transaction, so a batch is either written or not. Run the task again to finish.`
        );
      }
      const now = await readItems(
        catalog,
        rest.map((j) => j.line.itemId)
      );
      const again: Judged<EditLine>[] = [];
      for (const j of rest) {
        const judgedNow = classifyEdit(
          j.line,
          now.get(j.line.itemId),
          spellings
        );
        if (judgedNow.klass === 'already') {
          result.written += 1;
        } else if (judgedNow.klass === 'apply') {
          items.set(j.line.itemId, now.get(j.line.itemId) as ItemView);
          again.push({ ...j, send: judgedNow.send });
        } else {
          lateClass(result, judgedNow.klass);
        }
      }
      await sendBatch(catalog, again, items, spellings, result, lostRounds + 1);
      return;
    }
  }
}

async function splitBatch(
  catalog: AuditCatalogPort,
  batch: Judged<EditLine>[],
  items: Map<string, ItemView>,
  spellings: SpellingMap,
  result: PhaseResult,
  code: string,
  lostRounds: number
): Promise<void> {
  if (batch.length === 1) {
    refuse(result, code);
    return;
  }
  const half = Math.ceil(batch.length / 2);
  await sendBatch(
    catalog,
    batch.slice(0, half),
    items,
    spellings,
    result,
    lostRounds
  );
  await sendBatch(
    catalog,
    batch.slice(half),
    items,
    spellings,
    result,
    lostRounds
  );
}

// ---------------------------------------------------------------------------
// Phase 3
// ---------------------------------------------------------------------------

async function writeSplit(
  catalog: AuditCatalogPort,
  j: Judged<SplitLine>
): Promise<void> {
  const line = j.line;
  const [original] = await catalog.getMany([line.itemId]);
  if (!original) {
    throw { code: 'not_found' };
  }
  const missing = line.create
    .map((name, index) => ({ name, index }))
    .filter(({ index }) => !j.made?.[index]);
  if (missing.length > 0) {
    const slugs = (original.categories ?? []).map((c) => c.slug);
    await catalog.createMany(
      missing.map(({ name, index }) => ({
        name: wireName(name),
        brand: original.brand ?? null,
        unitSize: numberOrNull(original.unitSize),
        defaultUnit: original.defaultUnit as UnitOfMeasure,
        packCount: numberOrNull(original.packCount),
        categorySlugs: slugs,
        createdFromEntry: splitMarker(line, index),
      }))
    );
  }
  if (!sameName(line.keep, original.name)) {
    await catalog.updateMany([
      {
        itemId: line.itemId,
        name: wireName(line.keep),
        expect: {
          name: wireName(original.name),
          brand: original.brand ?? null,
        },
      } as unknown as UpdateItemInput,
    ]);
  }
}

// ---------------------------------------------------------------------------
// Phase 4
// ---------------------------------------------------------------------------

async function writeMerge(
  catalog: AuditCatalogPort,
  j: Judged<MergeLine>,
  result: PhaseResult
): Promise<void> {
  const request = {
    itemId: j.line.itemId,
    intoItemId: j.line.intoItemId,
    allowSecondArticle: j.line.allowSecondArticle,
  };
  try {
    await catalog.merge({ ...request, dryRun: true });
  } catch (error) {
    const code = codeOf(error);
    if (code === null) {
      throw error;
    }
    refuse(result, code);
    return;
  }
  try {
    await catalog.merge({ ...request, dryRun: false });
    result.written += 1;
  } catch (error) {
    const code = codeOf(error);
    if (code !== null) {
      refuse(result, code);
      return;
    }
    // A lost answer: the merge is one transaction, so read whether it landed.
    const [merged] = await catalog.getMany([j.line.itemId]);
    if (merged?.mergedInto === j.line.intoItemId) {
      result.written += 1;
      return;
    }
    throw error;
  }
}
