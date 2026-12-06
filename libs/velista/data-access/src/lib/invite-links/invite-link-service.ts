import { inject } from '@angular/core';
import { serviceToken } from '@portfolio/shared/data-access';
import type {
  InviteLink,
  InviteLinkHistory,
  InviteLinkOptions,
} from '@portfolio/velista/models';
import { InviteLinkApi } from './invite-link-api';

/**
 * The invite links of a group (velista `0215`, backend `0287`). Staff only: the
 * server refuses every call to a member who is not an owner or an admin.
 */
export interface InviteLinkServiceI {
  /**
   * The caller's newest link of the group that works, made on the spot when they have
   * none. Safe to call twice: the server answers the same link.
   */
  current(zoneId: string): Promise<InviteLink>;

  /** Another link for the caller. An option left out copies their newest link. */
  create(
    zoneId: string,
    options: Partial<InviteLinkOptions>
  ): Promise<InviteLink>;

  /** Change the options of a working link the caller made. The address stays. */
  update(
    zoneId: string,
    linkId: string,
    options: Partial<InviteLinkOptions>
  ): Promise<InviteLink>;

  /** Stop a working link. Nobody who joined with it leaves. */
  revoke(zoneId: string, linkId: string): Promise<InviteLink>;

  /** Every link that works, and every ended one somebody used. */
  history(zoneId: string): Promise<InviteLinkHistory>;
}

/**
 * Defaults to the gateway, for `service-token.ts`'s reason: a root default that
 * quietly served fixtures is how velista plan 0005 went wrong.
 */
export const INVITE_LINK_SERVICE = serviceToken<InviteLinkServiceI>(
  'INVITE_LINK_SERVICE',
  () => inject(InviteLinkApi)
);
