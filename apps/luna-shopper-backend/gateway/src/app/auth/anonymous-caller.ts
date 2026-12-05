import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { UnauthorizedException } from '@portfolio/luna-shopper/platform';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import type { CurrentUser } from './jwt.strategy';

/**
 * The optional `anonymous` of the five bodies that create or decide an
 * identity for a caller with no token (velista plan 0213, section 3), declared
 * once so the five DTOs cannot drift.
 *
 * Validated as `acknowledgedAutomaticFetch` is (plan 0206): the value is read
 * as the body spelled it, because the pipe's implicit conversion reads the
 * string "false" as true, and only a JSON boolean passes. Of the two, only
 * `true` counts, in {@link requireCallerOrAnonymous}.
 */
export function AnonymousCaller(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      description:
        'True when the caller holds no session and asks to be served as nobody. A request with no token and without this property answers 401 `unauthorized`. With a token it changes nothing. Only a JSON true counts.',
    }),
    Transform(
      ({ obj }: { obj: Record<string, unknown> }) => obj?.['anonymous']
    ),
    IsOptional(),
    IsBoolean()
  );
}

/**
 * Refuses a request that carries no token and does not say it holds no session
 * (velista plan 0213, section 3).
 *
 * `OptionalJwtAuthGuard` lets a request with no `Authorization` header through
 * with no user. A client that holds a session but could not prove it now must
 * never be served as a stranger, because on these routes a stranger gets a new
 * identity. So the stranger has to say so in the body, and a request that says
 * nothing is the 401 the client already answers by refreshing.
 *
 * Called first in each handler and not in a guard, because a guard runs before
 * the body is validated. The property is never forwarded to a service.
 */
export function requireCallerOrAnonymous(
  user: CurrentUser | undefined,
  anonymous: boolean | undefined
): void {
  if (!user && anonymous !== true) {
    throw new UnauthorizedException(
      'No token, and the body does not ask to be served anonymously'
    );
  }
}
