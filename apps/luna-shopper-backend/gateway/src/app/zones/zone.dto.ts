import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  MEMBER_ORDERS,
  MembershipStatus,
  ZoneRole,
} from '@portfolio/luna-shopper/contracts';
import {
  PageQueryDto,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@portfolio/luna-shopper/platform';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AnonymousCaller } from '../auth/anonymous-caller';
import { AcceptedTermsVersion } from '../legal/accepted-terms-version.decorator';

/**
 * The per zone display name is optional on both create and join (plan 0018,
 * section 9). Omitting it means "call me by my global username here", which is
 * the common path: the home page offers "Create a group" and "Join with a code"
 * as one tap actions with no name field, and the backend already generated a
 * name when the identity was created. The gateway resolves the default before
 * calling core, which always receives a concrete string.
 */
const USERNAME_API_PROPERTY = {
  maxLength: USERNAME_MAX_LENGTH,
  description:
    'Your display name in this zone. Omit it to be called by your global username.',
};

/** Create a zone (plan 0006, section 3). */
export class CreateZoneDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional(USERNAME_API_PROPERTY)
  @IsOptional()
  @IsString()
  @MinLength(USERNAME_MIN_LENGTH)
  @MaxLength(USERNAME_MAX_LENGTH)
  username?: string;

  /** Read only when the caller is anonymous and a guest is minted (plan 0231). */
  @AcceptedTermsVersion()
  acceptedTermsVersion?: string;

  /** Required with no token (velista plan 0213, section 3). */
  @AnonymousCaller()
  anonymous?: boolean;
}

/**
 * Join a zone with an invite link (backend plan 0288) or by code (plan 0006,
 * section 3). Exactly one of `inviteToken` and `joinCode`: both or neither is
 * a 400, refused before a guest is minted. The code goes with backend plan
 * 0289.
 */
export class JoinZoneDto {
  @ApiPropertyOptional({
    maxLength: 32,
    description: 'The join code. Send this or `inviteToken`, never both.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  joinCode?: string;

  @ApiPropertyOptional({
    maxLength: 128,
    description:
      'The token of an invite link. Send this or `joinCode`, never both.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  inviteToken?: string;

  @ApiPropertyOptional(USERNAME_API_PROPERTY)
  @IsOptional()
  @IsString()
  @MinLength(USERNAME_MIN_LENGTH)
  @MaxLength(USERNAME_MAX_LENGTH)
  username?: string;

  /** Read only when the caller is anonymous and a guest is minted (plan 0231). */
  @AcceptedTermsVersion()
  acceptedTermsVersion?: string;

  /** Required with no token (velista plan 0213, section 3). */
  @AnonymousCaller()
  anonymous?: boolean;
}

/** Rename one membership in a zone (plan 0018, section 5). */
export class SetMembershipUsernameDto {
  @ApiProperty(USERNAME_API_PROPERTY)
  @IsString()
  @MinLength(USERNAME_MIN_LENGTH)
  @MaxLength(USERNAME_MAX_LENGTH)
  username!: string;
}

/** Edit a zone (plan 0006, section 4). */
export class UpdateZoneDto {
  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

/** Promote/demote a member (plan 0006, section 4). */
export class SetRoleDto {
  @ApiProperty({ enum: [ZoneRole.ADMIN, ZoneRole.MEMBER] })
  @IsEnum(ZoneRole)
  role!: ZoneRole;
}

/** Cursor + order for listing my zones (plan 0006, section 7). */
export class ListMyZonesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: ['name', 'joined', 'recent'] })
  @IsOptional()
  @IsIn(['name', 'joined', 'recent'])
  order?: string;
}

/**
 * Cursor, order and status filter for a zone's member listing (plan 0017,
 * section 5). `statuses` accepts a repeated or comma separated query parameter;
 * anything other than APPROVED is refused by core unless the caller governs the
 * zone, and that refusal belongs there rather than here (section 6).
 */
export class ListMembersQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: MEMBER_ORDERS })
  @IsOptional()
  @IsIn([...MEMBER_ORDERS])
  order?: string;

  @ApiPropertyOptional({
    enum: MembershipStatus,
    isArray: true,
    description: 'Defaults to APPROVED. Other values need owner or admin.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',') : value
  )
  @IsArray()
  @IsEnum(MembershipStatus, { each: true })
  statuses?: MembershipStatus[];
}

/** The largest value the core column holds. */
const INVITE_LINK_INT_MAX = 2_147_483_647;

/**
 * The options of an invite link (backend plan 0287, section 5). Every field is
 * optional. On a new link an option left out is copied from the caller's
 * newest link; on a change it stays as it is. A null `ttlSeconds` or `maxUses`
 * is a choice: no end, or no limit. The server takes a duration and never a
 * date.
 */
export class InviteLinkOptionsDto {
  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    minimum: 1,
    maximum: INVITE_LINK_INT_MAX,
    description:
      'Seconds from now until the link ends. Null for a link with no end.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(INVITE_LINK_INT_MAX)
  ttlSeconds?: number | null;

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    minimum: 1,
    maximum: INVITE_LINK_INT_MAX,
    description: 'The limit of people. Null for no limit.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(INVITE_LINK_INT_MAX)
  maxUses?: number | null;

  @ApiPropertyOptional({
    description: 'An admin approves each person who joins through the link.',
  })
  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;
}
