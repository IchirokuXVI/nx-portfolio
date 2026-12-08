import { Injectable } from '@angular/core';
import {
  USUAL_INVITE_OPTIONS,
  type InviteLink,
  type InviteLinkHistory,
  type InviteLinkOptions,
  type InviteLinkPerson,
  type InviteLinkState,
} from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import type { InviteLinkServiceI } from './invite-link-service';

/** One stored link, with what the server keeps and does not answer. */
interface StoredLink {
  readonly id: string;
  readonly zoneId: string;
  readonly token: string;
  readonly ttlSeconds: number | null;
  readonly expiresAt: Date | null;
  readonly maxUses: number | null;
  readonly requiresApproval: boolean;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
  readonly createdByUsername: string;
  readonly mine: boolean;
  readonly people: readonly InviteLinkPerson[];
}

/**
 * The invite links in memory, keeping the rules of backend `0287` so the specs and a
 * run with no backend meet the same behaviour the gateway has: one current link per
 * caller, a change that keeps the address, a revoke that keeps the row, and a history
 * that lists an ended link only when somebody used it.
 *
 * The caller is always "me". `addLink` seeds a link of another admin, and `addPerson`
 * stands in for backend `0288` writing a use. The clock is `now`, which a spec moves.
 */
@Injectable()
export class InviteLinkMemory implements InviteLinkServiceI {
  /** The clock every rule reads. A spec replaces it. */
  now: () => Date = () => new Date();

  private _links: StoredLink[] = [];
  private _next = 0;

  async current(zoneId: string): Promise<InviteLink> {
    const working = this._mine(zoneId).find(
      (link) => this._state(link) === 'WORKING'
    );
    if (working !== undefined) {
      return this._view(working);
    }

    return this._view(this._make(zoneId, {}));
  }

  async create(
    zoneId: string,
    options: Partial<InviteLinkOptions>
  ): Promise<InviteLink> {
    return this._view(this._make(zoneId, options));
  }

  async update(
    zoneId: string,
    linkId: string,
    options: Partial<InviteLinkOptions>
  ): Promise<InviteLink> {
    const link = this._find(zoneId, linkId);
    if (!link.mine) {
      throw failure('forbidden', 403);
    }
    if (this._state(link) !== 'WORKING') {
      throw failure('invite_link_not_working', 409);
    }
    const uses = link.people.length;
    if (
      options.maxUses !== undefined &&
      options.maxUses !== null &&
      options.maxUses <= uses
    ) {
      throw failure('invite_link_limit_below_uses', 409);
    }

    const ttlSeconds =
      options.ttlSeconds === undefined ? link.ttlSeconds : options.ttlSeconds;
    // A new time counts from the change; the same time leaves the end alone, so
    // switching the approval does not make the link last longer.
    const expiresAt =
      ttlSeconds === link.ttlSeconds ? link.expiresAt : this._endOf(ttlSeconds);

    return this._view(
      this._replace({
        ...link,
        ttlSeconds,
        expiresAt,
        maxUses: options.maxUses === undefined ? link.maxUses : options.maxUses,
        requiresApproval: options.requiresApproval ?? link.requiresApproval,
      })
    );
  }

  async revoke(zoneId: string, linkId: string): Promise<InviteLink> {
    const link = this._find(zoneId, linkId);
    if (this._state(link) !== 'WORKING') {
      throw failure('invite_link_not_working', 409);
    }
    return this._view(this._replace({ ...link, revokedAt: this.now() }));
  }

  async history(zoneId: string): Promise<InviteLinkHistory> {
    const links = this._newestFirst(
      this._links.filter((link) => link.zoneId === zoneId)
    );

    return {
      working: links
        .filter((link) => this._state(link) === 'WORKING')
        .map((link) => this._view(link)),
      ended: links
        .filter(
          (link) => this._state(link) !== 'WORKING' && link.people.length > 0
        )
        .map((link) => this._view(link)),
    };
  }

  /** Seed a link, made by another admin unless `mine` says otherwise. */
  addLink(
    zoneId: string,
    options: Partial<InviteLinkOptions> & {
      readonly createdByUsername?: string;
      readonly mine?: boolean;
      readonly createdAt?: Date;
    } = {}
  ): string {
    const made = this._make(zoneId, {
      ttlSeconds:
        options.ttlSeconds === undefined
          ? USUAL_INVITE_OPTIONS.ttlSeconds
          : options.ttlSeconds,
      maxUses: options.maxUses ?? null,
      requiresApproval: options.requiresApproval ?? false,
    });
    return this._replace({
      ...made,
      createdAt: options.createdAt ?? made.createdAt,
      createdByUsername: options.createdByUsername ?? 'Marta',
      mine: options.mine ?? false,
    }).id;
  }

