import { inject, Injectable } from '@angular/core';
import {
  compositeId,
  type ResourceRow,
} from '@portfolio/luna-shopper-admin/models';
import { GatewayError } from '../gateway-error';
import { ResourceMemoryGateways } from '../resource/resource-memory';
import {
  ADMIN_LIST_LINES_PATH,
  ADMIN_LISTS_PATH,
  ADMIN_MEMBERSHIPS_PATH,
  ADMIN_USERS_PATH,
  ADMIN_ZONES_PATH,
  LIST_LINE_KEY,
  MEMBERSHIP_KEY,
} from './directory-paths';
import {
  orderedRoles,
  type AccountRole,
  type DirectoryServiceI,
  type ImpersonationSession,
  type LineApproval,
  type ZoneInviteLink,
  type ZoneInviteLinks,
} from './directory-service';
import type { PasswordResetSent, RecoveryLinks } from './recovery-links';

/** A random part of a link on a host that is not one, so nothing opens it. */
const MEMORY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MEMORY_CODE_LENGTH = 8;

/**
 * The named actions, with nothing listening (plan 0007, section 1).
 *
 * Every data domain in this workspace ships an in-memory implementation so the
 * app runs and every spec passes with no backend, and this is that one. It acts
 * on the same tables {@link ResourceMemoryGateways} serves the listings from, so
 * deleting a user in this mode really does take the row off the list. That is
 * the whole reason it mutates anything: a demo where the confirmation succeeds
 * and the row stays is a demo of the wrong thing.
 *
 * What it deliberately does **not** imitate is the cascade. Deleting an account
 * really runs `account-deletion.service` across three databases, and a memory
 * copy of that would be a second implementation of the rule, with its own bugs,
 * asserted by nothing.
 *
 * **A membership lives in two tables here and one row on the server.** The
 * gateway answers a zone's whole membership inside the zone's detail read *and*
 * serves `/zones/{id}/members` as a collection, and in this mode those are two
 * tables. So a status change writes both, and the mirror is written with
 * {@link _mirror}, which lets a missing row pass: the zone's own array is the
 * authoritative one, and an action must not fail because a spec seeded only it.
 */
@Injectable({ providedIn: 'root' })
export class DirectoryMemory implements DirectoryServiceI {
  private readonly _gateways = inject(ResourceMemoryGateways);

  async deleteUser(userId: string): Promise<void> {
    await this._users().remove(userId);
  }

  async resendVerification(): Promise<void> {
    // Nothing to imitate. The effect is an email, and an email is not a row.
  }

  /**
   * The mail is not imitated, and the refusals are: a guest and an account
   * with no password are refused the way auth refuses them (backend plan
   * 0210), so the screen that explains a refusal can be driven here too.
   */
  async sendPasswordReset(userId: string): Promise<PasswordResetSent> {
    await this._refuseRecovery(userId);
    return { expiresAt: inHours(1) };
  }

  /**
   * Two links in the shape the real ones have, on a host that is not one.
   * Nothing opens them in this mode, and a link that looked real would be a
   * link somebody pasted somewhere.
   */
  async createRecoveryLinks(userId: string): Promise<RecoveryLinks> {
    await this._refuseRecovery(userId);
    const resetUrl = `https://velista.invalid/auth/reset-password?token=memory-${randomCode()}`;
    return {
      resetUrl,
      signInUrl: `${resetUrl}&mode=sign-in`,
      expiresAt: inHours(24),
    };
  }

  /**
   * Allowed, so that the dialog can be driven with no backend. The real
   * switch is off by default; this mode has no switch.
   */
  async impersonationEnabled(): Promise<boolean> {
    return true;
  }

  /**
   * A link in the shape of the real one, on a host that is not one, so that
   * nothing it opens looks like the app. An account that is gone is refused
   * with the 404 the gateway gives.
   */
  async startImpersonation(userId: string): Promise<ImpersonationSession> {
    await this._users().read(userId);
    return {
      sessionId: `memory-${randomCode()}`,
      url: `https://velista.invalid/en/auth/impersonate#code=memory-${randomCode()}`,
      codeExpiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
      codeTtlMs: 60 * 1000,
      expiresAt: inHours(2),
    };
  }

