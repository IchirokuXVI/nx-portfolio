import {
  calendarDayKey,
  catalogName,
  formatMinorMoney,
  settlementPerKilo,
  settlementSpend,
  type LineUnit,
  type TripAskChange,
  type TripBuy,
  type TripBuyHeadVm,
  type TripBuyItem,
  type TripBuyPriceVm,
  type TripBuySheetVm,
  type TripLine,
  type TripRow,
  type TripStoryPersonVm,
  type TripStoryShopVm,
  type TripStoryStepVm,
  type TripStoryVm,
} from '@portfolio/velista/models';
import { formatAmount } from '@portfolio/velista/platform';
import { productSizeText } from '@portfolio/velista/ui';

/** A translator call, so the selector stays a plain function a spec can run. */
export type TripBuyTranslate = (
  key: string,
  args?: Readonly<Record<string, string | number>>
) => string;

/** Where the read of one line of one trip stands. */
export type TripLineRead =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'gone' }
  | { readonly state: 'loaded'; readonly line: TripLine };

export interface TripBuySheetInput {
  /** The line's name, as its row draws it. */
  readonly name: string;
  /** When the trip started: the page's head of it, or the read's. */
  readonly startedAt: Date | null;
  readonly read: TripLineRead;
  /** The reader, who is "Tú". */
  readonly me: string | null;
  /** A member's name in this zone, or null. */
  readonly nameOf: (userId: string) => string | null;
  readonly locale: string;
  /** Now, for whether a date needs its year. */
  readonly now: Date;
  readonly t: TripBuyTranslate;
}

/** The changes drawn before "y 2 cambios más" (velista `0222`, target 7). */
export const TRIP_STORY_CHANGES_SHOWN = 3;

/**
 * What the sheet of an old buy draws (velista `0222`, targets 4 to 11).
 *
 * Pure, so every word of the story is tested without a sheet. Every string comes out
 * in the reader's language: money, amounts and dates through `Intl`, `formatAmount`
 * and the price functions of velista `0184`, sentences through keys that take the
 * name as a value.
 */
export function selectTripBuySheet(input: TripBuySheetInput): TripBuySheetVm {
  const read = input.read;
  const line = read.state === 'loaded' ? read.line : null;
  const startedAt = input.startedAt ?? line?.startedAt ?? null;

  return {
    date:
      startedAt === null ? null : fullDate(startedAt, input.now, input.locale),
    name: input.name,
    head: line === null ? null : headOf(line, input),
    story: line === null ? null : storyOf(line, input),
    state:
      read.state === 'loaded'
        ? 'loaded'
        : read.state === 'failed'
          ? 'failed'
          : 'loading',
  };
}

/**
 * Where the stepper starts (target 12): what the trip bought, or what it asked for
 * when it bought nothing, and one step with neither. Never under one step.
 */
export function tripBuyStartAmount(
  row: Pick<TripRow, 'bought' | 'asked'> | null,
  floor: number
): number {
  const bought = row?.bought ?? 0;
  const asked = row?.asked ?? 0;
  const start = bought > 0 ? bought : asked > 0 ? asked : floor;
  return Math.max(floor, start);
}

/** "Jueves, 10 de diciembre", with the year when it is not this one. */
function fullDate(date: Date, now: Date, locale: string): string {
  const text = format(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() === now.getFullYear()
      ? {}
      : { year: 'numeric' as const }),
  }).format(date);
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

function headOf(line: TripLine, input: TripBuySheetInput): TripBuyHeadVm {
  const bought = line.buys.filter((buy) => buy.outcome === 'BOUGHT');
  const pictured =
    bought.find((buy) => buy.imageUrl !== null) ??
    line.buys.find((buy) => buy.imageUrl !== null);
  const one = bought.length === 1 ? bought[0] : null;

  return {
    imageUrl: pictured?.imageUrl ?? null,
    product: one === null ? null : productOf(one.item, input),
    price:
      one !== null
        ? onePrice(one, input)
        : bought.length > 1
          ? severalPrice(line, bought, input)
          : null,
  };
}

/** The price of a line bought once: the total, then how it is made. */
function onePrice(
  buy: TripBuy,
  input: TripBuySheetInput
): TripBuyPriceVm | null {
  if (buy.unitPriceCents === null || buy.currency === null) {
    return null;
  }
  return {
    total: formatMinorMoney(spendOf(buy), buy.currency, input.locale),
    note: approximate(buy)
      ? input.t('list.tripBuy.approx')
      : breakdownOf(buy, input),
    spokenNote: null,
  };
}

/**
 * The price of a line bought more than once: the total, and "4 / 6" as on the row.
 * No total when a buy has no price or two currencies meet.
 */
function severalPrice(
  line: TripLine,
  bought: readonly TripBuy[],
  input: TripBuySheetInput
): TripBuyPriceVm {
  const currencies = new Set(bought.map((buy) => buy.currency));
  const priced = bought.every(
    (buy) => buy.unitPriceCents !== null && buy.currency !== null
  );
  const currency = bought[0]?.currency ?? null;
  const args = {
    bought: amountWords(line.row.bought, line.unit, input.locale),
    asked: amountWords(line.row.asked ?? 0, line.unit, input.locale),
  };

  return {
    total:
      priced && currencies.size === 1 && currency !== null
        ? formatMinorMoney(
            bought.reduce((sum, buy) => sum + spendOf(buy), 0),
            currency,
            input.locale
          )
        : null,
    note: input.t('list.tripBuy.tally', args),
    spokenNote: input.t('list.trips.row.amounts', args),
  };
}

