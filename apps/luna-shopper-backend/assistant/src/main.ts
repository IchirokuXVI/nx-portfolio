// Starts the OpenTelemetry SDK (plan 0016, section 4.1). It MUST stay the first
// import of this file: the auto instrumentations patch modules as they are
// required, so anything imported above it (@nestjs/core, http, undici) is already
// resolved, never patched, and silently missing from every trace. A bare side
// effect import is a barrier to organize-imports, so a format cannot move it.
import '@portfolio/luna-shopper/platform/tracing';

import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { bootstrapPlatform } from '@portfolio/luna-shopper/platform';
import { Logger } from 'nestjs-pino';
import { reserveShortfall } from './app/allowance/reserve-amount';
import { AppModule } from './app/app.module';
import type { AssistantConfig } from './app/config/app-config';
import { MODEL_JOBS, type ModelJobs } from './app/provider/jobs';
import { hasPriceRow } from './app/provider/prices';

/**
 * Assistant service (plan 0039): takes a question in ordinary language and
 * answers it, and can do exactly three things on the caller's behalf — put
 * something on a list, report on lists, and change the caller's own username.
 *
 * It exists as its own service for the reasons backlog 0005 section 3 gave: it
 * holds a provider credential nothing else needs, its failure mode is a slow or
 * absent third party and must not become the gateway's failure mode, and its
 * profile is a few long requests rather than many short ones.
 *
 * Like auth, core, catalog and the harvester it is a NATS microservice with only
 * a small HTTP health port, and it has **no route of its own**: the client
 * reaches it through the gateway at `/v1/assistant`, so this service adds no
 * hostname, no certificate and no CORS origin in either environment.
 *
 * The thing that makes it unlike every other service here is what it does *not*
 * hold: no database connection, no service account, and no token of its own. It
 * is an API client that carries the caller's `Authorization` header verbatim, and
 * that is rule A1 (section 2).
 */
async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  const config = app
    .get(ConfigService)
    .getOrThrow<AssistantConfig>('assistant');

  app.connectMicroservice<MicroserviceOptions>(
    {
      transport: Transport.NATS,
      options: {
        servers: [config.natsUrl],
        // The queue group. Without it every replica receives every message, so
        // at replicaCount 2 each turn would be answered twice, which means two
        // provider calls out of a shared free tier quota for one question.
        queue: 'luna-shopper-backend-assistant',
      },
    },
    { inheritAppConfig: true }
  );

  bootstrapPlatform(app);

  await app.startAllMicroservices();
  await app.listen(config.port);

  const logger = app.get(Logger);
  logger.log(
    `luna-shopper-backend-assistant bound to NATS; health on http://localhost:${config.port}/health/live`
  );
  // Which model serves each job, and every chain entry skipped with its
  // reason, are logged by resolveJobs when the module builds the bindings
  // (plan 0226, section 3.3). An unavailable job is a supported deployment
  // (plan 0026): the pod is up and healthy and that route answers 501.
  const jobs = app.get<ModelJobs>(MODEL_JOBS);
  if (!config.enabled) {
    logger.warn(
      'ASSISTANT_ENABLED is false: every turn answers 501 not_configured. ' +
        'Voice comments are still transcribed.'
    );
  }
  // Off is for a deployment no minor uses (plan 0236, section 4.3), and it is
  // said at boot so nobody runs it that way by accident.
  if (!config.moderation) {
    logger.warn(
      'ASSISTANT_MODERATION is off: replies leave without the safety check. ' +
        'Run it on wherever a minor may use the app (plan 0236, section 4).'
    );
  }
  // The allowance prices every reply (plan 0234, section 2.2). A usable
  // entry with no row of its own (a `provider:model` entry) is priced at the
  // dearest row, which counts too much rather than too little, and is named
  // here.
  for (const binding of Object.values(jobs) as ModelJobs[keyof ModelJobs][]) {
    for (const entry of binding.usable) {
      if (!hasPriceRow(entry.modelId, entry.provider)) {
        logger.warn(
          `${binding.job}: ${entry.modelId} has no row in the assistant's ` +
            'price table, so every reply it writes is priced at the dearest ' +
            'row (plan 0234, section 2.2).'
        );
      }
    }
  }
  // A reserve below the worst output at the typical input lets an ordinary
  // long turn run past a person's limit before the settle charges it in full
  // (plan 0234, section 5.2). A deployment whose turn job is unavailable makes
  // no turn call and is never warned.
  const worst = reserveShortfall(config, jobs);
  if (worst) {
    logger.warn(
      `ASSISTANT_TURN_RESERVE_MICRO_USD is ${config.allowance.turnReserveMicroUsd}, ` +
        `below the worst output at the typical input, ${worst.totalMicroUsd} ` +
        'micro dollars at the dearest usable entry of the turn chain (plan ' +
        '0234, section 5.2; plan 0226, section 5).'
    );
  }
}

bootstrap();
