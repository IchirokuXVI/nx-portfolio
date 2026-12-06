import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { SWEEP_SQL } from './zone-invite-link.sql';

/** Once a day (backend plan 0287, section 13). */
export const INVITE_LINK_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The first tick waits this long after boot, as the retention sweep does. */
export const INVITE_LINK_SWEEP_FIRST_TICK_MS = 60_000;

/** The rows one `DELETE` takes at most. */
export const INVITE_LINK_SWEEP_BATCH = 1000;

/** The batches one tick takes at most; the rest waits for the next day. */
const MAX_BATCHES = 50;

/**
 * Deletes the invite links that ended more than 30 days ago and that nobody
 * used (backend plan 0287, section 13). They are in no list already, so the
 * sweep tells nobody.
 *
 * Shaped like `RetentionSweepService`: an `unref`ed timer with no
 * `@nestjs/schedule`, a `running` flag so ticks never overlap, the first tick a
 * minute after boot, errors logged and swallowed, and a `sweep()` a spec calls
 * directly. The age is compared on the database clock, in the statement.
 * `FOR UPDATE SKIP LOCKED` lets every replica run it.
 */
@Injectable()
export class ZoneInviteLinkSweepService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private firstTick?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly logger: Logger
  ) {}

  onApplicationBootstrap(): void {
    this.firstTick = setTimeout(() => {
      this.firstTick = undefined;
      void this.tick();
      this.timer = setInterval(
        () => void this.tick(),
        INVITE_LINK_SWEEP_INTERVAL_MS
      );
      this.timer.unref();
    }, INVITE_LINK_SWEEP_FIRST_TICK_MS);
    this.firstTick.unref();
  }

  onApplicationShutdown(): void {
    if (this.firstTick) {
      clearTimeout(this.firstTick);
      this.firstTick = undefined;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** One tick, skipped while the previous one runs. */
  async tick(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.sweep();
    } catch (err) {
      this.logger.error({ err }, 'invite link sweep failed');
    } finally {
      this.running = false;
    }
  }

  /** Deletes what has to go, a batch at a time. Returns how many links went. */
  async sweep(): Promise<number> {
    let deleted = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const answered: unknown = await this.dataSource.query(SWEEP_SQL, [
        INVITE_LINK_SWEEP_BATCH,
      ]);
      // A `DELETE` answers `[rows, rowCount]` through `query()`.
      const count =
        Array.isArray(answered) && typeof answered[1] === 'number'
          ? answered[1]
          : 0;
      deleted += count;
      if (count < INVITE_LINK_SWEEP_BATCH) {
        break;
      }
    }
    if (deleted > 0) {
      this.logger.log({ deleted }, 'invite link sweep deleted unused links');
    }
    return deleted;
  }
}
