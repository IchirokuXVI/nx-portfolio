/**
 * The shape of a decision and the nine validators (plan 0001).
 *
 * Carried over unchanged from backend plan 0098. Nothing here talks to a
 * gateway, reads a file or knows what a run directory is: it takes what the
 * model answered plus what the caller already fetched, and says what is wrong
 * with it.
 */

import {
  barcodesOf,
  brandKey,
  canonicalBrand,
  carriesBrand,
  carriesGlitch,
  carriesOnlyVolume,
  carriesSize,
  chainName,
  chainNamesById,
  endsInPack,
  findBrand,
  findCanonicalBrand,
  isWashFormat,
  PACK_COUNT_MAX,
  PACK_COUNT_MIN,
  PIECE_COUNT_MAX,
  PIECE_COUNT_MIN,
  printedUnit,
  productGtin,
  sameBaseSize,
  sourceBrands,
  toBaseSize,
  toBaseUnit,
} from './rules.mjs';

/** Below this a decision is a REVIEW, whatever the model wrote. */
export const CONFIDENCE_THRESHOLD = 0.9;

/**
 * The issues that buy the model a second attempt rather than a REVIEW.
 *
 * Every other validator reports a judgment the model made and stands by: a
 * format that does not match, a name that carries its brand, a private label
 * on the wrong chain. Asking again would get the same answer, so the row goes
 * to a person.
 *
 * `NAME_GLITCH` is the one that is not a judgment. A digit inside a word is the
 * generation going wrong for one token, and the same row asked again almost
 * always comes back spelled correctly, which makes it a `MODEL_OUTPUT_INVALID`
 * in every way but the shape of the reply. So `decide` answers `retryable` on
 * it and writes nothing, and a second glitch on the same row is recorded as a
 * REVIEW carrying the code, exactly as a second unparseable reply is.
 *
 * `BRAND_IS_LINKED` is the second one (plan 0005), and it is not a judgment
 * either. The model wrote a brand a person registered as a spelling of another
 * brand, and the answer the row needs is a fact the registry holds rather than
 * one anybody has to weigh: the detail names the correct brand, so the second
 * attempt is asked a question the first one was not. Nothing is written until
 * it answers, and a second miss is the REVIEW a person reads.
 *
 * `LINK_TARGET_NOT_SHOWN` is the third (plan 0006). The model named a product
 * the packet did not show it, which is a slip rather than a judgment about the
 * candidates it did see, and the second attempt is told which ones it may
 * name.
 *
 * `CHAIN_ALREADY_LISTS` is the fourth. The LINK target already holds a live row
 * of the entry's own chain. The packet showed that row as `chainRows`, and the
 * detail names it again, so the second attempt is asked to compare the entry
 * with that row. The usual answer is a CREATE that names the difference.
 */
export const RETRYABLE_ISSUE_CODES = new Set([
  'NAME_GLITCH',
  'BRAND_IS_LINKED',
  'LINK_TARGET_NOT_SHOWN',
  'CHAIN_ALREADY_LISTS',
]);

/** Whether these issues are worth asking the same row about once more. */
export function retryableIssues(issues) {
  return (issues ?? []).filter((entry) =>
    RETRYABLE_ISSUE_CODES.has(entry?.code)
  );
}

const DECISIONS = new Set(['LINK', 'CREATE', 'REVIEW']);

export function issue(code, detail) {
  return { code, detail };
}

function isString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function normalizeIssues(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((entry) => {
      if (isString(entry)) {
        return { code: 'MODEL_NOTE', detail: entry };
      }
      if (entry && typeof entry === 'object') {
        return {
          code: isString(entry.code) ? entry.code : 'MODEL_NOTE',
          detail: isString(entry.detail) ? entry.detail : '',
        };
      }
      return null;
    })
    .filter(Boolean);
}

/**
 * The local schema check.
 *
 * Types only. A category outside the vocabulary is a validator's business, not
 * a parse failure, because the difference matters: a malformed reply is retried
 * and a wrong value is reported.
 *
 * A LINK carries either `itemId` (a real catalog product) or `itemRef` (one
 * this run created in the rehearsal catalog and which has no real id until
 * `apply`). The merged candidate list is where the model met the second kind.
 */