/** What one buy cost, in the minor unit of its currency. */
function spendOf(buy: TripBuy): number {
  return settlementSpend(buy.unitPriceCents ?? 0, buy.quantity, buy.paidFor);
}

/**
 * With no shop the price is the cheapest one the app knew that day, and an
 * estimated one is a guess at a weight: both are drawn as approximate.
 */
function approximate(buy: TripBuy): boolean {
  return buy.shop === null || buy.estimated;
}

/** "3 x 0,95 €", or "850 g a 1,99 €/kg" for a weight or a volume. */
function breakdownOf(buy: TripBuy, input: TripBuySheetInput): string {
  const cents = buy.unitPriceCents ?? 0;
  const currency = buy.currency ?? '';
  if (buy.unit === 'UNIT') {
    return input.t('list.tripBuy.each', {
      count: amountWords(buy.quantity, 'UNIT', input.locale),
      price: formatMinorMoney(
        Math.round(cents / Math.max(1, buy.paidFor)),
        currency,
        input.locale
      ),
    });
  }
  return input.t(
    buy.unit === 'GRAM' ? 'list.tripBuy.perKilo' : 'list.tripBuy.perLiter',
    {
      amount: amountWords(buy.quantity, buy.unit, input.locale),
      price: formatMinorMoney(
        settlementPerKilo(cents, buy.paidFor),
        currency,
        input.locale
      ),
    }
  );
}

/** The product as it was called that day: "Hacendado, Leche entera, 1 L". */
function productOf(
  item: TripBuyItem | null,
  input: TripBuySheetInput
): string | null {
  if (item === null) {
    return null;
  }
  const parts = [
    item.brand,
    catalogName(item.name, input.locale),
    productSizeText(
      item.size,
      item.unit,
      input.locale,
      (key, args) =>
        input.t(key, args as Readonly<Record<string, string | number>>),
      item.approxWeight,
      { packCount: item.packCount, pieceCount: null }
    ),
  ].filter((part): part is string => part !== null && part.trim() !== '');
  return parts.length === 0 ? null : parts.join(', ');
}

function storyOf(line: TripLine, input: TripBuySheetInput): TripStoryVm {
  // A change made on a line this one absorbed later is not a step: its amounts are
  // that line's own, and the merge step stands for it (decision 1 of the build).
  const changes = line.askChanges.filter((change) => !change.absorbed);
  const shown = changes.slice(-TRIP_STORY_CHANGES_SHOWN);
  const hidden = changes.length - shown.length;
  const several =
    line.buys.filter((buy) => buy.outcome === 'BOUGHT').length > 1;

  const steps: { at: number; order: number; step: TripStoryStepVm }[] = [
    ...shown.map((change, index) => ({
      at: change.at.getTime(),
      order: index,
      step: changeStep(change, index, line, input),
    })),
    // The server sends the buys newest first.
    ...[...line.buys].reverse().map((buy, index) => ({
      at: buy.settledAt.getTime(),
      order: shown.length + index,
      step: buyStep(buy, line, several, input),
    })),
  ];
  steps.sort((a, b) => a.at - b.at || a.order - b.order);

  const drawn = steps.map((entry) => entry.step);
  // What is not known has no step. A trip still going has not ended unbought.
  if (line.buys.length === 0 && !line.live) {
    drawn.push({
      id: 'nobody',
      person: null,
      words: input.t('list.tripBuy.nobody'),
      under: null,
      shop: null,
      mark: null,
      when: null,
      at: null,
    });
  }

  return {
    // A list the server cut gives no true count of what is not drawn.
    more: line.askChangesTruncated
      ? input.t('list.tripBuy.moreUncounted')
      : hidden > 0
        ? input.t('list.tripBuy.more', { count: hidden })
        : null,
    steps: drawn,
  };
}

/** Who did a step, as the words and the avatar name them. */
interface Actor {
  readonly you: boolean;
  readonly name: string;
  readonly person: TripStoryPersonVm;
}

function actorOf(userId: string | null, input: TripBuySheetInput): Actor {
  if (userId !== null && userId === input.me) {
    const you = input.t('list.tripBuy.you');
    return { you: true, name: you, person: { initial: initialOf(you) } };
  }
  const named = userId === null ? null : input.nameOf(userId);
  return named === null || named.trim() === ''
    ? {
        you: false,
        name: input.t('list.tripBuy.someone'),
        person: { initial: null },
      }
    : { you: false, name: named, person: { initial: initialOf(named) } };
}

