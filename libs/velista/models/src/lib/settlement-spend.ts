import type { LineUnit } from './line-unit';

/**
 * What a settlement's price of one buys, when the wire names nothing (backend
 * `0259`, section 1): one piece or pack for a count, a kilo or a litre for a
 * weight or a volume. A settlement from before that plan reads as it did.
 */
export function defaultPaidFor(unit: LineUnit): number {
  return unit === 'UNIT' ? 1 : 1000;
}

/**
 * What a settlement cost, in the minor unit of its currency (backend `0259`,
 * section 1): the price of one times how many of that one were bought, rounded
 * half up once. `paidFor` is what one is, in the settlement's unit: 1 for a
 * count, 1000 for a loose product, the pack's size for whole packs, the
 * approximate weight for a piece on a weighed line.
 *
 * 1500 g of 750 g packs at 139 is 278, and 1000 g of loose bananas at 199 a
 * kilo is 199. Never `cents × quantity / 1000` for a weight: that priced two
 * packs of 750 g as 1,5 kilos at the price of one pack.
 */
export function settlementSpend(
  cents: number,
  quantity: number,
  paidFor: number
): number {
  return roundHalfUp((cents * quantity) / safePaidFor(paidFor));
}

/**
 * The price of a kilo or a litre a settlement paid (backend `0259`, section 1),
 * in the minor unit of its currency, rounded half up once: 185 for a 750 g pack
 * at 139. Only meaningful for a weight or a volume; a count has no per kilo.
 */
export function settlementPerKilo(cents: number, paidFor: number): number {
  return roundHalfUp((cents * 1000) / safePaidFor(paidFor));
}

/**
 * How much of a settlement was bought above what its line asked (backend
 * `0274`): `quantity - applied`, never below zero. The split as it stands
 * now, since a later raise of the line takes such units into the ask
 * (backend `0276`).
 */
export function settlementOver(quantity: number, applied: number): number {
  return Math.max(0, quantity - applied);
}

/**
 * How much of a basket entry or row was bought above what it asks (backend
 * `0274`): `bought - asked`, never below zero. `asked` already counts only
 * what met the ask, so the difference is the over buy.
 */
export function boughtOver(row: {
  readonly bought: number;
  readonly asked: number;
}): number {
  return Math.max(0, row.bought - row.asked);
}

/**
 * A basket row's over buy: the sum of its entries' (velista `0184`). Summed per
 * entry rather than read off the row's totals, because one list bought above its
 * ask beside another that still asks would otherwise cancel out.
 */
export function rowBoughtOver(row: {
  readonly entries: readonly {
    readonly bought: number;
    readonly asked: number;
  }[];
}): number {
  return row.entries.reduce((sum, entry) => sum + boughtOver(entry), 0);
}

/** A divisor the wire can never make zero or negative. */
function safePaidFor(paidFor: number): number {
  return Number.isFinite(paidFor) && paidFor >= 1 ? paidFor : 1;
}

function roundHalfUp(value: number): number {
  return Math.floor(Number(value.toFixed(6)) + 0.5);
}