export function checkDecisionShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'the reply is not a JSON object' };
  }
  if (!DECISIONS.has(value.decision)) {
    return {
      ok: false,
      error: `"decision" must be one of LINK, CREATE, REVIEW, got ${JSON.stringify(value.decision)}`,
    };
  }
  if (typeof value.confidence !== 'number' || Number.isNaN(value.confidence)) {
    return { ok: false, error: '"confidence" must be a number' };
  }
  if (value.confidence < 0 || value.confidence > 1) {
    return { ok: false, error: '"confidence" must be between 0 and 1' };
  }

  const decision = {
    decision: value.decision,
    itemId: null,
    itemRef: null,
    item: null,
    confidence: value.confidence,
    issues: normalizeIssues(value.issues),
    reasoning: isString(value.reasoning) ? value.reasoning.trim() : '',
  };

  if (value.decision === 'LINK') {
    if (isString(value.itemId)) {
      decision.itemId = value.itemId.trim();
    } else if (isString(value.itemRef)) {
      decision.itemRef = value.itemRef.trim();
    } else {
      return { ok: false, error: 'a LINK needs an "itemId" or an "itemRef"' };
    }
  }

  if (value.decision === 'CREATE') {
    const item = value.item;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'a CREATE needs an "item" object' };
    }
    if (!isString(item.nameEs)) {
      return { ok: false, error: 'a CREATE needs "item.nameEs"' };
    }
    // Both names, always (backend plan 0184). The bulk route translates
    // nothing and refuses a product with no English name, so a reply without
    // one is a malformed reply and is asked again, like a missing unit.
    if (!isString(item.nameEn)) {
      return { ok: false, error: 'a CREATE needs "item.nameEn"' };
    }
    const categorySlugs = Array.isArray(item.categorySlugs)
      ? [
          ...new Set(
            item.categorySlugs.filter(isString).map((slug) => slug.trim())
          ),
        ]
      : [];
    if (categorySlugs.length === 0) {
      return {
        ok: false,
        error:
          'a CREATE needs "item.categorySlugs", one or more category slugs',
      };
    }
    if (!isString(item.defaultUnit)) {
      return { ok: false, error: 'a CREATE needs "item.defaultUnit"' };
    }
    if (
      item.unitSize !== null &&
      item.unitSize !== undefined &&
      typeof item.unitSize !== 'number'
    ) {
      return { ok: false, error: '"item.unitSize" must be a number or null' };
    }
    // How many the pack holds (backend plans 0162 and 0177). Optional, and a
    // count of 1 is not a pack, so absent and 1 mean the same thing: the
    // decision states no count and the create takes the row's own. A null is
    // a statement (plan 0007): the product has no pack count, whatever the row
    // read, which is how a count of pieces the chain wrote as a pack count is
    // taken off it.
    const statesPackCount =
      item.packCount !== null &&
      item.packCount !== undefined &&
      item.packCount !== 1;
    if (
      statesPackCount &&
      !(
        Number.isInteger(item.packCount) &&
        item.packCount >= PACK_COUNT_MIN &&
        item.packCount <= PACK_COUNT_MAX
      )
    ) {
      return {
        ok: false,
        error: `"item.packCount" must be a whole number from ${PACK_COUNT_MIN} to ${PACK_COUNT_MAX}, or null`,
      };
    }
    // How many small pieces the whole product holds (backend plan 0278, plan
    // 0007). Absent, null and 1 state nothing, as a pack count of 1 does. Only
    // the type is a shape error here: the bounds and the rules that read the
    // entry are `PIECE_COUNT_NOT_ALLOWED` in `validateDecision`, which is a
    // judgment the model made and is not asked again.
    const statesPieceCount =
      item.pieceCount !== null &&
      item.pieceCount !== undefined &&
      item.pieceCount !== 1;
    if (statesPieceCount && typeof item.pieceCount !== 'number') {
      return {
        ok: false,
        error: '"item.pieceCount" must be a whole number or null',
      };
    }
    decision.item = {
      nameEs: item.nameEs.trim(),
      nameEn: item.nameEn.trim(),
      brand: isString(item.brand) ? item.brand.trim() : null,
      unitSize:
        item.unitSize === null || item.unitSize === undefined
          ? null
          : item.unitSize,
      defaultUnit: item.defaultUnit.trim(),
      categorySlugs,
      // A real barcode or none (backend plan 0184). The prompt asks for the
      // entry's own barcode, and 211 entries of one chain printed a code of
      // its scales there. Catalog refuses such a code on a product, so it is
      // dropped here, once, and the rehearsal create and the bulk create then
      // agree. The entry keeps what the chain printed.
      ean: productGtin(item.ean),
      // Present only when the decision states one, or states none with a
      // null. An absent key is what lets the bulk route fall back to the count
      // the row itself read, and a null is what tells it not to (plan 0007).
      ...(statesPackCount ? { packCount: item.packCount } : {}),
      ...(item.packCount === null ? { packCount: null } : {}),
      // Present only when the decision states one, so a decision file from
      // before plan 0007 produces the same requests it always did.
      ...(statesPieceCount ? { pieceCount: item.pieceCount } : {}),
    };
  }

  return { ok: true, decision };
}

