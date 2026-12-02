import { PURCHASE_SESSION_GAP_MS } from '@portfolio/luna-shopper/contracts';
import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_ENTITIES } from '../entities';
import {
  purchaseEntriesSql,
  type PurchaseEntryRow,
} from '../purchases/purchases.sql';
import { CORE_MIGRATIONS } from './migrations';
import { SettlementPaidFor1756004300000 } from './migrations/1756004300000-SettlementPaidFor';

/**
 * A settlement records what the till charged (plan 0259, section 3.7).
 *
 * Against a probe database of its own, as the other migration specs are: the
 * claims are about `line_settlements` without `paidFor` and with it, which
 * cannot both be true of the database the other suites share.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 4 --services core
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:43311/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=settlement-paid-for.migration.integration.spec.ts
 *
 * What it proves:
 *
 * - `up` gives a `UNIT` row `paidFor` 1 and every other row 1000 (M6).
 * - No row's spend and no entry's total changes: the new formula over the
 *   backfilled column reads what plan 0246's divisor read.
 * - The check refuses a `paidFor` that is not positive.
 * - `down` drops the column and the check, and `up` runs again after it.
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(SettlementPaidFor1756004300000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0259_probe';

const ZONE = '02590259-0000-4000-a000-00000000000a';
const LIST = '02590259-0000-4000-a000-00000000000b';
const MILK = '02590259-0000-4000-a000-00000000000c';
const CHEESE = '02590259-0000-4000-a000-000000000010';
const OIL = '02590259-0000-4000-a000-000000000011';
const OWNER = '02590259-0000-4000-a000-00000000000d';

/**
 * What every row spent before plan 0259, stated here and not imported,
 * because the code that ran it is gone: the price of one of the unit, a piece
 * or a kilo or a litre, times the amount, over 1000 for a weighed row.
 */
const OLD_SPENT_SQL = `
  SELECT s."lineId",
         ROUND(SUM(s."pricePaidCents"::numeric * s."quantity"
           / (CASE WHEN s."unit" = 'UNIT' THEN 1 ELSE 1000 END)))::int AS "spent"
  FROM "line_settlements" s
  WHERE s."outcome" = 'BOUGHT' AND s."pricePaidCents" IS NOT NULL
    AND s."revertedAt" IS NULL
  GROUP BY s."lineId"
  ORDER BY s."lineId"
`;

/** The same rows through plan 0259's formula. */
const NEW_SPENT_SQL = `
  SELECT s."lineId",
         ROUND(SUM(s."pricePaidCents"::numeric * s."quantity" / s."paidFor"))::int
           AS "spent"
  FROM "line_settlements" s
  WHERE s."outcome" = 'BOUGHT' AND s."pricePaidCents" IS NOT NULL
    AND s."revertedAt" IS NULL
  GROUP BY s."lineId"
  ORDER BY s."lineId"
`;

interface Spent {
  lineId: string;
  spent: number;
}

