import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_MIGRATIONS } from './migrations';
import { LinePieceEstimate1756005000000 } from './migrations/1756005000000-LinePieceEstimate';

/**
 * A line can state what one piece weighs or holds (plan 0299, section 1).
 *
 * Against a probe database of its own that holds rows before the migration
 * runs. Every read is raw SQL, because the entity names columns the schema
 * before it does not have.
 *
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:43611/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=line-piece-estimate.migration.integration.spec.ts
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(LinePieceEstimate1756005000000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0299_probe';

const ZONE = '02990299-0000-4000-a000-00000000000a';
const LIST = '02990299-0000-4000-a000-00000000000b';
const OWNER = '02990299-0000-4000-a000-00000000000d';
const LINE = '02990299-0000-4000-a000-0000000000a1';

describeIntegration('LinePieceEstimate (real Postgres)', () => {
  let admin: DataSource;
  let probe: DataSource;
  let probeUrl: string;

  async function open(migrations: typeof THROUGH): Promise<void> {
    if (probe?.isInitialized) {
      await probe.destroy();
    }
    probe = new DataSource({
      type: 'postgres',
      url: probeUrl,
      migrations,
      migrationsTableName: 'migrations',
      synchronize: false,
    });
    await probe.initialize();
  }

  const lineRow = async () =>
    (
      (await probe.query(`SELECT * FROM "list_lines" WHERE "id" = $1`, [
        LINE,
      ])) as Record<string, unknown>[]
    )[0];

  const write = (amount: number | null, unit: string | null) =>
    probe.query(
      `UPDATE "list_lines"
       SET "pieceEstimate" = $2, "pieceEstimateUnit" = $3 WHERE "id" = $1`,
      [LINE, amount, unit]
    );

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
      `INSERT INTO "zones" ("id", "name", "status", "config", "ownerUserId")
       VALUES ($1, 'Home', 'ACTIVE', '{}'::jsonb, $2)`,
      [ZONE, OWNER]
    );
    await probe.query(
      `INSERT INTO "shopping_lists" ("id", "zoneId", "name", "createdByUserId")
       VALUES ($1, $2, 'Weekly shop', $3)`,
      [LIST, ZONE, OWNER]
    );
    await probe.query(
      `INSERT INTO "list_lines"
         ("id", "listId", "content", "quantity", "position", "createdByUserId")
       VALUES ($1, $2, 'Onions', 2, 1, $3)`,
      [LINE, LIST, OWNER]
    );
  }, 120_000);

  afterAll(async () => {
    if (probe?.isInitialized) {
      await probe.destroy();
    }
    await admin?.query(`DROP DATABASE IF EXISTS "${PROBE_DATABASE}"`);
    await admin?.destroy();
  });

  it('adds two empty columns and changes no value of a row, down and up again', async () => {
    const before = await lineRow();

    await open(THROUGH);
    await probe.runMigrations({ transaction: 'each' });
    expect(await lineRow()).toEqual({
      ...before,
      pieceEstimate: null,
      pieceEstimateUnit: null,
    });

    await probe.undoLastMigration();
    expect(await lineRow()).toEqual(before);

    await probe.runMigrations({ transaction: 'each' });
    expect(await lineRow()).toHaveProperty('pieceEstimate', null);
  });

  it('takes an amount with a unit that weighs or holds, and nothing at all', async () => {
    await write(125, 'GRAM');
    await write(99999, 'MILLILITER');
    await write(null, null);
  });

  it.each([
    ['an amount with no unit', 125, null],
    ['a unit with no amount', null, 'GRAM'],
    ['pieces', 2, 'UNIT'],
    ['zero', 0, 'GRAM'],
    ['more than a line can count', 100000, 'GRAM'],
  ])('refuses %s', async (_name, amount, unit) => {
    await expect(write(amount, unit)).rejects.toThrow(
      /CHK_list_lines_piece_estimate/
    );
  });
});
