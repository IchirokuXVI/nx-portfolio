import type { FailureCopy } from '@portfolio/velista/models';
import { failureCopy } from '../failure-copy';

/**
 * The words of a write to a shopping profile that failed (plan 0228): its name, its
 * postal codes, its chains, its shops.
 *
 * No code has words of its own here. A failure that can pass says the surface's own
 * "try again", and a refusal says the server's sentence. One function because four
 * libraries' worth of controls write to a profile and say the same thing about it.
 */
export function profileErrorKey(
  error: unknown,
  retry = 'profiles.error.save'
): FailureCopy {
  return failureCopy(error, null, { retry, refused: 'account.error.refused' });
}
