import { expect, type APIRequestContext } from '@playwright/test';

/**
 * A working invite link for a zone, made through the gateway by one of its
 * staff, and its token (backend plan 0289). A zone has no join code since that
 * plan, so a spec that needs a second person in a group joins with this token
 * on `POST /v1/zones/join`.
 *
 * `requiresApproval` makes the person wait for a member of staff, as a join
 * by code did before; without it they are in at once.
 */
export async function workingInviteLink(
  ctx: APIRequestContext,
  zoneId: string,
  staffAccessToken: string,
  options: { requiresApproval?: boolean } = {}
): Promise<string> {
  const res = await ctx.post(`/v1/zones/${zoneId}/invite-links`, {
    headers: { Authorization: `Bearer ${staffAccessToken}` },
    data: { requiresApproval: options.requiresApproval ?? false },
  });
  expect(res.status()).toBe(201);
  const token: unknown = (await res.json()).token;
  expect(typeof token).toBe('string');
  return token as string;
}
