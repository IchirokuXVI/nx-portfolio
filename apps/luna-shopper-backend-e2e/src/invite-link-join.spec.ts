import { expect, request, test } from '@playwright/test';
import { GATEWAY_URL } from '../playwright.config';
import { expectDocumentedShape } from './support/contract';
import { gateOnStack } from './support/db';

/**
 * A guest joins with an invite link and sees the group's shared list, through
 * the gateway (backend plan 0288, progress evidence).
 *
 * The person who opens the link has no session: the preview names the group
 * without making anybody, and the join mints the guest and lets them straight
 * in with the shared lists granted in the same transaction, so the very next
 * read of the group's lists has the list in it.
 *
 * Infra-gated through the shared `gateOnStack` (plan 0015, section 3.1).
 */

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

test.describe('Luna Shopper invite links', () => {
  test.beforeAll(async () => {
    await gateOnStack();
  });

  test('a guest previews a link, joins with it and sees the shared list', async () => {
    const ctx = await request.newContext({ baseURL: GATEWAY_URL });

    // 1. A group, a list it shares, and the owner's link.
    const created = await (
      await ctx.post('/v1/zones', {
        data: { name: 'E2E Invite', username: 'Host', anonymous: true },
      })
    ).json();
    const ownerToken: string = created.tokens.accessToken;
    const zoneId: string = created.data.id;
    const shared = await ctx.post(`/v1/zones/${zoneId}/lists`, {
      headers: auth(ownerToken),
      data: { name: 'Groceries', shareWithZone: true },
    });
    expect(shared.ok()).toBeTruthy();
    const linkRes = await ctx.put(`/v1/zones/${zoneId}/invite-links/current`, {
      headers: auth(ownerToken),
    });
    expect(linkRes.ok()).toBeTruthy();
    const token: string = (await linkRes.json()).token;

    // 2. The preview, with no session: the name, the inviter, nothing else.
    const previewRes = await ctx.get(`/v1/invite-links/${token}`);
    expect(previewRes.status()).toBe(200);
    const preview = await previewRes.json();
    expectDocumentedShape('get', '/v1/invite-links/{token}', 200, preview);
    expect(preview).toEqual({
      zoneName: 'E2E Invite',
      invitedBy: 'Host',
      requiresApproval: false,
      viewer: null,
    });

    // 3. The join with the token, as a guest with no session.
    const joinRes = await ctx.post('/v1/zones/join', {
      data: { inviteToken: token, username: 'Guest', anonymous: true },
    });
    expect(joinRes.status()).toBe(201);
    const joined = await joinRes.json();
    expectDocumentedShape('post', '/v1/zones/join', 201, joined);
    expect(joined.tokens.accessToken).toEqual(expect.any(String));
    expect(joined.data).toMatchObject({
      zoneId,
      status: 'APPROVED',
      waitReason: null,
    });
    const guestToken: string = joined.tokens.accessToken;

    // 4. The guest sees the shared list straight away.
    const lists = await (
      await ctx.get(`/v1/zones/${zoneId}/lists`, { headers: auth(guestToken) })
    ).json();
    expect(lists.items.map((l: { name: string }) => l.name)).toEqual([
      'Groceries',
    ]);

    // 5. Now a member, the preview says so and names the group by id.
    const again = await (
      await ctx.get(`/v1/invite-links/${token}`, {
        headers: auth(guestToken),
      })
    ).json();
    expect(again).toMatchObject({ viewer: 'MEMBER', zoneId });

    // 6. The history names who came through the link.
    const history = await (
      await ctx.get(`/v1/zones/${zoneId}/invite-links`, {
        headers: auth(ownerToken),
      })
    ).json();
    expect(history.working[0].people).toEqual([
      expect.objectContaining({ username: 'Guest', outcome: 'JOINED' }),
    ]);

    await ctx.dispose();
  });

  test('a dead or invented token is one 404, and a body with a join code is refused', async () => {
    const ctx = await request.newContext({ baseURL: GATEWAY_URL });

    const invented = await ctx.get(
      '/v1/invite-links/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    );
    expect(invented.status()).toBe(404);
    expect((await invented.json()).code).toBe('invite_link_not_found');

    // The join code is gone (backend plan 0289): the field is unknown, alone
    // or beside a token, and refused before a guest is minted.
    for (const data of [
      { joinCode: 'ABCD1234', anonymous: true },
      {
        inviteToken: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        joinCode: 'ABCD1234',
        anonymous: true,
      },
    ]) {
      const refused = await ctx.post('/v1/zones/join', { data });
      expect(refused.status()).toBe(400);
      expect((await refused.json()).tokens).toBeUndefined();
    }

    await ctx.dispose();
  });

  test('the three routes of the join code answer 404 (backend plan 0289)', async () => {
    const ctx = await request.newContext({ baseURL: GATEWAY_URL });
    const created = await (
      await ctx.post('/v1/zones', {
        data: { name: 'E2E No Code', username: 'Host', anonymous: true },
      })
    ).json();
    expect(created.data).not.toHaveProperty('joinCode');
    const ownerToken: string = created.tokens.accessToken;
    const zoneId: string = created.data.id;

    expect((await ctx.get('/v1/zones/by-code/ABCD1234')).status()).toBe(404);
    expect(
      (
        await ctx.post(`/v1/zones/${zoneId}/regenerate-code`, {
          headers: auth(ownerToken),
        })
      ).status()
    ).toBe(404);
    expect(
      (await ctx.post(`/v1/admin/zones/${zoneId}/join-code`)).status()
    ).toBe(404);

    await ctx.dispose();
  });
});
