import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { ADMIN_CATEGORY_PATTERNS } from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  UnauthorizedException,
} from '@portfolio/luna-shopper/platform';
import type { AddressInfo } from 'node:net';
import { AdminJwtGuard } from '../admin/admin-jwt.guard';
import { NatsClient } from '../messaging/nats-client';
import { AdminCatalogCategoriesController } from './catalog-admin.controller';

/**
 * `GET /v1/admin/catalog/categories/:id/usage` over real HTTP (backend plan
 * 0297, D8).
 */

const CATEGORY = '7e2a1b3c-4d5e-4f6a-9b8c-1d2e3f4a5b6c';

async function boot(signedIn = true) {
  const send = jest.fn(async () => ({
    categoryId: CATEGORY,
    listLineCount: 12,
  }));
  const nest = (
    await Test.createTestingModule({
      controllers: [AdminCatalogCategoriesController],
      providers: [{ provide: NatsClient, useValue: { send } }],
    })
      .overrideGuard(AdminJwtGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp(): { getRequest(): Record<string, unknown> };
        }) => {
          if (!signedIn) {
            throw new UnauthorizedException('no operator');
          }
          context.switchToHttp().getRequest()['user'] = {
            adminId: 'admin-1',
            token: 'token',
          };
          return true;
        },
      })
      .compile()
  ).createNestApplication();
  nest.useGlobalPipes(createValidationPipe());
  nest.setGlobalPrefix('v1');
  await nest.init();
  await nest.listen(0);
  const { port } = nest.getHttpServer().address() as AddressInfo;
  return {
    nest,
    send,
    url: (id: string) =>
      `http://127.0.0.1:${port}/v1/admin/catalog/categories/${id}/usage`,
  };
}

describe('the usage of a category, over HTTP', () => {
  it('asks core with the operator credential and answers the count', async () => {
    const { nest, send, url } = await boot();
    try {
      const res = await fetch(url(CATEGORY));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        categoryId: CATEGORY,
        listLineCount: 12,
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(ADMIN_CATEGORY_PATTERNS.usage, {
        userId: 'admin-1',
        adminToken: 'token',
        categoryId: CATEGORY,
      });
    } finally {
      await nest.close();
    }
  });

  it('refuses an id that is not a uuid before it asks', async () => {
    const { nest, send, url } = await boot();
    try {
      expect((await fetch(url('dairy'))).status).toBe(400);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await nest.close();
    }
  });

  it('is behind the operator guard, as every route beside it', async () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminCatalogCategoriesController)
    ).toEqual([AdminJwtGuard]);
    const { nest, send, url } = await boot(false);
    try {
      expect((await fetch(url(CATEGORY))).ok).toBe(false);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await nest.close();
    }
  });
});