  private async _refuseRecovery(userId: string): Promise<void> {
    const user = await this._users().read(userId);
    const refusal =
      user['email'] === null || user['email'] === undefined
        ? 'recovery_needs_email'
        : user['hasPassword'] !== true
          ? 'recovery_needs_password'
          : null;
    if (refusal !== null) {
      throw new GatewayError({ code: refusal, status: 409, correlationId: '' });
    }
  }

  /**
   * The whole set, refused for a guest the way auth refuses it (backend plan
   * 0175), so the screen that explains the refusal can be driven here too.
   */
  async setUserRoles(
    userId: string,
    roles: readonly AccountRole[]
  ): Promise<void> {
    const gateway = this._users();
    const user = await gateway.read(userId);
    if (user['kind'] === 'TEMPORARY') {
      throw new GatewayError({
        code: 'guest_has_no_roles',
        status: 409,
        correlationId: '',
      });
    }
    await gateway.update(userId, { roles: orderedRoles(roles) });
  }

  async deleteZone(zoneId: string): Promise<void> {
    await this._zones().remove(zoneId);
  }

  /**
   * The links a zone row of this table carries as `inviteLinks`, split the
   * way the gateway splits them (backend plan 0287, target state 10): the
   * working ones, newest first, then every other one that somebody used,
   * newest first. An ended link nobody used is in neither. A zone this table
   * does not hold fails the way the gateway's read does.
   */
  async zoneInviteLinks(zoneId: string): Promise<ZoneInviteLinks> {
    const links = inviteLinksOf(await this._zones().read(zoneId)).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    return {
      working: links.filter((link) => link.state === 'WORKING'),
      ended: links.filter(
        (link) => link.state !== 'WORKING' && link.people.length > 0
      ),
    };
  }

  /**
   * The link ends now and loses its token, which the gateway answers for a
   * working link only. A link that does not work is refused as the gateway
   * refuses it.
   */
  async revokeZoneInviteLink(zoneId: string, linkId: string): Promise<void> {
    const gateway = this._zones();
    const links = inviteLinksOf(await gateway.read(zoneId));
    const link = links.find((each) => each.id === linkId);
    if (link === undefined) {
      throw new GatewayError({
        code: 'not_found',
        status: 404,
        correlationId: '',
      });
    }
    if (link.state !== 'WORKING') {
      throw new GatewayError({
        code: 'invite_link_not_working',
        status: 409,
        correlationId: '',
      });
    }
    await gateway.update(zoneId, {
      inviteLinks: links.map(
        (each): ZoneInviteLink =>
          each.id === linkId
            ? {
                ...each,
                state: 'REVOKED',
                token: null,
                endedAt: new Date().toISOString(),
              }
            : each
      ),
    });
  }

  async transferOwnership(zoneId: string, membershipId: string): Promise<void> {
    await this._eachMember(zoneId, (member) => ({
      ...member,
      role:
        member['membershipId'] === membershipId
          ? 'OWNER'
          : member['role'] === 'OWNER'
            ? 'ADMIN'
            : member['role'],
    }));
  }

  kickMember(zoneId: string, membershipId: string): Promise<void> {
    return this._setStatus(zoneId, membershipId, 'KICKED');
  }

  banMember(zoneId: string, membershipId: string): Promise<void> {
    return this._setStatus(zoneId, membershipId, 'BANNED');
  }

  approveMember(zoneId: string, membershipId: string): Promise<void> {
    return this._setStatus(zoneId, membershipId, 'APPROVED');
  }

  /** Rejecting removes the pending row, which is what the service does. */
  async rejectMember(zoneId: string, membershipId: string): Promise<void> {
    const gateway = this._zones();
    const zone = await gateway.read(zoneId);
    const members = membersOf(zone).filter(
      (member) => member['membershipId'] !== membershipId
    );
    await gateway.update(zoneId, { members, ...countsOf(members) });

    await this._mirror(() =>
      this._memberships().remove(compositeId([zoneId, membershipId]))
    );
  }

  /**
   * Both columns together, because that is the whole point of the act.
   *
   * A memory copy that wrote one of them would demonstrate exactly the broken
   * state the backend added a service method to make unreachable (backend plan
   * 0077, section 4.2).
   */
  async setZoneDeletionMark(zoneId: string, marked: boolean): Promise<void> {
    await this._zones().update(zoneId, {
      status: marked ? 'MARKED_FOR_DELETION' : 'ACTIVE',
      markedForDeletionAt: marked ? new Date().toISOString() : null,
    });
  }

