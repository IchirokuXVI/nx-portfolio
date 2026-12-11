/**
 * The five subcommands (plan 0001).
 *
 * Each one is invoked once, keeps nothing in memory between invocations, and
 * answers a single JSON object. Everything that has to survive a kill is in the
 * run directory. Nothing here calls a model: the caller does that, and hands
 * the answer to `decide` on stdin.
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { createAdminSession } from '../../auth/src/session.mjs';
import {
  CONFIDENCE_THRESHOLD,
  checkDecisionShape,
  issue,
  retryableIssues,
  sharedEanIssue,
  validateDecision,
} from './decision.mjs';
import {
  CANDIDATE_LIMIT,
  makeGateway,
  toBulkCreateItem,
  toCreateItemBody,
  withCategoryIds,
} from './gateway.mjs';
import { buildEntryPacket, chainRowOf, toCandidate } from './packet.mjs';
import {
  PRIVATE_LABEL_WARN_LINES,
  brandKey,
  buildDecisionSchema,
  buildSystemPrompt,
  categoryVocabulary,
  chainName,
  indexBrands,
  isWashFormat,
  loadUnits,
  normalizeName,
  privateLabelLines,
  productGtin,
  suggestBrandLabel,
} from './rules.mjs';
import {
  appendDecision,
  createRun,
  decisionsPath,
  loadRun,
  readBrands,
  readCategories,
  readJsonl,
  readSharedEans,
  statePath,
  writeBrands,
  writeBrandsToRegister,
  writeCategories,
  writeReport,
  writeSharedEans,
  writeState,
} from './run-dir.mjs';

/**
 * The vocabularies a run applies: the categories `start` read from the tree
 * and wrote into the run directory (backend plan 0166), and the units of the
 * committed OpenAPI document.
 */
function loadRunVocabularies(runDir) {
  const { categories, categoryGroups = null } = readCategories(runDir);
  return { categories, categoryGroups, units: loadUnits() };
}

/**
 * The bulk route plan 0100 adds beside the per row queue routes.
 *
 * `apply` is the only caller. The path lives in one constant because plan 0100
 * owns it and this library only replays into it; `--route` overrides it without
 * a code change if the two ever disagree before both have landed.
 */
export const BULK_ENTRY_DECISIONS_PATH = '/v1/admin/harvest/entries/decisions';

/** Plan 0100's cap. A larger file is refused, never chunked, because chunks break the promise. */
export const MAX_OPERATIONS = 1000;

/** How many rows one queue page holds. The plan asks for 10 to 20. */
const QUEUE_PAGE = 20;

/**
 * How wide a batch may be, whatever `--count` asks for (plan 0002).
 *
 * A batch is composed out of the queue page the walk is standing on and never
 * across it, because `decide` finds its entry on that same page: a row taken
 * from the page after it would be handed out and then be undecidable. The page
 * is twenty rows and a batch is four, so the cap shortens a batch only where a
 * page is nearly worked through, which costs one narrow batch per twenty rows.
 */
const MAX_BATCH = QUEUE_PAGE;

/** The default session factory. Every test passes its own. */
function defaultMakeSession(options) {
  return createAdminSession(options);
}

function normalizeUrl(url) {
  return String(url ?? '').replace(/\/+$/, '');
}

/** `ref-<entry id>`: one CREATE per entry, so the entry id is already unique. */
function refFor(entryId) {
  return `ref-${entryId}`;
}

/** How many queue rows one page of a whole queue walk asks for. */
const WALK_PAGE = 100;

/** Every row of one chain's queue, handed to `visit` in queue order. */
async function walkQueue(main, supermarketId, visit) {
  let cursor = undefined;
  for (;;) {
    const page = await main.queuePage(supermarketId, {
      cursor,
      limit: WALK_PAGE,
    });
    for (const row of page?.items ?? []) {
      visit(row);
    }
    cursor = page?.nextCursor ?? null;
    if (!cursor) {
      return;
    }
  }
}

/**
 * The queued rows by chain and EAN (plan 0006).
 *
 * Keyed on the chain as well as the barcode, because the plan 0150 walk found
 * twenty EANs shared by 56 products of one chain, and a barcode two chains
 * print is one product sold twice, which the EAN check already handles.
 */
export class EanIndex {
  #rows = new Map();

  add(row) {
    const ean = typeof row?.ean === 'string' ? row.ean.trim() : '';
    if (!ean || !row.id) {
      return;
    }
    const key = `${row.supermarketId ?? ''}\u0000${ean}`;
    const ids = this.#rows.get(key) ?? [];
    ids.push(row.id);
    this.#rows.set(key, ids);
  }

  /** `{ <entry id>: [<the other entry ids>] }`, for every EAN printed twice. */
  shared() {
    const entries = {};
    for (const ids of this.#rows.values()) {
      if (ids.length < 2) {
        continue;
      }
      for (const id of ids) {
        entries[id] = ids.filter((other) => other !== id);
      }
    }
    return entries;
  }
}

