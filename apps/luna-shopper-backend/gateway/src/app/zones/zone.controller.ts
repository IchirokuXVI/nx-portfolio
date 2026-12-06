import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AUTH_PATTERNS,
  MEMBERSHIP_PATTERNS,
  ZONE_PATTERNS,
  type AuthTokens,
  type CreateTemporaryUserRequest,
  type JoinedMembershipView,
  type JoinZoneRequest,
  type MembershipPage,
  type MembershipView,
  type MyZoneCounts,
  type MyZoneView,
  type UserProfileView,
  type ZoneByCodeView,
  type ZoneInviteLinkHistory,
  type ZoneInviteLinkView,
  type ZonePage,
  type ZoneView,
} from '@portfolio/luna-shopper/contracts';
import {
  THROTTLE_LIMITS,
  UuidParam,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { requireCallerOrAnonymous } from '../auth/anonymous-caller';
import { AuthUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, OptionalJwtAuthGuard } from '../auth/jwt-auth.guard';
import type { CurrentUser } from '../auth/jwt.strategy';
import { RefuseImpersonation } from '../auth/refuse-impersonation.decorator';
import { asRejectedCredentials } from '../auth/remote-problem';
import { ApiContractResponse, ApiProblemResponses } from '../docs';
import { NatsClient } from '../messaging/nats-client';
import {
  CreateZoneDto,
  InviteLinkOptionsDto,
  JoinZoneDto,
  ListMembersQueryDto,
  ListMyZonesQueryDto,
  SetMembershipUsernameDto,
  SetRoleDto,
  UpdateZoneDto,
} from './zone.dto';

/**
 * The options a body named, and only those: an absent key stays absent on the
 * wire, which core reads as "copy" on a new link and "keep" on a change, while
 * a null is sent as null (backend plan 0287, section 7).
 */
function inviteLinkOptions(dto: InviteLinkOptionsDto): {
  ttlSeconds?: number | null;
  maxUses?: number | null;
  requiresApproval?: boolean;
} {
  return {
    ...(dto.ttlSeconds !== undefined && { ttlSeconds: dto.ttlSeconds }),
    ...(dto.maxUses !== undefined && { maxUses: dto.maxUses }),
    ...(dto.requiresApproval !== undefined && {
      requiresApproval: dto.requiresApproval,
    }),
  };
}

/** Create/join carry the freshly minted token when the caller was anonymous. */
interface WithMaybeToken<T> {
  tokens?: AuthTokens;
  data: T;
}

/**
 * A resolved caller: their id, the token pair when it was minted for this
 * request, and their global username, which is the fallback per zone name when
 * the request body omitted one (plan 0018, section 9).
 */
interface ResolvedCaller {
  userId: string;
  username: string;
  tokens?: AuthTokens;
}

/**
 * The public zone surface (plan 0006). Create and join use the token handshake:
 * an anonymous client is given a temporary identity (minted only here, never on
 * merely opening the app), then the zone operation runs with that userId. Every
 * other route requires a valid token; core authorizes against its own tables.
 */
@ApiTags('zones')
@Controller({ path: 'zones', version: '1' })
export class ZoneController {
  constructor(private readonly nats: NatsClient) {}

  /**
   * Resolves the caller, minting a temporary user when none is authenticated, and
   * resolves the username core should record (plan 0018, section 9).
   *
   * A supplied `username` wins; when it is omitted the caller's global username
   * is used. An anonymous caller's name comes back on the `AuthTokens` from the
   * mint that just happened, so that branch makes no second call.
   *
   * **An authenticated caller always costs one `auth.getProfile` hop, whether or
   * not they named themselves.** It used to be skipped when the body carried a
   * `username`, since the name it fetches would only be thrown away — and that
   * read the hop as being about the name, when it is also the only moment either
   * of these routes checks that the account behind the token exists at all. A
   * signature that verifies and an `exp` in the future do not say that: the two
   * come apart whenever an account is deleted inside the access token's lifetime,
   * or a database is reset under a client still holding a pair from before it.
   *
   * Skipping it therefore bought one hop, on the two rarest operations in the
   * product, at the price of letting a token that names nobody write a zone owned
   * by a user who does not exist — data nobody can ever reach, delete or be
   * removed from, created by a request that answered 201. The hop is worth more
   * than that, so it is unconditional, and the name it returns is used only when
   * the body did not supply one.
   *
   * A token naming a deleted user leaves here as a 401 rather than a 404; see
   * {@link asRejectedCredentials} for why that difference decides whether the
   * client can ever recover.
   */
  private async resolveIdentity(
    user: CurrentUser | undefined,
    suppliedUsername?: string,
    acceptedTermsVersion?: string
  ): Promise<ResolvedCaller> {
    if (!user) {
      // The version rides only on this branch (plan 0231, section 4.2): the
      // notice beside the buttons speaks about the account created for you,
      // so an authenticated caller records nothing, whatever the body says.
      const request: CreateTemporaryUserRequest = acceptedTermsVersion
        ? { acceptedTermsVersion }
        : {};
      const tokens = await this.nats.send<AuthTokens>(
        AUTH_PATTERNS.createTemporaryUser,
        request
      );
      return {
        userId: tokens.userId,
        username: suppliedUsername ?? tokens.username,
        tokens,
      };
    }
    const profile = await this.nats
      .send<UserProfileView>(AUTH_PATTERNS.getProfile, { userId: user.userId })
      .catch((error: unknown) => {
        throw asRejectedCredentials(error);
      });
    return {
      userId: user.userId,
      username: suppliedUsername ?? profile.username,
    };
  }

  @Post()
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle(THROTTLE_LIMITS.anonymousZone)
  @ApiContractResponse(ZONE_PATTERNS.create, {
    status: HttpStatus.CREATED,
    envelope: 'tokenHandshake',
    description:
      'The new zone. `tokens` is present when the caller was anonymous.',
  })
  // `auth: true` on an optionally authenticated route is not a contradiction: a
  // caller who presents a token is claiming an identity, and a token that is
  // expired, malformed or names a deleted account is a 401 rather than a silent
  // fall through to anonymous (plan 0020).
  @ApiProblemResponses({ auth: true, body: true, terms: true })
  async create(
    @AuthUser() user: CurrentUser | undefined,
    @Body() dto: CreateZoneDto
  ): Promise<WithMaybeToken<ZoneView>> {
    requireCallerOrAnonymous(user, dto.anonymous);
    const { userId, username, tokens } = await this.resolveIdentity(
      user,
      dto.username,
      dto.acceptedTermsVersion
    );
    const zone = await this.nats.send<ZoneView>(ZONE_PATTERNS.create, {
      userId,
      name: dto.name,
      username,
    });
    return { tokens, data: zone };
  }

  @Post('join')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle(THROTTLE_LIMITS.anonymousZone)
  @ApiContractResponse(ZONE_PATTERNS.join, {
    status: HttpStatus.CREATED,
    envelope: 'tokenHandshake',
    description:
      'The membership. With `inviteToken` it is `APPROVED` and `waitReason` is null when the person is in, else `PENDING` with the reason they wait. With `joinCode` it is `PENDING` with no `waitReason`. `tokens` is present when the caller was anonymous.',
  })
  @ApiProblemResponses({
    auth: true,
    body: true,
    membership: true,
    conflict: true,
    terms: true,
    inviteLink: true,
  })
  async join(
    @AuthUser() user: CurrentUser | undefined,
    @Body() dto: JoinZoneDto
  ): Promise<WithMaybeToken<JoinedMembershipView>> {
    // Before anything else, and above all before a guest is minted: a body
    // with both or neither is refused (backend plan 0288, section 2). A null
    // passes `@IsOptional`, so null counts as absent, as core reads it.
    if ((dto.inviteToken == null) === (dto.joinCode == null)) {
      throw new ValidationException(
        'Send exactly one of inviteToken and joinCode'
      );
    }
    requireCallerOrAnonymous(user, dto.anonymous);
    const { userId, username, tokens } = await this.resolveIdentity(
      user,
      dto.username,
      dto.acceptedTermsVersion
    );
    const req: JoinZoneRequest =
      dto.inviteToken != null
        ? { userId, inviteToken: dto.inviteToken, username }
        : { userId, joinCode: dto.joinCode, username };
    const membership = await this.nats.send<JoinedMembershipView>(
      ZONE_PATTERNS.join,
      req
    );
    return { tokens, data: membership };
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.listMine)
  @ApiProblemResponses({ auth: true })
  listMine(
    @AuthUser() user: CurrentUser,
    @Query() query: ListMyZonesQueryDto
  ): Promise<ZonePage> {
    return this.nats.send<ZonePage>(ZONE_PATTERNS.listMine, {
      userId: user.userId,
      cursor: query.cursor,
      limit: query.limit,
      order: query.order,
    });
  }

  /**
   * Declared before `:id`, or the router swallows `count` as a zone id (plan
   * 0017, section 10). It sits under `zones` rather than on an account resource
   * because the number is about zones.
   */
  @Get('count')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.countsMine)
  @ApiProblemResponses({ auth: true })
  countMine(@AuthUser() user: CurrentUser): Promise<MyZoneCounts> {
    return this.nats.send<MyZoneCounts>(ZONE_PATTERNS.countsMine, {
      userId: user.userId,
    });
  }

  /**
   * Preview the group behind a join code (plan 0024, section 1), so the join
   * sheet can name it before anybody commits to joining it.
   *
   * Public, like the platform stats and for the same reason: the caller pasting
   * a code has not signed in yet. It carries the join code bucket rather than the
   * default one, because an unauthenticated lookup leaves no membership row and
   * nothing for an owner to notice, which makes it a cheaper enumeration oracle
   * than the join route it sits beside. Two fields is the other half of that
   * answer: a successful guess yields a group name and a number, never a way in.
   *
   * Declared above `:id` with the other static routes. This particular pair
   * would not collide, since `by-code/:code` has two segments, but a future
   * single segment sibling declared below `:id` would be swallowed silently.
   */
  @Get('by-code/:code')
  @Throttle(THROTTLE_LIMITS.inviteLink)
  @ApiContractResponse(ZONE_PATTERNS.getByCode, {
    description:
      'The group behind the code. A code that never existed and one whose zone is no longer active are the same 404.',
  })
  @ApiProblemResponses({ notFound: true })
  getByCode(@Param('code') code: string): Promise<ZoneByCodeView> {
    return this.nats.send<ZoneByCodeView>(ZONE_PATTERNS.getByCode, {
      joinCode: code,
    });
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.get)
  @ApiProblemResponses({ auth: true, membership: true })
  get(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<MyZoneView> {
    return this.nats.send<MyZoneView>(ZONE_PATTERNS.get, {
      userId: user.userId,
      zoneId: id,
    });
  }

  @Get(':id/members')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(MEMBERSHIP_PATTERNS.list)
  @ApiProblemResponses({ auth: true, membership: true })
  listMembers(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Query() query: ListMembersQueryDto
  ): Promise<MembershipPage> {
    return this.nats.send<MembershipPage>(MEMBERSHIP_PATTERNS.list, {
      userId: user.userId,
      zoneId: id,
      statuses: query.statuses,
      cursor: query.cursor,
      limit: query.limit,
      order: query.order,
    });
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.update)
  @ApiProblemResponses({ auth: true, membership: true, body: true })
  update(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateZoneDto
  ): Promise<ZoneView> {
    return this.nats.send<ZoneView>(ZONE_PATTERNS.update, {
      userId: user.userId,
      zoneId: id,
      name: dto.name,
      config: dto.config,
    });
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.delete)
  @ApiProblemResponses({ auth: true, membership: true })
  remove(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<{ id: string }> {
    return this.nats.send(ZONE_PATTERNS.delete, {
      userId: user.userId,
      zoneId: id,
    });
  }

  @Post(':id/regenerate-code')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.regenerateJoinCode, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ auth: true, membership: true })
  regenerateCode(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<ZoneView> {
    return this.nats.send<ZoneView>(ZONE_PATTERNS.regenerateJoinCode, {
      userId: user.userId,
      zoneId: id,
    });
  }

  /**
   * The caller's newest invite link of the group that works, made when there
   * is none (backend plan 0287, section 6). A `PUT` because it may create, and
   * two calls answer the same link. Staff only.
   */
  @Put(':id/invite-links/current')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.inviteLinkCurrent)
  @ApiProblemResponses({ auth: true, membership: true })
  currentInviteLink(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<ZoneInviteLinkView> {
    return this.nats.send<ZoneInviteLinkView>(ZONE_PATTERNS.inviteLinkCurrent, {
      userId: user.userId,
      zoneId: id,
    });
  }

  /**
   * Another invite link for the caller (backend plan 0287, section 6). An
   * option left out is copied from the caller's newest link. Staff only.
   */
  @Post(':id/invite-links')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.inviteLinkCreate, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ auth: true, membership: true })
  createInviteLink(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @Body() dto: InviteLinkOptionsDto
  ): Promise<ZoneInviteLinkView> {
    return this.nats.send<ZoneInviteLinkView>(ZONE_PATTERNS.inviteLinkCreate, {
      userId: user.userId,
      zoneId: id,
      ...inviteLinkOptions(dto),
    });
  }

  /**
   * Change the options of a working link (backend plan 0287, section 9). Only
   * the admin who made it. The token stays.
   */
  @Patch(':id/invite-links/:linkId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.inviteLinkUpdate)
  @ApiProblemResponses({ auth: true, membership: true, conflict: true })
  updateInviteLink(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('linkId') linkId: string,
    @Body() dto: InviteLinkOptionsDto
  ): Promise<ZoneInviteLinkView> {
    return this.nats.send<ZoneInviteLinkView>(ZONE_PATTERNS.inviteLinkUpdate, {
      userId: user.userId,
      zoneId: id,
      linkId,
      ...inviteLinkOptions(dto),
    });
  }

  /**
   * Revoke a working link (backend plan 0287, section 6). Any staff member.
   * Nobody who joined through it is removed.
   */
  @Post(':id/invite-links/:linkId/revoke')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.inviteLinkRevoke, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ auth: true, membership: true, conflict: true })
  revokeInviteLink(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('linkId') linkId: string
  ): Promise<ZoneInviteLinkView> {
    return this.nats.send<ZoneInviteLinkView>(ZONE_PATTERNS.inviteLinkRevoke, {
      userId: user.userId,
      zoneId: id,
      linkId,
    });
  }

  /** Every link of the group and its people (backend plan 0287, section 10). */
  @Get(':id/invite-links')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.inviteLinkHistory)
  @ApiProblemResponses({ auth: true, membership: true })
  inviteLinkHistory(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<ZoneInviteLinkHistory> {
    return this.nats.send<ZoneInviteLinkHistory>(
      ZONE_PATTERNS.inviteLinkHistory,
      { userId: user.userId, zoneId: id }
    );
  }

  @Post(':id/claim-ownership')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.claimOwnership, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ auth: true, membership: true, conflict: true })
  claimOwnership(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string
  ): Promise<ZoneView> {
    return this.nats.send<ZoneView>(ZONE_PATTERNS.claimOwnership, {
      userId: user.userId,
      zoneId: id,
    });
  }

  @Patch(':id/members/:membershipId/role')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.setRole)
  @ApiProblemResponses({ auth: true, membership: true, body: true })
  setRole(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string,
    @Body() dto: SetRoleDto
  ): Promise<MembershipView> {
    return this.nats.send<MembershipView>(ZONE_PATTERNS.setRole, {
      userId: user.userId,
      zoneId: id,
      membershipId,
      role: dto.role,
    });
  }

  @Post(':id/members/:membershipId/transfer-ownership')
  // A support session cannot give a household away (plan 0194): only the new
  // owner can give it back.
  @RefuseImpersonation()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(ZONE_PATTERNS.transferOwnership, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({
    auth: true,
    membership: true,
    impersonation: 'refused',
  })
  transferOwnership(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string
  ): Promise<ZoneView> {
    return this.nats.send<ZoneView>(ZONE_PATTERNS.transferOwnership, {
      userId: user.userId,
      zoneId: id,
      membershipId,
    });
  }

  @Post(':id/members/:membershipId/approve')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(MEMBERSHIP_PATTERNS.approve, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ auth: true, membership: true })
  approve(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string
  ): Promise<MembershipView> {
    return this.nats.send<MembershipView>(MEMBERSHIP_PATTERNS.approve, {
      userId: user.userId,
      zoneId: id,
      membershipId,
    });
  }

  @Post(':id/members/:membershipId/reject')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(MEMBERSHIP_PATTERNS.reject, {
    status: HttpStatus.CREATED,
  })
  @ApiProblemResponses({ auth: true, membership: true })
  reject(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string
  ): Promise<{ id: string }> {
    return this.nats.send(MEMBERSHIP_PATTERNS.reject, {
      userId: user.userId,
      zoneId: id,
      membershipId,
    });
  }

  @Post(':id/members/:membershipId/kick')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(MEMBERSHIP_PATTERNS.kick, { status: HttpStatus.CREATED })
  @ApiProblemResponses({ auth: true, membership: true })
  kick(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string
  ): Promise<MembershipView> {
    return this.nats.send<MembershipView>(MEMBERSHIP_PATTERNS.kick, {
      userId: user.userId,
      zoneId: id,
      membershipId,
    });
  }

  /**
   * Rename one membership (plan 0018, section 5): the member themselves, or an
   * owner/admin renaming someone. Throttled with the shared rename bucket, since
   * a public, non unique, freely changeable name makes rapid renaming a
   * harassment pattern.
   */
  @Patch(':id/members/:membershipId/username')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @Throttle(THROTTLE_LIMITS.usernameChange)
  @ApiContractResponse(MEMBERSHIP_PATTERNS.setUsername)
  @ApiProblemResponses({ auth: true, membership: true, body: true })
  setMembershipUsername(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string,
    @Body() dto: SetMembershipUsernameDto
  ): Promise<MembershipView> {
    return this.nats.send<MembershipView>(MEMBERSHIP_PATTERNS.setUsername, {
      userId: user.userId,
      zoneId: id,
      membershipId,
      username: dto.username,
    });
  }

  @Post(':id/members/:membershipId/ban')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiContractResponse(MEMBERSHIP_PATTERNS.ban, { status: HttpStatus.CREATED })
  @ApiProblemResponses({ auth: true, membership: true })
  ban(
    @AuthUser() user: CurrentUser,
    @UuidParam('id') id: string,
    @UuidParam('membershipId') membershipId: string
  ): Promise<MembershipView> {
    return this.nats.send<MembershipView>(MEMBERSHIP_PATTERNS.ban, {
      userId: user.userId,
      zoneId: id,
      membershipId,
    });
  }
}