  async setLineApproval(
    listId: string,
    lineId: string,
    status: LineApproval
  ): Promise<void> {
    const gateway = this._lists();
    const list = await gateway.read(listId);
    await gateway.update(listId, {
      lines: linesOf(list).map((line) =>
        line['id'] === lineId ? { ...line, approvalStatus: status } : line
      ),
    });

    await this._mirror(() =>
      this._lines().update(compositeId([listId, lineId]), {
        approvalStatus: status,
      })
    );
  }

  private _users() {
    return this._gateways.for({ path: ADMIN_USERS_PATH, idField: 'userId' });
  }

  private _zones() {
    return this._gateways.for({ path: ADMIN_ZONES_PATH });
  }

  private _lists() {
    return this._gateways.for({ path: ADMIN_LISTS_PATH });
  }

  private _memberships() {
    return this._gateways.for({
      path: ADMIN_MEMBERSHIPS_PATH,
      key: [...MEMBERSHIP_KEY],
      idField: 'membershipId',
    });
  }

  private _lines() {
    return this._gateways.for({
      path: ADMIN_LIST_LINES_PATH,
      key: [...LIST_LINE_KEY],
    });
  }

  private _setStatus(
    zoneId: string,
    membershipId: string,
    status: string
  ): Promise<void> {
    return this._eachMember(zoneId, (member) =>
      member['membershipId'] === membershipId ? { ...member, status } : member
    );
  }

  /**
   * Rewrite a zone's membership, one member at a time, in both tables.
   *
   * The zone row is read back before it is written, rather than patched
   * blindly, so an action against a zone this table does not hold fails the way
   * the gateway's would instead of quietly creating one.
   */
  private async _eachMember(
    zoneId: string,
    change: (member: ResourceRow) => ResourceRow
  ): Promise<void> {
    const gateway = this._zones();
    const zone = await gateway.read(zoneId);
    const members = membersOf(zone).map(change);
    await gateway.update(zoneId, { members, ...countsOf(members) });

    for (const member of members) {
      const membershipId = member['membershipId'];
      if (typeof membershipId !== 'string') {
        continue;
      }
      await this._mirror(() =>
        this._memberships().update(compositeId([zoneId, membershipId]), member)
      );
    }
  }

  /**
   * A write to the mirror table, which a spec is allowed not to have seeded.
   *
   * The zone's own array is the authoritative copy in this mode, and the
   * membership collection exists beside it so the standalone screen has
   * something to list. An action must not fail because only one of the two was
   * seeded, so a missing row here is nothing rather than an error.
   */
  private async _mirror(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch {
      // The mirror does not hold this row. Nothing to keep in step.
    }
  }
}

/** A zone's membership array, as rows. */
function membersOf(zone: ResourceRow): ResourceRow[] {
  const members = zone['members'];
  return Array.isArray(members) ? (members as ResourceRow[]) : [];
}

/**
 * The two counts a zone row carries, from its members (admin plan 0045).
 *
 * The gateway counts them on every read. This table keeps what was written,
 * so the counts are written with the members, or a zone would go on saying a
 * request waits after it was approved.
 */
function countsOf(members: readonly ResourceRow[]): {
  memberCount: number;
  pendingCount: number;
} {
  const holding = (status: string) =>
    members.filter((member) => member['status'] === status).length;

  return {
    memberCount: holding('APPROVED'),
    pendingCount: holding('PENDING'),
  };
}

/** A zone's invite links, as this table holds them. */
function inviteLinksOf(zone: ResourceRow): ZoneInviteLink[] {
  const links = zone['inviteLinks'];
  return Array.isArray(links) ? [...(links as ZoneInviteLink[])] : [];
}

/** A list's lines, as rows. */
function linesOf(list: ResourceRow): ResourceRow[] {
  const lines = list['lines'];
  return Array.isArray(lines) ? (lines as ResourceRow[]) : [];
}

/** An instant some hours from now, as the gateway writes one. */
function inHours(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

/** A code in an alphabet with no letter that reads as a digit. */
function randomCode(): string {
  let code = '';
  for (let index = 0; index < MEMORY_CODE_LENGTH; index += 1) {
    const at = Math.floor(Math.random() * MEMORY_CODE_ALPHABET.length);
    code += MEMORY_CODE_ALPHABET[at];
  }
  return code;
}