/** The `propose-brands` command line `start` prints when the registry is empty. */
function proposeBrandsCommand({ runDir, mainUrl, mainUser, chain }) {
  return [
    'node libs/luna-shopper/tools/curation/suggestions/src/cli.mjs propose-brands',
    `--run-dir ${runDir}`,
    `--main-url ${normalizeUrl(mainUrl)}`,
    ...(mainUser ? [`--main-user ${mainUser}`] : []),
    ...(chain ? [`--chain ${chain}`] : []),
  ].join(' ');
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

/**
 * Verifies both logins, counts the queue, and answers the rules prompt.
 *
 * The two verifications come first and a failure stops here, before the caller
 * has spent a single model token on a run that could never have written
 * anything.
 */
export async function start({
  mainUrl,
  rehearsalUrl,
  mainUser,
  mainPassword,
  rehearsalUser,
  rehearsalPassword,
  runDir,
  model = null,
  // Whether that model runs on the operator's own machine, as the engine
  // registry states it (plan 0003). It is recorded here and read by every later
  // `decide`, which is the only way a resumed run applies one rule throughout.
  local = false,
  chain = null,
  // Walk against an empty brand registry rather than stop (plan 0006).
  allowEmptyRegistry = false,
  makeSession = defaultMakeSession,
  // `{ categories, categoryGroups, units }`. Absent, the categories are read
  // from the main gateway's category tree once both logins are verified.
  vocabularies = null,
}) {
  const main = makeGateway(
    makeSession({
      baseUrl: mainUrl,
      username: mainUser,
      password: mainPassword,
      label: 'main',
    })
  );
  const rehearsal = makeGateway(
    makeSession({
      baseUrl: rehearsalUrl,
      username: rehearsalUser,
      password: rehearsalPassword,
      label: 'rehearsal',
    })
  );

  await main.session.verify();
  await rehearsal.session.verify();

  const supermarkets = await main.listSupermarkets();

  // The category vocabulary, read once, from the main gateway, like the brand
  // registry below (backend plan 0166). A category is a row now, so the tree
  // the decisions are written against is the only list that can say which
  // slugs exist. Every later step reads the file this writes.
  const vocabulary = vocabularies ?? {
    ...categoryVocabulary(await main.listCategories()),
    units: loadUnits(),
  };

  // The registry, read once, from the main gateway, which is the environment
  // the decisions are written to (plan 0004). Every later step reads the file
  // this writes and never the route, so one walk applies one registry from its
  // first row to its last, the way it already applies one `local` flag.
  const registry = await main.listBrands();
  const brands = indexBrands(registry);

  // An empty registry stops here unless the operator says it is meant (plan
  // 0006). A walk against one turns every CREATE naming a brand into a REVIEW,
  // which is honest and also most of a run's model time spent on rows a person
  // then has to redo. What the operator needs instead is the list of brands to
  // register, and `propose-brands` writes it without a model.
  if (brands.size === 0 && !allowEmptyRegistry) {
    throw new Error(
      [
        `The brand registry on ${normalizeUrl(mainUrl)} is empty, so every CREATE naming a brand would be a REVIEW. Write the brands the queue prints first:`,
        '',
        `  ${proposeBrandsCommand({ runDir, mainUrl, mainUser, chain })}`,
        '',
        'It writes brands-to-register.json into the run directory. Edit it, then send it as it is to POST /v1/admin/catalog/brands/register-many, or pass --allow-empty-registry to walk anyway.',
      ].join('\n')
    );
  }

  const chains = supermarkets
    .filter((supermarket) => !chain || supermarket.id === chain)
    .map((supermarket) => ({
      supermarketId: supermarket.id,
      name: chainName(supermarket),
    }));

  if (chains.length === 0) {
    throw new Error(
      chain
        ? `No catalog supermarket answers to ${chain}.`
        : 'The main catalog holds no supermarkets, so there is no queue to work.'
    );
  }

  // One counting pass, so `remaining` means something from the first row on.
  // The walk itself pages again from its own cursor; this pass keeps no cursor.
  // It is also the one pass that sees the whole queue at once, so it is where
  // the EANs two queued rows share are found (plan 0006).
  let total = 0;
  const byEan = new EanIndex();
  for (const entry of chains) {
    await walkQueue(main, entry.supermarketId, (row) => {
      total += 1;
      byEan.add(row);
    });
  }
  const sharedEans = byEan.shared();

  const runId = randomUUID();
  const readAt = new Date().toISOString();
  const labels = privateLabelLines(brands, supermarkets);

  const notes = [
    `Read ${brands.size} brands. A brand registered after this moment is not seen by this run.`,
  ];
  if (brands.size === 0) {
    notes.push(
      'The registry holds no brands, so every CREATE naming one is a REVIEW. That is the honest answer, and the back office is where a brand is registered.'
    );
  }
  if (labels.length > PRIVATE_LABEL_WARN_LINES) {
    notes.push(
      `${labels.length} of them are private labels, and every one is a line of the system prompt billed on every row of this run.`
    );
  }
  const sharing = Object.keys(sharedEans).length;
  if (sharing > 0) {
    notes.push(
      `${sharing} queued entries print an EAN another queued entry of their chain prints. Each of them is a REVIEW, whatever the model answers.`
    );
  }

  createRun(runDir, {
    runId,
    mainUrl: normalizeUrl(mainUrl),
    rehearsalUrl: normalizeUrl(rehearsalUrl),
    mainUser,
    model,
    local,
    chains,
    supermarkets,
    total,
  });
  writeBrands(runDir, { readAt, brands: registry });
  writeSharedEans(runDir, { readAt, entries: sharedEans });
  writeCategories(runDir, {
    readAt,
    categories: vocabulary.categories,
    categoryGroups: vocabulary.categoryGroups ?? null,
  });

  return {
    runId,
    remaining: total,
    // How many rows the EAN index demoted before a model saw them (plan 0006).
    sharedEans: sharing,
    // What the registry held when this run opened, and what the operator has
    // to know about it. stdout is the only thing this library writes, so the
    // warnings are in the answer rather than on a stream of their own.
    brands: brands.size,
    notes,
    // How many rows `next --count` will hand out at once. The caller asks for
    // no more than this, and a decider that answers nothing here is walked one
    // row at a time, which is what keeps the two implementations independent:
    // `curation-groups` has the same shape and probably the same opportunity,
    // and nobody has measured how often two of its rows collide.
    batches: MAX_BATCH,
    prompt: buildSystemPrompt({
      categories: vocabulary.categories,
      categoryGroups: vocabulary.categoryGroups ?? null,
      units: vocabulary.units,
      brands,
      supermarkets,
    }),
    schema: buildDecisionSchema({
      categories: vocabulary.categories,
      units: vocabulary.units,
    }),
  };
}

// ---------------------------------------------------------------------------
// The candidate merge
// ---------------------------------------------------------------------------

/**
 * The candidates for one entry, from both catalogs, merged and labeled.
 *
 * This runs at `next` time and never at prefetch time. The merge has to see
 * what the previous `decide` created, because the whole reason a rehearsal slot
 * exists is that the production search then answers this run's own twins. A
 * page of candidates computed in advance is the duplicate bug the toolchain was
 * built to kill.
 */
export async function collectCandidates({
  entry,
  main,
  rehearsal,
  createdRefs,
  // The rows this run bound to each product it created, by ref, as
  // `runBindingsOf` reads them out of the decisions file.
  runBindings = {},
}) {
  const key = normalizeName(entry.name);
  const refByItemId = new Map(
    Object.entries(createdRefs ?? {}).map(([ref, itemId]) => [itemId, ref])
  );

  // Only a real barcode is looked up (backend plan 0184). A code a shop prints
  // on its own scales names another product in another chain, and the 211
  // products that already hold one would come back as `eanMatch`, which the
  // prompt calls the strongest evidence there is. The ingest stopped matching
  // on such a code, and this is the same rule. `findByEan` answers null for
  // no code, so no request is made.
  const barcode = productGtin(entry.ean);
  const [mainHits, mainEan, runHits, runEan] = await Promise.all([
    main.searchItems(key),
    main.findByEan(barcode),
    rehearsal.searchItems(key),
    rehearsal.findByEan(barcode),
  ]);

  const itemsById = new Map();
  for (const item of mainHits) {
    itemsById.set(item.id, item);
  }
  if (mainEan) {
    itemsById.set(mainEan.id, mainEan);
  }

  // The item the ladder itself proposed, when it proposed one and the search
  // did not surface it. It is the answer the queue is most often waiting on.
  let proposed = null;
  if (entry.itemId && !itemsById.has(entry.itemId)) {
    proposed = await main.getItem(entry.itemId);
    if (proposed) {
      itemsById.set(proposed.id, proposed);
    }
  }

  // The rows of this entry's chain each catalog product already holds. A
  // chain lists one product once, so a candidate holding a live row of this
  // chain is that row's product: on staging a brik of apple juice was linked
  // onto the bottle, and catalog refused the price because the bottle's row
  // stated another one.
  const chainRowsById = new Map();
  await Promise.all(
    [...itemsById.keys()].map(async (id) => {
      const rows = main.itemEntries ? await main.itemEntries(id) : [];
      chainRowsById.set(id, sameChainRows(rows, entry));
    })
  );

  const candidates = [];
  for (const item of mainHits) {
    candidates.push(
      toCandidate(item, { chainRows: chainRowsById.get(item.id) ?? [] })
    );
  }
  if (proposed) {
    candidates.unshift(
      toCandidate(proposed, {
        proposedByLadder: true,
        chainRows: chainRowsById.get(proposed.id) ?? [],
      })
    );
  }

  // A rehearsal row this run did not create has no ref, so the model could not
  // name it and a decision could not be replayed. A fresh slot holds no such
  // row; skipping it is the safe answer if one ever appears.
  const runItems = new Map();
  for (const item of [...runHits, ...(runEan ? [runEan] : [])]) {
    const ref = refByItemId.get(item.id);
    if (ref) {
      runItems.set(item.id, { item, ref });
    }
  }
  for (const { item, ref } of runItems.values()) {
    chainRowsById.set(item.id, sameChainRows(runBindings[ref] ?? [], entry));
    candidates.push(
      toCandidate(item, {
        origin: 'run',
        ref,
        chainRows: chainRowsById.get(item.id),
      })
    );
  }

  const eanCandidate = mainEan
    ? toCandidate(mainEan, { chainRows: chainRowsById.get(mainEan.id) ?? [] })
    : runEan && refByItemId.has(runEan.id)
      ? toCandidate(runEan, {
          origin: 'run',
          ref: refByItemId.get(runEan.id),
          chainRows: chainRowsById.get(runEan.id) ?? [],
        })
      : null;

  return {
    candidates: candidates.slice(0, CANDIDATE_LIMIT * 2),
    eanMatch: eanCandidate,
    // The same product as a catalog row, for the LINK check that asks whether
    // another product holds the entry's barcode (backend plan 0185).
    eanOwner: mainEan ?? (runEan && refByItemId.has(runEan.id) ? runEan : null),
    itemsById,
    runItems,
    chainRowsById,
  };
}

/**
 * The kinds of row a chain's own storefront writes, one row per product id.
 * A leaflet row is keyed by its printed name, and two leaflets can print one
 * product two ways, so a leaflet row says nothing about a second listing.
 */
const STOREFRONT_KINDS = new Set(['OFFICIAL_API', 'OFFICIAL_WEB']);

/**
 * The live storefront rows of the entry's own chain among a product's bound
 * rows, the entry itself left out. A delisted row is gone from the shelf, so
 * the entry may be the same product listed again under a new id. Empty for a
 * leaflet entry, for the reason `STOREFRONT_KINDS` gives.
 */
export function sameChainRows(rows, entry) {
  if (!STOREFRONT_KINDS.has(entry.sourceKind)) {
    return [];
  }
  return (rows ?? [])
    .filter(
      (row) =>
        row.supermarketId === entry.supermarketId &&
        STOREFRONT_KINDS.has(row.sourceKind) &&
        (row.id ?? row.entryId) !== entry.id &&
        (row.status === undefined || row.status === 'ACTIVE') &&
        !row.delistedAt
    )
    .map(chainRowOf);
}

/**
 * The rows this run bound to each product it created, by ref: the row that
 * created it and every row linked onto it since. Read from the decisions file
 * on every call, like `createdRefs`, so a resumed run knows them too.
 */
export function runBindingsOf(records) {
  const bindings = {};
  for (const record of records ?? []) {
    const ref =
      record.decision === 'CREATE'
        ? record.ref
        : record.decision === 'LINK'
          ? record.itemRef
          : null;
    if (!ref) {
      continue;
    }
    const observed = record.expect?.observed ?? {};
    (bindings[ref] ??= []).push({
      id: record.entryId,
      supermarketId: record.supermarketId,
      sourceKind: record.sourceKind ?? null,
      name: record.entryName ?? observed.name ?? null,
      packaging: observed.packaging ?? null,
      unitSize: observed.unitSize ?? null,
      sizeUnit: observed.sizeUnit ?? null,
      packCount: observed.packCount ?? null,
    });
  }
  return bindings;
}

// ---------------------------------------------------------------------------
// Composition, and the candidate set a row was handed (plan 0002)
// ---------------------------------------------------------------------------

/**
 * The rows of one batch: up to `width`, pairwise distinct normalized names.
 *
 * The blind spot of a batch is only the rows earlier in that same batch, so the
 * whole of composition is a set of names. Nothing cleverer, on purpose. The
 * measurement over the real Mercadona assortment says the identical name case
 * is three quarters of the collisions, and a token overlap rule would be
 * guessing at a search whose own notes record that the Spanish stemmer
 * conflates `salado` into `sal`. Overlap composes a batch acceptably and is not
 * fit to be a correctness check; the `decide` time lookup is that check.
 *
 * A row that collides is left where it is rather than dropped. It is the first
 * undecided row on the page next time, which makes it the first row of a later
 * batch, which is where the sequential walk would have shown it the earlier
 * creation anyway.
 */
export function composeBatch(rows, width) {
  const names = new Set();
  const chosen = [];
  for (const row of rows) {
    if (chosen.length >= width) {
      break;
    }
    const key = normalizeName(row?.name);
    if (names.has(key)) {
      continue;
    }
    names.add(key);
    chosen.push(row);
  }
  return chosen;
}

/**
 * What a packet's candidates are, as identities rather than as bytes.
 *
 * A candidate is named by its `itemId` when the main catalog holds it and by
 * its `ref` when this run created it, and those two are the only things a
 * decision can name, so they are the only things a change in the set can
 * matter through. Sorted and deduplicated, so a packet that differs only in the
 * order its candidates were merged in is the same set and not a stale one.
 *
 * The EAN match is folded in because it comes from a lookup of its own: a
 * barcode's owner is a candidate the model was shown whether or not the text
 * search also surfaced it.
 */
export function candidateIdentities({ candidates, eanMatch } = {}) {
  const ids = new Set();
  for (const candidate of [
    ...(candidates ?? []),
    ...(eanMatch ? [eanMatch] : []),
  ]) {
    const id = candidate?.itemId ?? candidate?.ref ?? null;
    if (id) {
      ids.add(id);
    }
  }
  return [...ids].sort();
}

/** Two candidate sets, compared as sets. */
export function sameCandidates(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    return false;
  }
  return (
    before.length === after.length &&
    before.every((id, index) => id === after[index])
  );
}