describeIntegration('SettlementPaidFor (real Postgres)', () => {
  let admin: DataSource;
  let probe: DataSource;
  let probeUrl: string;
  let before: Spent[];
  let entryBefore: number;

  async function open(migrations: typeof THROUGH): Promise<void> {
    if (probe?.isInitialized) {
      await probe.destroy();
    }
    probe = new DataSource({
      type: 'postgres',
      url: probeUrl,
      entities: CORE_ENTITIES,
      migrations,
      migrationsTableName: 'migrations',
      synchronize: false,
    });
    await probe.initialize();
  }

  /** One list page settlement, as a writer before plan 0259 wrote it. */
  async function settlement(
    lineId: string,
    outcome: 'BOUGHT' | 'NOT_AVAILABLE',
    quantity: number,
    unit: 'UNIT' | 'GRAM' | 'MILLILITER',
    pricePaidCents: number | null,
    estimated: boolean
  ): Promise<void> {
    await probe.query(
      `INSERT INTO "line_settlements"
         ("lineId", "listId", "outcome", "quantity", "applied", "unit",
          "estimated", "settledByUserId", "settledAt", "pricePaidCents",
          "pricePaidCurrency")
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7,
               '2026-11-20T10:00:00Z'::timestamptz, $8, $9)`,
      [
        lineId,
        LIST,
        outcome,
        quantity,
        unit,
        estimated,
        OWNER,
        pricePaidCents,
        pricePaidCents === null ? null : 'EUR',
      ]
    );
  }

  /** The one entry of the owner's history, as the purchases read totals it. */
  async function entrySpent(): Promise<number> {
    const rows = (await probe.query(purchaseEntriesSql(), [
      OWNER,
      PURCHASE_SESSION_GAP_MS,
      null,
      null,
      10,
    ])) as PurchaseEntryRow[];
    expect(rows).toHaveLength(1);
    return Number(rows[0].spentCents);
  }

  async function paidForColumn(): Promise<unknown[]> {
    return (await probe.query(
      `SELECT column_name AS "name" FROM information_schema.columns
       WHERE table_name = 'line_settlements' AND column_name = 'paidFor'`
    )) as unknown[];
  }

  beforeAll(async () => {
    const url = new URL(requiredEnv('CORE_DB_URL'));
    admin = new DataSource({ type: 'postgres', url: url.toString() });
    await admin.initialize();
    // `DROP` first, so a killed run leaves nothing the next one fails on.
    await admin.query(`DROP DATABASE IF EXISTS "${PROBE_DATABASE}"`);
    await admin.query(`CREATE DATABASE "${PROBE_DATABASE}"`);
    url.pathname = `/${PROBE_DATABASE}`;
    probeUrl = url.toString();

    await open(BEFORE);
    await probe.runMigrations({ transaction: 'each' });
    await probe.query(
      `INSERT INTO "zones" ("id", "name", "joinCode", "status", "config", "ownerUserId")
       VALUES ($1, 'Home', 'P0259P0259P0259', 'ACTIVE', '{}'::jsonb, $2)`,
      [ZONE, OWNER]
    );
    await probe.query(
      `INSERT INTO "zone_memberships" ("zoneId", "userId", "username", "role", "status")
       VALUES ($1, $2, 'Ana', 'OWNER', 'APPROVED')`,
      [ZONE, OWNER]
    );
    await probe.query(
      `INSERT INTO "shopping_lists" ("id", "zoneId", "name", "createdByUserId")
       VALUES ($1, $2, 'Weekly shop', $3)`,
      [LIST, ZONE, OWNER]
    );
    await probe.query(
      `INSERT INTO "list_lines"
         ("id", "listId", "content", "quantity", "position", "createdByUserId", "unit")
       VALUES ($1, $4, 'Milk', 0, 1, $5, 'UNIT'),
              ($2, $4, 'Cheese', 0, 2, $5, 'GRAM'),
              ($3, $4, 'Oil', 0, 3, $5, 'MILLILITER')`,
      [MILK, CHEESE, OIL, LIST, OWNER]
    );
    // Three milks at 1,20; 750 g of cheese at 9,95 the kilo; 500 ml of oil at
    // 2,40 the litre; and a close, which records no price.
    await settlement(MILK, 'BOUGHT', 3, 'UNIT', 120, false);
    await settlement(CHEESE, 'BOUGHT', 750, 'GRAM', 995, true);
    await settlement(OIL, 'BOUGHT', 500, 'MILLILITER', 240, true);
    await settlement(CHEESE, 'NOT_AVAILABLE', 0, 'GRAM', null, false);
    before = (await probe.query(OLD_SPENT_SQL)) as Spent[];
    entryBefore = Math.round(3 * 120 + (995 * 750) / 1000 + (240 * 500) / 1000);

    await open(THROUGH);
    await probe.runMigrations({ transaction: 'each' });
  }, 300_000);

  afterAll(async () => {
    if (probe?.isInitialized) {
      await probe.destroy();
    }
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS "${PROBE_DATABASE}"`);
      await admin.destroy();
    }
  });

  it('gives a UNIT row paidFor 1 and every other row 1000 (M6)', async () => {
    const rows = (await probe.query(
      `SELECT "unit", "outcome", "paidFor" FROM "line_settlements"
       ORDER BY "unit", "outcome"`
    )) as { unit: string; outcome: string; paidFor: number }[];
    expect(rows).toEqual([
      { unit: 'UNIT', outcome: 'BOUGHT', paidFor: 1 },
      { unit: 'GRAM', outcome: 'BOUGHT', paidFor: 1000 },
      { unit: 'GRAM', outcome: 'NOT_AVAILABLE', paidFor: 1000 },
      { unit: 'MILLILITER', outcome: 'BOUGHT', paidFor: 1000 },
    ]);
  });

  it('changes no row’s spend', async () => {
    expect((await probe.query(NEW_SPENT_SQL)) as Spent[]).toEqual(before);
    // What the old formula gave, so the comparison is not of two empties.
    expect(before.map((row) => row.spent).sort((a, b) => a - b)).toEqual([
      120, 360, 746,
    ]);
  });

  it('changes no entry’s total in the purchases read', async () => {
    expect(entryBefore).toBe(1226);
    expect(await entrySpent()).toBe(entryBefore);
  });

  it('refuses a paidFor that is not positive', async () => {
    for (const paidFor of [0, -750]) {
      await expect(
        probe.query(
          `UPDATE "line_settlements" SET "paidFor" = $1 WHERE "lineId" = $2`,
          [paidFor, MILK]
        )
      ).rejects.toThrow(/ck_line_settlements_paid_for/);
    }
  });

  it('goes down and up again over a table that holds rows', async () => {
    await probe.undoLastMigration({ transaction: 'each' });
    expect(await paidForColumn()).toEqual([]);
    expect((await probe.query(OLD_SPENT_SQL)) as Spent[]).toEqual(before);

    await probe.runMigrations({ transaction: 'each' });
    expect(await paidForColumn()).toHaveLength(1);
    expect((await probe.query(NEW_SPENT_SQL)) as Spent[]).toEqual(before);
    expect(await entrySpent()).toBe(entryBefore);
  });
});
