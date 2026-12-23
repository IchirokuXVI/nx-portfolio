import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { Wire } from '@portfolio/luna-shopper-admin/models';
import { firstValueFrom } from 'rxjs';
import { ApiUrl } from '../api-url';
import { toGatewayError } from '../gateway-error';
import type { CategoryUsageServiceI } from './category-usage-service';

/**
 * How many lines draw a category, over HTTP.
 *
 * Provided by the app layer and never at root, because it depends on the
 * `HttpClient` carrying the bearer token.
 */
@Injectable()
export class CategoryUsageApi implements CategoryUsageServiceI {
  private readonly _http = inject(HttpClient);
  private readonly _urls = inject(ApiUrl);

  async usage(categoryId: string): Promise<Wire.AdminCoreCategoryUsageView> {
    try {
      return await firstValueFrom(
        this._http.get<Wire.AdminCoreCategoryUsageView>(
          this._urls.gateway(
            `/v1/admin/catalog/categories/${encodeURIComponent(categoryId)}/usage`
          )
        )
      );
    } catch (error) {
      throw toGatewayError(error);
    }
  }
}
