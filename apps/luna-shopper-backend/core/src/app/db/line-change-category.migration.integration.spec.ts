import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_MIGRATIONS } from './migrations';
import { LineChangeCategory1756005000000 } from './migrations/1756005000000-LineChangeCategory';

/**
 * A category edit is a kind of change (backend plan 0297, D3).
 *
 * Against a probe database of its own, as the migration spec of plan 0203 is:
 * the claims are about a table with the old check and with the new one.
 *
 * What it proves:
 *
 * - `up` runs on a table that holds rows, keeps them with no category on either
 *   side, allows the new kind and still refuses one that is not on the list.
 * - `down` deletes the rows of the new kind and no other, and drops both
 *   columns.
 * - `up` runs again after that `down`.
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(LineChangeCategory1756005000000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0297_probe';

const ZONE = '02970297-0000-4000-a000-00000000000a';
const LIST = '02970297-0000-4000-a000-00000000000b';
const LINE = '02970297-0000-4000-a000-00000000000c';
const DAIRY = '02970297-0000-4000-a000-00000000000d';

describeIntegration('LineChangeCategory (real Postgres)', () => {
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

  function change(kind: string): Promise<unknown> {
    return probe.query(
      `INSERT INTO "list_line_changes" ("zoneId", "listId", "lineId", "kind")
       VALUES ($1, $2, $3, $4)`,
      [ZONE, LIST, LINE, kind]
    );
  }

  function categoryChange(): Promise<unknown> {
    return probe.query(
      `INSERT INTO "list_line_changes"
         ("zoneId", "listId", "lineId", "kind", "categoryIdAfter")
       VALUES ($1, $2, $3, 'CATEGORY_CHANGED', $4)`,
      [ZONE, LIST, LINE, DAIRY]
    );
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

  it('goes up over existing rows, down over rows of the new kind, and up again', async () => {
    await change('RENAMED');
    await expect(change('CATEGORY_CHANGED')).rejects.toThrow(
      /ck_list_line_changes_kind/
    );

    await open(THROUGH);
    await expect(
      probe.runMigrations({ transaction: 'each' })
    ).resolves.toHaveLength(1);

    expect(
      await probe.query(
        `SELECT "kind", "categoryIdBefore", "categoryIdAfter"
           FROM "list_line_changes"`
      )
    ).toEqual([
      { kind: 'RENAMED', categoryIdBefore: null, categoryIdAfter: null },
    ]);
    await categoryChange();
    await expect(change('BOUGHT')).resolves.toBeDefined();
    await expect(change('SKIPPED')).rejects.toThrow(
      /ck_list_line_changes_kind/
    );

    await probe.undoLastMigration({ transaction: 'each' });

    expect(
      await probe.query(
        `SELECT "kind" FROM "list_line_changes" ORDER BY "kind"`
      )
    ).toEqual([{ kind: 'BOUGHT' }, { kind: 'RENAMED' }]);
    await expect(categoryChange()).rejects.toThrow(/categoryIdAfter/);

    await expect(
      probe.runMigrations({ transaction: 'each' })
    ).resolves.toHaveLength(1);
    await expect(categoryChange()).resolves.toBeDefined();
  });
});
