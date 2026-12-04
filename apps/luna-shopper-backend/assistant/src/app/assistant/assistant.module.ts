import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import {
  AllowanceClient,
  CORE_NATS_CLIENT,
} from '../allowance/allowance.client';
import type { AssistantConfig } from '../config/app-config';
import { MODEL_JOBS, resolveJobs } from '../provider/jobs';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { GatewayApiClient } from './gateway-api.client';
import { TurnContextFactory } from './turn-context';

/**
 * The assistant slice (plan 0039).
 *
 * The models are bound through {@link MODEL_JOBS} rather than injected by
 * class, so that rule A4 is a wiring fact and not a discipline: nothing above
 * this line names a provider, and the suite constructs the service against
 * `fakeJobs` with no network at all. Each job is resolved once, here, from its
 * chain (plan 0226, section 3.3), and `resolveJobs` logs one line per job and
 * one warning per entry it skipped.
 *
 * There is no `TypeOrmModule.forFeature` here, and there is not meant to be one.
 * The allowance's counts live in core (plan 0234, section 3), reached over the
 * NATS client below: the first question this service asks rather than answers.
 */
@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: CORE_NATS_CLIENT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          transport: Transport.NATS,
          options: {
            servers: [config.getOrThrow<AssistantConfig>('assistant').natsUrl],
          },
        }),
      },
    ]),
  ],
  controllers: [AssistantController],
  providers: [
    AssistantService,
    AllowanceClient,
    GatewayApiClient,
    TurnContextFactory,
    {
      provide: MODEL_JOBS,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        resolveJobs(
          configService.getOrThrow<AssistantConfig>('assistant'),
          new Logger('ModelJobs')
        ),
    },
  ],
})
export class AssistantModule {}
