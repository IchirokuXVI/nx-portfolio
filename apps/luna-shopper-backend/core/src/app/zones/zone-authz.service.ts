import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MembershipStatus, ZoneRole } from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  NotFoundException,
} from '@portfolio/luna-shopper/platform';
import { Repository } from 'typeorm';
import { ZoneMembership } from '../entities';

/**
 * Authorization for every core operation (plan 0006, section 6). Tokens are
 * verified offline at the gateway; core trusts the `userId` claim and looks up
 * the caller's membership in its own table, so a banned user holding a still
 * valid access token cannot act (plan 0004, section 10). Read/data operations
 * require an APPROVED membership; governance requires OWNER or ADMIN.
 */
@Injectable()
export class ZoneAuthzService {
  constructor(
    @InjectRepository(ZoneMembership)
    private readonly memberships: Repository<ZoneMembership>
  ) {}

  /**
   * The caller's membership in a zone, or null. Any status, `REJECTED`
   * included, because `ZoneService.join` reuses that row.
   */
  resolve(zoneId: string, userId: string): Promise<ZoneMembership | null> {
    return this.memberships.findOne({ where: { zoneId, userId } });
  }

  /**
   * The caller's membership as the access checks see it. A `REJECTED` row
   * answers as no row (backend plan 0286): before that plan a rejection
   * deleted the row, and a person who was told no must get the same 404 they
   * got then, not a 403 that says the zone exists for them.
   */
  private async resolveForAccess(
    zoneId: string,
    userId: string
  ): Promise<ZoneMembership | null> {
    const membership = await this.resolve(zoneId, userId);
    return membership?.status === MembershipStatus.REJECTED ? null : membership;
  }

  /** Requires an APPROVED membership (read/data operations). */
  async requireApproved(
    zoneId: string,
    userId: string
  ): Promise<ZoneMembership> {
    const membership = await this.resolveForAccess(zoneId, userId);
    if (!membership) {
      throw new NotFoundException('Zone not found');
    }
    if (membership.status !== MembershipStatus.APPROVED) {
      throw new ForbiddenException('You are not an approved member');
    }
    return membership;
  }

  /**
   * Requires a membership that is still live, APPROVED **or** PENDING (plan
   * 0018, section 5). Weaker than {@link requireApproved} on purpose: a member
   * still waiting for approval has no access to the zone's data but may already
   * set the name the approving admin will see them under.
   */
  async requireMember(zoneId: string, userId: string): Promise<ZoneMembership> {
    const membership = await this.resolveForAccess(zoneId, userId);
    if (!membership) {
      throw new NotFoundException('Zone not found');
    }
    if (
      membership.status !== MembershipStatus.APPROVED &&
      membership.status !== MembershipStatus.PENDING
    ) {
      throw new ForbiddenException('You are not a member of this zone');
    }
    return membership;
  }

  /** Requires the caller to be APPROVED and hold one of the given roles. */
  async requireRole(
    zoneId: string,
    userId: string,
    roles: ZoneRole[]
  ): Promise<ZoneMembership> {
    const membership = await this.requireApproved(zoneId, userId);
    if (!roles.includes(membership.role)) {
      throw new ForbiddenException(
        'You do not have permission for this operation'
      );
    }
    return membership;
  }
}