// ---------------------------------------------------------------------------
// next
// ---------------------------------------------------------------------------

/**
 * Walks the queue to the rows this run has not decided, and answers them.
 *
 * The page is re-read on every call rather than cached across invocations. That
 * costs one request per row, which is nothing beside a model call, and it buys
 * two things: the row is as fresh as the answer about to be recorded against
 * it, and a `next` repeated after a crash answers the same row rather than
 * skipping one.
 *
 * **`count` changes the shape of the answer and nothing else.** Absent, this is
 * the one row it has always been. Given, the answer is `{ rows, remaining }`
 * with up to `count` rows composed by `composeBatch`, which is what lets the
 * caller ask a model about several of them at once (plan 0002).
 *
 * Either way the candidate set each row was handed is recorded in the run
 * directory, because `decide` has to know what the model was shown before it
 * records what the model answered. Only the current batch is kept: a row is
 * dropped from the record when it is decided, so the file stays the size of one
 * batch rather than the size of the run.
 */
export async function next({
  runDir,
  count = null,
  mainPassword,
  makeSession = defaultMakeSession,
  gateways = null,
  // The registry `start` wrote, read off disk rather than off the gateway, so
  // a resumed walk annotates its packets with the brands it started with.
  brands = loadBrands(runDir),
  // The EAN index `start` wrote (plan 0006), read off disk for the same reason.
  sharedEans = readSharedEans(runDir).entries ?? {},
}) {
  const { state, records } = loadRun(runDir);
  const runBindings = runBindingsOf(records);
  const { main, rehearsal } =
    gateways ?? openGateways({ state, makeSession, mainPassword });
  const decided = new Set(state.decidedIds ?? []);
  const width =
    count === null ? 1 : Math.max(1, Math.min(Math.trunc(count), MAX_BATCH));

  let chainIndex = state.chainIndex ?? 0;
  const chains = state.chains.map((chain) => ({ ...chain }));

  while (chainIndex < chains.length) {
    const chain = chains[chainIndex];
    const page = await main.queuePage(chain.supermarketId, {
      cursor: chain.cursor ?? undefined,
      limit: QUEUE_PAGE,
    });
    const items = page?.items ?? [];
    const undecided = items.filter((item) => !decided.has(item.id));

    if (undecided.length > 0) {
      const handouts = {};
      const rows = [];
      // Sequentially, because every one of these is a read against a gateway on
      // the same machine and the batch exists to save model time, not this.
      for (const row of composeBatch(undecided, width)) {
        const { candidates, eanMatch } = await collectCandidates({
          entry: row,
          main,
          rehearsal,
          createdRefs: state.createdRefs,
          runBindings,
        });
        const packet = buildEntryPacket({
          entry: row,
          supermarket: supermarketOf(state, row),
          candidates,
          eanMatch,
          brands,
          supermarkets: state.supermarkets ?? [],
          sharedEan: sharedEans[row.id] ?? null,
        });
        handouts[row.id] = candidateIdentities(packet);
        rows.push(packet);
      }

      writeState(runDir, { ...state, chains, chainIndex, handouts });
      const remaining = Math.max(0, (state.total ?? 0) - decided.size);
      return count === null ? { ...rows[0], remaining } : { rows, remaining };
    }

    if (page?.nextCursor) {
      chain.cursor = page.nextCursor;
    } else {
      chain.exhausted = true;
      chainIndex += 1;
    }
  }

  writeState(runDir, { ...state, chains, chainIndex, handouts: {} });
  return count === null
    ? { done: true, remaining: 0 }
    : { rows: [], remaining: 0, done: true };
}