function sameNumber(a, b) {
  return Number(a) === Number(b);
}

/**
 * The issue a row whose EAN other queued rows of its chain share carries
 * (plan 0006), or null when it shares none.
 *
 * Not a validator of the answer. It is a fact about the queue that `start`
 * read, and it demotes whatever the model answered: a LINK cannot tell two
 * products printing one barcode apart, because an equal EAN on both sides is
 * exactly what passes the EAN check, and two CREATEs carrying one barcode
 * collide on the catalog's unique EAN. So it is not retryable either, since
 * no second answer changes it.
 */
export function sharedEanIssue(entry, sharedWith) {
  if (!Array.isArray(sharedWith) || sharedWith.length === 0) {
    return null;
  }
  return issue(
    'SHARED_EAN',
    `EAN ${entry?.ean ?? '(unknown)'} is also printed on queued entries ${sharedWith.join(', ')} of this chain, so a person tells them apart.`
  );
}

/**
 * A size as a person reads it, with its unit when there is one, and the pack
 * count and the piece count beside it when the side states them (plan 0007).
 */
function describeSize(size, unit, packCount = null, pieceCount = null) {
  const text = unit ? `${size} ${unit}` : String(size);
  const counts = [
    ...(packCountOf(packCount) === null ? [] : [`pack of ${packCount}`]),
    ...(packCountOf(pieceCount) === null ? [] : [`${pieceCount} pieces`]),
  ];
  return counts.length === 0 ? text : `${text} (${counts.join(', ')})`;
}

/**
 * The entry's size in its family's base unit, or null (backend plan 0177).
 *
 * **The row's own `sizeUnit` first.** The adapter that read the size states
 * which catalog unit the number is in, and that is the only thing that can:
 * one source converts `75cl` to 750 and another keeps `6x33cl` at 198, so the
 * printed text is right for one of them and wrong for the other. A stated unit
 * needs no factor, because the number is already in it.
 *
 * **The printed text only for a row with no `sizeUnit`**, which is a row no
 * run has seen since that plan. It is the guess this check made for every row
 * before, kept so those rows compare exactly as they did.
 */
export function entryBaseSize(entry) {
  if (entry.sizeUnit) {
    return toBaseSize(entry.unitSize, entry.sizeUnit);
  }
  const printed = printedUnit(entry.sizeFormat);
  return printed
    ? toBaseSize(entry.unitSize, printed.unit, printed.factor)
    : null;
}

/** A pack count as a number, or null for a side that states none. */
function packCountOf(value) {
  const count = Number(value);
  return value !== null && value !== undefined && Number.isInteger(count)
    ? count
    : null;
}

/**
 * Whether a count and a weight or volume are one box (backend plan 0177).
 *
 * One chain prints a box of capsules as `16 ud` and another as 160 g. Neither
 * number converts into the other, so the sizes can never agree, and the one
 * product became two. What joins them is the pack count: the side sized by
 * content has to state how many pieces it holds, and the side sized by count
 * has to state the same number, as its own pack count or as the size itself.
 *
 * **The piece count joins them too** (plan 0007). A bag of 35 g holding 50
 * candies states 50 as its piece count since backend plan 0278, not as its
 * pack count, and it is the same bag as an entry sized `50 ud`.
 *
 * **A side that states neither count joins nothing.** `16 ud` against 160 g
 * with no count is two formats, because nothing says the 160 g holds sixteen
 * of anything.
 */
function samePack(counted, measured) {
  const counts = [
    packCountOf(measured.packCount),
    packCountOf(measured.pieceCount),
  ].filter((count) => count !== null);
  return counts.some(
    (pieces) =>
      packCountOf(counted.packCount) === pieces ||
      sameBaseSize(counted.base, { family: 'count', value: pieces })
  );
}

