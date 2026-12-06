import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_ENTITIES } from '../entities';
import { CORE_MIGRATIONS } from './migrations';
import { JoinCodeGoes1756004600000 } from './migrations/1756004600000-JoinCodeGoes';

/**
 * The join code goes (backend plan 0289, section 1, spec 4).
 *
 * Against a probe database of its own, as the other migration specs are: the
 * claims are about `zones` with the column and without it, which cannot both
 * be true of the database the other suites share.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 6 --services core
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:<port>/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=join-code-goes.migration.integration.spec.ts
 *
 * What it proves:
 *
 * - `up` drops the column and its unique constraint on a database with zones,
 *   and leaves every zone and its other columns as they were.
 * - `down` adds the column back with a fresh code for every zone: eight
 *   characters of the old alphabet, all different, `NOT NULL` and unique.
 * - `up` runs again after `down`.
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(JoinCodeGoes1756004600000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0289_probe';

const ZONES = [
  ['02890289-0000-4000-a000-000000000001', 'Home', 'HOMEAAAA'],
  ['02890289-0000-4000-a000-000000000002', 'Flat', 'FLATBBBB'],
  ['02890289-0000-4000-a000-000000000003', 'Office', 'OFFICECC'],
] as const;

const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

interface ZoneRow {
  id: string;
  name: string;
  status: string;
}

describeIntegration('JoinCodeGoes (real Postgres)', () => {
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
      entities: CORE_ENTITIES,
      migrations,
      migrationsTableName: 'migrations',
      synchronize: false,
    });
    await probe.initialize();
  }

  async function joinCodeColumn(): Promise<{ nullable: string }[]> {
    return (await probe.query(
      `SELECT is_nullable AS "nullable" FROM information_schema.columns
       WHERE table_name = 'zones' AND column_name = 'joinCode'`
    )) as { nullable: string }[];
  }

  async function joinCodeConstraint(): Promise<unknown[]> {
    return (await probe.query(
      `SELECT conname FROM pg_constraint
       WHERE conname = 'uq_zones_join_code' AND contype = 'u'`
    )) as unknown[];
  }

  /** Only the columns this migration does not touch, read as plain SQL. */
  async function zoneRows(): Promise<ZoneRow[]> {
    return (await probe.query(
      `SELECT "id", "name", "status"::text AS "status" FROM "zones" ORDER BY "id"`
    )) as ZoneRow[];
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
    // The old shape: every zone has a code, because the column was NOT NULL.
    for (const [id, name, code] of ZONES) {
      await probe.query(
        `INSERT INTO "zones" ("id", "name", "joinCode", "status", "config")
         VALUES ($1, $2, $3, 'ACTIVE', '{}'::jsonb)`,
        [id, name, code]
      );
    }
    expect(await joinCodeColumn()).toEqual([{ nullable: 'NO' }]);
    expect(await joinCodeConstraint()).toHaveLength(1);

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

  it('drops the column and its unique constraint', async () => {
    expect(await joinCodeColumn()).toEqual([]);
    expect(await joinCodeConstraint()).toEqual([]);
  });

  it('keeps every zone', async () => {
    expect(await zoneRows()).toEqual(
      ZONES.map(([id, name]) => ({ id, name, status: 'ACTIVE' }))
    );
  });

  it('goes down to a fresh code for every zone, and up again', async () => {
    await probe.undoLastMigration({ transaction: 'each' });

    expect(await joinCodeColumn()).toEqual([{ nullable: 'NO' }]);
    expect(await joinCodeConstraint()).toHaveLength(1);
    const codes = (
      (await probe.query(
        `SELECT "joinCode" AS "code" FROM "zones" ORDER BY "id"`
      )) as { code: string }[]
    ).map((row) => row.code);
    expect(codes).toHaveLength(ZONES.length);
    for (const code of codes) {
      expect(code).toMatch(CODE);
    }
    expect(new Set(codes).size).toBe(codes.length);
    expect(await zoneRows()).toEqual(
      ZONES.map(([id, name]) => ({ id, name, status: 'ACTIVE' }))
    );

    await probe.runMigrations({ transaction: 'each' });
    expect(await joinCodeColumn()).toEqual([]);
    expect(await joinCodeConstraint()).toEqual([]);
    expect(await zoneRows()).toHaveLength(ZONES.length);
  });
});
