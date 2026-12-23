import type { SettlementOutcome, UnitOfMeasure } from './enums';
import type { LineUnit } from './line-unit';
import type { LocalizedName } from './shopping-profile';
import type { TripKind, TripRow } from './trips';

/**
 * Everything one trip did to one line (velista `0222`, backend `0295`).
 *
 * One read, for the sheet an old row opens: the head of the trip, the row as the rows
 * read gives it, each buy with its price, product and shop, and the changes that led
 * to the amount asked for. Mapped from `unknown` (rule D4), so every field here is
 * this app's own.
 */
export interface TripLine {
  readonly tripId: string;
  readonly kind: TripKind;
  readonly startedAt: Date;
  readonly live: boolean;
  /** The row, from the same SQL as the rows read, so the sheet and the row agree. */
  readonly row: TripRow;
  /** The line's unit, which the row counts. */
  readonly unit: LineUnit;
  /** Newest first, at most 50. */
  readonly buys: readonly TripBuy[];
  /** Oldest first, the newest 20. */
  readonly askChanges: readonly TripAskChange[];
  /** Older changes were left out of {@link askChanges}. */
  readonly askChangesTruncated: boolean;
}

/** What a product was called on the day of a buy (backend `0202`). */
export interface TripBuyItem {
  readonly name: LocalizedName;
  readonly brand: string | null;
  /** How much is in the packet, in {@link unit}, or null. */
  readonly size: number | null;
  readonly unit: UnitOfMeasure | null;
  readonly packCount: number | null;
  readonly approxWeight: number | null;
}

/** The shop a buy was made in. The names are null when the catalog did not answer. */
export interface TripBuyShop {
  readonly id: string;
  readonly name: LocalizedName | null;
  readonly address: string | null;
  readonly chainName: LocalizedName | null;
  readonly logoUrl: string | null;
}

/** One standing buy of the line on the trip. A taken back buy is not here. */
export interface TripBuy {
  readonly id: string;
  readonly outcome: SettlementOutcome;
  /** What was bought, in {@link unit}, and 0 for `NOT_AVAILABLE`. */
  readonly quantity: number;
  readonly unit: LineUnit;
  readonly settledAt: Date;
  /** The buyer while a member of the zone, or null: a guest, or somebody who left. */
  readonly buyerUserId: string | null;
  readonly itemId: string | null;
  readonly item: TripBuyItem | null;
  /** The product's photo of today, or null. */
  readonly imageUrl: string | null;
  /** The price of {@link paidFor}, in the minor unit of {@link currency}. */
  readonly unitPriceCents: number | null;
  readonly currency: string | null;
  /** What one price buys, in {@link unit} (backend `0259`). */
  readonly paidFor: number;
  readonly estimated: boolean;
  /** Null when no shop was recorded: the price is then the cheapest one known. */
  readonly shop: TripBuyShop | null;
}

/** One change that led to the amount asked for, or the merge of another line. */
export interface TripAskChange {
  readonly at: Date;
  readonly byUserId: string | null;
  /** Null for a line that was added. Counted in {@link unitBefore}. */
  readonly before: number | null;
  /**
   * The unit {@link before} counts in, which differs from {@link unit} when the change
   * moved the line's unit. Null when `before` is, and when the server did not say or
   * named a unit this build does not know: then read `before` in {@link unit}.
   */
  readonly unitBefore: LineUnit | null;
  /** Counted in {@link unit}. */
  readonly after: number;
  readonly unit: LineUnit;
  /** Another line was merged into this one, by {@link byUserId}. */
  readonly merged: boolean;
  /** Made on a line this one absorbed later: its amounts are that line's own. */
  readonly absorbed: boolean;
}

/**
 * A price as the head of the sheet draws it: the total, and what is beside it.
 * Every string is already in the reader's language: a selector writes them once.
 */
export interface TripBuyPriceVm {
  /** "2,85 €", or null when no total can be drawn honestly. */
  readonly total: string | null;
  /** "3 x 0,95 €", "precio aproximado" or "4 / 6", or null. */
  readonly note: string | null;
  /** The note in words, for a screen reader, where the drawn note is a tally. */
  readonly spokenNote: string | null;
}

/** The head of the sheet once the read answered. */
export interface TripBuyHeadVm {
  readonly imageUrl: string | null;
  /** The product as it was called that day, for a line bought once. */
  readonly product: string | null;
  readonly price: TripBuyPriceVm | null;
}

/** A person on a step: the initial, or null for the person icon of "Alguien". */
export interface TripStoryPersonVm {
  readonly initial: string | null;
}

/** The shop of a buy, on its own line under the step. */
export interface TripStoryShopVm {
  /** "Mercadona, Calle Real 12". */
  readonly text: string;
  /** The chain's name, whose first letter stands in for a missing logo. */
  readonly chain: string;
  readonly logoUrl: string | null;
}

/** One step of the story (velista `0222`, target 7). */
export interface TripStoryStepVm {
  readonly id: string;
  /** Null for the closing "Nadie lo compró", which names nobody. */
  readonly person: TripStoryPersonVm | null;
  /** "Ana compró 3", in the reader's language. */
  readonly words: string;
  /** "ahora pide 5", or the product and price of one of several buys. */
  readonly under: string | null;
  readonly shop: TripStoryShopVm | null;
  readonly mark: 'bought' | 'none' | null;
  /** "18:42" on the day of the trip, "mar 8" on another, or null. */
  readonly when: string | null;
  /** The instant, for `<time datetime>`. */
  readonly at: string | null;
}

/** The story, oldest step first. */
export interface TripStoryVm {
  /** "y 2 cambios más" above the three newest changes, or null. */
  readonly more: string | null;
  readonly steps: readonly TripStoryStepVm[];
}

/** What the sheet of an old buy draws (velista `0222`). */
export interface TripBuySheetVm {
  /** "Jueves, 10 de diciembre", or null while no head is known. */
  readonly date: string | null;
  /** The line's name, as its row draws it. */
  readonly name: string;
  /** Null until the read answers. */
  readonly head: TripBuyHeadVm | null;
  readonly story: TripStoryVm | null;
  readonly state: 'loading' | 'loaded' | 'failed';
}

/** The add at the bottom of the sheet (velista `0222`, targets 12 to 15). */
export interface TripBuyAddVm {
  readonly name: string;
  readonly amount: number;
  readonly unit: LineUnit;
  /** The product's step, or null for the unit's own. */
  readonly step: number | null;
  /** The least the stepper reaches: one step. */
  readonly min: number;
  /** What the line asks for now, 0 for nothing. */
  readonly onList: number;
  /** The press went: "Añadido" with a check. */
  readonly added: boolean;
  /**
   * The amount is not known yet: the page holds no row of the trip and the read has
   * not answered. The button waits, in place, rather than add one step.
   */
  readonly waiting: boolean;
}