/**
 * Whether the entry and the link target are one format (plan 0006, and
 * backend plan 0177).
 *
 * Both sides are converted to grams, millilitres or units first. The entry's
 * unit is its own `sizeUnit` ({@link entryBaseSize}) and the target's is its
 * `defaultUnit`, so a chain stating 0.42 `KILOGRAM` and a product of 420
 * `GRAM` are one format, and a weight is never the same format as a volume.
 * A count against a weight or a volume is one format only through the pack
 * count ({@link samePack}). When either unit is one the table cannot read,
 * the two numbers are compared as they stand, which is what this check did
 * before it read units at all.
 */
export function sameFormat(entry, linkTarget) {
  const entryBase = entryBaseSize(entry);
  const targetBase = toBaseSize(linkTarget.unitSize, linkTarget.defaultUnit);
  if (entryBase && targetBase) {
    if (entryBase.family === targetBase.family) {
      return sameBaseSize(entryBase, targetBase);
    }
    // A source entry holds no piece count, so only the target can state one.
    const entrySide = { base: entryBase, packCount: entry.packCount };
    const targetSide = {
      base: targetBase,
      packCount: linkTarget.packCount,
      pieceCount: linkTarget.pieceCount,
    };
    if (entryBase.family === 'count') {
      return samePack(entrySide, targetSide);
    }
    if (targetBase.family === 'count') {
      return samePack(targetSide, entrySide);
    }
    return false;
  }
  return sameNumber(entry.unitSize, linkTarget.unitSize);
}

/**
 * The pack count a created product is saved with (plan 0007).
 *
 * The decision's own when it states one, a null included, because a stated
 * null is a product with no pack count. Otherwise the count the row read, as
 * the bulk route falls back to it, except on a wash row: a wash is no pack
 * count, and a row read before backend plan 0270 that still holds one is not
 * let through as the product's.
 */
export function savedPackCount(item, entry) {
  if (item && item.packCount !== undefined) {
    return packCountOf(item.packCount);
  }
  if (isWashFormat(entry?.sizeFormat)) {
    return null;
  }
  return packCountOf(entry?.packCount);
}

/**
 * What is wrong with a decision's piece count, one sentence per rule it
 * breaks, or nothing (backend plan 0278, plan 0007).
 *
 * The rules catalog holds a piece count to: a whole number from
 * {@link PIECE_COUNT_MIN} to {@link PIECE_COUNT_MAX}, on a product with a
 * fixed size in `GRAM` or `MILLILITER`, and greater than the pack count the
 * product is saved with. A decision that states none breaks none of them.
 */
export function pieceCountProblems(item, entry) {
  if (!item || item.pieceCount === undefined || item.pieceCount === null) {
    return [];
  }
  const pieces = item.pieceCount;
  const problems = [];
  const whole =
    Number.isInteger(pieces) &&
    pieces >= PIECE_COUNT_MIN &&
    pieces <= PIECE_COUNT_MAX;
  if (!whole) {
    problems.push(
      `pieceCount ${pieces} is not a whole number from ${PIECE_COUNT_MIN} to ${PIECE_COUNT_MAX}.`
    );
  }
  if (item.unitSize === null || item.unitSize === undefined) {
    problems.push('The product has no unitSize.');
  }
  if (item.defaultUnit !== 'GRAM' && item.defaultUnit !== 'MILLILITER') {
    problems.push(`The unit is ${item.defaultUnit}.`);
  }
  const packCount = savedPackCount(item, entry);
  if (whole && packCount !== null && pieces <= packCount) {
    problems.push(
      `pieceCount ${pieces} is not greater than the pack count ${packCount} the product is saved with.`
    );
  }
  return problems;
}

/**
 * Whether the entry and the link target are one brand (backend plan 0185).
 *
 * The target's brand, through a link if a person made one, against every
 * registered brand the entry's printed brand names. When the registry holds
 * none of those, the two printed texts are compared by key.
 *
 * **An entry or a target with no brand agrees with nothing.** A chain can
 * leave `entry.brand` null on a product whose name states one, so "both have
 * none" does not say the two are the same brand.
 */
