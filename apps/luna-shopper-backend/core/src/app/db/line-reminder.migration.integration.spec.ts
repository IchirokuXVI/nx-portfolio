import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_MIGRATIONS } from './migrations';
import { LineReminder1756005300000 } from './migrations/1756005300000-LineReminder';

/**
 * A line holds what a person chose about being reminded (plan 0301, section 1).
 *
 * Against a probe database of its own that holds rows before the migration
 * runs. Every read is raw SQL, because the entity names columns the schema
 * before it does not have.
 *
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:43511/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=line-reminder.migration.integration.spec.ts
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(LineReminder1756005300000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0301_probe';

const ZONE = '03010301-0000-4000-a000-00000000000a';
const LIST = '03010301-0000-4000-a000-00000000000b';
const OWNER = '03010301-0000-4000-a000-00000000000d';
const LINE = '03010301-0000-4000-a000-0000000000a1';

describeIntegration('LineReminder (real Postgres)', () => {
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

  it('adds three automatic columns and changes no value of a row, down and up again', async () => {
    const before = await lineRow();
    const after = {
      ...before,
      remindEnabled: true,
      remindDays: null,
      remindAmount: null,
    };

    await open(THROUGH);
    await probe.runMigrations({ transaction: 'each' });
    expect(await lineRow()).toEqual(after);

    await probe.undoLastMigration();
    expect(await lineRow()).toEqual(before);

    await probe.runMigrations({ transaction: 'each' });
    expect(await lineRow()).toEqual(after);
  });
});