  /** Somebody used a link, as backend `0288` would record it. */
  addPerson(linkId: string, person: InviteLinkPerson): void {
    const link = this._links.find((candidate) => candidate.id === linkId);
    if (link !== undefined) {
      this._replace({ ...link, people: [...link.people, person] });
    }
  }

  private _make(
    zoneId: string,
    options: Partial<InviteLinkOptions>
  ): StoredLink {
    // An option left out copies the caller's newest link of this group, working or
    // not, and a copied link with no end takes the usual seven days in its place.
    const last = this._mine(zoneId)[0];
    const base: InviteLinkOptions =
      last === undefined
        ? USUAL_INVITE_OPTIONS
        : {
            ttlSeconds: last.ttlSeconds ?? USUAL_INVITE_OPTIONS.ttlSeconds,
            maxUses: last.maxUses,
            requiresApproval: last.requiresApproval,
          };
    const ttlSeconds =
      options.ttlSeconds === undefined ? base.ttlSeconds : options.ttlSeconds;

    this._next += 1;
    const link: StoredLink = {
      id: `link-${this._next}`,
      zoneId,
      token: `memory${this._next}${Math.random().toString(36).slice(2, 12)}`,
      ttlSeconds,
      expiresAt: this._endOf(ttlSeconds),
      maxUses: options.maxUses === undefined ? base.maxUses : options.maxUses,
      requiresApproval: options.requiresApproval ?? base.requiresApproval,
      revokedAt: null,
      // A millisecond per link, so two made in one tick still sort newest first.
      createdAt: new Date(this.now().getTime() + this._next),
      createdByUsername: 'You',
      mine: true,
      people: [],
    };
    this._links = [...this._links, link];
    return link;
  }

  private _replace(link: StoredLink): StoredLink {
    this._links = this._links.map((candidate) =>
      candidate.id === link.id ? link : candidate
    );
    return link;
  }

  private _find(zoneId: string, linkId: string): StoredLink {
    const link = this._links.find(
      (candidate) => candidate.id === linkId && candidate.zoneId === zoneId
    );
    if (link === undefined) {
      throw failure('not_found', 404);
    }
    return link;
  }

  private _mine(zoneId: string): StoredLink[] {
    return this._newestFirst(
      this._links.filter((link) => link.zoneId === zoneId && link.mine)
    );
  }

  private _newestFirst(links: StoredLink[]): StoredLink[] {
    return [...links].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
    );
  }

  private _endOf(ttlSeconds: number | null): Date | null {
    return ttlSeconds === null
      ? null
      : new Date(this.now().getTime() + ttlSeconds * 1000);
  }

  private _state(link: StoredLink): InviteLinkState {
    if (link.revokedAt !== null) {
      return 'REVOKED';
    }
    if (
      link.expiresAt !== null &&
      link.expiresAt.getTime() <= this.now().getTime()
    ) {
      return 'EXPIRED';
    }
    if (link.maxUses !== null && link.people.length >= link.maxUses) {
      return 'USED_UP';
    }
    return 'WORKING';
  }

  private _view(link: StoredLink): InviteLink {
    const state = this._state(link);
    return {
      id: link.id,
      zoneId: link.zoneId,
      token: state === 'WORKING' ? link.token : null,
      ttlSeconds: link.ttlSeconds,
      expiresAt: link.expiresAt,
      maxUses: link.maxUses,
      requiresApproval: link.requiresApproval,
      useCount: link.people.length,
      joinedCount: link.people.filter((person) => person.joinedAt !== null)
        .length,
      waitingCount: link.people.filter((person) => person.outcome === 'WAITING')
        .length,
      state,
      endedAt:
        state === 'REVOKED'
          ? link.revokedAt
          : state === 'EXPIRED'
            ? link.expiresAt
            : null,
      createdAt: link.createdAt,
      createdByUsername: link.createdByUsername,
      createdByMe: link.mine,
      people: link.people,
    };
  }
}

/** A failure shaped like the one the interceptor builds, as `ZoneMemory` makes them. */
function failure(code: GatewayError['code'], status: number): GatewayError {
  return new GatewayError({
    code,
    status,
    correlationId: `memory-${Math.random().toString(36).slice(2, 10)}`,
    detail: 'produced by InviteLinkMemory, no request was sent',
  });
}
