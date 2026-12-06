import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ZONE_PATTERNS,
  type InviteLinkPreviewRequest,
  type InviteLinkPreviewView,
} from '@portfolio/luna-shopper/contracts';
import {
  THROTTLE_LIMITS,
  withholdUrlFromLogs,
} from '@portfolio/luna-shopper/platform';
import { AuthUser } from '../auth/current-user.decorator';
import { OptionalJwtAuthGuard } from '../auth/jwt-auth.guard';
import type { CurrentUser } from '../auth/jwt.strategy';
import { ApiContractResponse, ApiProblemResponses } from '../docs';
import { NatsClient } from '../messaging/nats-client';

/**
 * What a log line prints for every request under the preview's mount (backend
 * plan 0288). One fixed address and nothing read from the request: Express
 * matches the mount without regard to case and Nest routes the same way, so a
 * pattern over the real address could miss a spelling that still reaches the
 * handler. The query is dropped with it.
 */
export const WITHHELD_INVITE_LINK_URL = '/v1/invite-links/[Withheld]';

/**
 * Marks every request of the preview so no log line prints its token (backend
 * plan 0288: the token is never logged).
 *
 * Mounted by hand in `main.ts` on `/v1/invite-links`, ahead of every module
 * middleware, and not with `forRoutes`. pino-http writes the request into the
 * request's logger when its own middleware runs, which is before any module
 * middleware of this app, so a mark made later reaches no request line.
 */
export function withholdInviteTokenFromLogs(
  req: object,
  _res: unknown,
  next: () => void
): void {
  withholdUrlFromLogs(req, WITHHELD_INVITE_LINK_URL);
  next();
}

/** The mount of {@link withholdInviteTokenFromLogs}. */
export const INVITE_LINK_PREVIEW_MOUNT = '/v1/invite-links';

/**
 * What an invite link says before anybody uses it (backend plan 0288, section
 * 1). Its own controller, under no class level guard, like the basket share
 * link: the person who opens a link has usually not signed in yet.
 */
@ApiTags('zones')
@Controller({ path: 'invite-links', version: '1' })
export class InviteLinkController {
  constructor(private readonly nats: NatsClient) {}

  /**
   * The group's name, the inviter and whether the link asks for approval, and
   * with a session the caller's standing in the group.
   *
   * A `GET` that writes nothing, so a chat app that opens the link to draw a
   * preview joins nobody. A link that ended, was revoked, is used up or never
   * existed is one 404, `invite_link_not_found`, so a dead link and an
   * invented one read the same. It shares the bucket of the join code preview,
   * the other public lookup keyed on a secret.
   *
   * `OptionalJwtAuthGuard`: a token that is present but bad is a 401 rather
   * than a quiet answer for nobody.
   */
  @Get(':token')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle(THROTTLE_LIMITS.inviteLink)
  @ApiContractResponse(ZONE_PATTERNS.inviteLinkPreview, {
    description:
      'The group behind the link. A link that ended, was revoked, is used up or never existed is the same 404.',
  })
  @ApiProblemResponses({ auth: true, inviteLink: true })
  preview(
    @AuthUser() user: CurrentUser | undefined,
    @Param('token') token: string
  ): Promise<InviteLinkPreviewView> {
    const req: InviteLinkPreviewRequest = user
      ? { token, userId: user.userId }
      : { token };
    return this.nats.send<InviteLinkPreviewView>(
      ZONE_PATTERNS.inviteLinkPreview,
      req
    );
  }
}
