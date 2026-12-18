import { registerAs } from '@nestjs/config';
import {
  VOICE_COMMENT_CONTENT_TYPES,
  VOICE_COMMENT_MAX_BYTES,
} from '@portfolio/luna-shopper/contracts';
import { telemetryValidationSchema } from '@portfolio/luna-shopper/platform';
import * as Joi from 'joi';
import {
  retentionConfig,
  retentionValidationSchema,
  type RetentionConfig,
} from '../retention/retention-config';
import { parseDurationMs } from './duration';
import { DEFAULT_LOCATION_MAX_DISTANCE_METRES } from './location-max-distance';
import {
  DEFAULT_NEARBY_RADIUS_METRES,
  parseRadiusByCountry,
  type NearbyRadiusConfig,
} from './nearby-radius';
import { readKey } from './read-key';

/**
 * Core service configuration (plan 0002, section 1).
 *
 * Core owns its own database and verifies access tokens offline with the auth
 * public key (inline in the cluster, or a file path locally); it never reads the
 * auth database. `PORT` is the small HTTP health port (the real surface is the
 * NATS broker). Validated on boot, read from the environment only.
 */
export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;

export const coreValidationSchema = Joi.object({
  PORT: Joi.number().port().default(3003),
  NATS_URL: Joi.string().required(),
  CORE_DB_URL: Joi.string().required(),
  AUTH_JWT_PUBLIC_KEY: Joi.string(),
  AUTH_JWT_PUBLIC_KEY_FILE: Joi.string(),

  /**
   * The **second** public key, verified against by the back office gate (plan
   * 0074).
   *
   * A different keypair from the one above and not a second copy of it: since
   * plan 0071 an operator and a velista user are different principals signed by
   * different keys, which is what makes a velista access token presented to an
   * admin subject fail outright rather than merely fail an authorization check.
   * Catalog and the harvester have held this key since plan 0072; core gains it
   * here because plan 0074 is the first thing in core an operator may call.
   *
   * Required, like its neighbour, and required in the same either or way: inline
   * in the cluster, a file path locally. A core that cannot verify an operator
   * token should refuse to boot rather than answer admin subjects it cannot gate.
   */
  ADMIN_JWT_PUBLIC_KEY: Joi.string(),
  ADMIN_JWT_PUBLIC_KEY_FILE: Joi.string(),

  // Zone reaper (plan 0011, section 3): deletes zones marked for deletion that
  // are past the grace period with no owner claim, cascading their lists/lines.
  ZONE_REAPER_ENABLED: Joi.boolean().default(true),
  ZONE_DELETION_GRACE: Joi.string().default('7d'),
  ZONE_REAPER_INTERVAL: Joi.string().default('1h'),
  ZONE_REAPER_BATCH: Joi.number().integer().min(1).default(200),

  /**
   * How long a basket nobody has finished goes on claiming its lines (plan 0052,
   * section 4.1), and how old a live basket may get before the sweep finishes it
   * (plan 0059, section 4).
   *
   * A basket that is neither finished nor archived holds its lines forever, so
   * somebody who generates one on Tuesday and does not go shopping leaves the
   * household reading "Ana is buying this" for a month. Deriving the claim rather
   * than storing it turns that into a question about the basket, and this is the
   * answer: a live basket older than this window claims nothing.
   *
   * **Two readers, one number, on purpose.** `LINE_CLAIMS_SQL` stops counting a
   * basket past this age, and `BasketSweepService` moves it to
   * `COMPLETED` past the same age. Past the window the claim has already
   * expired, so the sweep is writing down what the read already believed rather
   * than changing what anybody sees, and a second number here would be a way for
   * the status and the claim to disagree. The invariant to keep when changing
   * it: a live basket never outlives its own claim.
   *
   * Sixty hours rather than a flat two days (plan 0059, section 4.3): a basket
   * generated on Friday evening and shopped on Sunday afternoon is two days later
   * at a different hour, and `48h` would close it on Sunday morning, before the
   * shopping. The half day covers the second day whatever time of day the trip
   * happens, and stops well short of a third. Seven days was plan 0052's
   * placeholder for a retention window plan 0050 section 7 left unbounded, and
   * that section still has no number to borrow; a cap or an age based archive,
   * when one lands, should read this rather than declare another beside it.
   */
  BASKET_CLAIM_WINDOW: Joi.string().default('60h'),

  /**
   * How long a skip, and a `LIVE` basket's "the shop had none", keep a row
   * marked (plan 0137, section 8).
   *
   * Twelve hours, which is the length of the day a shopper said "not today"
   * about: long enough that the mark is still there when they come back in the
   * evening, short enough that tomorrow's trip starts clean.
   *
   * It has a default, so the Helm chart, `compose.apps.yml` and `luna-slot.sh`
   * need no entry. Every comparison against it happens in SQL against the
   * database's `now()`, so no application server and no device clock decides
   * whether a row is still skipped.
   */
  BASKET_SKIP_WINDOW: Joi.string().default('12h'),

  /**
   * How long a share link accepts joins, counted from the moment it was minted
   * (plan 0140, section 2).
   *
   * Twelve hours, decided by the product owner rather than asked for by a
   * caller: the request carries no lifetime at all, because a field nobody sets
   * is a field somebody sets to a year.
   */
  BASKET_LINK_TTL: Joi.string().default('12h'),

  /**
   * How long a link visitor's access lasts, counted from **their own** join
   * (plan 0140, section 2).
   *
   * A second number rather than the one above, because they are two decisions.
   * A link opened in its eleventh hour still buys a whole shop, and a link from
   * yesterday opens nothing. A person reached at the worst moment has access for
   * just under a day from the moment the owner pressed share, which is the
   * bound.
   *
   * It reaches the row as a column at join, which is what keeps the hot path one
   * indexed lookup that never reads the link.
   */
  BASKET_LINK_SESSION_TTL: Joi.string().default('12h'),

  /**
   * The sweep that ends expired access (plan 0140, section 7).
   *
   * **HTTP never waits for it.** The live participant predicate refuses an
   * expired row at the instant of its expiry; the sweep exists for the two
   * things a predicate cannot do, closing a socket that is already open and
   * writing down why a row ended. A minute, so a connected socket outlives its
   * access by one interval at most.
   */
  BASKET_ACCESS_SWEEP_ENABLED: Joi.boolean().default(true),
  BASKET_ACCESS_SWEEP_INTERVAL: Joi.string().default('1m'),
  BASKET_ACCESS_SWEEP_BATCH: Joi.number().integer().min(1).default(200),

  /**
   * How long a change stays marked **after the viewer acknowledged it** (plan
   * 0138, section 5).
   *
   * Ten minutes, measured from the acknowledgement rather than from the change,
   * which is what makes the mark useful to somebody who was away: a phone in a
   * pocket for three hours acknowledges nothing, so the mark is there when it
   * comes out, and then lasts ten minutes from the moment it was actually seen.
   *
   * Every comparison against it happens in SQL against the database's `now()`,
   * so no device clock decides whether a row is still marked. The client is told
   * the window as a **duration** and never as a moment.
   */
  BASKET_CHANGE_MARK_WINDOW: Joi.string().default('10m'),

  /**
   * How long a change is shown, and the sweep that deletes the rest of the
   * changes that set no amount (plan 0138, section 10, and plan 0294). A
   * change with a `quantityAfter` is kept past it with no end date, and no
   * basket read shows it.
   *
   * Thirty days. It is the one number the reads do **not** trust the sweep for:
   * both of them filter `"createdAt" >= now() - retention` themselves, so a row
   * the sweep has not reached yet is already invisible, and lowering the
   * retention takes effect on the next read rather than on the next tick.
   *
   * Every key has a default, so the Helm config map, `compose.apps.yml` and
   * `luna-slot.sh` need no entry: the tier 2 compose rule is about a **required**
   * key.
   */
  LIST_LINE_CHANGE_RETENTION: Joi.string().default('30d'),
  LIST_LINE_CHANGE_SWEEP_ENABLED: Joi.boolean().default(true),
  LIST_LINE_CHANGE_SWEEP_INTERVAL: Joi.string().default('1h'),
  LIST_LINE_CHANGE_SWEEP_BATCH: Joi.number().integer().min(1).default(5000),

  // The sweep (plan 0059, section 4): finishes live baskets older than the claim
  // window, one `update` each so the household hears the release. Switched the
  // same way the zone reaper above is, and on by default like it.
  BASKET_SWEEP_ENABLED: Joi.boolean().default(true),
  BASKET_SWEEP_INTERVAL: Joi.string().default('1h'),
  BASKET_SWEEP_BATCH: Joi.number().integer().min(1).default(100),

  // How long the audit trail is kept, and the sweep that deletes the rest
  // (plan 0233). The period is a number the privacy policy prints, and it
  // refuses boot below its floor.
  ...retentionValidationSchema,

  /**
   * The voice comment caps (plan 0045, section 6).
   *
   * They are here as well as on the gateway on purpose, and the two are not a
   * duplication to be tidied away: the interceptor's cap is what stops a large
   * upload being buffered at all, and this one is what stops a payload that
   * reached the broker by some other route being written to the database. Plan
   * 0041 section 5 states the rule the first of those follows; this is the
   * second half of it.
   */
  VOICE_COMMENT_MAX_BYTES: Joi.number()
    .integer()
    .min(1024)
    .default(VOICE_COMMENT_MAX_BYTES),
  /** Comma separated. Empty falls back to the contract's own list. */
  VOICE_COMMENT_CONTENT_TYPES: Joi.string().allow('').default(''),

  /**
   * How far a postal code reaches for its neighbours (plan 0062, section 4).
   *
   * Configuration from the first commit, and per country from the first commit
   * too: `PROFILE_NEARBY_RADIUS_BY_COUNTRY` is `es=2000,bo=5000`, and any country
   * it does not name takes `PROFILE_NEARBY_RADIUS_METRES`.
   */
  PROFILE_NEARBY_RADIUS_METRES: Joi.number()
    .integer()
    .min(0)
    .default(DEFAULT_NEARBY_RADIUS_METRES),
  PROFILE_NEARBY_RADIUS_BY_COUNTRY: Joi.string().allow('').default(''),

  /**
   * How far a device may be from a centroid and still be placed in that code
   * (`apps/velista/plans/0058`, section 3). Beyond it the answer is "we don't
   * know" and the screen offers typing instead.
   */
  PROFILE_LOCATION_MAX_DISTANCE_METRES: Joi.number()
    .integer()
    .min(0)
    .default(DEFAULT_LOCATION_MAX_DISTANCE_METRES),

  /**
   * Stamp the tour as seen on every account created while this is on, so that a
   * new account never opens it. A development convenience: the developer
   * registers accounts all day and has seen the tour. Off by default, and off in
   * every cluster.
   */
  NEW_ACCOUNTS_SKIP_TOUR: Joi.boolean().default(false),

  LOG_LEVEL: Joi.string()
    .valid(...LOG_LEVELS)
    .default('info'),

  // Tracing and metrics (plan 0016, section 7). Declared once in the platform
  // library so all seven services accept the same names. Every one is optional
  // with a working default: with none of them set the service runs exactly as it
  // did before, and what the validation buys is failing fast on a malformed
  // value rather than silently sampling everything.
  ...telemetryValidationSchema,
})
  .or('AUTH_JWT_PUBLIC_KEY', 'AUTH_JWT_PUBLIC_KEY_FILE')
  .or('ADMIN_JWT_PUBLIC_KEY', 'ADMIN_JWT_PUBLIC_KEY_FILE');

