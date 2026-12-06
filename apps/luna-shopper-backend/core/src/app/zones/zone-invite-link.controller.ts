import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ZONE_PATTERNS,
  type CreateZoneInviteLinkRequest,
  type InviteLinkPreviewRequest,
  type InviteLinkPreviewView,
  type UpdateZoneInviteLinkRequest,
  type ZoneIdRequest,
  type ZoneInviteLinkHistory,
  type ZoneInviteLinkRequest,
  type ZoneInviteLinkView,
} from '@portfolio/luna-shopper/contracts';
import { ZoneInviteLinkJoinService } from './zone-invite-link-join.service';
import { ZoneInviteLinkService } from './zone-invite-link.service';

/**
 * Core's invite link surface on the broker (backend plan 0287). The gateway is
 * the only caller; every request carries the verified `userId`, and the service
 * requires an approved owner or admin.
 */
@Controller()
export class ZoneInviteLinkController {
  constructor(
    private readonly links: ZoneInviteLinkService,
    private readonly joins: ZoneInviteLinkJoinService
  ) {}

  @MessagePattern(ZONE_PATTERNS.inviteLinkCurrent)
  current(@Payload() req: ZoneIdRequest): Promise<ZoneInviteLinkView> {
    return this.links.current(req);
  }

  @MessagePattern(ZONE_PATTERNS.inviteLinkCreate)
  create(
    @Payload() req: CreateZoneInviteLinkRequest
  ): Promise<ZoneInviteLinkView> {
    return this.links.create(req);
  }

  @MessagePattern(ZONE_PATTERNS.inviteLinkUpdate)
  update(
    @Payload() req: UpdateZoneInviteLinkRequest
  ): Promise<ZoneInviteLinkView> {
    return this.links.update(req);
  }

  @MessagePattern(ZONE_PATTERNS.inviteLinkRevoke)
  revoke(@Payload() req: ZoneInviteLinkRequest): Promise<ZoneInviteLinkView> {
    return this.links.revoke(req);
  }

  @MessagePattern(ZONE_PATTERNS.inviteLinkHistory)
  history(@Payload() req: ZoneIdRequest): Promise<ZoneInviteLinkHistory> {
    return this.links.history(req);
  }

  /** Public: `userId` only with a session (backend plan 0288, section 1). */
  @MessagePattern(ZONE_PATTERNS.inviteLinkPreview)
  preview(
    @Payload() req: InviteLinkPreviewRequest
  ): Promise<InviteLinkPreviewView> {
    return this.joins.preview(req);
  }
}
