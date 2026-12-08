import { inject } from '@angular/core';
import {
  DIRECTORY_SERVICE,
  type ZoneInviteLink,
} from '@portfolio/luna-shopper-admin/data-access';
import type { NamedAction } from '@portfolio/luna-shopper-admin/models';

/**
 * What an operator can do to one invite link of a zone (admin plan 0076,
 * target 3), declared once.
 *
 * A link is not a row of any descriptor: it is read with the zone, on a route
 * of its own, and drawn by the zone's panel of links. So its one action is
 * built here, as the role actions of a person are built in `user-roles.ts`,
 * and the panel draws what this answers. The label and the confirmation live
 * here and in no page.
 *
 * Called once, in an injection context.
 */
export function zoneInviteLinkActions(): readonly NamedAction<ZoneInviteLink>[] {
  const directory = inject(DIRECTORY_SERVICE);

  return [
    {
      // Anybody who holds the link can no longer join with it, and nothing
      // brings the link back. The people who came through it stay.
      name: 'revoke-invite-link',
      label: 'people.zones.action.revokeInviteLink',
      danger: true,
      available: (link) => link.state === 'WORKING',
      confirm: {
        heading: 'people.zones.confirm.revokeInviteLink.heading',
        body: 'people.zones.confirm.revokeInviteLink.body',
        confirm: 'people.zones.confirm.revokeInviteLink.confirm',
      },
      run: (link) => directory.revokeZoneInviteLink(link.zoneId, link.id),
    },
  ];
}