export function sameBrand(entry, linkTarget, brands) {
  const targetKey =
    findCanonicalBrand(brands, linkTarget?.brand)?.key ??
    brandKey(linkTarget?.brand);
  if (!targetKey) {
    return false;
  }
  const sources = sourceBrands(brands, entry).map((source) => source.brand.key);
  if (sources.length > 0) {
    return sources.includes(targetKey);
  }
  return brandKey(entry?.brand) === targetKey;
}

/**
 * The barcode conflict of a LINK, or null (backend plan 0185).
 *
 * A maker prints a new barcode when it changes a factory, a supplier or a
 * label, and the product on the shelf is the same. So a barcode that differs
 * from the target's is no longer a conflict by itself. Two things are:
 *
 * - **Another product holds the entry's barcode.** A barcode names one
 *   product, so the entry belongs to that product or the barcode sits on the
 *   wrong one. The backend refuses this accept too, with `EAN_HELD`.
 * - **The target holds other barcodes, and the brand or the format is not
 *   known to be the same.** Then nothing says the two barcodes are one
 *   product, and a person looks. A missing size on either side is "not known".
 *
 * A target that holds the entry's barcode is the ordinary case and passes. So
 * does a target with no barcode at all, as it always did.
 */
function linkEanConflict({ entry, linkTarget, rowEanOwner, brands }) {
  const printed = isString(entry.ean) ? entry.ean.trim() : null;
  if (!printed) {
    return null;
  }
  const held = barcodesOf(linkTarget);
  if (held.includes(printed)) {
    return null;
  }
  if (rowEanOwner && rowEanOwner.id !== linkTarget.id) {
    return issue(
      'EAN_CONFLICT',
      `The entry states EAN ${printed}, and catalog item ${rowEanOwner.id} holds it, not ${linkTarget.id}. A barcode names one product: link onto that item instead.`
    );
  }
  if (held.length === 0) {
    return null;
  }
  const brandAgrees = sameBrand(entry, linkTarget, brands);
  const formatAgrees =
    entry.unitSize !== null &&
    entry.unitSize !== undefined &&
    linkTarget.unitSize !== null &&
    linkTarget.unitSize !== undefined &&
    sameFormat(entry, linkTarget);
  if (brandAgrees && formatAgrees) {
    return null;
  }
  const missing = [
    ...(brandAgrees ? [] : ['the same brand']),
    ...(formatAgrees ? [] : ['the same format']),
  ].join(' and ');
  return issue(
    'EAN_CONFLICT',
    `The entry states EAN ${printed} and item ${linkTarget.id} carries ${held.join(', ')}. A second barcode of one product needs the same brand and the same format, and this pair does not show ${missing}.`
  );
}

/**
 * Every check the library makes for itself, whatever the model's confidence was.
 *
 * A decision that fails any of them is demoted to REVIEW with the named issue,
 * so the row stays in the queue where the back office already shows it.
 */
