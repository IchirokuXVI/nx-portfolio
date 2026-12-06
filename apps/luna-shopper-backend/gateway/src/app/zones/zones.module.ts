import {
  Module,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { WithholdBodyMiddleware } from '@portfolio/luna-shopper/platform';
import { MessagingModule } from '../messaging/messaging.module';
import { ContactsController } from './contacts.controller';
import { InviteLinkController } from './invite-link.controller';
import { ZoneController } from './zone.controller';

/**
 * The gateway's zone surface (plan 0006), proxying to core over NATS, the
 * contacts read across every zone the caller is in (plan 0114, section 2), and
 * the public preview of an invite link (backend plan 0288).
 */
@Module({
  imports: [MessagingModule],
  controllers: [ZoneController, ContactsController, InviteLinkController],
})
export class GatewayZonesModule implements NestModule {
  /**
   * The token of an invite link never reaches a log line (backend plan 0288).
   * The join carries it in its body, which this marks. The preview carries it
   * in its path, which `main.ts` marks (see `withholdInviteTokenFromLogs`).
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(WithholdBodyMiddleware).forRoutes({
      path: 'zones/join',
      method: RequestMethod.POST,
      version: '1',
    });
  }
}
