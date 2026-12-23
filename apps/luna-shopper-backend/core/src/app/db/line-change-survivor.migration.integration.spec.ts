import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_MIGRATIONS } from './migrations';
import { LineChangeSurvivor1756005100000 } from './migrations/1756005100000-LineChangeSurvivor';

/**
 * A merge records what its survivor was (backend plan 0297, D9).
 *
 * Against a probe database of its own, as the spec of the migration before it
 * is. What it proves:
 *
 * - `up` runs on a table that holds a merge and fills in nothing for it.
 * - `down` drops the six columns and deletes no row.
 * - `up` runs again after that `down`.
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(LineChangeSurvivor1756005100000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0297_survivor_probe';

const ZONE = '02970297-0000-4000-b000-00000000000a';
const LIST = '02970297-0000-4000-b000-00000000000b';
const LINE = '02970297-0000-4000-b000-00000000000c';
const OTHER = '02970297-0000-4000-b000-00000000000d';

const COLUMNS = `"survivorContentBefore", "survivorQuantityBefore",
  "survivorUnitBefore", "survivorApprovalBefore", "survivorCategoryIdBefore",
  "survivorHeldProductBefore"`;

describeIntegration('LineChangeSurvivor (real Postgres)', () => {
  let admin: DataSource;
  let probe: DataSource;
  let probeUrl: string;

  async function open(migrations: typeof CORE_MIGRATIONS): Promise<void> {
    if (probe?.isInitialized) {
      await probe.destroy();
    }
    // No entity: they name every column of the newest schema.
    probe = new DataSource({
      type: 'postgres',
      url: probeUrl,
      migrations,
      migrationsTableName: 'migrations',
      synchronize: false,
    });
    await probe.initialize();
  }

  function merge(columns = '', values = ''): Promise<unknown> {
    return probe.query(
      `INSERT INTO "list_line_changes"
         ("zoneId", "listId", "lineId", "kind", "mergedIntoLineId"${columns})
       VALUES ($1, $2, $3, 'MERGED', $4${values})`,
      [ZONE, LIST, LINE, OTHER]
    );
  }

  const mergeWithSurvivor = () =>
    merge(`, ${COLUMNS}`, `, 'Leche', 2, 'GRAM', 'APPROVED', NULL, false`);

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
      `INSERT INTO "zones" ("id", "name", "status", "config")
       VALUES ($1, 'Home', 'ACTIVE', '{}'::jsonb)`,
      [ZONE]
    );
    await probe.query(
      `INSERT INTO "shopping_lists" ("id", "zoneId", "name", "createdByUserId")
       VALUES ($1, $2, 'Weekly shop', $1)`,
      [LIST, ZONE]
    );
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

  it('goes up over an old merge, down without losing a row, and up again', async () => {
    await merge();
    await expect(mergeWithSurvivor()).rejects.toThrow(/survivorContentBefore/);

    await open(THROUGH);
    await expect(
      probe.runMigrations({ transaction: 'each' })
    ).resolves.toHaveLength(1);

    expect(
      await probe.query(`SELECT ${COLUMNS} FROM "list_line_changes"`)
    ).toEqual([
      {
        survivorContentBefore: null,
        survivorQuantityBefore: null,
        survivorUnitBefore: null,
        survivorApprovalBefore: null,
        survivorCategoryIdBefore: null,
        survivorHeldProductBefore: null,
      },
    ]);
    await mergeWithSurvivor();

    await probe.undoLastMigration({ transaction: 'each' });

    expect(await probe.query(`SELECT "kind" FROM "list_line_changes"`)).toEqual(
      [{ kind: 'MERGED' }, { kind: 'MERGED' }]
    );
    await expect(mergeWithSurvivor()).rejects.toThrow(/survivorContentBefore/);

    await expect(
      probe.runMigrations({ transaction: 'each' })
    ).resolves.toHaveLength(1);
    await expect(mergeWithSurvivor()).resolves.toBeDefined();
  });
});
