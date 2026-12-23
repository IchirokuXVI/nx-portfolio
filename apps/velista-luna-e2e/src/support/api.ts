import { expect, request, type APIRequestContext } from '@playwright/test';
import { progressOf } from '@portfolio/luna-shopper/basket-rules';
import {
  DEMO_PASSWORD,
  demoWorld,
  ITEM_BREAD_ID,
  ITEM_MILK_ID,
  LINE_APPLES_ID,
  LINE_BREAD_ID,
  LINE_EGGS_ID,
  LINE_MILK_ID,
  LINE_NAILS_ID,
  LIST_GROCERIES_ID,
  LIST_HARDWARE_ID,
  MEMBERSHIP_DANA_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import { GATEWAY_URL } from '../../playwright.config';

/**
 * The gateway, for what a spec sets up before it opens a page and reads back
 * after it acted (velista plan 0080, section 2). Each helper names the route it
 * calls. Nothing under test goes through here: the browser drives the app, and
 * this file only puts the world in a known state and reads what the app wrote.
 *
 * Every response is bare (the gateway wraps only the zone handshake routes in
 * `{ tokens, data }`, and no helper here calls one), and every paged read is
 * `{ items, nextCursor }`.
 */

/** A signed in user: a request context carrying their bearer token. */
export class Session {
  constructor(
    readonly ctx: APIRequestContext,
    readonly userId: string,
    readonly accessToken: string
  ) {}

  private get headers() {
    return { Authorization: `Bearer ${this.accessToken}` };
  }

  async get<T>(path: string): Promise<T> {
    const res = await this.ctx.get(path, { headers: this.headers });
    await expect(res, `GET ${path}`).toBeOK();
    return (await res.json()) as T;
  }

  async post<T>(path: string, data?: unknown): Promise<T> {
    const res = await this.ctx.post(path, { headers: this.headers, data });
    await expect(res, `POST ${path}`).toBeOK();
    return (await res.json()) as T;
  }

  async patch<T>(path: string, data: unknown): Promise<T> {
    const res = await this.ctx.patch(path, { headers: this.headers, data });
    await expect(res, `PATCH ${path}`).toBeOK();
    return (await res.json()) as T;
  }

  async put<T>(path: string, data: unknown): Promise<T> {
    const res = await this.ctx.put(path, { headers: this.headers, data });
    await expect(res, `PUT ${path}`).toBeOK();
    return (await res.json()) as T;
  }

  async delete(path: string): Promise<void> {
    const res = await this.ctx.delete(path, { headers: this.headers });
    await expect(res, `DELETE ${path}`).toBeOK();
  }

  async dispose(): Promise<void> {
    await this.ctx.dispose();
  }
}

/** `POST /v1/auth/login` as a demo user (they all share DEMO_PASSWORD). */
export async function login(email: string): Promise<Session> {
  const ctx = await request.newContext({
    baseURL: GATEWAY_URL,
    ignoreHTTPSErrors: true,
  });
  const res = await ctx.post('/v1/auth/login', {
    data: { email, password: DEMO_PASSWORD },
  });
  await expect(res, `login as ${email}`).toBeOK();
  const body = (await res.json()) as { userId: string; accessToken: string };
  return new Session(ctx, body.userId, body.accessToken);
}

export const ALICE_EMAIL = 'alice@example.com';
export const DANA_EMAIL = 'dana@example.com';

/** Every demo user a spec signs in as through the app (velista `0173`). */
export const DEMO_USER_EMAILS = [ALICE_EMAIL, DANA_EMAIL] as const;

// --- The terms (velista 0173) -------------------------------------------------

/** What `GET /v1/legal/settings` says about the terms, the part a spec reads. */
export interface LegalTermsSettings {
  published: boolean;
  terms: { version: string; acceptanceRequired: boolean };
}

/** `GET /v1/legal/settings`: public, so no session. */
export async function legalSettings(): Promise<LegalTermsSettings> {
  const ctx = await request.newContext({
    baseURL: GATEWAY_URL,
    ignoreHTTPSErrors: true,
  });
  try {
    const res = await ctx.get('/v1/legal/settings');
    await expect(res, 'GET /v1/legal/settings').toBeOK();
    return (await res.json()) as LegalTermsSettings;
  } finally {
    await ctx.dispose();
  }
}

/** What `GET /v1/account/me` says about the terms. */
export interface AccountTermsView {
  currentVersion: string;
  acceptedVersion: string | null;
  acceptanceRequired: boolean;
}

/** `GET /v1/account/me`, the terms block. */
export async function accountTerms(s: Session): Promise<AccountTermsView> {
  const me = await s.get<{ terms: AccountTermsView }>('/v1/account/me');
  return me.terms;
}

/** `POST /v1/account/terms-acceptances` with the version the deployment asks for. */
export async function acceptTerms(s: Session, version: string): Promise<void> {
  await s.post('/v1/account/terms-acceptances', { version });
}

/**
 * Accept the current terms for each demo user, once, before any spec signs in.
 *
 * With `TERMS_ACCEPTANCE_REQUIRED` on, a seeded account has accepted nothing, so every
 * `signIn` would land on the prompt instead of home. The specs stay about their own
 * subject; the prompt is proved by `velista-e2e`'s stubbed `terms.spec.ts`. A
 * deployment that asks nothing is left alone. Accepting twice is one fact on the
 * server, so a run against a world a previous run accepted changes nothing.
 */
export async function acceptTermsForDemoUsers(): Promise<void> {
  const settings = await legalSettings();
  if (!settings.published || !settings.terms.acceptanceRequired) {
    return;
  }

  for (const email of DEMO_USER_EMAILS) {
    const session = await login(email);
    try {
      await acceptTerms(session, settings.terms.version);
    } finally {
      await session.dispose();
    }
  }
}

// --- Zone lines --------------------------------------------------------------

export interface LineView {
  id: string;
  listId: string;
  content: string;
  quantity: number;
  /** What `quantity` counts (backend `0246`, velista `0182`). */
  unit: 'UNIT' | 'GRAM' | 'MILLILITER';
  itemIds: string[];
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  version: number;
}

export interface LineSettlementView {
  id: string;
  lineId: string;
  itemId: string | null;
  outcome: 'BOUGHT' | 'NOT_AVAILABLE';
  quantity: number;
  /** What `quantity` counts (backend `0246`). */
  unit: 'UNIT' | 'GRAM' | 'MILLILITER';
  /** What of `quantity` met the ask (backend `0274`). */
  applied?: number;
  /** Whether what it cost is an estimate (backend `0259` M3). */
  estimated?: boolean;
  pricePaidCents?: number | null;
  /** What one `pricePaidCents` buys (backend `0259`). */
  paidFor?: number;
  settledAt: string;
  revertedAt: string | null;
}

/** `GET /v1/lists/:id/lines`: every line of a zone list. */
export async function listLines(
  s: Session,
  listId: string
): Promise<LineView[]> {
  const page = await s.get<{ items: LineView[] }>(
    `/v1/lists/${listId}/lines?limit=100`
  );
  return page.items;
}

/** `GET /v1/lists/:id/lines`, then the one line asked for. */
export async function readLine(
  s: Session,
  listId: string,
  lineId: string
): Promise<LineView> {
  const line = (await listLines(s, listId)).find((l) => l.id === lineId);
  if (!line) throw new Error(`line ${lineId} is not on list ${listId}`);
  return line;
}

/**
 * `POST /v1/lists/:id/lines`: one line of one product, in the unit the product
 * is sold in (backend `0246`, velista `0182`). Answers the line the add made or
 * raised.
 */
export async function addProductLine(
  s: Session,
  listId: string,
  body: {
    content: string;
    itemId: string;
    quantity: number;
    unit: 'UNIT' | 'GRAM' | 'MILLILITER';
  }
): Promise<LineView> {
  const answer = await s.post<{ line: LineView }>(`/v1/lists/${listId}/lines`, {
    content: body.content,
    itemIds: [body.itemId],
    named: false,
    quantity: body.quantity,
    unit: body.unit,
  });
  return answer.line;
}

/** `PATCH /v1/lines/:id`: the absolute quantity a zone line asks for. */
export async function setLineQuantity(
  s: Session,
  lineId: string,
  quantity: number
): Promise<LineView> {
  return s.patch<LineView>(`/v1/lines/${lineId}`, { quantity });
}

/**
 * `PATCH /v1/lines/:id`: what one piece of a line weighs or holds (backend
 * `0299`), or null for no estimate.
 */
export async function setPieceEstimate(
  s: Session,
  lineId: string,
  pieceEstimate: { amount: number; unit: 'GRAM' | 'MILLILITER' } | null
): Promise<LineView> {
  return s.patch<LineView>(`/v1/lines/${lineId}`, { pieceEstimate });
}

/** `PATCH /v1/lines/:id`: the whole product set of a zone line, replaced. */
export async function setLineProducts(
  s: Session,
  lineId: string,
  itemIds: string[]
): Promise<LineView> {
  return s.patch<LineView>(`/v1/lines/${lineId}`, { itemIds });
}

/** `POST /v1/lines/:id/approval`: approve a pending line. */
export async function approveLine(
  s: Session,
  lineId: string
): Promise<LineView> {
  return s.post<LineView>(`/v1/lines/${lineId}/approval`, {
    approvalStatus: 'APPROVED',
  });
}

/** `DELETE /v1/lines/:id`. */
export async function deleteLine(s: Session, lineId: string): Promise<void> {
  await s.delete(`/v1/lines/${lineId}`);
}

/**
 * `POST /v1/lists/:id/lines`: one line of free words, in pieces, the body
 * `trip-buy-sheet.spec.ts` sends. `named: true` keeps the words as the line's
 * own, so no product is looked up for it. Answers the line the add made.
 */
export async function addLine(
  s: Session,
  listId: string,
  content: string,
  quantity: number
): Promise<LineView> {
  const answer = await s.post<{ line: LineView }>(`/v1/lists/${listId}/lines`, {
    content,
    named: true,
    quantity,
    unit: 'UNIT',
  });
  return answer.line;
}

/** What one member may do on one list (backend `0036`). */
export type ListPermission = 'READ' | 'WRITE' | 'DECIDE' | 'MANAGE';

/** One row of a list's stored access table, as the wire names it. */
export interface ListAccessEntry {
  membershipId: string;
  permissions: ListPermission[];
}

/** `GET /v1/lists/:id/access`: the stored table. `MANAGE` only. */
export async function readListAccess(
  s: Session,
  listId: string
): Promise<ListAccessEntry[]> {
  const view = await s.get<{ entries: ListAccessEntry[] }>(
    `/v1/lists/${listId}/access`
  );
  return view.entries;
}

/**
 * `PUT /v1/lists/:id/access` with `{ entries }`. Each named membership's set is
 * replaced outright and the others are left alone; an empty set removes the
 * row (backend `0036`, section 5). `MANAGE` only.
 */
export async function setListAccess(
  s: Session,
  listId: string,
  entries: readonly ListAccessEntry[]
): Promise<void> {
  await s.put(`/v1/lists/${listId}/access`, { entries });
}

/** `GET /v1/lines/:id/settlements`: a zone line's settlement history, newest first. */
export async function lineSettlements(
  s: Session,
  lineId: string
): Promise<LineSettlementView[]> {
  const page = await s.get<{ items: LineSettlementView[] }>(
    `/v1/lines/${lineId}/settlements?limit=100`
  );
  return page.items;
}

// --- Shopping profile --------------------------------------------------------

interface ShoppingProfileView {
  id: string;
  isDefault: boolean;
  postalCodes: { postalCode: string }[];
}

/**
 * `GET /v1/account/shopping-profiles`, then `POST .../:id/postal-codes` on the
 * default one unless it already lists the code. The demo store sits in 46004,
 * and a basket has a price scope only when the profile can see a shop.
 */
export async function ensurePostalCode(
  s: Session,
  postalCode: string
): Promise<void> {
  const { profiles } = await s.get<{ profiles: ShoppingProfileView[] }>(
    '/v1/account/shopping-profiles'
  );
  const profile = profiles.find((p) => p.isDefault) ?? profiles[0];
  if (!profile) throw new Error('the user has no shopping profile');
  if (profile.postalCodes.some((c) => c.postalCode === postalCode)) return;
  await s.post(`/v1/account/shopping-profiles/${profile.id}/postal-codes`, {
    postalCode,
    country: 'ES',
  });
}

// --- Baskets -----------------------------------------------------------------

export interface BasketSummary {
  id: string;
  kind: 'LIVE' | 'GENERATED';
  name: string | null;
  status: 'OPEN' | 'FINISHED' | 'ARCHIVED';
}

/** `GET /v1/baskets`: the user's own baskets, live and finished. */
export async function listBaskets(s: Session): Promise<BasketSummary[]> {
  const page = await s.get<{ items: BasketSummary[] }>(
    '/v1/baskets?includeArchived=true&limit=50'
  );
  return page.items;
}

/**
 * `PATCH /v1/baskets/:id` to FINISHED on every open generated basket the
 * caller **owns**. `GET /v1/baskets` lists only those: core filters it on
 * `ownerUserId`, and a basket somebody shared with the caller is under
 * `GET /v1/baskets/shared` instead. So a basket Dana is only a participant of
 * is never finished by her reset, and its owner's trip is left as it was.
 *
 * An open generated basket claims its lines and draws a card of its own, so a
 * spec that reads either needs every earlier one out of the way first. The
 * live basket is left alone: it is always open, by definition (velista `0091`).
 * It no longer clears the way for a **run**: backend `0133` section 7 deleted
 * the rule that refused a line another basket of the owner's was holding.
 */
export async function finishOpenBaskets(s: Session): Promise<void> {
  for (const basket of await listBaskets(s)) {
    if (basket.status === 'OPEN' && basket.kind !== 'LIVE') {
      await finishBasket(s, basket.id);
    }
  }
}

/** `PATCH /v1/baskets/:id` with `{ status: 'FINISHED' }`: the trip is over. */
export async function finishBasket(
  s: Session,
  basketId: string
): Promise<void> {
  await s.patch(`/v1/baskets/${basketId}`, { status: 'FINISHED' });
}

/**
 * One covered list line inside a row (backend `0130`, section 4), as narrow as
 * the reset and the assertions need. `bought` counts this basket's purchases in
 * its trip, which on the live basket is the six hour session (backend `0203`).
 */
export interface BasketRowEntryView {
  lineId: string;
  /** Absent for a reader who is not served the list (a guest). */
  listId?: string;
  content: string;
  left: number;
  bought: number;
  asked: number;
  state: string;
  approvalStatus: 'PENDING' | 'APPROVED';
  /** A standing skip of this basket on the line (backend `0137`). */
  skipped: boolean;
  /** A standing "the shop had none" of this basket on the line. */
  closed: boolean;
  /** Whether a change of demand is allowed, asked of the basket's owner. */
  demandEditable: boolean;
}

/**
 * A basket row as the wire names it, as narrow as the assertions need. A row
 * is the list lines that count as one product, or share a name when they hold
 * none, read at request time (backend `0201`).
 */
export interface BasketRowView {
  rowKey: string;
  content: string;
  productId: string | null;
  left: number;
  bought: number;
  /** Units bought through another basket, or through none (backend `0188`). */
  boughtElsewhere?: number;
  state: string;
  /**
   * What this reader has not seen about the row (backend `0138`, section 7):
   * the mark the screen draws as "New" or "Changed", until it is acknowledged
   * and its lapse has run.
   */
  mark: 'ADDED' | 'CHANGED' | 'REMOVED' | null;
  /** At least one entry is `PENDING`. */
  awaitingApproval: boolean;
  /** Oldest first, the anchor at index 0. */
  entries: BasketRowEntryView[];
}

/** The numbers a basket's progress line is drawn from (backend `0201`). */
export interface BasketProgressView {
  done: number;
  unavailable: number;
  total: number;
  pending: number;
}

/**
 * A basket as its reader reads it, as narrow as the assertions need. The two
 * change fields belong to the **reader**: another participant of the same
 * basket reads other numbers (backend `0138`, section 7).
 */
export interface BasketReadView {
  id: string;
  kind: 'LIVE' | 'GENERATED';
  status: 'OPEN' | 'FINISHED' | 'ARCHIVED';
  rows: BasketRowView[];
  progress: BasketProgressView;
  /** Capped by the server; zero when everything was acknowledged. */
  unseenChangeCount: number;
  /** What an acknowledgement sends as `through`, or null with nothing unseen. */
  newestUnseenChangeId: string | null;
}

/**
 * The pending number a basket's progress line says ("N to buy"), counted from
 * rows with the rule the app counts them with (`progressOf` of
 * `@portfolio/luna-shopper/basket-rules`): a removed row and a row bought
 * elsewhere count for nothing, and a skipped row is still pending. The same
 * function as the screen's, so the spec and the page cannot count two ways.
 */
export function pendingOf(rows: readonly { state: string }[]): number {
  return progressOf(rows).pending;
}

/** `GET /v1/baskets/:id`: the basket as a participant reads it, as rows. */
export async function readBasketRows(
  s: Session,
  basketId: string
): Promise<BasketRowView[]> {
  const body = await s.get<{ rows: BasketRowView[] }>(
    `/v1/baskets/${basketId}`
  );
  return body.rows;
}

/**
 * `GET /v1/baskets/live`: the caller's own permanent basket, which covers every
 * list they can write (backend `0133`).
 */
export async function readLiveBasket(s: Session): Promise<BasketReadView> {
  return s.get<BasketReadView>('/v1/baskets/live');
}

/**
 * `GET /v1/baskets/live/rows`: the same basket with no catalog half (backend
 * `0205`, section 3). It carries the id, the rows with their entries and both
 * change fields, which is everything the reset reads, and it asks catalog for
 * no product, scope or shop. The reset runs before every spec, so it reads this.
 */
async function readLiveBasketRows(s: Session): Promise<BasketReadView> {
  return s.get<BasketReadView>('/v1/baskets/live/rows');
}

/**
 * `POST /v1/baskets/:id/rows/:rowKey/revert`: take back units somebody bought
 * through this basket (`UNITS`, with `units` and `from`, the sum of `bought`
 * over `lineIds` as the reader drew it), or the standing "the shop had none"
 * (`CLOSE`). The key must be one of `lineIds`.
 */
export async function revertRow(
  s: Session,
  basketId: string,
  rowKey: string,
  body: {
    lineIds: readonly string[];
    target: 'UNITS' | 'CLOSE';
    units?: number;
    from?: number;
  }
): Promise<void> {
  await s.post(`/v1/baskets/${basketId}/rows/${rowKey}/revert`, body);
}

/**
 * `DELETE /v1/baskets/:id/rows/:rowKey/skip?lineIds=a,b`: take a skip back.
 * The lines ride the query, because a body on a `DELETE` is not delivered
 * reliably. Finding no skip is not an error.
 */
export async function unskipRow(
  s: Session,
  basketId: string,
  rowKey: string,
  lineIds: readonly string[]
): Promise<void> {
  await s.delete(
    `/v1/baskets/${basketId}/rows/${rowKey}/skip?lineIds=${lineIds.join(',')}`
  );
}

/**
 * `GET /v1/baskets/live/rows`, then `POST /v1/baskets/:id/changes/seen` with
 * the newest unseen change as `through`: every change on the caller's live
 * basket acknowledged, as if its reader had looked. Nothing is sent when
 * nothing is unseen, which is what the app does too (`ChangeAcknowledger`).
 */
export async function acknowledgeChanges(s: Session): Promise<void> {
  const live = await readLiveBasketRows(s);
  if (live.newestUnseenChangeId === null) return;
  await s.post(`/v1/baskets/${live.id}/changes/seen`, {
    through: live.newestUnseenChangeId,
  });
}

/**
 * `POST /v1/baskets/:id/lines` as a link guest: the credential is the
 * participant secret in `x-participant-secret`, with no bearer, which is how
 * the app sends a guest's writes. Answers the status and the body and never
 * throws, because its one caller expects a refusal and asserts it.
 */
export async function guestAddLine(
  secret: string,
  basketId: string,
  body: { targetListId: string; content: string; quantity?: number }
): Promise<{ status: number; body: unknown }> {
  const ctx = await request.newContext({
    baseURL: GATEWAY_URL,
    ignoreHTTPSErrors: true,
  });
  try {
    const res = await ctx.post(`/v1/baskets/${basketId}/lines`, {
      headers: { 'x-participant-secret': secret },
      data: body,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: the text is the answer.
    }
    return { status: res.status(), body: parsed };
  } finally {
    await ctx.dispose();
  }
}

/**
 * `POST /v1/baskets/:id/lines`: a line added from a basket onto a covered list.
 * The answer is the lines of the write and no row (backend `0201`, section 4),
 * so this answers the added line's id.
 */
export async function addBasketLine(
  s: Session,
  basketId: string,
  body: { targetListId: string; content: string; quantity: number }
): Promise<{ lineId: string }> {
  const result = await s.post<{ entries: { lineId: string }[] }>(
    `/v1/baskets/${basketId}/lines`,
    body
  );
  const lineId = result.entries[0]?.lineId;
  if (lineId === undefined) {
    throw new Error('the add answered no line');
  }
  return { lineId };
}

/**
 * `POST /v1/baskets/:id/rows/:rowKey/settle`: buy units of the named lines of
 * one row. Every row write names its lines (backend `0201`, section 4); the key
 * is one of them.
 */
export async function buyBasketRow(
  s: Session,
  basketId: string,
  lineIds: readonly string[],
  body: {
    quantity: number;
    from: number;
    /** The row's unit, which a settle must state (backend `0246`). */
    unit?: 'UNIT' | 'GRAM' | 'MILLILITER';
  }
): Promise<void> {
  const rowKey = lineIds[0];
  if (rowKey === undefined) {
    throw new Error('a settle names at least one line');
  }
  await s.post(`/v1/baskets/${basketId}/rows/${rowKey}/settle`, {
    outcome: 'BOUGHT',
    lineIds,
    unit: 'UNIT',
    ...body,
  });
}

/** `GET /v1/baskets/:id/share-link`: the link, if one exists. */
export async function readShareLink(
  s: Session,
  basketId: string
): Promise<{ secret: string } | undefined> {
  const body = await s.get<{ link?: { secret: string } }>(
    `/v1/baskets/${basketId}/share-link`
  );
  return body.link;
}

// --- The purchase history (backend 0142) ----------------------------------------

/**
 * One entry of the caller's history: a generated basket they own, or a session
 * (purchases closer than six hours to each other, across lists and baskets).
 */
export interface PurchaseEntryView {
  /** The basket's id, or the id of the session's earliest settlement. */
  id: string;
  kind: 'BASKET' | 'SESSION';
  /** `BASKET` only. Null is "shown as its date". */
  name: string | null;
  open: boolean;
  startedAt: string;
  endedAt: string;
}

/** One row of a history entry, as narrow as the assertions need. */
export interface PurchaseRowView {
  id: string;
  itemId: string | null;
  outcome: 'BOUGHT' | 'NOT_AVAILABLE';
  quantity: number;
  unit: 'UNIT' | 'GRAM' | 'MILLILITER';
  /** What one cost, or null when nothing recorded a price. */
  pricePaid: { cents: number; currency: string } | null;
  priceScopeId: string | null;
  /** Null together with the four below when the reader no longer reads the list. */
  lineId: string | null;
  listId: string | null;
  content: string | null;
  settledAt: string;
}

/**
 * `GET /v1/purchases/sessions`, every page: the caller's whole history, newest
 * start first. Every page and not the first, because the order is by start: a
 * session six hours wide started before every basket generated since, and one
 * run of the suite generates dozens, so the session the reader is in can be
 * pages down.
 */
export async function purchaseSessions(
  s: Session
): Promise<PurchaseEntryView[]> {
  const entries: PurchaseEntryView[] = [];
  let cursor: string | null = null;
  do {
    const query: string =
      cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const page: { items: PurchaseEntryView[]; nextCursor: string | null } =
      await s.get(`/v1/purchases/sessions?limit=50${query}`);
    entries.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return entries;
}

/**
 * `GET /v1/purchases/sessions/:kind/:id/rows`: the rows of one entry. The kind
 * rides the path in lower case.
 */
export async function purchaseSessionRows(
  s: Session,
  kind: 'BASKET' | 'SESSION',
  id: string
): Promise<PurchaseRowView[]> {
  const page = await s.get<{ items: PurchaseRowView[] }>(
    `/v1/purchases/sessions/${kind.toLowerCase()}/${id}/rows?limit=100`
  );
  return page.items;
}

// --- The world every spec starts from ----------------------------------------

/** The five seeded lines, and what each one asks for at the start of a spec. */
export const SEEDED_QUANTITIES: Record<string, number> = {
  [LINE_MILK_ID]: 2,
  [LINE_BREAD_ID]: 1,
  [LINE_EGGS_ID]: 12,
  [LINE_NAILS_ID]: 100,
};

/**
 * Put Alice's household in the state section 5 of the plan describes, as
 * absolute values rather than deltas, so the suite passes on a fresh database
 * and on the run after it (velista `0080`, and the six steps of velista
 * `0224`, section 2, in that order):
 *
 * 1. every open generated basket that Alice or Dana owns finished, so the
 *    lines are free to be drawn again and no card of an old trip is drawn;
 * 2. on **Alice's live basket only**, and on the seeded lines only: every
 *    standing skip and every standing "the shop had none" taken back, and
 *    every purchase made **through that basket** in the current session
 *    reverted. A purchase made by hand on the zone list, through a generated
 *    basket or through Dana's live basket is not reverted: the revert of a
 *    basket row reaches only the buys of that basket, and the reset calls it
 *    on Alice's live basket alone. Those buys stay in the session, which is
 *    why a spec asserts the pending number of a live basket and never its
 *    "got" count;
 * 3. any line an earlier run added to Groceries or Hardware deleted;
 * 4. Dana's access on both lists back to the set the demo world gives her;
 * 5. Milk asking for 2 and carrying Bread as a second product, with Milk its
 *    favourite, Bread approved, Eggs and Nails back at their seeded amounts,
 *    and postal code 46004 on her default profile, where the demo store is;
 * 6. every change on Alice's live basket and on Dana's acknowledged.
 *
 * Every step reads before it writes and writes only what differs, so on a
 * fresh seed each new one is a read and nothing else. It runs before every
 * spec of the suite: a step that threw on an empty world would break them all.
 */
export async function resetAliceWorld(alice: Session): Promise<void> {
  const dana = await login(DANA_EMAIL);
  try {
    await resetWorld(alice, dana);
  } finally {
    await dana.dispose();
  }
}

/** The seeded lines, the ones the reset keeps; every other line is a spec's. */
const SEEDED_LINES = new Set([
  LINE_MILK_ID,
  LINE_APPLES_ID,
  LINE_BREAD_ID,
  LINE_EGGS_ID,
  LINE_NAILS_ID,
]);

async function resetWorld(alice: Session, dana: Session): Promise<void> {
  // Step 1. Dana's too (decision D3): the over bought specs leave her a trip
  // that claims the seeded lines, and member steps open her live basket.
  await finishOpenBaskets(alice);
  await finishOpenBaskets(dana);

  // Step 2, before step 5: a revert puts the units back on the zone line, so
  // the amounts are set after it, as absolute values, and land where they must.
  await clearLiveBasketActs(alice);

  // Step 3.
  for (const listId of [LIST_GROCERIES_ID, LIST_HARDWARE_ID]) {
    for (const line of await listLines(alice, listId)) {
      if (!SEEDED_LINES.has(line.id)) await deleteLine(alice, line.id);
    }
  }

  // Step 4.
  await restoreDanaAccess(alice);

  // Step 5.
  const groceries = await listLines(alice, LIST_GROCERIES_ID);
  const bread = groceries.find((l) => l.id === LINE_BREAD_ID);
  if (bread?.approvalStatus === 'PENDING')
    await approveLine(alice, LINE_BREAD_ID);

  for (const [lineId, quantity] of Object.entries(SEEDED_QUANTITIES)) {
    await setLineQuantity(alice, lineId, quantity);
  }
  await setLineProducts(alice, LINE_MILK_ID, [ITEM_MILK_ID, ITEM_BREAD_ID]);
  // Milk is the Milk line's favourite. Without one the line counts as its
  // cheapest product (backend `0201`, section 1), which is Bread in the seed, and
  // it would join the Bread row: the trip expects a Milk row of its own.
  await alice.patch(`/v1/lines/${LINE_MILK_ID}`, {
    favoriteItemId: ITEM_MILK_ID,
  });
  // No estimate of what one milk holds, so its row has no price (backend `0299`).
  // The specs that need a price state one, and a run that stopped early leaves it.
  await setPieceEstimate(alice, LINE_MILK_ID, null);
  // Bread names Bread alone in the seed, with no favourite. The change of
  // product spec gives it Milk too, and a change of product moves its favourite.
  await setLineProducts(alice, LINE_BREAD_ID, [ITEM_BREAD_ID]);
  await alice.patch(`/v1/lines/${LINE_BREAD_ID}`, { favoriteItemId: null });
  // Eggs names no product in the seed. The aisles spec gives it one for the
  // length of its run and takes it back; this puts it back if a run stopped early.
  await setLineProducts(alice, LINE_EGGS_ID, []);

  await ensurePostalCode(alice, '46004');

  // Step 6, and last: steps 1 to 5 are changes of demand, which Dana's basket
  // counts (a reader's own changes are never counted, so Alice's counts only
  // what Dana or an earlier spec did). A spec that asserts "1 change" must
  // start from none.
  await acknowledgeChanges(alice);
  await acknowledgeChanges(dana);
}

/**
 * Step 2 of the reset: on Alice's live basket, take back every act a spec left
 * standing on a seeded line through that basket. A skip and a "the shop had
 * none" stand for the skip window, and a purchase counts in the six hour
 * session (backend `0203`), so without this a spec reads what the one before
 * it did. Only the seeded lines: a line a spec added is deleted by step 3, and
 * what was bought of it is the history `trip-buy-sheet.spec.ts` and its kin
 * read on purpose.
 *
 * **What it cannot reach.** `bought` on a live basket entry counts the buys
 * of that basket, so the revert below takes back only what was bought through
 * Alice's live basket. A buy by hand (`history.spec.ts` buys Eggs so), a buy
 * through a generated basket and a buy through Dana's live basket stay: the
 * first two have no basket row of Alice's live basket behind them, and Dana's
 * basket is not read here.
 *
 * A row can hold several lines, so each write names the seeded entries of one
 * row, keyed by the first of them, and `from` is the sum of their `bought` as
 * this read found it.
 */
async function clearLiveBasketActs(alice: Session): Promise<void> {
  const live = await readLiveBasketRows(alice);
  for (const row of live.rows) {
    const entries = (row.entries ?? []).filter((entry) =>
      SEEDED_LINES.has(entry.lineId)
    );

    const skipped = entries.filter((entry) => entry.skipped);
    if (skipped.length > 0) {
      const lineIds = skipped.map((entry) => entry.lineId);
      await unskipRow(alice, live.id, lineIds[0], lineIds);
    }

    const closed = entries.filter((entry) => entry.closed);
    if (closed.length > 0) {
      const lineIds = closed.map((entry) => entry.lineId);
      await revertRow(alice, live.id, lineIds[0], {
        lineIds,
        target: 'CLOSE',
      });
    }

    const bought = entries.filter((entry) => entry.bought > 0);
    if (bought.length > 0) {
      const lineIds = bought.map((entry) => entry.lineId);
      const units = bought.reduce((sum, entry) => sum + entry.bought, 0);
      await revertRow(alice, live.id, lineIds[0], {
        lineIds,
        target: 'UNITS',
        units,
        from: units,
      });
    }
  }
}

/**
 * Step 4 of the reset: Dana's set on each weekly list, as the demo world seeds
 * it, written only where the stored table says something else. The set is read
 * from `demoWorld.core.listAccess` rather than written out again, so a change to the
 * seed is a change here too. `GET` and `PUT /v1/lists/:id/access`, as Alice, who
 * holds `MANAGE` on both by being the group's owner.
 */
async function restoreDanaAccess(alice: Session): Promise<void> {
  for (const listId of [LIST_GROCERIES_ID, LIST_HARDWARE_ID]) {
    const seeded = demoWorld.core.listAccess.find(
      (row) => row.listId === listId && row.membershipId === MEMBERSHIP_DANA_ID
    );
    if (!seeded) {
      throw new Error(`the demo world gives Dana no access on list ${listId}`);
    }
    const wanted = seeded.permissions
      .map((permission): ListPermission => permission)
      .sort();
    const held = (await readListAccess(alice, listId)).find(
      (entry) => entry.membershipId === MEMBERSHIP_DANA_ID
    );
    const now = [...(held?.permissions ?? [])].sort();
    if (now.join(',') !== wanted.join(',')) {
      await setListAccess(alice, listId, [
        { membershipId: MEMBERSHIP_DANA_ID, permissions: wanted },
      ]);
    }
  }
}

// --- The back office ---------------------------------------------------------

/** What the stack scripts create the development admin with (`stack.sh`). */
const DEV_ADMIN_USERNAME = process.env['E2E_ADMIN_USERNAME'] || 'dev-admin';
const DEV_ADMIN_PASSWORD =
  process.env['E2E_ADMIN_PASSWORD'] || 'dev-admin-password';

/**
 * `POST /v1/admin/auth/login` as the development admin, for the setup only the
 * back office can write: a shop's sections and a product of its own (velista
 * `0120`). The same `Session` shape, since an admin token rides the same header.
 */
export async function adminLogin(): Promise<Session> {
  const ctx = await request.newContext({
    baseURL: GATEWAY_URL,
    ignoreHTTPSErrors: true,
  });
  const res = await ctx.post('/v1/admin/auth/login', {
    data: { username: DEV_ADMIN_USERNAME, password: DEV_ADMIN_PASSWORD },
  });
  await expect(res, `login as the admin ${DEV_ADMIN_USERNAME}`).toBeOK();
  const body = (await res.json()) as { adminId: string; accessToken: string };
  return new Session(ctx, body.adminId, body.accessToken);
}

/** `GET /v1/catalog/categories`, then one row's id by its slug. */
export async function categoryIdBySlug(
  s: Session,
  slug: string
): Promise<string> {
  const tree = await s.get<{ categories: { id: string; slug: string }[] }>(
    '/v1/catalog/categories'
  );
  const id = tree.categories.find((one) => one.slug === slug)?.id;
  if (id === undefined) throw new Error(`the catalog has no category ${slug}`);
  return id;
}

export interface SectionView {
  id: string;
  slug: string;
  name: { en: string; es: string };
  position: number;
  categoryIds: string[];
}

/**
 * `GET /v1/admin/catalog/locations/:id/sections`: the sections of one shop, in
 * its order. A section belongs to a shop, and a chain has none (backend plan
 * `0200`).
 */
export async function shopSections(
  admin: Session,
  supermarketLocationId: string
): Promise<SectionView[]> {
  const view = await admin.get<{ sections: SectionView[] }>(
    `/v1/admin/catalog/locations/${supermarketLocationId}/sections`
  );
  return view.sections;
}

/**
 * `POST /v1/admin/catalog/locations/:id/sections`: a section of one shop,
 * after its last one. The order of the calls is the order of the shop.
 */
export async function createSection(
  admin: Session,
  supermarketLocationId: string,
  body: {
    slug: string;
    name: { en: string; es: string };
    categoryIds: string[];
  }
): Promise<SectionView> {
  return admin.post<SectionView>(
    `/v1/admin/catalog/locations/${supermarketLocationId}/sections`,
    body
  );
}

/** `DELETE /v1/admin/catalog/sections/:id`. */
export async function deleteSection(
  admin: Session,
  sectionId: string
): Promise<void> {
  await admin.delete(`/v1/admin/catalog/sections/${sectionId}`);
}

/**
 * `GET /v1/admin/catalog/items?query=`, then `POST /v1/admin/catalog/items` when
 * no product carries this exact English name: one product, created once and kept
 * across runs, since a product nothing names costs nothing. A brand, when given,
 * is set on the product as it is created.
 */
export async function ensureItem(
  admin: Session,
  name: { en: string; es: string },
  categoryIds: string[],
  defaultUnit: 'UNIT' | 'GRAM' | 'KILOGRAM' | 'LITER' = 'UNIT',
  brand: string | null = null,
  /** The pack's size in `defaultUnit`, for a pack sold whole (velista `0184`). */
  unitSize: number | null = null
): Promise<string> {
  const page = await admin.get<{
    items: { id: string; name: { en?: string } }[];
  }>(`/v1/admin/catalog/items?query=${encodeURIComponent(name.en)}`);
  const held = page.items.find((one) => one.name.en === name.en);
  if (held) return held.id;
  const made = await admin.post<{ id: string }>('/v1/admin/catalog/items', {
    name,
    categoryIds,
    defaultUnit,
    ...(brand === null ? {} : { brand }),
    ...(unitSize === null ? {} : { unitSize }),
  });
  return made.id;
}

/**
 * `GET /v1/admin/catalog/product-groups?query=`, then `POST` when no group
 * carries this slug: one group, created once and kept across runs, as
 * {@link ensureItem} keeps its products.
 */
export async function ensureProductGroup(
  admin: Session,
  slug: string,
  name: { en: string; es: string },
  referenceUnit: 'UNIT' | 'KILOGRAM' | 'LITER'
): Promise<string> {
  const page = await admin.get<{ items: { id: string; slug: string }[] }>(
    `/v1/admin/catalog/product-groups?query=${encodeURIComponent(name.en)}`
  );
  const held = page.items.find((one) => one.slug === slug);
  if (held) return held.id;
  const made = await admin.post<{ id: string }>(
    '/v1/admin/catalog/product-groups',
    { name, slug, referenceUnit }
  );
  return made.id;
}

/**
 * `PATCH /v1/admin/catalog/items/:id` with `productGroupId`: the group a
 * product is compared in (backend `0048`). Absolute, as {@link setQuantityStep}.
 */
export async function setProductGroup(
  admin: Session,
  itemId: string,
  productGroupId: string | null
): Promise<void> {
  await admin.patch(`/v1/admin/catalog/items/${itemId}`, { productGroupId });
}

/**
 * `PATCH /v1/admin/catalog/items/:id` with `quantityStep` (backend `0261`,
 * section 3): the step a curator gives a product sold by the kilo,
 * or null for the default. Absolute, so a run after a failed one starts the same.
 */
export async function setQuantityStep(
  admin: Session,
  itemId: string,
  quantityStep: number | null
): Promise<void> {
  await admin.patch(`/v1/admin/catalog/items/${itemId}`, { quantityStep });
}

/**
 * `POST /v1/admin/catalog/item-prices`: an `ADMIN` price of one product at one
 * scope, observed now. For a product sold by the kilo it is the price of a kilo.
 */
export async function setAdminPrice(
  admin: Session,
  itemId: string,
  priceScopeId: string,
  price: number
): Promise<void> {
  await admin.post('/v1/admin/catalog/item-prices', {
    itemId,
    priceScopeId,
    sourceKind: 'ADMIN',
    price,
    currency: 'EUR',
  });
}
