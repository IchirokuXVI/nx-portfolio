import {
  describeIntegration,
  requiredEnv,
} from '@portfolio/luna-shopper/test-fixtures/jest';
import { DataSource } from 'typeorm';
import { CORE_MIGRATIONS } from './migrations';
import { LineJoinedAt1756004800000 } from './migrations/1756004800000-LineJoinedAt';

/**
 * A line records when it last joined its list (backend plan 0296, targets 1
 * and 10; section 1, spec 13).
 *
 * Against a probe database of its own, as the other migration specs are: the
 * claims are about `list_lines` without `joinedAt` and with it. Every read is
 * raw SQL, because the entity names a column the schema before the migration
 * does not have.
 *
 *   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 4 --services core
 *   LUNA_INTEGRATION=1 CORE_DB_URL=postgres://luna_core:luna_core@localhost:43311/luna_core \
 *     npx nx run luna-shopper-backend-core:test-integration --testFile=line-joined-at.migration.integration.spec.ts
 *
 * What it proves:
 *
 * - Lines created `a`, `b`, `c` read `c, b, a` after the migration, whatever
 *   their `position` said.
 * - The fill is each row's own `createdAt`, truncated to milliseconds.
 * - The column is `NOT NULL` with a default, and the index exists.
 * - `down` drops both, leaves `position` alone, and `up` runs again after it.
 */

const THROUGH = CORE_MIGRATIONS.slice(
  0,
  CORE_MIGRATIONS.indexOf(LineJoinedAt1756004800000) + 1
);
const BEFORE = THROUGH.slice(0, -1);

const PROBE_DATABASE = 'luna_core_0296_probe';

const ZONE = '02960296-0000-4000-a000-00000000000a';
const LIST = '02960296-0000-4000-a000-00000000000b';
const OWNER = '02960296-0000-4000-a000-00000000000d';
const A = '02960296-0000-4000-a000-0000000000a1';
const B = '02960296-0000-4000-a000-0000000000b2';
const C = '02960296-0000-4000-a000-0000000000c3';

/** The list's order since plan 0296, as every reader states it. */
const JOINED_ORDER_SQL = `
  SELECT "content" FROM "list_lines"
  WHERE "listId" = $1 AND "deletedAt" IS NULL
  ORDER BY "joinedAt" DESC, "id" DESC
`;

/** The order every reader used before it. */
const POSITION_ORDER_SQL = `
  SELECT "content" FROM "list_lines"
  WHERE "listId" = $1 AND "deletedAt" IS NULL
  ORDER BY "position" ASC, "id" ASC
`;

describeIntegration('LineJoinedAt (real Postgres)', () => {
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

  const contents = async (sql: string) =>
    ((await probe.query(sql, [LIST])) as { content: string }[]).map(
      (row) => row.content
    );

  async function joinedAtColumn(): Promise<
    { nullable: string; precision: number; fallback: string | null }[]
  > {
    return (await probe.query(
      `SELECT is_nullable AS "nullable",
              datetime_precision AS "precision",
              column_default AS "fallback"
       FROM information_schema.columns
       WHERE table_name = 'list_lines' AND column_name = 'joinedAt'`
    )) as { nullable: string; precision: number; fallback: string | null }[];
  }

  async function joinedIndex(): Promise<string[]> {
    return (
      (await probe.query(
        `SELECT indexdef FROM pg_indexes
         WHERE tablename = 'list_lines' AND indexname = 'ix_lines_list_joined'`
      )) as { indexdef: string }[]
    ).map((row) => row.indexdef);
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
      `INSERT INTO "zones" ("id", "name", "status", "config", "ownerUserId")
       VALUES ($1, 'Home', 'ACTIVE', '{}'::jsonb, $2)`,
      [ZONE, OWNER]
    );
    await probe.query(
      `INSERT INTO "shopping_lists" ("id", "zoneId", "name", "createdByUserId")
       VALUES ($1, $2, 'Weekly shop', $3)`,
      [LIST, ZONE, OWNER]
    );
    // Created a, b, c, with microseconds the column of plan 0296 cannot hold,
    // and positions in the hand order before velista 0189: b, c, a.
    await probe.query(
      `INSERT INTO "list_lines"
         ("id", "listId", "content", "quantity", "position", "createdByUserId",
          "createdAt")
       VALUES ($1, $4, 'a', 1, 3, $5, '2026-11-01T10:00:00.123456Z'),
              ($2, $4, 'b', 1, 1, $5, '2026-11-02T10:00:00.654321Z'),
              ($3, $4, 'c', 0, 2, $5, '2026-11-03T10:00:00.999999Z')`,
      [A, B, C, LIST, OWNER]
    );
    expect(await contents(POSITION_ORDER_SQL)).toEqual(['b', 'c', 'a']);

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

  it('reads lines created a, b, c as c, b, a (spec 13)', async () => {
    expect(await contents(JOINED_ORDER_SQL)).toEqual(['c', 'b', 'a']);
    // `position` is left as it was, for the bundles that still read it.
    expect(await contents(POSITION_ORDER_SQL)).toEqual(['b', 'c', 'a']);
  });

  it('fills each row from its own createdAt, truncated to milliseconds', async () => {
    const rows = (await probe.query(
      `SELECT "content", to_char("joinedAt" AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.US') AS "joined"
       FROM "list_lines" ORDER BY "content"`
    )) as { content: string; joined: string }[];
    expect(rows).toEqual([
      { content: 'a', joined: '2026-11-01T10:00:00.123000' },
      { content: 'b', joined: '2026-11-02T10:00:00.654000' },
      { content: 'c', joined: '2026-11-03T10:00:00.999000' },
    ]);
  });

  it('is NOT NULL, three digits, with a default, and indexed newest first', async () => {
    const [column] = await joinedAtColumn();
    expect(column.nullable).toBe('NO');
    expect(Number(column.precision)).toBe(3);
    expect(column.fallback).toMatch(/now\(\)/);
    const [index] = await joinedIndex();
    expect(index).toMatch(/"listId", "joinedAt" DESC, id DESC/);
  });

  it('goes down and up again over a table that holds rows', async () => {
    await probe.undoLastMigration({ transaction: 'each' });
    expect(await joinedAtColumn()).toEqual([]);
    expect(await joinedIndex()).toEqual([]);
    expect(await contents(POSITION_ORDER_SQL)).toEqual(['b', 'c', 'a']);

    await probe.runMigrations({ transaction: 'each' });
    expect(await joinedAtColumn()).toHaveLength(1);
    expect(await contents(JOINED_ORDER_SQL)).toEqual(['c', 'b', 'a']);
  });
});