/**
 * The two sessions a subcommand after `start` needs.
 *
 * The main username comes out of the run directory and the password does not,
 * because the run directory never held one. In the development convention the
 * password is empty and nothing has to be passed; anywhere else the caller
 * repeats `--main-password`.
 *
 * The rehearsal slot is always the `dev-admin` that `luna-slot` seeds, so its
 * credentials are never an argument anywhere in this library.
 */
function openGateways({ state, makeSession, mainPassword }) {
  return {
    main: makeGateway(
      makeSession({
        baseUrl: state.mainUrl,
        ...(state.mainUser ? { username: state.mainUser } : {}),
        ...(mainPassword === undefined ? {} : { password: mainPassword }),
        label: 'main',
      })
    ),
    rehearsal: makeGateway(
      makeSession({ baseUrl: state.rehearsalUrl, label: 'rehearsal' })
    ),
  };
}

/** The registry `start` snapshotted, indexed the way the validators read it. */
function loadBrands(runDir) {
  return indexBrands(readBrands(runDir).brands);
}

/** The chain a row belongs to, from the list `start` recorded. */
function supermarketOf(state, entry) {
  return (
    (state.supermarkets ?? []).find(
      (supermarket) => supermarket.id === entry.supermarketId
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// decide
// ---------------------------------------------------------------------------

/**
 * Judges one answer and records it.
 *
 * A reply that does not even hold the right types answers `retryable: true` and
 * writes nothing, because the caller owns the retry (plan 0098's semantics, now
 * one layer up). `final: true` says the caller has run out of retries, and the
 * row is then recorded as a REVIEW with the parse failure as its issue, which
 * is where the single file tool left such a row too. A name carrying a
 * generation glitch answers the same way, for the same reason and not because
 * of the schema: see `RETRYABLE_ISSUE_CODES`.
 *
 * REVIEW writes nothing anywhere. Only a CREATE that survived every validator
 * reaches the rehearsal catalog, and nothing ever reaches the main one.
 *
 * **The question is checked before the answer is judged** (plan 0002). The two
 * lookups are re-run here, where the creations of the rows decided before this
 * one already exist, and compared against the set `next` handed out. A set that
 * changed means the model was asked the wrong question, so nothing is written
 * and the answer is `{ stale: true, packet }` carrying the question it should
 * have been asked. That is a lookup and not a prediction, which is why it runs
 * here rather than while the batch was being composed.
 */
export async function decide({
  runDir,
  entryId,
  input,
  final = false,
  mainPassword,
  makeSession = defaultMakeSession,
  gateways = null,
  // Absent, the `categories.json` `start` wrote, read only once an answer
  // reaches the validators, so a row that is already decided is refused for
  // that before anything else is read.
  vocabularies = null,
  // The same file `next` read. No step after `start` asks the gateway for a
  // brand, which is what makes a resumed run one run (plan 0004).
  brands = loadBrands(runDir),
  // The EAN index `start` wrote (plan 0006).
  sharedEans = readSharedEans(runDir).entries ?? {},
}) {
  const { state, records } = loadRun(runDir);
  const runBindings = runBindingsOf(records);
  if ((state.decidedIds ?? []).includes(entryId)) {
    throw new Error(`Entry ${entryId} is already in ${decisionsPath(runDir)}.`);
  }
  const { main, rehearsal } =
    gateways ?? openGateways({ state, makeSession, mainPassword });
  const decided = new Set(state.decidedIds ?? []);
  const remainingNow = () => Math.max(0, (state.total ?? 0) - decided.size);
  const remainingAfter = () =>
    Math.max(0, (state.total ?? 0) - decided.size - 1);

  // The set `next` handed this row out with, when a `next` handed it out at
  // all. Driven by hand there is none, and then there is nothing to compare
  // against and nothing that could have gone stale: the caller saw whatever it
  // saw. Only a row this run handed out can be checked.
  const handout = (state.handouts ?? {})[entryId] ?? null;

  let entry = handout ? await findEntry({ main, state, entryId }) : null;
  let collected = null;
  if (entry) {
    collected = await collectCandidates({
      entry,
      main,
      rehearsal,
      createdRefs: state.createdRefs,
      runBindings,
    });
    const now = candidateIdentities(collected);
    if (!sameCandidates(handout, now)) {
      const packet = buildEntryPacket({
        entry,
        supermarket: supermarketOf(state, entry),
        candidates: collected.candidates,
        eanMatch: collected.eanMatch,
        brands,
        supermarkets: state.supermarkets ?? [],
        sharedEan: sharedEans[entryId] ?? null,
      });
      // The refreshed set becomes the handout, so the answer to the refreshed
      // question is judged against the question that was asked. Without that
      // the re-ask would go stale again on the same lookup, forever.
      writeState(runDir, {
        ...state,
        handouts: { ...(state.handouts ?? {}), [entryId]: now },
        reasks: (state.reasks ?? 0) + 1,
      });
      return {
        accepted: false,
        retryable: false,
        stale: true,
        decision: null,
        issues: [],
        packet: { ...packet, remaining: remainingNow() },
        remaining: remainingNow(),
      };
    }
  }

  // A row whose EAN another queued row of its chain prints is a REVIEW whatever
  // the model answers (plan 0006), so an answer that could buy a second attempt
  // buys nothing here: the second attempt would be demoted exactly the same.
  const sharedWith = sharedEans[entryId] ?? null;

  const shape = checkDecisionShape(input);
  if (!shape.ok && !final && !sharedWith) {
    return {
      accepted: false,
      retryable: true,
      decision: null,
      issues: [issue('MODEL_OUTPUT_INVALID', shape.error)],
      remaining: remainingNow(),
    };
  }

  entry = entry ?? (await findEntry({ main, state, entryId }));
  if (!entry) {
    throw new Error(
      `Entry ${entryId} is not on the queue page the walk is standing on. It was decided or rejected elsewhere.`
    );
  }
  const supermarket = supermarketOf(state, entry);

  // The optimistic check plan 0100 re-asserts on the server, read here at
  // decide time. A stale file then dies on the server with zero writes.
  // `observed` is the content the decision was made on (plan 0277): on this
  // cluster both are sent and compared, and a replay to another cluster sends
  // `observed` alone, which survives a walk that saw the row again unchanged.
  const expect = {
    status: entry.status ?? null,
    lastSeenAt: entry.lastSeenAt ?? null,
    observed: observedOf(entry),
  };
  const shared = sharedEanIssue(entry, sharedWith);

  if (!shape.ok) {
    return record({
      runDir,
      state,
      entry,
      expect,
      decision: 'REVIEW',
      proposedDecision: null,
      confidence: 0,
      issues: [
        issue('MODEL_OUTPUT_INVALID', shape.error),
        ...(shared ? [shared] : []),
      ],
      reasoning: '',
      remaining: remainingAfter(),
    });
  }

  const proposal = shape.decision;

  // The model's own notes are reported and never decide anything. Only what the
  // library found for itself demotes a decision.
  const found = [];
  if (proposal.confidence < CONFIDENCE_THRESHOLD) {
    found.push(
      issue(
        'LOW_CONFIDENCE',
        `Confidence ${proposal.confidence} is below the ${CONFIDENCE_THRESHOLD} threshold.`
      )
    );
  }
  if (shared) {
    found.push(shared);
  }

  // Collected once. The staleness check above already ran the two lookups when
  // this row was handed out by a `next`, and re-running them here would be the
  // same two answers at twice the cost.
  collected =
    collected ??
    (await collectCandidates({
      entry,
      main,
      rehearsal,
      createdRefs: state.createdRefs,
      runBindings,
    }));
  const { candidates, itemsById, runItems } = collected;
  // The product that holds the entry's own real barcode, in either catalog.
  const rowEanOwner = collected.eanOwner ?? null;

  // What the model was shown, as the ids and refs it could name (plan 0006).
  // The handout when a `next` handed this row out, which the staleness check
  // above has just proved equal to the lookups; the lookups themselves when the
  // row is driven by hand, because those are what such a caller saw. A LINK
  // may only name one of these. The catalog is not asked about any other id,
  // since holding it is not the same as having been compared against it.
  const shown = new Set(handout ?? candidateIdentities(collected));

  let linkTarget = null;
  let linkRef = null;
  let linkTargetShown = true;
  if (proposal.decision === 'LINK') {
    const named = proposal.itemId ?? proposal.itemRef;
    // An unshown name is left unresolved: the validator names the slip, and
    // it is retryable.
    linkTargetShown = shown.has(named);
    if (linkTargetShown && proposal.itemId) {
      linkTarget = itemsById.get(proposal.itemId) ?? null;
    } else if (linkTargetShown) {
      const created = [...runItems.values()].find(
        (row) => row.ref === proposal.itemRef
      );
      linkTarget = created?.item ?? null;
      linkRef = created ? proposal.itemRef : null;
    }
  }

  let eanOwner = null;
  if (proposal.decision === 'CREATE' && proposal.item?.ean) {
    eanOwner = await main.findByEan(proposal.item.ean);
  }

  const vocabulary = vocabularies ?? loadRunVocabularies(runDir);
  found.push(
    ...validateDecision({
      decision: proposal,
      entry,
      supermarket,
      linkTarget,
      linkTargetShown,
      linkTargetChainRows: linkTarget
        ? (collected.chainRowsById?.get(linkTarget.id) ?? [])
        : [],
      eanOwner,
      rowEanOwner,
      brands,
      supermarkets: state.supermarkets ?? [],
      categories: vocabulary.categories,
      units: vocabulary.units,
      // What the run was started against, not what is running now. A run
      // directory is walked by many invocations and the answer has to be the
      // same in all of them.
      local: state.local === true,
    })
  );

  // A glitched name is the generation going wrong for one token rather than a
  // judgment the model stands by, so it buys the same second attempt an
  // unparseable reply buys. Nothing is written, exactly as nothing is written
  // for a `MODEL_OUTPUT_INVALID`, and `final: true` falls through to the REVIEW
  // below carrying the code.
  //
  // A shared EAN outranks all of that. The row is a REVIEW whatever a second
  // attempt answers, so asking one would be model time spent on nothing.
  const retryable = retryableIssues(found);
  if (retryable.length > 0 && !final && !shared) {
    return {
      accepted: false,
      retryable: true,
      decision: null,
      issues: retryable,
      remaining: remainingNow(),
    };
  }

  const outcome = found.length > 0 ? 'REVIEW' : proposal.decision;

  if (outcome !== 'CREATE') {
    return record({
      runDir,
      state,
      entry,
      expect,
      decision: outcome,
      proposedDecision:
        outcome === proposal.decision ? null : proposal.decision,
      itemId: outcome === 'LINK' ? proposal.itemId : null,
      itemRef: outcome === 'LINK' ? linkRef : null,
      confidence: proposal.confidence,
      issues: [...proposal.issues, ...found],
      reasoning: proposal.reasoning,
      candidateCount: candidates.length,
      remaining: remainingAfter(),
    });
  }

  // The rehearsal write. It is a plain catalog item create against the slot, so
  // the next row's search sees this product the way production would.
  const ref = refFor(entry.id);
  let rehearsalItemId = null;
  let item = proposal.item;
  const issues = [...proposal.issues, ...found];
  try {
    // The slot's own ids for the slugs, because the catalog create route takes
    // ids (backend plan 0166). The recorded item keeps them for a resume.
    item = withCategoryIds(proposal.item, await rehearsal.listCategories());
    // The row's own count goes onto the recorded item (backend plan 0177), so
    // a resume that rebuilds the rehearsal from the record alone writes the
    // same product this write does. Only a count the row read is recorded.
    //
    // A wash row is the exception (plan 0007). A wash is no pack count, and a
    // row read before backend plan 0270 can still hold one, so the item states
    // a null of its own: both creates then write none, and the bulk route does
    // not fall back to the row's.
    if (isWashFormat(entry.sizeFormat) && item.packCount === undefined) {
      item = { ...item, packCount: null };
    } else if (entry.packCount !== null && entry.packCount !== undefined) {
      item = { ...item, rowPackCount: entry.packCount };
    }
    const created = await rehearsal.createItem(toCreateItemBody(item));
    rehearsalItemId = created?.id ?? null;
  } catch (error) {
    issues.push(
      issue('REHEARSAL_WRITE_FAILED', String(error?.message ?? error))
    );
  }

  if (!rehearsalItemId) {
    return record({
      runDir,
      state,
      entry,
      expect,
      decision: 'REVIEW',
      proposedDecision: 'CREATE',
      confidence: proposal.confidence,
      issues,
      reasoning: proposal.reasoning,
      candidateCount: candidates.length,
      remaining: remainingAfter(),
    });
  }

  return record({
    runDir,
    state,
    entry,
    expect,
    decision: 'CREATE',
    proposedDecision: null,
    item,
    ref,
    rehearsalItemId,
    confidence: proposal.confidence,
    issues,
    reasoning: proposal.reasoning,
    candidateCount: candidates.length,
    remaining: remainingAfter(),
  });
}

/** The entry as the queue answers it now, found on the page the walk stands on. */
async function findEntry({ main, state, entryId }) {
  for (const chain of state.chains) {
    const page = await main.queuePage(chain.supermarketId, {
      cursor: chain.cursor ?? undefined,
      limit: QUEUE_PAGE,
    });
    const row = (page?.items ?? []).find((item) => item.id === entryId);
    if (row) {
      return row;
    }
  }
  return null;
}

function record({
  runDir,
  state,
  entry,
  expect,
  decision,
  proposedDecision = null,
  itemId = null,
  itemRef = null,
  item = null,
  ref = null,
  rehearsalItemId = null,
  confidence,
  issues,
  reasoning,
  candidateCount = null,
  remaining,
}) {
  const row = {
    entryId: entry.id,
    entryName: entry.name,
    supermarketId: entry.supermarketId,
    // Read back by `runBindingsOf`: only a storefront row says its chain
    // lists the product once.
    sourceKind: entry.sourceKind ?? null,
    expect,
    decision,
    proposedDecision,
    itemId,
    itemRef,
    item,
    ref,
    rehearsalItemId,
    confidence,
    issues,
    reasoning,
    candidateCount,
    decidedAt: new Date().toISOString(),
  };
  // A decided row is never asked again, so the set it was handed is no longer
  // anything to compare against. Dropping it here keeps the record the size of
  // one batch instead of the size of the run.
  const handouts = { ...(state.handouts ?? {}) };
  delete handouts[entry.id];
  appendDecision(runDir, { ...state, handouts }, row);
  return {
    accepted: decision !== 'REVIEW',
    retryable: false,
    decision: row,
    issues,
    remaining,
  };
}

// ---------------------------------------------------------------------------
// end
// ---------------------------------------------------------------------------

/**
 * The brands this run wrote that the registry does not hold, by count.
 *
 * Read off the `BRAND_UNREGISTERED` issues the validators raised, which carry
 * the key and the spelling beside the sentence for exactly this. `spelling` is
 * the one the model wrote most often, because one key is usually several
 * spellings and the operator registering it wants the one people write.
 *
 * The back office suggestions list reads the queue rather than this file, so
 * this is the run's own summary and nothing downstream depends on it.
 */
export function countUnregisteredBrands(records) {
  const byKey = new Map();
  for (const row of records ?? []) {
    for (const entry of row.issues ?? []) {
      if (entry?.code !== 'BRAND_UNREGISTERED' || !entry.brandKey) {
        continue;
      }
      const found = byKey.get(entry.brandKey) ?? {
        key: entry.brandKey,
        rows: 0,
        spellings: new Map(),
      };
      found.rows += 1;
      const spelling = entry.brand ?? entry.brandKey;
      found.spellings.set(spelling, (found.spellings.get(spelling) ?? 0) + 1);
      byKey.set(entry.brandKey, found);
    }
  }
  return [...byKey.values()]
    .map((found) => ({
      key: found.key,
      spelling: [...found.spellings.entries()].sort(
        (a, b) => b[1] - a[1]
      )[0][0],
      rows: found.rows,
    }))
    .sort((a, b) => b.rows - a.rows || a.key.localeCompare(b.key));
}

/**
 * Counts per decision, every REVIEW with its issues, and the caller's usage.
 *
 * The re-ask rate is reported beside them (plan 0002), because the 2.6% the
 * plan predicts is a prediction from one chain's dump and the run is the thing
 * that knows. A chain that clusters differently says so here rather than in a
 * table somebody would have to believe.
 */
export function end({ runDir, usage = null }) {
  const { state, header, records } = loadRun(runDir);

  const counts = { LINK: 0, CREATE: 0, REVIEW: 0 };
  for (const row of records) {
    counts[row.decision] = (counts[row.decision] ?? 0) + 1;
  }

  const stale = state.reasks ?? 0;
  const reasks = {
    stale,
    decided: records.length,
    rate: records.length > 0 ? stale / records.length : 0,
  };

  const path = writeReport(runDir, {
    runId: state.runId,
    mainUrl: state.mainUrl,
    rehearsalUrl: state.rehearsalUrl,
    model: state.model,
    startedAt: header?.startedAt ?? state.startedAt,
    endedAt: new Date().toISOString(),
    total: state.total ?? records.length,
    decided: records.length,
    counts,
    reasks,
    unregisteredBrands: countUnregisteredBrands(records),
    usage,
    reviews: records
      .filter((row) => row.decision === 'REVIEW')
      .map((row) => ({
        entryId: row.entryId,
        entryName: row.entryName,
        proposedDecision: row.proposedDecision,
        confidence: row.confidence,
        issues: row.issues,
      })),
  });

  return { report: path, counts, decided: records.length, reasks };
}

// ---------------------------------------------------------------------------
// propose-brands (plan 0006)
// ---------------------------------------------------------------------------

/** The route `propose-brands` writes a body for (backend plan 0160). */
export const REGISTER_MANY_ROUTE =
  'POST /v1/admin/catalog/brands/register-many';

/** How many brands `brands/register-many` takes in one request (backend plan 0160). */
export const REGISTER_MANY_LIMIT = 200;

/** The longest label the route takes (`BRAND_LABEL_MAX_LENGTH` in the contracts). */
export const BRAND_LABEL_MAX_LENGTH = 120;

/**
 * The request bodies for a tally, at most `REGISTER_MANY_LIMIT` brands each.
 *
 * Each row carries only what `RegisterBrandsEntryDto` declares, because the
 * gateway rejects any other field. `privateLabelSupermarketId` is null: the
 * queue cannot say which chain owns a house label, so a person fills in that
 * chain's id or leaves it null. An empty tally is no body at all, because the
 * route refuses an empty list.
 */
export function registerManyBodies(tally) {
  const bodies = [];
  for (let i = 0; i < tally.length; i += REGISTER_MANY_LIMIT) {
    bodies.push({
      brands: tally.slice(i, i + REGISTER_MANY_LIMIT).map((brand) => ({
        label: brand.label,
        privateLabelSupermarketId: null,
      })),
    });
  }
  return bodies;
}

/**
 * The brands the queue prints and the registry does not hold, grouped by key.
 *
 * `rows` are queue entries. A key the registry already holds is left out, and
 * so is an entry that prints no brand. Each brand answers every spelling the
 * chains printed for it, most printed first, how many entries print it, and
 * the label `suggestBrandLabel` makes of those spellings.
 */
export function tallyPrintedBrands(rows, registered = new Map()) {
  const byKey = new Map();
  for (const row of rows ?? []) {
    const printed = typeof row?.brand === 'string' ? row.brand.trim() : '';
    const key = brandKey(printed);
    if (!key || registered.has(key)) {
      continue;
    }
    const found = byKey.get(key) ?? { key, entries: 0, spellings: new Map() };
    found.entries += 1;
    found.spellings.set(printed, (found.spellings.get(printed) ?? 0) + 1);
    byKey.set(key, found);
  }
  return [...byKey.values()]
    .map((found) => {
      const printed = [...found.spellings.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([spelling]) => spelling);
      return {
        label: suggestBrandLabel(printed),
        key: found.key,
        printed,
        entries: found.entries,
      };
    })
    .sort((a, b) => b.entries - a.entries || a.key.localeCompare(b.key));
}

/**
 * Reads the queue with no model and writes the brands to register as a file.
 *
 * The CLI registers nothing (plan 0006). The file is a proposal: a person reads
 * it, corrects a label, drops what is not a brand, sets a house label's
 * `privateLabelSupermarketId`, and sends the file as it is to
 * `brands/register-many`. Each file is that route's body and holds nothing
 * else, since the gateway rejects unknown fields. The `key`, `printed` and
 * `entries` of each brand, and the chain ids, are in the notes file beside it.
 * More than `REGISTER_MANY_LIMIT` brands are split into one file per request.
 *
 * It needs no run: `start` stops on an empty registry before it writes one and
 * prints this command instead. When the directory does hold a run, the urls,
 * the username and the chains are read from it, so the proposal is about the
 * queue that run walks.
 */
export async function proposeBrands({
  runDir,
  mainUrl = null,
  mainUser,
  mainPassword,
  chain = null,
  makeSession = defaultMakeSession,
  gateway = null,
}) {
  const state = existsSync(statePath(runDir)) ? loadRun(runDir).state : null;
  const url = mainUrl ?? state?.mainUrl ?? null;
  if (!url && !gateway) {
    throw new Error(
      `${runDir} holds no run, so propose-brands needs --main-url to know which queue to read.`
    );
  }

  const username = mainUser ?? state?.mainUser ?? null;
  const main =
    gateway ??
    makeGateway(
      makeSession({
        baseUrl: url,
        ...(username ? { username } : {}),
        ...(mainPassword === undefined ? {} : { password: mainPassword }),
        label: 'main',
      })
    );
  await main.session.verify();

  const supermarkets = await main.listSupermarkets();
  const registered = indexBrands(await main.listBrands());
  const chainIds = state
    ? state.chains.map((entry) => entry.supermarketId)
    : supermarkets
        .filter((supermarket) => !chain || supermarket.id === chain)
        .map((supermarket) => supermarket.id);
  if (chainIds.length === 0) {
    throw new Error(
      chain
        ? `No catalog supermarket answers to ${chain}.`
        : 'The main catalog holds no supermarkets, so there is no queue to read.'
    );
  }

  const rows = [];
  for (const supermarketId of chainIds) {
    await walkQueue(main, supermarketId, (row) => rows.push(row));
  }

  const brands = tallyPrintedBrands(rows, registered);
  const bodies = registerManyBodies(brands);
  // The bodies hold only what the route takes, because it rejects any other
  // field. What a person reads while editing them goes in the notes file.
  const { files, notesFile } = writeBrandsToRegister(runDir, bodies, {
    route: REGISTER_MANY_ROUTE,
    chains: supermarkets
      .filter((supermarket) => chainIds.includes(supermarket.id))
      .map((supermarket) => ({
        supermarketId: supermarket.id,
        name: chainName(supermarket),
      })),
    brands,
  });

  const notes = [];
  if (files.length === 0) {
    notes.push(
      'Nothing was registered, and the queue prints no brand the registry lacks, so there is no body to send.'
    );
  } else {
    notes.push(
      `Nothing was registered. Edit ${files.map((path) => basename(path)).join(', ')}: correct a label, drop a row that is not a brand, and on a house label set privateLabelSupermarketId to the chain id ${basename(notesFile)} lists. Then send each file as it is to ${REGISTER_MANY_ROUTE}. The route derives each key from the label, so a label a brand already holds answers EXISTS and writes nothing.`
    );
  }
  if (files.length > 1) {
    notes.push(
      `${brands.length} brands is more than the ${REGISTER_MANY_LIMIT} one request takes, so they are split into ${files.length} files. Send them in ${files.length} requests.`
    );
  }
  const long = brands.filter(
    (brand) => brand.label.length > BRAND_LABEL_MAX_LENGTH
  );
  if (long.length > 0) {
    notes.push(
      `${long.length} labels are longer than the ${BRAND_LABEL_MAX_LENGTH} characters the route takes. Shorten them, or the whole request is refused: ${long.map((brand) => brand.label).join(', ')}.`
    );
  }

  return {
    file: files[0] ?? null,
    files,
    notesFile,
    entries: rows.length,
    withBrand: rows.filter((row) => brandKey(row?.brand)).length,
    registered: registered.size,
    proposed: brands.length,
    notes,
  };
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

/**
 * Replays a decisions file into the main catalog. No model, no slot.
 *
 * One request, so the file lands whole or not at all (plan 0100). A file the
 * server refuses leaves the queue exactly as it was, which is the point of
 * deciding and applying being two acts.
 *
 * **A refusal is a 201 answer, not an error.** The route reports which row
 * failed which check rather than throwing, because a problem document carries
 * one message for a thousand rows. So the verdict is `applied`, a boolean the
 * server decided, and this function passes it through beside `failedStep`,
 * `error` and `orphanedItemIds`. The CLI turns a false verdict into a non zero
 * exit, so a shell replaying a stale file is not told it succeeded.
 *
 * **`targetUrl` replaces the header's url, and only the replay passes it**
 * (curation CLI plan 0006, section 6). It does so only for a file whose every
 * operation expects the row's content (backend plan 0277) and no
 * `lastSeenAt`, which is what makes a file decided on one cluster safe to send
 * to another. Without it a file decided against another url is refused.
 */
export async function apply({
  mainUrl,
  mainUser,
  mainPassword,
  file,
  targetUrl = null,
  route = BULK_ENTRY_DECISIONS_PATH,
  makeSession = defaultMakeSession,
  session = null,
}) {
  const lines = readJsonl(file);
  const header = lines.find((line) => line.header) ?? null;
  const records = lines.filter((line) => !line.header);

  if (!header) {
    throw new Error(`${file} has no header line. It is not a decisions file.`);
  }
  if (
    targetUrl === null &&
    normalizeUrl(header.mainUrl) !== normalizeUrl(mainUrl)
  ) {
    throw new Error(
      `${file} was decided against ${header.mainUrl} and you are applying it to ${normalizeUrl(mainUrl)}. Refusing.`
    );
  }

  const operations = buildOperations(records);
  if (operations.length > MAX_OPERATIONS) {
    throw new Error(
      `${file} holds ${operations.length} operations and the route caps a request at ${MAX_OPERATIONS}. Refusing: chunking it would break the all or nothing promise.`
    );
  }
  if (operations.length === 0) {
    return {
      runId: header.runId,
      operations: 0,
      applied: true,
      appliedOperations: 0,
      failedStep: null,
      error: null,
      results: [],
      priceSkips: [],
      orphanedItemIds: [],
    };
  }

  const admin =
    session ??
    makeSession({
      baseUrl: targetUrl ?? mainUrl,
      username: mainUser,
      password: mainPassword,
      label: targetUrl === null ? 'main' : 'target',
    });

  const answer = await admin.fetch(route, {
    method: 'POST',
    body: { runId: header.runId, operations },
  });

  const results = answer?.results ?? [];
  return {
    runId: answer?.runId ?? header.runId,
    operations: operations.length,
    // The file level verdict, which is the server's and not a count. A refused
    // file answers 201 with `applied: false`, so a caller reading only the
    // status code, or only how many rows say `applied`, cannot tell a file that
    // landed from one the first check threw out.
    applied: answer?.applied === true,
    appliedOperations: results.filter((result) => result.applied).length,
    // Which of the four steps refused it, and why, when no single row was at
    // fault. Without these an operator holding a refused file is told nothing.
    failedStep: answer?.failedStep ?? null,
    error: answer?.error ?? null,
    results,
    priceSkips: answer?.priceSkips ?? [],
    // Products step two created that a step three failure could not delete.
    // Unbound and nobody's, and reported rather than swallowed.
    orphanedItemIds: answer?.orphanedItemIds ?? [],
  };
}

/**
 * The fields of a queue entry a decision is made on (plan 0277, section 1),
 * exactly as the queue listing printed them, with null where the row holds
 * nothing. Prices are left out: they move every week and the bind writes the
 * prices the row holds when the file lands.
 */
export function observedOf(entry) {
  return {
    name: entry.name,
    brand: entry.brand ?? null,
    ean: entry.ean ?? null,
    sizeFormat: entry.sizeFormat ?? null,
    unitSize: entry.unitSize ?? null,
    sizeUnit: entry.sizeUnit ?? null,
    packCount: entry.packCount ?? null,
    soldByWeight: entry.soldByWeight ?? false,
    approxWeight: entry.approxWeight ?? null,
    // The container the chain printed (decision 154a): the matcher tells a can
    // from a bottle of one name and size by it.
    packaging: entry.packaging ?? null,
  };
}

/**
 * The operations plan 0100's route names, in the order they were decided.
 *
 * A REVIEW contributes none: it was never a decision, only a row handed back to
 * the queue. A LINK onto a product this run created carries `itemRef` rather
 * than an id, which the server resolves against the `createItem` that made it.
 */
export function buildOperations(records) {
  const operations = [];
  for (const row of records) {
    if (row.decision === 'CREATE') {
      operations.push({
        op: 'createItem',
        entryId: row.entryId,
        ref: row.ref,
        item: toBulkCreateItem(row.item),
        expect: row.expect,
      });
    } else if (row.decision === 'LINK') {
      operations.push({
        op: 'accept',
        entryId: row.entryId,
        ...(row.itemId ? { itemId: row.itemId } : { itemRef: row.itemRef }),
        expect: row.expect,
      });
    }
  }
  return operations;
}