export interface CoreConfig {
  port: number;
  natsUrl: string;
  dbUrl: string;
  authJwtPublicKey: string;
  /** The operator key, verified against by the back office gate (plan 0074). */
  adminJwtPublicKey: string;
  reaper: {
    enabled: boolean;
    graceMs: number;
    intervalMs: number;
    batchSize: number;
  };
  /**
   * The basket. One block since plan 0144, which folded `generatedList` into
   * it: the two described the same thing under the two names the code carried
   * for the length of the series plan 0130 opened.
   */
  basket: {
    /**
     * A live basket older than this claims nothing (plan 0052, section 4.1) and
     * is finished by the sweep (plan 0059, section 4.2). One number for both.
     */
    claimWindowMs: number;
    sweep: {
      enabled: boolean;
      intervalMs: number;
      /** A cap per tick, not per run: whatever is left waits for the next one. */
      batchSize: number;
    };
    /** How long a skip, and a `LIVE` basket's close, keep a row marked. */
    skipWindowMs: number;
    /**
     * How long a change stays marked after **this viewer** acknowledged it (plan
     * 0138). Measured from the acknowledgement, by the database's clock.
     */
    changeMarkWindowMs: number;
    /** How long a link accepts joins, from its own creation (plan 0140). */
    linkTtlMs: number;
    /** How long a link visitor's access lasts, from their join (plan 0140). */
    linkSessionTtlMs: number;
    /** The sweep that ends expired access and revokes expired links. */
    accessSweep: {
      enabled: boolean;
      intervalMs: number;
      /** A cap per tick, not per run: whatever is left waits for the next one. */
      batchSize: number;
    };
  };
  /** What changed on a list, and how long it is kept (plan 0138). */
  listLineChange: {
    retentionMs: number;
    sweep: {
      enabled: boolean;
      intervalMs: number;
      /** A cap per tick, not per run: whatever is left waits for the next one. */
      batchSize: number;
    };
  };
  voiceComment: {
    maxBytes: number;
    /** Base types, lowercased, with no parameters. */
    contentTypes: string[];
  };
  /** The radius a postal code brings its neighbours from (plan 0062). */
  nearbyRadius: NearbyRadiusConfig;
  /** How far a device may be from the code it is placed in (velista plan 0058). */
  locationMaxDistanceMetres: number;
  /** What an account has been shown (plan 0145). */
  appState: {
    /** Stamp `tourSeenAt` when an account is created. */
    newAccountsSkipTour: boolean;
  };
  /** The lifetime of the audit trail, and its sweep (plan 0233). */
  retention: RetentionConfig;
  logLevel: (typeof LOG_LEVELS)[number];
}

