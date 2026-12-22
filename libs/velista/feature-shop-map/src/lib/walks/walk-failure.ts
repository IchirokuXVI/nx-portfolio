import { failureCopy } from '@portfolio/velista/data-access';
import type { FailureCopy } from '@portfolio/velista/models';

/**
 * Why a write of a walk failed (plan 0228). These screens name no code of their own:
 * `retry` is the surface's own sentence, and a refusal says the server's.
 */
export function walkFailure(error: unknown, retry: string): FailureCopy {
  return failureCopy(error, null, { retry, refused: 'list.error.refused' });
}
