import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ZONE_PATTERNS,
  type CreateZoneRequest,
  type GetZoneByCodeRequest,
  type JoinedMembershipView,
  type JoinZoneRequest,
  type ListMyZonesRequest,
  type MembershipActionRequest,
  type MembershipView,
  type MyZoneCounts,
  type MyZoneCountsRequest,
  type MyZoneView,
  type SetRoleRequest,
  type UpdateZoneRequest,
  type ZoneByCodeView,
  type ZoneIdRequest,
  type ZonePage,
  type ZoneView,
} from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';
import { ZoneInviteLinkJoinService } from './zone-invite-link-join.service';
import { ZoneService } from './zone.service';

/**
 * Core's zone NATS surface (plan 0006). The gateway is the only caller; each
 * request carries the resolved `userId` from the verified token. Authorization
 * runs inside {@link ZoneService} against core's own membership table.
 */
@Controller()
export class ZoneController {
  constructor(
    private readonly zones: ZoneService,
    // A join with an invite link (backend plan 0288).
    private readonly linkJoins: ZoneInviteLinkJoinService
  ) {}

  @MessagePattern(ZONE_PATTERNS.create)
  create(@Payload() req: CreateZoneRequest): Promise<ZoneView> {
    return this.zones.create(req);
  }

  /**
   * Exactly one of `inviteToken` and `joinCode` (backend plan 0288, section
   * 2). The gateway refuses both or neither before it mints a guest; this is
   * the check for a caller that is not the gateway.
   */
  @MessagePattern(ZONE_PATTERNS.join)
  join(@Payload() req: JoinZoneRequest): Promise<JoinedMembershipView> {
    const hasToken = req.inviteToken !== undefined && req.inviteToken !== null;
    const hasCode = req.joinCode !== undefined && req.joinCode !== null;
    if (hasToken === hasCode) {
      throw new ValidationException(
        'Send exactly one of inviteToken and joinCode'
      );
    }
    return hasToken ? this.linkJoins.join(req) : this.zones.join(req);
  }

  /** The only zone message with no `userId`: the route behind it is public. */
  @MessagePattern(ZONE_PATTERNS.getByCode)
  getByCode(@Payload() req: GetZoneByCodeRequest): Promise<ZoneByCodeView> {
    return this.zones.getByCode(req);
  }

  @MessagePattern(ZONE_PATTERNS.update)
  update(@Payload() req: UpdateZoneRequest): Promise<ZoneView> {
    return this.zones.update(req);
  }

  @MessagePattern(ZONE_PATTERNS.delete)
  delete(@Payload() req: ZoneIdRequest): Promise<{ id: string }> {
    return this.zones.delete(req);
  }

  @MessagePattern(ZONE_PATTERNS.regenerateJoinCode)
  regenerateJoinCode(@Payload() req: ZoneIdRequest): Promise<ZoneView> {
    return this.zones.regenerateJoinCode(req);
  }

  @MessagePattern(ZONE_PATTERNS.setRole)
  setRole(@Payload() req: SetRoleRequest): Promise<MembershipView> {
    return this.zones.setRole(req);
  }

  @MessagePattern(ZONE_PATTERNS.transferOwnership)
  transferOwnership(
    @Payload() req: MembershipActionRequest
  ): Promise<ZoneView> {
    return this.zones.transferOwnership(req);
  }

  @MessagePattern(ZONE_PATTERNS.claimOwnership)
  claimOwnership(@Payload() req: ZoneIdRequest): Promise<ZoneView> {
    return this.zones.claimOwnership(req);
  }

  @MessagePattern(ZONE_PATTERNS.listMine)
  listMine(@Payload() req: ListMyZonesRequest): Promise<ZonePage> {
    return this.zones.listMine(req);
  }

  @MessagePattern(ZONE_PATTERNS.get)
  get(@Payload() req: ZoneIdRequest): Promise<MyZoneView> {
    return this.zones.get(req);
  }

  @MessagePattern(ZONE_PATTERNS.countsMine)
  countsMine(@Payload() req: MyZoneCountsRequest): Promise<MyZoneCounts> {
    return this.zones.countsMine(req);
  }
}