/**
 * A comma separated allowlist, or the contract's own list when the variable is
 * empty.
 *
 * Falling back rather than defaulting to nothing, because an empty allowlist is a
 * feature that refuses every recording and looks like a browser problem from the
 * outside.
 */
export function parseContentTypes(raw: string | undefined): string[] {
  const listed = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return listed.length > 0 ? listed : [...VOICE_COMMENT_CONTENT_TYPES];
}

export const coreConfiguration = registerAs(
  'core',
  (): CoreConfig => ({
    port: Number(process.env.PORT),
    natsUrl: process.env.NATS_URL as string,
    dbUrl: process.env.CORE_DB_URL as string,
    authJwtPublicKey: readKey(
      process.env.AUTH_JWT_PUBLIC_KEY,
      process.env.AUTH_JWT_PUBLIC_KEY_FILE
    ),
    adminJwtPublicKey: readKey(
      process.env.ADMIN_JWT_PUBLIC_KEY,
      process.env.ADMIN_JWT_PUBLIC_KEY_FILE
    ),
    reaper: {
      enabled: process.env.ZONE_REAPER_ENABLED !== 'false',
      graceMs: parseDurationMs(process.env.ZONE_DELETION_GRACE as string),
      intervalMs: parseDurationMs(process.env.ZONE_REAPER_INTERVAL as string),
      batchSize: Number(process.env.ZONE_REAPER_BATCH),
    },
    basket: {
      claimWindowMs: parseDurationMs(process.env.BASKET_CLAIM_WINDOW as string),
      sweep: {
        enabled: process.env.BASKET_SWEEP_ENABLED !== 'false',
        intervalMs: parseDurationMs(
          process.env.BASKET_SWEEP_INTERVAL as string
        ),
        batchSize: Number(process.env.BASKET_SWEEP_BATCH),
      },
      skipWindowMs: parseDurationMs(process.env.BASKET_SKIP_WINDOW as string),
      changeMarkWindowMs: parseDurationMs(
        process.env.BASKET_CHANGE_MARK_WINDOW as string
      ),
      linkTtlMs: parseDurationMs(process.env.BASKET_LINK_TTL as string),
      linkSessionTtlMs: parseDurationMs(
        process.env.BASKET_LINK_SESSION_TTL as string
      ),
      accessSweep: {
        enabled: process.env.BASKET_ACCESS_SWEEP_ENABLED !== 'false',
        intervalMs: parseDurationMs(
          process.env.BASKET_ACCESS_SWEEP_INTERVAL as string
        ),
        batchSize: Number(process.env.BASKET_ACCESS_SWEEP_BATCH),
      },
    },
    listLineChange: {
      retentionMs: parseDurationMs(
        process.env.LIST_LINE_CHANGE_RETENTION as string
      ),
      sweep: {
        enabled: process.env.LIST_LINE_CHANGE_SWEEP_ENABLED !== 'false',
        intervalMs: parseDurationMs(
          process.env.LIST_LINE_CHANGE_SWEEP_INTERVAL as string
        ),
        batchSize: Number(process.env.LIST_LINE_CHANGE_SWEEP_BATCH),
      },
    },
    voiceComment: {
      maxBytes: Number(
        process.env.VOICE_COMMENT_MAX_BYTES ?? VOICE_COMMENT_MAX_BYTES
      ),
      contentTypes: parseContentTypes(process.env.VOICE_COMMENT_CONTENT_TYPES),
    },
    nearbyRadius: {
      defaultMetres: Number(
        process.env.PROFILE_NEARBY_RADIUS_METRES ?? DEFAULT_NEARBY_RADIUS_METRES
      ),
      byCountry: parseRadiusByCountry(
        process.env.PROFILE_NEARBY_RADIUS_BY_COUNTRY
      ),
    },
    locationMaxDistanceMetres: Number(
      process.env.PROFILE_LOCATION_MAX_DISTANCE_METRES ??
        DEFAULT_LOCATION_MAX_DISTANCE_METRES
    ),
    appState: {
      newAccountsSkipTour: process.env.NEW_ACCOUNTS_SKIP_TOUR === 'true',
    },
    retention: retentionConfig(),
    logLevel: process.env.LOG_LEVEL as CoreConfig['logLevel'],
  })
);