function changeStep(
  change: TripAskChange,
  index: number,
  line: TripLine,
  input: TripBuySheetInput
): TripStoryStepVm {
  const actor = actorOf(change.byUserId, input);
  const amount = amountWords(change.after, change.unit, input.locale);
  // A line added, or raised from 0, is asked for. A first change from an amount is a
  // raise: the record does not say who asked for the rest, so neither does the sheet.
  // A raise names the amount it started from, because a buy in between leaves the
  // asked amount lower than the last step drew (owner, 2026-12-18).
  // A change that moved the unit asks for the new amount: 2 units and 500 g cannot
  // be compared, so it is neither a raise nor a lowering.
  const unitMoved =
    change.unitBefore !== null && change.unitBefore !== change.unit;
  const verb = change.merged
    ? 'merged'
    : change.before === null || change.before === 0 || unitMoved
      ? 'asked'
      : change.after > change.before
        ? 'raisedFrom'
        : 'lowered';
  const key = `list.tripBuy.${verb}${actor.you ? 'You' : ''}`;
  // `before` counts in its own unit. A server older than backend 0295 D7 does not
  // say it, and then the change kept the unit as far as this build can tell.
  const from =
    change.before === null
      ? ''
      : amountWords(
          change.before,
          change.unitBefore ?? change.unit,
          input.locale
        );

  return {
    id: `change-${index}`,
    person: actor.person,
    words: input.t(key, { name: actor.name, amount, from }),
    under: change.merged ? input.t('list.tripBuy.mergedNow', { amount }) : null,
    shop: null,
    mark: null,
    ...whenOf(change.at, line, input),
  };
}

function buyStep(
  buy: TripBuy,
  line: TripLine,
  several: boolean,
  input: TripBuySheetInput
): TripStoryStepVm {
  const actor = actorOf(buy.buyerUserId, input);
  const bought = buy.outcome === 'BOUGHT';
  const key = `list.tripBuy.${bought ? 'bought' : 'none'}${actor.you ? 'You' : ''}`;

  return {
    id: `buy-${buy.id}`,
    person: actor.person,
    words: input.t(key, {
      name: actor.name,
      amount: amountWords(buy.quantity, buy.unit, input.locale),
    }),
    under: bought && several ? stepPrice(buy, input) : null,
    shop: shopOf(buy, input),
    mark: bought ? 'bought' : 'none',
    ...whenOf(buy.settledAt, line, input),
  };
}

/** The product and the price of one of several buys, either alone, or null. */
function stepPrice(buy: TripBuy, input: TripBuySheetInput): string | null {
  const product = productOf(buy.item, input);
  const price =
    buy.unitPriceCents === null || buy.currency === null
      ? null
      : approximate(buy)
        ? input.t('list.tripBuy.approxPrice', {
            price: formatMinorMoney(spendOf(buy), buy.currency, input.locale),
          })
        : breakdownOf(buy, input);
  if (product !== null && price !== null) {
    return input.t('list.tripBuy.productPrice', { product, price });
  }
  return product ?? price;
}

/** "Mercadona, Calle Real 12" with the chain's logo, or null with nothing to say. */
function shopOf(
  buy: TripBuy,
  input: TripBuySheetInput
): TripStoryShopVm | null {
  const shop = buy.shop;
  if (shop === null) {
    return null;
  }
  const chain =
    shop.chainName === null ? null : catalogName(shop.chainName, input.locale);
  const own = shop.name === null ? null : catalogName(shop.name, input.locale);
  const parts = [chain, shop.address ?? own].filter(
    (part): part is string => part !== null && part.trim() !== ''
  );
  if (parts.length === 0) {
    return null;
  }
  return {
    text: parts.join(', '),
    chain: chain ?? own ?? '',
    logoUrl: shop.logoUrl,
  };
}

/**
 * "18:42" on the day of the trip, and the day on another: "mar 8", with the month
 * when it is not the trip's, and the year when it is not this one.
 */
function whenOf(
  at: Date,
  line: TripLine,
  input: TripBuySheetInput
): { when: string; at: string } {
  const trip = line.startedAt;
  const options: Intl.DateTimeFormatOptions =
    calendarDayKey(at) === calendarDayKey(trip)
      ? { hour: '2-digit', minute: '2-digit' }
      : {
          weekday: 'short',
          day: 'numeric',
          ...(at.getMonth() === trip.getMonth() &&
          at.getFullYear() === trip.getFullYear()
            ? {}
            : { month: 'short' as const }),
          ...(at.getFullYear() === input.now.getFullYear()
            ? {}
            : { year: 'numeric' as const }),
        };
  return {
    when: format(input.locale, options).format(at),
    at: at.toISOString(),
  };
}

/** An amount in the line's unit, and a 0 with no unit: "0", never "0 g". */
function amountWords(quantity: number, unit: LineUnit, locale: string): string {
  return formatAmount(quantity, quantity === 0 ? 'UNIT' : unit, locale);
}

/**
 * The letter in a person's avatar. Code points rather than a slice, so a name that
 * starts with an emoji is not cut in half.
 */
function initialOf(name: string): string | null {
  const first = Array.from(name.trim())[0];
  return first === undefined ? null : first.toLocaleUpperCase();
}

/** `Intl`, and the runtime's own locale for a tag it does not know. */
function format(
  locale: string,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat(undefined, options);
  }
}
