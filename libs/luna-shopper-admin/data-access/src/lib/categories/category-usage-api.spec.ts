import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiUrl } from '../api-url';
import { CategoryUsageApi } from './category-usage-api';

describe('CategoryUsageApi', () => {
  function boot() {
    TestBed.configureTestingModule({
      providers: [
        CategoryUsageApi,
        {
          provide: ApiUrl,
          useValue: { gateway: (path: string) => `https://gateway${path}` },
        },
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    return {
      service: TestBed.inject(CategoryUsageApi),
      http: TestBed.inject(HttpTestingController),
    };
  }

  const URL = 'https://gateway/v1/admin/catalog/categories/c1/usage';

  it('reads the count of one category', async () => {
    const { service, http } = boot();
    const answer = service.usage('c1');

    http.expectOne({ method: 'GET', url: URL }).flush({
      categoryId: 'c1',
      listLineCount: 12,
    });

    await expect(answer).resolves.toEqual({
      categoryId: 'c1',
      listLineCount: 12,
    });
  });

  it('throws what the gateway refused', async () => {
    const { service, http } = boot();
    const answer = service.usage('c1');

    http
      .expectOne(URL)
      .flush({ code: 'internal_error' }, { status: 503, statusText: 'down' });

    await expect(answer).rejects.toMatchObject({ status: 503 });
  });
});
