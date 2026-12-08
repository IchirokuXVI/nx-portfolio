import { Injectable } from '@nestjs/common';
import type {
  AdminZoneIdRequest,
  AdminZoneInviteLinkRequest,
  ZoneInviteLinkHistory,
  ZoneInviteLinkView,
} from '@portfolio/luna-shopper/contracts';
import { ZoneInviteLinkService } from '../zones/zone-invite-link.service';
import { CorePlatformAdminService } from './platform-admin.service';

/**
 * A zone's invite links, for the back office (backend plan 0287, section 12).
 *
 * Gated here, before anything is read, like every other service of this
 * module. The read and the revoke are the ones the zone's own staff reach,
 * with the membership check removed and the revoke recorded in the trail
 * under the operator the gate verified.
 */
@Injectable()
export class AdminInviteLinkService {
  constructor(
    private readonly gate: CorePlatformAdminService,
    private readonly links: ZoneInviteLinkService
  ) {}

  async history(req: AdminZoneIdRequest): Promise<ZoneInviteLinkHistory> {
    await this.gate.requireAdmin(req);
    return this.links.historyAsOperator(req.zoneId);
  }

  async revoke(req: AdminZoneInviteLinkRequest): Promise<ZoneInviteLinkView> {
    const actorId = await this.gate.requireAdmin(req);
    return this.links.revokeAsOperator(req.zoneId, req.linkId, actorId);
  }
}