export function validateDecision({
  decision,
  entry,
  supermarket,
  linkTarget = null,
  // Whether the id the LINK names was among the candidates this row was shown
  // (plan 0006). Only `decide` knows, because only it holds the handout.
  linkTargetShown = true,
  // The live rows of the entry's own chain the LINK target already holds.
  linkTargetChainRows = [],
  eanOwner = null,
  // The catalog product that holds the entry's own barcode, or null (backend
  // plan 0185). Read on a LINK: a barcode another product holds is a conflict.
  rowEanOwner = null,
  brands = new Map(),
  supermarkets = [],
  categories = [],
  units = [],
  local = false,
}) {
  const issues = [];
  const item = decision.item;

  // Must not happen, which is exactly why it is checked.
  if (!supermarket) {
    issues.push(
      issue(
        'CHAIN_NOT_REGISTERED',
        `No catalog supermarket answers to ${entry.supermarketId}.`
      )
    );
  }

  if (decision.decision === 'CREATE' && item) {
    // A product carries a name in both languages (backend plan 0184). The
    // shape check already asked a reply without one again, so what reaches
    // here is a decision built some other way, and it goes to a person
    // rather than to a route that would refuse the whole file for it.
    if (!isString(item.nameEn)) {
      issues.push(
        issue(
          'NAME_EN_MISSING',
          `"${item.nameEs}" has no nameEn. A CREATE writes both names: a brand name, a range word and a foreign product name stay as printed in both.`
        )
      );
    }
    // The pack count carries it (backend plan 0184). A name that ends in the
    // word states a size with no number in it, which rule 3 forbids as surely
    // as `6 pack`, so it is the same code. `6 pack` itself is left to the
    // check below, so one name is not reported twice.
    if (endsInPack(item.nameEs) && !carriesSize(item.nameEs)) {
      issues.push(
        issue(
          'NAME_CARRIES_SIZE',
          `nameEs "${item.nameEs}" ends in "pack". The pack count says it, in packCount, and the name does not (rule 3).`
        )
      );
    }
    for (const [field, name] of [
      ['nameEs', item.nameEs],
      ['nameEn', item.nameEn],
    ]) {
      if (!name) {
        continue;
      }
      if (item.brand && carriesBrand(name, item.brand)) {
        issues.push(
          issue(
            'NAME_CARRIES_BRAND',
            `${field} "${name}" carries the brand "${item.brand}" (rule 2).`
          )
        );
      }
      // A volume in the name of a product that is not sold by volume is a
      // capacity, and the owner ruled it stays (prompt, "A capacity stays in
      // the name"). A drink sized in a volume unit that repeats its size is
      // still caught, whichever volume unit it was given.
      const capacity =
        !/LITER$/.test(String(item.defaultUnit ?? '')) &&
        carriesOnlyVolume(name);
      if (carriesSize(name) && !capacity) {
        issues.push(
          issue(
            'NAME_CARRIES_SIZE',
            `${field} "${name}" states a size, which belongs in unitSize and defaultUnit (rule 3).`
          )
        );
      }
      if (carriesGlitch(name)) {
        issues.push(
          issue(
            'NAME_GLITCH',
            `${field} "${name}" has a digit inside a word, which is a generation glitch and not a name.`
          )
        );
      }
    }

    // `categories` is the leaf slugs `start` read from the category tree
    // (backend plan 0166). The list is too long to repeat in a detail, and the
    // prompt already carries it.
    for (const slug of item.categorySlugs ?? []) {
      if (!categories.includes(slug)) {
        issues.push(
          issue(
            'UNKNOWN_CATEGORY',
            `"${slug}" is not a leaf slug of the category tree this run read.`
          )
        );
      }
    }
    if (!units.includes(item.defaultUnit)) {
      issues.push(
        issue(
          'UNKNOWN_UNIT',
          `"${item.defaultUnit}" is not one of ${units.join(', ')}.`
        )
      );
    }

    // A created product is measured in grams, millilitres or a count (backend
    // plan 0183). One chain prints a bottle as `1,5 l` and another as
    // `1500 ml`, and the same product in two units never matches itself. A
    // `KILOGRAM` with no size passes: that is a product sold by weight. The
    // detail names the pair to write, so the row a person reads says what the
    // answer should have been.
    const base = toBaseUnit(item.unitSize, item.defaultUnit);
    if (base.unit !== item.defaultUnit) {
      issues.push(
        issue(
          'NOT_A_BASE_UNIT',
          `${describeSize(item.unitSize ?? 'no size', item.defaultUnit)} is not a base unit. A CREATE is written in GRAM, MILLILITER or UNIT: write ${describeSize(base.unitSize ?? 'no size', base.unit)}.`
        )
      );
    }

    // A count of small pieces (backend plan 0278, plan 0007), held to the
    // rules catalog refuses with `item_piece_count_not_allowed`. Checked here
    // so a refused count costs one row a REVIEW, not the whole bulk file.
    const pieceProblems = pieceCountProblems(item, entry);
    if (pieceProblems.length > 0) {
      issues.push(
        issue(
          'PIECE_COUNT_NOT_ALLOWED',
          `${pieceProblems.join(' ')} A piece count counts small pieces across a product sized in GRAM or MILLILITER.`
        )
      );
    }

    // A wash count is no size, no pack count and no piece count (backend plan
    // 0270, plan 0007). It is how many loads the brand claims, and the row
    // printed so states none of the three.
    if (isWashFormat(entry?.sizeFormat)) {
      const written = [
        ...(item.unitSize === null || item.unitSize === undefined
          ? []
          : [`unitSize ${item.unitSize}`]),
        ...(packCountOf(item.packCount) === null
          ? []
          : [`packCount ${item.packCount}`]),
        ...(item.pieceCount !== undefined && item.pieceCount !== null
          ? [`pieceCount ${item.pieceCount}`]
          : []),
      ];
      if (written.length > 0) {
        issues.push(
          issue(
            'WASH_AS_SIZE',
            `The entry is sized "${entry.sizeFormat}", a wash count, and the decision writes ${written.join(' and ')}. A wash is UNIT with unitSize null and no count.`
          )
        );
      }
    }

    if (item.ean && eanOwner) {
      issues.push(
        issue(
          'EAN_CONFLICT',
          `EAN ${item.ean} already belongs to catalog item ${eanOwner.id}. Link onto it instead.`
        )
      );
    }
  }

  if (decision.decision === 'LINK') {
    if (!linkTargetShown) {
      // A real id counts for nothing here. The model judged the candidates it
      // was shown, and a product it was not shown is one nobody compared
      // against the entry, however the model came to write its id.
      issues.push(
        issue(
          'LINK_TARGET_NOT_SHOWN',
          `${decision.itemId ?? decision.itemRef} was not among the candidates this entry was shown. Name one of them, or answer REVIEW.`
        )
      );
    } else if (!linkTarget) {
      issues.push(
        issue(
          'LINK_TARGET_MISSING',
          `Item ${decision.itemId ?? decision.itemRef} is not among the candidates and catalog does not hold it.`
        )
      );
    } else {
      // A chain lists one product once. The target already holds a live row
      // of this chain, so it is that row's product and the entry is a second
      // listing: another container, another pack, or the same product under
      // a new id. Retryable, because the detail names the row the model may
      // not have weighed, and a CREATE that names the difference is the usual
      // answer.
      if (linkTargetChainRows.length > 0) {
        const named = linkTargetChainRows
          .map(
            (row) =>
              `"${row.name}"${row.packaging ? ` (${row.packaging})` : ''}`
          )
          .join(', ');
        issues.push(
          issue(
            'CHAIN_ALREADY_LISTS',
            `Item ${linkTarget.id} already holds ${named} of this chain, and a chain lists one product once. CREATE a product whose name says what tells the entry apart, or answer REVIEW when nothing does.`
          )
        );
      }
      const conflict = linkEanConflict({
        entry,
        linkTarget,
        rowEanOwner,
        brands,
      });
      if (conflict) {
        issues.push(conflict);
      }
      if (
        entry.unitSize !== null &&
        entry.unitSize !== undefined &&
        linkTarget.unitSize !== null &&
        linkTarget.unitSize !== undefined &&
        !sameFormat(entry, linkTarget)
      ) {
        issues.push(
          issue(
            'FORMAT_MISMATCH',
            `The entry is ${describeSize(entry.unitSize, entry.sizeUnit ?? entry.sizeFormat, entry.packCount)} and item ${linkTarget.id} is ${describeSize(linkTarget.unitSize, linkTarget.defaultUnit, linkTarget.packCount, linkTarget.pieceCount)}. Same brand plus same format merges, and nothing else does (rule 1).`
          )
        );
      }
    }
  }

  // The three brand registry checks, on a CREATE only (plans 0004 and 0005). A
  // LINK writes no brand: it binds the entry to a catalog product whose brand a
  // person already settled, so there is nothing here for any of them to judge.
  //
  // Two of the three are not retryable. They report a judgment the model made
  // and stands by, and asking the same row again would get the same brand back;
  // what the row needs is the person who can register it. `BRAND_IS_LINKED` is
  // the exception, for the reason `RETRYABLE_ISSUE_CODES` gives.
  if (decision.decision === 'CREATE' && item) {
    // Every brand the printed brand names (backend plan 0178). Usually one,
    // and several when a person registered a homonym for the printed key.
    const sources = sourceBrands(brands, entry).map((source) => source.brand);
    const writtenBrand = findBrand(brands, item.brand);
    const writtenCanonical = canonicalBrand(brands, writtenBrand);

    // A brand the registry does not hold. A null brand is a real answer and is
    // never demoted for it: plenty of products carry no brand at all.
    if (item.brand && !writtenBrand) {
      issues.push({
        ...issue(
          'BRAND_UNREGISTERED',
          `"${item.brand}" is not a registered brand. Register it in the back office or correct the brand.`
        ),
        // Read by `end`, which counts the run's unregistered brands by key and
        // names the spelling the model wrote most often. The key is carried
        // here rather than parsed back out of the sentence above.
        brand: item.brand,
        brandKey: brandKey(item.brand),
      });
    }

    // A brand a person registered as a spelling of another one. The packet
    // already named the brand to write, so this is the model writing the
    // spelling it read on the shelf instead, and the detail is the whole of
    // what the retry tells it: the correct brand, and that the name is free to
    // change with it.
    if (writtenBrand && writtenCanonical !== writtenBrand) {
      issues.push(
        issue(
          'BRAND_IS_LINKED',
          `"${item.brand}" is registered as a spelling of "${writtenCanonical.label}", so the brand is "${writtenCanonical.label}". Review the decision again with that brand: a line, range or claim in the printed brand (such as "48H") belongs in the name, not in the brand.`
        )
      );
    }

    // A spelling difference is not one of these. Catalog stores a registered
    // brand's label on every item written with its key (plan 0115 section 4),
    // so `HACENDADO` and `Hacendado` are one brand and neither is worth a
    // person's time. Both sides are compared as canonical brands (plan 0005):
    // a chain printing `DEBORAH 48H` and a decision writing `Deborah` agree,
    // and it is `BRAND_IS_LINKED` above that answers the other way round.
    //
    // **Any brand the printed brand names is the source's brand** (backend plan
    // 0178). One printed name can belong to two businesses, so a chain printing
    // `Poseidón` on salmon agrees with a decision writing `Poseidon Food` once
    // a person registered that homonym, and with one writing `Poseidon` too:
    // which of them made the product is the curator's reading, not the gate's.
    const writtenKey = writtenCanonical
      ? writtenCanonical.key
      : brandKey(item.brand);
    if (
      sources.length > 0 &&
      !sources.some((source) => source.key === writtenKey)
    ) {
      const written = item.brand ? `"${item.brand}"` : 'no brand';
      issues.push(
        issue(
          'BRAND_DIFFERS_FROM_SOURCE',
          sources.length === 1
            ? `the chain prints "${entry.brand}", a registered brand, and the decision writes ${written}.`
            : `the chain prints "${entry.brand}", which names the registered brands ${sources.map((source) => `"${source.label}"`).join(' and ')}, and the decision writes ${written}.`
        )
      );
    }
  }

  // Rule 6, by chain id (plan 0004). The registry is where a private label is
  // declared and it declares the owner as an id, so the comparison is an id
  // against the entry's own `supermarketId`. It used to compare the chain's
  // name against a name written beside the brand in a JSON file, which made
  // two spellings of one chain two chains.
  //
  // Through the link, on both kinds of decision (plan 0005). A linked brand
  // owns no chain of its own, so a spelling of a house label would answer no
  // owner at all and walk straight past the hard stop rule 6 is.
  const brand =
    decision.decision === 'LINK'
      ? (linkTarget?.brand ?? null)
      : (item?.brand ?? null);
  const label = findCanonicalBrand(brands, brand);
  if (label?.privateLabelSupermarketId && entry) {
    if (label.privateLabelSupermarketId !== entry.supermarketId) {
      const owner =
        chainNamesById(supermarkets).get(label.privateLabelSupermarketId) ??
        label.privateLabelSupermarketId;
      issues.push(
        issue(
          'PRIVATE_LABEL_CROSSES_CHAIN',
          `"${label.label}" is ${owner}'s own label and this entry belongs to ${supermarket ? chainName(supermarket) : entry.supermarketId} (rule 6).`
        )
      );
    }
  }

  // The last check, and the only one that asks who answered rather than what
  // was answered (plan 0003). A product with no printed size is a real product
  // and the prompt tells the model to create one, so this is not a defect of
  // the answer. It is the half of the judgment a smaller model does not make:
  // measured on eighty SuperCash cosmetics rows, sonnet sent all twenty seven
  // sizeless rows to review and gemma4:12b created all twenty seven, at a stuck
  // confidence of 0.95 that no threshold can catch. Rule 1 merges on brand plus
  // format, so a product with no format is one rule 1 cannot be tested against,
  // and that is a person's call.
  if (
    local &&
    decision.decision === 'CREATE' &&
    item &&
    item.unitSize === null
  ) {
    issues.push(
      issue(
        'SIZELESS_CREATE',
        `"${item.nameEs}" is created with no size, so rule 1 cannot be tested against it. A local model is not trusted to settle that.`
      )
    );
  }

  return issues;
}
