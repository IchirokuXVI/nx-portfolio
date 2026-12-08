import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type {
  InviteLink,
  InviteLinkHistory,
  InviteLinkOptions,
} from '@portfolio/velista/models';
import { firstValueFrom } from 'rxjs';
import { ApiUrl } from '../api-url';
import { operation } from '../auth/http-context';
import {
  toInviteLink,
  toInviteLinkHistory,
} from '../mapping/invite-link-mappers';
import { required } from '../mapping/required';
import type { InviteLinkServiceI } from './invite-link-service';

/**
 * The five invite link routes of the gateway (backend `0287`, point 6).
 *
 * **The token never travels in a URL here.** Every route names the group and the link
 * by id, so the secret only ever arrives in a response body, which no error report
 * of this app records.
 */
@Injectable()
export class InviteLinkApi implements InviteLinkServiceI {
  private readonly _http = inject(HttpClient);
  private readonly _urls = inject(ApiUrl);

  /** `PUT /v1/zones/:id/invite-links/current`. A `PUT` because it may create. */
  async current(zoneId: string): Promise<InviteLink> {
    const body = await firstValueFrom(
      this._http.put<unknown>(
        this._urls.gateway(`/v1/zones/${zoneId}/invite-links/current`),
        {},
        { context: operation('zones.inviteLinks.current') }
      )
    );

    return required(toInviteLink(body), 'zones.inviteLinks.current');
  }

  /** `POST /v1/zones/:id/invite-links`. */
  async create(
    zoneId: string,
    options: Partial<InviteLinkOptions>
  ): Promise<InviteLink> {
    const body = await firstValueFrom(
      this._http.post<unknown>(
        this._urls.gateway(`/v1/zones/${zoneId}/invite-links`),
        optionsBody(options),
        { context: operation('zones.inviteLinks.create') }
      )
    );

    return required(toInviteLink(body), 'zones.inviteLinks.create');
  }

  /** `PATCH /v1/zones/:id/invite-links/:linkId`, with only what changed. */
  async update(
    zoneId: string,
    linkId: string,
    options: Partial<InviteLinkOptions>
  ): Promise<InviteLink> {
    const body = await firstValueFrom(
      this._http.patch<unknown>(
        this._urls.gateway(`/v1/zones/${zoneId}/invite-links/${linkId}`),
        optionsBody(options),
        { context: operation('zones.inviteLinks.update') }
      )
    );

    return required(toInviteLink(body), 'zones.inviteLinks.update');
  }

  /** `POST /v1/zones/:id/invite-links/:linkId/revoke`. */
  async revoke(zoneId: string, linkId: string): Promise<InviteLink> {
    const body = await firstValueFrom(
      this._http.post<unknown>(
        this._urls.gateway(`/v1/zones/${zoneId}/invite-links/${linkId}/revoke`),
        {},
        { context: operation('zones.inviteLinks.revoke') }
      )
    );

    return required(toInviteLink(body), 'zones.inviteLinks.revoke');
  }

  /** `GET /v1/zones/:id/invite-links`. */
  async history(zoneId: string): Promise<InviteLinkHistory> {
    const body = await firstValueFrom(
      this._http.get<unknown>(
        this._urls.gateway(`/v1/zones/${zoneId}/invite-links`),
        { context: operation('zones.inviteLinks.history') }
      )
    );

    return required(toInviteLinkHistory(body), 'zones.inviteLinks.history');
  }
}

/**
 * The request body: the options that were named, and nothing else. Built from the
 * request type and never from a mapped link (rule D4 is one way).
 */
function optionsBody(
  options: Partial<InviteLinkOptions>
): Record<string, number | boolean | null> {
  const body: Record<string, number | boolean | null> = {};
  if (options.ttlSeconds !== undefined) {
    body['ttlSeconds'] = options.ttlSeconds;
  }
  if (options.maxUses !== undefined) {
    body['maxUses'] = options.maxUses;
  }
  if (options.requiresApproval !== undefined) {
    body['requiresApproval'] = options.requiresApproval;
  }
  return body;
}
