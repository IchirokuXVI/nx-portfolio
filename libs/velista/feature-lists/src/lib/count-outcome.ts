import {
  listErrorKey,
  type LineCountResult,
} from '@portfolio/velista/data-access';
import type { ExtraCountOutcome } from '@portfolio/velista/ui';

/** What the store's count came to, as the question about the extra reads it. */
export function countOutcomeOf(result: LineCountResult): ExtraCountOutcome {
  switch (result.state) {
    case 'counted':
      return 'done';
    case 'stale':
      return 'stale';
    case 'failed':
      return listErrorKey(result.error, 'lines.write');
  }
}
