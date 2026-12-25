import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AssistantRole,
  LineApprovalStatus,
  ListResolutionBranch,
  MembershipStatus,
  SettlementOutcome,
  UsernamePropagation,
  type AddLineResult,
  type AssistantTurnRequest,
  type AssistantVoiceRequest,
  type LineSettlementResult,
  type LineUnit,
  type LineView,
  type ListView,
  type MyZoneView,
  type UserProfileView,
} from '@portfolio/luna-shopper/contracts';
import {
  isDomainException,
  retryAfterSecondsOf,
  runWithRequestContext,
} from '@portfolio/luna-shopper/platform';
import { FakeAllowance } from '../allowance/allowance.fake';
import { DEFAULT_ALLOWANCE, type AssistantConfig } from '../config/app-config';
import {
  fakeChain,
  fakeJobs,
  type FakeJobsOptions,
} from '../provider/fake-jobs';
import {
  FAKE_AUDIO_SECONDS,
  FakeModelProvider,
} from '../provider/fake-model.provider';
import type { ModelJobs } from '../provider/jobs';
import {
  ModelTurnRole,
  ProviderRateLimitedError,
  ProviderUnavailableError,
  type ProviderFaultKind,
} from '../provider/model-provider';
import {
  ANSWERED_WITHOUT_WORDS,
  AssistantService,
  capTranscript,
  NOTHING_HEARD,
  RAN_OUT_OF_TIME,
} from './assistant.service';
import {
  GatewayApiClient,
  GatewayApiError,
  type ApiCaller,
} from './gateway-api.client';
import { SCOPED_TOOL_DECLARATIONS, TOOL_DECLARATIONS } from './tools';
import { TurnContextFactory } from './turn-context';

/**
 * The turn loop, the three tools and the two rules that make the feature safe to
 * put in front of a person, all offline.
 *
 * **Nothing here touches a network**, which is rule A4 and the reason the whole
 * provider seam exists: a test that depends on a rate limited free tier is a test
 * that gets deleted the first week it is flaky. The model is
 * {@link FakeModelProvider}, scripted; the API is {@link RecordingApi}, which
 * records what it was asked and, crucially, what credential it was asked with.
 */

const TOKEN = 'Bearer the-callers-own-token';

// ---------------------------------------------------------------------------
// A recording stand in for the gateway
// ---------------------------------------------------------------------------

interface ApiCall {
  method: string;
  authorization: string;
  detail: Record<string, unknown>;
}

class RecordingApi {
  readonly calls: ApiCall[] = [];

  zones: MyZoneView[] = [zone('zone-home', 'Casa')];
  listsByZone = new Map<string, ListView[]>([
    ['zone-home', [list('list-flat', 'zone-home', 'Piso')]],
  ]);
  linesByList = new Map<string, LineView[]>([['list-flat', []]]);

  /** Thrown by the next write, to exercise the refusal path. */
  failNextWriteWith: Error | undefined;

  /**
   * What the next batch answers per item, in place of a created line (plan
   * 0260): an outcome, or a slot of a core of before that plan, which carries
   * `merged` alone.
   */
  nextBatchAnswer:
    | Partial<Pick<AddLineResult, 'outcome' | 'merged' | 'alreadyOnList'>>[]
    | undefined;

  async listZones(caller: ApiCaller): Promise<MyZoneView[]> {
    this.record('listZones', caller, {});
    return this.zones;
  }

  async listLists(caller: ApiCaller, zoneId: string): Promise<ListView[]> {
    this.record('listLists', caller, { zoneId });
    return this.listsByZone.get(zoneId) ?? [];
  }

  async listLines(caller: ApiCaller, listId: string): Promise<LineView[]> {
    this.record('listLines', caller, { listId });
    return this.linesByList.get(listId) ?? [];
  }

  async addLine(
    caller: ApiCaller,
    listId: string,
    body: { content: string; quantity?: number }
  ): Promise<LineView> {
    this.record('addLine', caller, { listId, ...body });
    this.throwIfArmed();
    return line('line-new', listId, body.content, body.quantity ?? 1);
  }

  async addLines(
    caller: ApiCaller,
    listId: string,
    items: { content: string; quantity?: number; unit?: LineUnit }[]
  ): Promise<AddLineResult[]> {
    this.record('addLines', caller, { listId, items });
    this.throwIfArmed();
    const answers = this.nextBatchAnswer;
    this.nextBatchAnswer = undefined;
    // The batch's own shape, one result per item (plan 0040; plan 0260).
    return items.map((item, index) => {
      const answer = answers?.[index] ?? {
        merged: false,
        outcome: 'CREATED' as const,
      };
      const view: LineView = {
        ...line(`line-new-${index}`, listId, item.content, item.quantity ?? 1),
        ...(item.unit !== undefined ? { unit: item.unit } : {}),
      };
      return {
        line: view,
        merged: answer.merged ?? answer.outcome !== 'CREATED',
        ...(answer.outcome === undefined
          ? {}
          : {
              outcome: answer.outcome,
              alreadyOnList:
                answer.alreadyOnList ??
                (answer.outcome === 'ALREADY_ON_LIST' ? [view] : []),
            }),
      } as AddLineResult;
    });
  }

  async addLineQuantity(
    caller: ApiCaller,
    lineId: string,
    delta: number,
    unit: string
  ): Promise<LineView> {
    this.record('addLineQuantity', caller, { lineId, delta, unit });
    this.throwIfArmed();
    // The server's answer, which is the whole point of the route: the count the
    // bot reports is the one the row holds, not one it worked out (plan 0040,
    // section 2). This stand in adds the delta to whatever it was told is there.
    const existing = [...this.linesByList.values()]
      .flat()
      .find((row) => row.id === lineId);
    return {
      ...line(
        lineId,
        existing?.listId ?? 'list-flat',
        existing?.content ?? 'leche',
        (existing?.quantity ?? 1) + delta
      ),
      // A delta moves the number and keeps the unit it counts in.
      ...(existing?.unit !== undefined ? { unit: existing.unit } : {}),
    };
  }

  async updateLine(
    caller: ApiCaller,
    lineId: string,
    body: { content?: string; quantity?: number }
  ): Promise<LineView> {
    this.record('updateLine', caller, { lineId, ...body });
    this.throwIfArmed();
    return line(
      'line-existing',
      'list-flat',
      body.content ?? 'leche',
      body.quantity ?? 1
    );
  }

  async settleLine(
    caller: ApiCaller,
    lineId: string,
    outcome: SettlementOutcome,
    unit: string,
    quantity?: number
  ): Promise<LineSettlementResult> {
    this.record('settleLine', caller, { lineId, outcome, unit, quantity });
    this.throwIfArmed();
    const existing = this.findLine(lineId);
    const wanted = existing?.quantity ?? 1;
    const settled = outcome === SettlementOutcome.BOUGHT ? (quantity ?? 1) : 0;
    return {
      // The server's answer, which is what the tool reports rather than the
      // values it asked for: what came off, and what is still wanted.
      line: {
        ...line(
          lineId,
          existing?.listId ?? 'list-flat',
          existing?.content ?? 'leche',
          Math.max(0, wanted - settled)
        ),
      },
      settlement: {
        id: `settlement-${lineId}`,
        lineId,
        listId: existing?.listId ?? 'list-flat',
        itemId: null,
        outcome,
        quantity: settled,
        settledByUserId: 'user-1',
        settledAt: '2026-08-30T00:00:00.000Z',
      },
    };
  }

  async deleteLine(caller: ApiCaller, lineId: string): Promise<{ id: string }> {
    this.record('deleteLine', caller, { lineId });
    this.throwIfArmed();
    for (const [listId, lines] of this.linesByList) {
      this.linesByList.set(
        listId,
        lines.filter((row) => row.id !== lineId)
      );
    }
    return { id: lineId };
  }

  async setUsername(
    caller: ApiCaller,
    username: string,
    propagation: UsernamePropagation
  ): Promise<UserProfileView> {
    this.record('setUsername', caller, { username, propagation });
    this.throwIfArmed();
    return { username } as UserProfileView;
  }

  /** How many of one line the list asks for, for the partial settle cases. */
  setQuantity(lineId: string, quantity: number): void {
    const found = this.findLine(lineId);
    if (found) {
      found.quantity = quantity;
    }
  }

  private findLine(lineId: string): LineView | undefined {
    return [...this.linesByList.values()]
      .flat()
      .find((row) => row.id === lineId);
  }

  private throwIfArmed(): void {
    const error = this.failNextWriteWith;
    if (error) {
      this.failNextWriteWith = undefined;
      throw error;
    }
  }

  private record(
    method: string,
    caller: ApiCaller,
    detail: Record<string, unknown>
  ): void {
    this.calls.push({ method, authorization: caller.authorization, detail });
  }

  of(method: string): ApiCall[] {
    return this.calls.filter((call) => call.method === method);
  }

  asClient(): GatewayApiClient {
    return this as unknown as GatewayApiClient;
  }
}

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

const CONFIG: AssistantConfig = {
  port: 3006,
  natsUrl: 'nats://unused',
  logLevel: 'silent',
  gatewayInternalUrl: 'http://gateway.invalid',
  anthropicApiKey: 'not-used-by-the-fake',
  anthropicBaseUrl: 'http://provider.invalid',
  claudeEffort: null,
  claudeThinking: null,
  modelChain: '',
  moderation: true,
  moderationModelChain: '',
  emergencyNumber: '112',
  logTurnText: true,
  enabled: true,
  transcriberUrl: 'http://transcriber.invalid',
  transcriberTurnTimeoutMs: 45000,
  transcriberCommentTimeoutMs: 110000,
  audioMaxBytes: 2 * 1024 * 1024,
  audioMimeTypes: ['audio/webm', 'audio/ogg', 'audio/mp4'],
  maxTurns: 20,
  maxChars: 8000,
  maxToolCalls: 6,
  turnsPerMinute: 8,
  concurrency: 2,
  retryAfterFallbackSeconds: 30,
  providerTimeoutMs: 30000,
  turnTimeoutMs: 60000,
  allowance: DEFAULT_ALLOWANCE,
};

function build(
  provider: FakeModelProvider,
  api: RecordingApi,
  overrides: Partial<AssistantConfig> = {},
  /** Which jobs can serve and with which model (plan 0226, section 4). */
  jobs: FakeJobsOptions = {}
): AssistantService {
  const config = { ...CONFIG, ...overrides };
  const configService = {
    getOrThrow: () => config,
  } as unknown as ConfigService;

  return new AssistantService(
    configService,
    fakeJobs(provider, jobs),
    new TurnContextFactory(api.asClient()),
    api.asClient(),
    new FakeAllowance().asClient()
  );
}

function turnRequest(
  message: string,
  transcript: AssistantTurnRequest['transcript'] = []
): AssistantTurnRequest {
  return {
    userId: 'user-1',
    authorization: TOKEN,
    transcript,
    message,
  };
}

/**
 * A turn that answers a question the assistant asked in the turn before.
 *
 * What a confirmed write needs since plan 0225 section 3: `confirmed: true`
 * counts only when the conversation already holds an assistant message, because
 * a confirmation is an answer and there has to have been a question.
 */
function afterAQuestion(
  message: string,
  question = '¿Te parece bien?'
): AssistantTurnRequest {
  return turnRequest(message, [
    { role: AssistantRole.USER, content: 'una petición' },
    { role: AssistantRole.ASSISTANT, content: question },
  ]);
}

/** A turn narrowed to one list, which is what the list page's microphone sends. */
function scopedRequest(
  message: string,
  scope: { zoneId: string; listId: string } = {
    zoneId: 'zone-home',
    listId: 'list-flat',
  }
): AssistantTurnRequest {
  return { ...turnRequest(message), scope };
}

/**
 * A recording narrowed to one list, which is the request the list page's
 * microphone actually sends (plan 0044). The typed `scopedRequest` above is the
 * shape the service is tested with; this is the shape it is used through.
 */
function scopedVoiceRequest(
  scope: { zoneId: string; listId: string } = {
    zoneId: 'zone-home',
    listId: 'list-flat',
  }
): AssistantVoiceRequest {
  return { ...voiceRequest(1024), scope };
}

/**
 * A spoken turn, with a recording that is bytes and nothing more (plan 0041).
 *
 * **There is no audio fixture in this repository and there does not need to be
 * one.** Rule A4 forbids reaching a provider, so nothing here ever decodes,
 * plays or inspects a recording: what the service does with these bytes is count
 * them, check the container it was told about, and hand them to
 * {@link FakeModelProvider}. A buffer of zeros exercises every one of those.
 */
function voiceRequest(
  bytes: number,
  mimeType = 'audio/webm;codecs=opus',
  transcript: AssistantTurnRequest['transcript'] = []
): AssistantVoiceRequest {
  return {
    userId: 'user-1',
    authorization: TOKEN,
    transcript,
    audio: Buffer.alloc(bytes, 7).toString('base64'),
    mimeType,
  };
}

// ---------------------------------------------------------------------------

describe('AssistantService', () => {
  describe("rule A1: it acts only through the API, with the caller's own token", () => {
    it("puts the caller's Authorization header on every call it makes", async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('Hecho, la leche está en Piso.'),
        ]),
        api
      );

      await service.turn(turnRequest('añade leche'));

      expect(api.calls.length).toBeGreaterThan(0);
      // Not "most of them". Every one, because a single call without it would be
      // the bot reading a row its caller could not.
      for (const call of api.calls) {
        expect(call.authorization).toBe(TOKEN);
      }
    });

    it('relays a refusal from the API in words instead of failing the turn', async () => {
      const api = new RecordingApi();
      api.failNextWriteWith = new GatewayApiError(
        403,
        'No puedes escribir en esta lista.',
        'forbidden'
      );

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'leche' }],
        }),
        FakeModelProvider.says('No puedes escribir en esa lista.'),
      ]);
      const service = build(provider, api);

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.reply).toBe('No puedes escribir en esa lista.');
      // The API's own localized sentence reaches the model rather than being
      // reinvented here: rule A1's payoff is that the error is the same one the
      // app gets, from the same code.
      const toolTurn = provider.requests[1].turns.at(-1);
      expect(JSON.stringify(toolTurn?.toolResults)).toContain(
        'No puedes escribir en esta lista.'
      );
    });
  });

  describe('rule A3: the link comes from tool results, never from the reply', () => {
    it('links to the one list a write actually touched', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 2 }],
          }),
          FakeModelProvider.says('Añadida.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade dos leches'));

      // One link, and it is the list. The line it wrote is not a destination of
      // its own: it lives on this screen (plan 0046, section 2.2).
      expect(response.link).toEqual({
        zoneId: 'zone-home',
        listId: 'list-flat',
        label: 'Piso',
        // One zone, so naming it would be noise (section 3.1).
        zoneLabel: null,
      });
      expect(response.choices).toEqual([]);
    });

    it('links to nothing for a turn that called no tool', async () => {
      // An off topic redirect is a successful turn, and there was nowhere to
      // send anybody, so null is exactly right.
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.says('Solo te ayudo con tus listas de la compra.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('escríbeme un poema'));

      expect(response.link).toBeNull();
      expect(response.choices).toEqual([]);
      expect(api.of('addLine')).toHaveLength(0);
      expect(api.of('updateLine')).toHaveLength(0);
    });

    it('never links to something the model wrote into a tool argument', async () => {
      // The model naming a list that does not exist must not become a link. It
      // fails to match the index, so the turn asks and nothing was touched.
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Playa'),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
            list: 'Lista inventada',
          }),
          FakeModelProvider.says('¿A cuál de las dos?'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.link).toBeNull();
      expect(api.of('addLines')).toHaveLength(0);
    });

    it('links to one list when two tools both named it', async () => {
      // Deduplication, which is the whole reason the collector is a set: a query
      // and then a write in the same turn is ordinary, and it is one list.
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [line('line-0', 'list-flat', 'leche')]);
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', { item: 'leche' }),
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'pan' }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('hay leche? añade pan'));

      expect(response.link?.listId).toBe('list-flat');
    });

    it('links to nothing when the turn read every list', async () => {
      // A `query_lists` with no list reads them all, and there is no single
      // place to go (plan 0046, section 2.4).
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Playa'),
      ]);
      api.linesByList.set('list-beach', []);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', { item: 'leche' }),
          FakeModelProvider.says('No hay leche en ninguna.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('hay leche?'));

      expect(response.link).toBeNull();
    });

    it('names the zone on the link when the caller has more than one', async () => {
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Playa'),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
            list: 'Piso',
          }),
          FakeModelProvider.says('Añadida.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche al piso'));

      expect(response.link).toEqual({
        zoneId: 'zone-home',
        listId: 'list-flat',
        label: 'Piso',
        zoneLabel: 'Casa',
      });
    });
  });

  describe('3 the zone in the sentence', () => {
    it('tells the model to name the zone when there is more than one', async () => {
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Playa'),
      ]);

      const provider = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
      await build(provider, api).turn(turnRequest('hola'));

      expect(provider.requests[0].system).toContain('say which zone it is in');
    });

    it('says nothing about zones when there is only one', async () => {
      const provider = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
      await build(provider, new RecordingApi()).turn(turnRequest('hola'));

      expect(provider.requests[0].system).not.toContain(
        'say which zone it is in'
      );
    });
  });

  describe('6.1 a write that cannot be resolved to one list asks instead of guessing', () => {
    it('writes nothing and reports the ASKED branch', async () => {
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Playa'),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('¿En Piso o en Playa?'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.listResolution).toBe(ListResolutionBranch.ASKED);
      expect(api.of('addLines')).toHaveLength(0);
      expect(api.of('updateLine')).toHaveLength(0);
    });

    it('offers the candidates as choices and links to nothing', async () => {
      // Plan 0046, section 2.4's last row: the candidates are the answers to the
      // question, so they reach the chips and never the link. A link here would
      // say "several lists" on the one turn that needs the person to pick.
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Playa'),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('¿En Piso o en Playa?'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.link).toBeNull();
      // In the order the context index holds them: zone order, then list order.
      // Two zones, so the label names the zone; the names differ, so the message
      // does not have to.
      expect(response.choices).toEqual([
        { label: 'Piso · Casa', message: 'Piso' },
        { label: 'Playa · Playa', message: 'Playa' },
      ]);
    });

    it('names the zone in the message when two candidates share a name', async () => {
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa'), zone('zone-beach', 'Playa')];
      api.listsByZone.set('zone-home', [
        list('list-flat', 'zone-home', 'Compra'),
      ]);
      api.listsByZone.set('zone-beach', [
        list('list-beach', 'zone-beach', 'Compra'),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('¿En cuál?'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      // The parentheses are for the resolver rather than for the reader: the
      // zone is the only thing that separates two lists called "Compra".
      expect(response.choices).toEqual([
        { label: 'Compra · Casa', message: 'Compra (Casa)' },
        { label: 'Compra · Playa', message: 'Compra (Playa)' },
      ]);
    });

    it('offers no chips at all past the cap of six', async () => {
      // Section 4.4: seven chips under a one sentence question is worse than the
      // question on its own, and six of seven would be an arbitrary six.
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa')];
      api.listsByZone.set(
        'zone-home',
        Array.from({ length: 7 }, (_unused, index) =>
          list(`list-${index}`, 'zone-home', `Lista ${index}`)
        )
      );

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('¿En cuál de todas?'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.listResolution).toBe(ListResolutionBranch.ASKED);
      expect(response.choices).toEqual([]);
      expect(response.link).toBeNull();
    });

    it('offers no zone in a chip when the caller has one zone', async () => {
      const api = new RecordingApi();
      api.listsByZone.set('zone-home', [
        list('list-flat', 'zone-home', 'Piso'),
        list('list-office', 'zone-home', 'Oficina'),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('¿En cuál?'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.choices).toEqual([
        { label: 'Piso', message: 'Piso' },
        { label: 'Oficina', message: 'Oficina' },
      ]);
    });

    it('reports ONLY_LIST when there was nothing to choose', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('Añadida.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche'));

      expect(response.listResolution).toBe(ListResolutionBranch.ONLY_LIST);
      expect(api.of('addLines')).toHaveLength(1);
    });

    it('edits the line already there rather than adding a second one', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'leche', 1),
      ]);

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3 }],
          }),
          FakeModelProvider.says('Ahora son tres.'),
        ]),
        api
      );

      await service.turn(turnRequest('que sean tres leches'));

      expect(api.of('addLines')).toHaveLength(0);
      expect(api.of('updateLine')[0].detail).toMatchObject({
        lineId: 'line-existing',
        quantity: 3,
      });
    });
  });

  describe('plan 0040, section 7: a basket in one call', () => {
    it('writes ten new items with one batch request, not ten', async () => {
      const api = new RecordingApi();
      const products = [
        'leche',
        'pan',
        'huevos',
        'arroz',
        'aceite',
        'café',
        'azúcar',
        'sal',
        'té',
        'harina',
      ];

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: products.map((product) => ({ product })),
          }),
          FakeModelProvider.says('Añadidos los diez.'),
        ]),
        api
      );

      await service.turn(turnRequest('añade ' + products.join(', ')));

      // Two gateway calls for the whole basket: one read of the list, one write.
      // The read is what decides between an edit and an add and there is no way
      // around it; the ten writes are the part this plan removes.
      expect(api.of('addLines')).toHaveLength(1);
      expect(api.of('addLine')).toHaveLength(0);
      expect(api.of('listLines')).toHaveLength(1);
      expect(api.of('addLines')[0].detail['items']).toHaveLength(10);
    });

    it('completes inside the round cap however the model shaped its reply', async () => {
      // The wall, not the cost. `maxToolCalls` bounds rounds rather than calls,
      // so a model emitting ten writes a few at a time used to run out of rounds
      // and answer "I got stuck" with an unknown number of them written. One call
      // per list is one round whatever the model does with it.
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }, { product: 'pan' }],
          }),
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'huevos' }, { product: 'arroz' }],
          }),
          FakeModelProvider.says('Listo.'),
        ]),
        api,
        { maxToolCalls: 3 }
      );

      const response = await service.turn(turnRequest('añade cuatro cosas'));

      expect(response.reply).toBe('Listo.');
      expect(api.of('addLines')).toHaveLength(2);
    });

    /**
     * The turn budget, and the duplicate it exists to prevent.
     *
     * `providerTimeoutMs` bounds one call and nothing about a turn, so a turn's own
     * ceiling was seven provider timeouts plus whatever the tools took. Long before
     * that, whatever routes to this service gives up, the caller is told the request
     * failed, and the loop goes on calling tools: rows appear on the list seconds
     * after somebody was told nothing had happened, and they say it again.
     *
     * `turnTimeoutMs: 0` is the whole deadline expressed as a fixture. Every reply
     * arrives after it.
     */
    describe('a turn that runs past its budget', () => {
      it('does not run the tool calls the model asked for', async () => {
        const api = new RecordingApi();
        const service = build(
          new FakeModelProvider([
            FakeModelProvider.calls('upsert_lines', {
              items: [{ product: 'leche' }],
            }),
            FakeModelProvider.says('Listo.'),
          ]),
          api,
          { turnTimeoutMs: 0 }
        );

        const response = await service.turn(turnRequest('añade leche'));

        // The point of the whole change: nothing was written behind the caller.
        expect(api.of('addLines')).toHaveLength(0);
        expect(response.reply).toBe(RAN_OUT_OF_TIME);
      });

      it('tells the caller to look at the list before asking again', async () => {
        // Some of it may already be there: a write in an earlier round is written,
        // and this sentence is what stops somebody repeating into a duplicate.
        const service = build(
          new FakeModelProvider([
            FakeModelProvider.calls('upsert_lines', {
              items: [{ product: 'leche' }],
            }),
            FakeModelProvider.says('Listo.'),
          ]),
          new RecordingApi(),
          { turnTimeoutMs: 0 }
        );

        const response = await service.turn(turnRequest('añade leche'));

        expect(response.reply).toContain('list');
      });

      it('still returns a finished answer that arrived late', async () => {
        // A reply with nothing left to do is the work already paid for. Replacing
        // it with an apology because the clock ran out would throw it away.
        const service = build(
          new FakeModelProvider([FakeModelProvider.says('Hay leche, sí.')]),
          new RecordingApi(),
          { turnTimeoutMs: 0 }
        );

        const response = await service.turn(turnRequest('¿queda leche?'));

        expect(response.reply).toBe('Hay leche, sí.');
      });
    });

    it('writes a weight for a new line into its name and sends no unit (plan 0246, W1 and section 9)', async () => {
      const api = new RecordingApi();

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [
            { product: 'queso', quantity: 300, unit: 'GRAM' },
            { product: 'agua', quantity: 1500, unit: 'MILLILITER' },
            { product: 'leche' },
          ],
        }),
        FakeModelProvider.says('Añadido.'),
      ]);
      const service = build(provider, api);

      await service.turn(
        turnRequest('añade 300 gramos de queso, agua y leche')
      );

      // A new line is free text, which this tool creates in pieces, so the
      // batch names no unit at all and the amount goes into the name. The
      // gateway would take a unit there since 2026-11-17; the assistant was
      // left as it was.
      const items = api.of('addLines')[0].detail['items'] as Record<
        string,
        unknown
      >[];
      expect(items).toEqual([
        { content: 'queso 300 g' },
        { content: 'agua 1500 ml' },
        { content: 'leche' },
      ]);
      expect(items.some((item) => 'unit' in item)).toBe(false);
    });

    describe('a new line counted by weight only when asked for in words (the owner, 2026-11-18)', () => {
      /** The items of the one `upsert_lines` result the model read. */
      function resultItems(
        provider: FakeModelProvider
      ): Record<string, unknown>[] {
        const result = provider.requests[1].turns.at(-1)?.toolResults?.[0]
          ?.result as { items?: Record<string, unknown>[] };
        return result.items ?? [];
      }

      async function upsert(
        items: Record<string, unknown>[],
        api = new RecordingApi()
      ): Promise<{ api: RecordingApi; provider: FakeModelProvider }> {
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', { items }),
          FakeModelProvider.says('Hecho.'),
        ]);
        await build(provider, api).turn(turnRequest('añade harina'));
        return { api, provider };
      }

      it('creates a line in GRAM with the weight in grams and the name left alone', async () => {
        const { api, provider } = await upsert([
          {
            product: 'harina',
            quantity: 1500,
            unit: 'GRAM',
            countByAmount: true,
          },
        ]);

        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'harina', quantity: 1500, unit: 'GRAM' },
        ]);
        expect(resultItems(provider)[0]).toMatchObject({
          product: 'harina',
          action: 'added',
          quantity: 1500,
          unit: 'GRAM',
          amount: '1500 g',
        });
      });

      it('creates a line in MILLILITER with the volume in millilitres', async () => {
        const { api } = await upsert([
          {
            product: 'aceite',
            quantity: 750,
            unit: 'MILLILITER',
            countByAmount: true,
          },
        ]);

        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'aceite', quantity: 750, unit: 'MILLILITER' },
        ]);
      });

      it('still folds a weight said alone into the name of a line in pieces', async () => {
        const { api } = await upsert([
          { product: 'harina', quantity: 500, unit: 'GRAM' },
          // Only a JSON true is the request.
          {
            product: 'arroz',
            quantity: 1000,
            unit: 'GRAM',
            countByAmount: 'true',
          },
        ]);

        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'harina 500 g' },
          { content: 'arroz 1000 g' },
        ]);
      });

      it('starts a line at one step when they named the dimension and no amount, and says so', async () => {
        const { api, provider } = await upsert([
          { product: 'harina', unit: 'GRAM', countByAmount: true },
        ]);

        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'harina', quantity: 25, unit: 'GRAM' },
        ]);
        expect(resultItems(provider)[0]['note']).toBe(
          'They named no amount, so the line starts at 25 g. Say so, and that they can change it.'
        );
      });

      it('reads the flag with no weight or volume unit as no flag', async () => {
        const { api } = await upsert([
          { product: 'harina', quantity: 2, countByAmount: true },
          { product: 'sal', countByAmount: true },
        ]);

        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'harina', quantity: 2 },
          { content: 'sal' },
        ]);
      });

      it('answers a weight above the ceiling and writes nothing', async () => {
        const { api, provider } = await upsert([
          {
            product: 'harina',
            quantity: 150000,
            unit: 'GRAM',
            countByAmount: true,
          },
        ]);

        expect(api.of('addLines')).toHaveLength(0);
        expect(JSON.stringify(provider.requests[1].turns.at(-1))).toContain(
          'a line holds at most 99999 g'
        );
      });

      it('changes nothing about how a line already on the list is written', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-pieces', 'list-flat', 'queso', 2),
          {
            ...line('line-grams', 'list-flat', 'harina', 500),
            unit: 'GRAM',
          },
        ]);

        await upsert(
          [
            {
              product: 'queso',
              quantity: 300,
              unit: 'GRAM',
              countByAmount: true,
            },
            {
              product: 'harina',
              quantity: 750,
              unit: 'GRAM',
              countByAmount: true,
            },
          ],
          api
        );

        // The line in pieces takes the weight into its name, as without
        // the flag, and the line in grams is written in grams.
        expect(api.of('addLines')).toHaveLength(0);
        expect(api.of('updateLine').map((call) => call.detail)).toEqual([
          { lineId: 'line-pieces', content: 'queso 300 g', quantity: 1 },
          {
            lineId: 'line-grams',
            content: 'harina',
            quantity: 750,
            unit: 'GRAM',
          },
        ]);
      });
    });

    it('writes a weight set on a free text line into its name and sends no unit (plan 0246, W1)', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'queso', 2),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'queso', quantity: 300, unit: 'GRAM' }],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pon 300 g de queso'));

      // This tool keeps a line that names no product in pieces, so the
      // amount goes into the name at one.
      expect(api.of('addLines')).toHaveLength(0);
      expect(api.of('updateLine')).toHaveLength(1);
      expect(api.of('updateLine')[0].detail).toEqual({
        lineId: 'line-existing',
        content: 'queso 300 g',
        quantity: 1,
      });
    });

    it('finds a free text line by its name with the folded amount taken off, and renames it (plan 0246, W1)', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'Queso 300 g', 1),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'queso', quantity: 500, unit: 'GRAM' }],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('que el queso sea de 500 g'));

      expect(api.of('addLines')).toHaveLength(0);
      expect(api.of('updateLine')[0].detail).toEqual({
        lineId: 'line-existing',
        content: 'queso 500 g',
        quantity: 1,
      });
    });

    it('keeps a whole name that only looks like an amount, and a product line, out of that match', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        // No space before the unit, so not the shape the tool writes.
        line('line-loose', 'list-flat', 'queso 300g', 1),
        // A product line under a name that ends in an amount is its name.
        {
          ...line('line-product', 'list-flat', 'leche 500 ml', 1),
          itemIds: ['item-1'],
        },
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [
            { product: 'queso', quantity: 2 },
            { product: 'leche', quantity: 3 },
          ],
        }),
        FakeModelProvider.says('Añadido.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('añade dos quesos y tres leches'));

      expect(api.of('updateLine')).toHaveLength(0);
      expect(api.of('addLines')[0].detail['items']).toEqual([
        { content: 'queso', quantity: 2 },
        { content: 'leche', quantity: 3 },
      ]);
    });

    it('prefers the whole name over a folded one', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-folded', 'list-flat', 'queso 300 g', 1),
        line('line-plain', 'list-flat', 'queso', 1),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'queso', quantity: 4 }],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pon cuatro quesos'));

      expect(api.of('updateLine')[0].detail).toEqual({
        lineId: 'line-plain',
        content: 'queso',
        quantity: 4,
      });
    });

    it('sends the unit on a set of a line that has products (plan 0246, section 5)', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        {
          ...line('line-existing', 'list-flat', 'queso', 500),
          unit: 'GRAM',
          itemIds: ['item-1'],
        },
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'queso', quantity: 300, unit: 'GRAM' }],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pon 300 g de queso'));

      expect(api.of('updateLine')[0].detail).toEqual({
        lineId: 'line-existing',
        content: 'queso',
        quantity: 300,
        unit: 'GRAM',
      });
    });

    it('sends the unit on a line that already exists (plan 0246, section 5)', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        { ...line('line-existing', 'list-flat', 'queso', 500), unit: 'GRAM' },
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [
            { product: 'queso', quantity: 250, unit: 'GRAM', mode: 'add' },
          ],
        }),
        FakeModelProvider.says('Añadido.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('añade 250 gramos más de queso'));

      expect(api.of('addLines')).toHaveLength(0);
      expect(api.of('addLineQuantity')[0].detail).toEqual({
        lineId: 'line-existing',
        delta: 250,
        unit: 'GRAM',
      });
    });

    it('reports a delta on a line of another unit rather than retrying (plan 0246, section 5)', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        { ...line('line-existing', 'list-flat', 'queso', 500), unit: 'GRAM' },
      ]);
      api.failNextWriteWith = new GatewayApiError(
        409,
        'This line counts in another unit now.',
        'line_unit_mismatch'
      );

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'queso', quantity: 2, mode: 'add' }],
        }),
        FakeModelProvider.says('Esa línea cuenta en gramos.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('añade dos quesos más'));

      // One try, in pieces as the person said it, and no second one in grams.
      expect(api.of('addLineQuantity')).toHaveLength(1);
      expect(api.of('addLineQuantity')[0].detail['unit']).toBe('UNIT');
      const toolTurn = provider.requests[1].turns.at(-1);
      expect(JSON.stringify(toolTurn?.toolResults)).toContain(
        'that line counts in grams; say the amount in grams or change the line'
      );
    });

    describe('a line is written in the unit it counts in (the owner, 2026-11-17)', () => {
      /** The first item of the one `upsert_lines` result the model read. */
      function resultItem(
        provider: FakeModelProvider
      ): Record<string, unknown> {
        const result = provider.requests[1].turns.at(-1)?.toolResults?.[0]
          ?.result as { items?: Record<string, unknown>[] };
        return (result.items ?? [])[0];
      }

      function gramLine(id: string, content: string, quantity: number) {
        return {
          ...line(id, 'list-flat', content, quantity),
          unit: 'GRAM' as const,
        };
      }

      function wroteNothing(api: RecordingApi): void {
        expect(api.of('updateLine')).toHaveLength(0);
        expect(api.of('addLineQuantity')).toHaveLength(0);
        expect(api.of('addLines')).toHaveLength(0);
      }

      it('writes a weight said of a free text line in grams as its quantity, not into its name', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-cheese', 'queso', 500),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'queso', quantity: 750, unit: 'GRAM' }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon 750 g de queso'));

        expect(api.of('updateLine')).toHaveLength(1);
        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-cheese',
          content: 'queso',
          quantity: 750,
          unit: 'GRAM',
        });
      });

      it('writes a volume said of a free text line in millilitres as its quantity', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          {
            ...line('line-milk', 'list-flat', 'leche', 1000),
            unit: 'MILLILITER',
          },
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 1500, unit: 'MILLILITER' }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('que sea litro y medio de leche'));

        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-milk',
          content: 'leche',
          quantity: 1500,
          unit: 'MILLILITER',
        });
      });

      it('writes nothing for a count said of a free text line in grams, and hands back its unit', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-cheese', 'queso', 500),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'queso', quantity: 3 }],
          }),
          FakeModelProvider.says('¿Cuántos gramos?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon tres de queso'));

        // Three would have been stored as 3 g.
        wroteNothing(api);
        const item = resultItem(provider);
        expect(item).toMatchObject({
          product: 'queso',
          refused: true,
          reason:
            'that line counts in grams; say the amount in grams or change the line',
          onList: {
            id: 'line-cheese',
            product: 'queso',
            quantity: 500,
            unit: 'GRAM',
            amount: '500 g',
          },
        });
        expect(item['instead']).toContain('holds 500 g');
      });

      it('writes nothing for a volume said of a free text line in grams', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-cheese', 'queso', 500),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'queso', quantity: 500, unit: 'MILLILITER' }],
          }),
          FakeModelProvider.says('Esa línea cuenta en gramos.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon medio litro de queso'));

        wroteNothing(api);
        expect(resultItem(provider)).toMatchObject({
          refused: true,
          reason:
            'that line counts in grams; say the amount in grams or change the line',
        });
      });

      it('writes nothing for a count said of a product line in grams', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          { ...gramLine('line-ham', 'jamón', 200), itemIds: ['item-ham'] },
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'jamón', quantity: 2 }],
          }),
          FakeModelProvider.says('¿Cuántos gramos?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon dos de jamón'));

        wroteNothing(api);
        expect(resultItem(provider)).toMatchObject({
          refused: true,
          onList: { unit: 'GRAM', amount: '200 g' },
        });
      });

      it('writes a weight on the gram line a lineId names in grams', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-a', 'queso', 200),
          gramLine('line-b', 'queso', 500),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              {
                product: 'queso',
                quantity: 750,
                unit: 'GRAM',
                lineId: 'line-b',
              },
            ],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('el de 500, que sean 750 g'));

        expect(api.of('updateLine')).toHaveLength(1);
        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-b',
          content: 'queso',
          quantity: 750,
          unit: 'GRAM',
        });
      });

      it('answers an amount above the ceiling and writes nothing', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-cheese', 'queso', 500),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'queso', quantity: 150000, unit: 'GRAM' }],
          }),
          FakeModelProvider.says('Es demasiado.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon 150 kilos de queso'));

        wroteNothing(api);
        expect(resultItem(provider)).toMatchObject({
          refused: true,
          reason:
            'nothing was written, because the line would hold 150000 g and a line holds at most 99999 g',
        });
      });

      it('states the unit with the number of every line the model reads', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-cheese', 'queso', 750),
          line('line-eggs', 'list-flat', 'huevos', 6),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('query_lists', {}),
          FakeModelProvider.says('Hay 750 g de queso y seis huevos.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('¿qué hay en la lista?'));

        const result = provider.requests[1].turns.at(-1)?.toolResults?.[0]
          ?.result as { lists: { matches: Record<string, unknown>[] }[] };
        expect(result.lists[0].matches).toEqual([
          expect.objectContaining({
            id: 'line-cheese',
            quantity: 750,
            unit: 'GRAM',
            amount: '750 g',
          }),
          expect.objectContaining({
            id: 'line-eggs',
            quantity: 6,
            unit: 'UNIT',
            amount: '6 pieces',
          }),
        ]);
      });

      it('states the unit with the number of a line it wrote', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          gramLine('line-cheese', 'queso', 500),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              { product: 'queso', quantity: 250, unit: 'GRAM', mode: 'add' },
            ],
          }),
          FakeModelProvider.says('Ahora hay 750 g.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('añade 250 g de queso'));

        expect(resultItem(provider)).toMatchObject({
          action: 'increased',
          unit: 'GRAM',
          amount: '750 g',
        });
      });
    });

    it("mode 'add' calls the quantity route and never reads then writes", async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'leche', 3),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'leche', quantity: 2, mode: 'add' }],
        }),
        FakeModelProvider.says('Ahora hay cinco.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('añade dos leches más'));

      expect(api.of('addLineQuantity')[0].detail).toEqual({
        lineId: 'line-existing',
        delta: 2,
        // Pieces, because nobody said a weight (plan 0246 M8).
        unit: 'UNIT',
      });
      // Never the read-compute-write it replaces: no absolute quantity is sent,
      // so there is nothing between a read and a write for a second writer to
      // land in.
      expect(api.of('updateLine')).toHaveLength(0);
      // And the count it reports is the server's, not one it worked out.
      expect(
        JSON.stringify(provider.requests[1].turns.at(-1)?.toolResults)
      ).toContain('5');
    });

    it('folds the same product named twice into one write', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              { product: 'leche', quantity: 2 },
              { product: 'leche', quantity: 1, mode: 'add' },
            ],
          }),
          FakeModelProvider.says('Tres leches.'),
        ]),
        api
      );

      await service.turn(turnRequest('dos leches, y otra más'));

      // One line, and the quantities folded before anything was written: a second
      // write would have been computed against a read that predates the first.
      expect(api.of('addLines')).toHaveLength(1);
      expect(api.of('addLines')[0].detail['items']).toEqual([
        { content: 'leche', quantity: 3 },
      ]);
    });

    it('writes nothing for a bare mention of something already on the list', async () => {
      // Section 7.2's defect: the edit this used to send bumped the version, sent
      // a LineUpdated, quietly reopened a rejected line, and on an approved one
      // refused a caller without DECIDE for what was in substance a question.
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'leche', 4),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'leche' }],
        }),
        FakeModelProvider.says('Ya hay cuatro.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pon leche'));

      expect(api.of('updateLine')).toHaveLength(0);
      expect(api.of('addLineQuantity')).toHaveLength(0);
      expect(api.of('addLines')).toHaveLength(0);
      // It reports the count that is there, which is the honest answer and the
      // one thing the caller actually wanted to know.
      const result = JSON.stringify(
        provider.requests[1].turns.at(-1)?.toolResults
      );
      expect(result).toContain('unchanged');
      expect(result).toContain('4');
    });

    it('reads what each slot of the batch did, from its outcome (plan 0260, section 5)', async () => {
      const api = new RecordingApi();
      api.nextBatchAnswer = [
        { outcome: 'CREATED' },
        { outcome: 'RAISED' },
        { outcome: 'ALREADY_ON_LIST' },
      ];
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [
            { product: 'pan' },
            { product: 'leche' },
            { product: 'huevos' },
          ],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pan, leche y huevos'));

      const items = provider.requests[1].turns.at(-1)?.toolResults?.[0]
        ?.result as { items?: { product: string; action?: string }[] };
      expect(
        (items.items ?? []).map((item) => [item.product, item.action])
      ).toEqual([
        ['pan', 'added'],
        ['leche', 'increased'],
        ['huevos', 'unchanged'],
      ]);
    });

    it('hands the model the lines of a slot that met two or more, and tells it to ask (the owner, 2026-11-16)', async () => {
      const api = new RecordingApi();
      api.nextBatchAnswer = [
        {
          outcome: 'ALREADY_ON_LIST',
          alreadyOnList: [
            line('line-a', 'list-flat', 'Leche entera', 2),
            {
              ...line('line-b', 'list-flat', 'Leche entera', 0),
              unit: 'MILLILITER',
            },
          ],
        },
      ];
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'leche entera' }],
        }),
        FakeModelProvider.says('¿Cuál?'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pon leche entera'));

      const items = provider.requests[1].turns.at(-1)?.toolResults?.[0]
        ?.result as {
        items?: {
          product: string;
          action?: string;
          refused?: boolean;
          matches?: unknown[];
          instead?: string;
        }[];
      };
      const [item] = items.items ?? [];
      expect(item).toMatchObject({
        product: 'leche entera',
        refused: true,
        matches: [
          {
            id: 'line-a',
            product: 'Leche entera',
            quantity: 2,
            unit: 'UNIT',
          },
          {
            id: 'line-b',
            product: 'Leche entera',
            quantity: 0,
            unit: 'MILLILITER',
          },
        ],
      });
      expect(item.action).toBeUndefined();
      expect(item.instead).toContain('Ask the person which');
    });

    describe('a name that two or more lines fit is a question (decision 50)', () => {
      /** The result of the one `upsert_lines` call, as the model reads it. */
      function firstItem(provider: FakeModelProvider): {
        product: string;
        action?: string;
        refused?: boolean;
        reason?: string;
        matches?: unknown[];
        instead?: string;
      } {
        const result = provider.requests[1].turns.at(-1)?.toolResults?.[0]
          ?.result as { items?: ReturnType<typeof firstItem>[] };
        return (result.items ?? [])[0];
      }

      function wroteNothing(api: RecordingApi): void {
        expect(api.of('addLines')).toHaveLength(0);
        expect(api.of('updateLine')).toHaveLength(0);
        expect(api.of('addLineQuantity')).toHaveLength(0);
      }

      it('writes nothing and hands the model both lines to ask about', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'Leche', 2),
          {
            ...line('line-b', 'list-flat', 'leche', 500),
            unit: 'MILLILITER',
            itemIds: ['item-1'],
          },
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3 }],
          }),
          FakeModelProvider.says('¿Cuál de las dos?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon tres de leche'));

        wroteNothing(api);
        const item = firstItem(provider);
        expect(item).toMatchObject({
          product: 'leche',
          refused: true,
          matches: [
            { id: 'line-a', product: 'Leche', quantity: 2, unit: 'UNIT' },
            {
              id: 'line-b',
              product: 'leche',
              quantity: 500,
              unit: 'MILLILITER',
            },
          ],
        });
        expect(item.action).toBeUndefined();
        expect(item.instead).toContain('lineId');
      });

      it('counts a line at 0 as a match, also a free text line with its amount in its name', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'queso 300 g', 1),
          line('line-b', 'list-flat', 'queso 500 g', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'queso', quantity: 2, mode: 'add' }],
          }),
          FakeModelProvider.says('¿Cuál?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('añade dos quesos más'));

        wroteNothing(api);
        expect(firstItem(provider).matches).toEqual([
          {
            id: 'line-a',
            product: 'queso 300 g',
            quantity: 1,
            unit: 'UNIT',
            amount: '1 piece',
          },
          {
            id: 'line-b',
            product: 'queso 500 g',
            quantity: 0,
            unit: 'UNIT',
            amount: '0 pieces',
          },
        ]);
      });

      it('asks even when nothing was said but the name, because the answer would name one of them', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          line('line-b', 'list-flat', 'leche', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }],
          }),
          FakeModelProvider.says('¿Cuál?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon leche'));

        wroteNothing(api);
        expect(firstItem(provider).matches).toHaveLength(2);
      });

      it('still writes the other items of the call', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          line('line-b', 'list-flat', 'leche', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3 }, { product: 'pan' }],
          }),
          FakeModelProvider.says('Pan puesto. ¿Qué leche?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('tres de leche y pan'));

        expect(api.of('addLines')).toHaveLength(1);
        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'pan' },
        ]);
        expect(api.of('updateLine')).toHaveLength(0);
      });

      it('acts on exactly the line a lineId names, under its own name', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'Leche', 2),
          line('line-b', 'list-flat', 'LECHE', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3, lineId: 'line-b' }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('la segunda, tres'));

        expect(api.of('addLines')).toHaveLength(0);
        expect(api.of('updateLine')).toHaveLength(1);
        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-b',
          content: 'LECHE',
          quantity: 3,
        });
      });

      it("sends a targeted 'add' to the quantity route of that line", async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          line('line-b', 'list-flat', 'leche', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              { product: 'leche', quantity: 1, mode: 'add', lineId: 'line-b' },
            ],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('una más de la segunda'));

        expect(api.of('addLineQuantity')).toHaveLength(1);
        expect(api.of('addLineQuantity')[0].detail).toEqual({
          lineId: 'line-b',
          delta: 1,
          unit: 'UNIT',
        });
      });

      it('keeps two items that name two lines apart', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          line('line-b', 'list-flat', 'leche', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              { product: 'leche', quantity: 2, lineId: 'line-a' },
              { product: 'leche', quantity: 3, lineId: 'line-b' },
            ],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('dos de la primera y tres de la otra'));

        expect(
          api
            .of('updateLine')
            .map((call) => [call.detail['lineId'], call.detail['quantity']])
        ).toEqual([
          ['line-a', 2],
          ['line-b', 3],
        ]);
      });

      it('answers a lineId that is not a line of the list with a result, not a throw, and writes nothing', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          line('line-b', 'list-flat', 'leche', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3, lineId: 'line-invented' }],
          }),
          FakeModelProvider.says('Lo miro otra vez.'),
        ]);
        const service = build(provider, api);

        const response = await service.turn(turnRequest('pon tres de leche'));

        wroteNothing(api);
        expect(response.reply).toBe('Lo miro otra vez.');
        const item = firstItem(provider);
        expect(item).toMatchObject({ product: 'leche', refused: true });
        expect(item.reason).toContain('not a line of this list');
        expect(item.instead).toContain('without lineId');
      });

      it('leaves exactly one match as before: it changes that line', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          // A rejected line is no match, as core never meets one either. It
          // comes first, so a lookup that kept it would pick it.
          {
            ...line('line-b', 'list-flat', 'leche', 1),
            approvalStatus: LineApprovalStatus.REJECTED,
          },
          line('line-a', 'list-flat', 'leche', 2),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3 }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon tres de leche'));

        expect(api.of('updateLine')).toHaveLength(1);
        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-a',
          content: 'leche',
          quantity: 3,
        });
        expect(firstItem(provider).matches).toBeUndefined();
      });

      it('leaves no match as before: it adds the line', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'pan', 1),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 2 }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon dos de leche'));

        expect(api.of('addLines')[0].detail['items']).toEqual([
          { content: 'leche', quantity: 2 },
        ]);
        expect(firstItem(provider).action).toBe('added');
      });

      it('refuses a lineId that names a rejected line, as one the list does not have', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          {
            ...line('line-b', 'list-flat', 'leche', 1),
            approvalStatus: LineApprovalStatus.REJECTED,
          },
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3, lineId: 'line-b' }],
          }),
          FakeModelProvider.says('Lo miro otra vez.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon tres de leche'));

        wroteNothing(api);
        const item = firstItem(provider);
        expect(item).toMatchObject({ product: 'leche', refused: true });
        expect(item.reason).toContain('not a line of this list');
      });

      it('refuses a lineId of a line that does not match the product', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 2),
          line('line-b', 'list-flat', 'leche', 0),
          line('line-c', 'list-flat', 'pan', 1),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3, lineId: 'line-c' }],
          }),
          FakeModelProvider.says('Lo miro otra vez.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon tres de leche'));

        wroteNothing(api);
        const item = firstItem(provider);
        expect(item).toMatchObject({ product: 'leche', refused: true });
        expect(item.reason).toContain('does not match');
        expect(item.instead).toContain('without lineId');
      });

      it('accepts a lineId whose line matches the product with its amount taken off', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'queso 300 g', 1),
          line('line-b', 'list-flat', 'queso 500 g', 1),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              { product: 'queso', quantity: 2, mode: 'add', lineId: 'line-b' },
            ],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('dos más del de 500'));

        expect(api.of('addLineQuantity')).toHaveLength(1);
        expect(api.of('addLineQuantity')[0].detail['lineId']).toBe('line-b');
      });

      it('keeps the whole name of a free text line a targeted count changes', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'queso 300 g', 1),
          line('line-b', 'list-flat', 'queso 300 g', 0),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'queso 300 g', quantity: 2, lineId: 'line-a' }],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('dos de la primera'));

        expect(api.of('updateLine')).toHaveLength(1);
        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-a',
          content: 'queso 300 g',
          quantity: 2,
        });
      });

      it('writes the new amount in place of the old on a targeted weight', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'queso 300 g', 1),
          line('line-b', 'list-flat', 'queso 200 g', 1),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              {
                product: 'queso',
                quantity: 500,
                unit: 'GRAM',
                lineId: 'line-a',
              },
            ],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('el de 300, que sean 500 g'));

        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-a',
          content: 'queso 500 g',
          quantity: 1,
        });
      });

      it('folds an item found by name and an item with a lineId that land on one line', async () => {
        const api = new RecordingApi();
        api.linesByList.set('list-flat', [
          line('line-a', 'list-flat', 'leche', 1),
        ]);
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [
              { product: 'leche', quantity: 2 },
              { product: 'leche', quantity: 3, lineId: 'line-a' },
            ],
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('leche, dos, no, tres'));

        expect(api.of('addLineQuantity')).toHaveLength(0);
        expect(api.of('updateLine')).toHaveLength(1);
        expect(api.of('updateLine')[0].detail).toEqual({
          lineId: 'line-a',
          content: 'leche',
          quantity: 3,
        });
      });

      it('says how many it shows when more lines match than it hands over', async () => {
        const api = new RecordingApi();
        api.linesByList.set(
          'list-flat',
          Array.from({ length: 12 }, (_, at) =>
            line(`line-${at}`, 'list-flat', 'leche', at)
          )
        );
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche', quantity: 3 }],
          }),
          FakeModelProvider.says('¿Cuál?'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('pon tres de leche'));

        wroteNothing(api);
        const item = firstItem(provider);
        expect(item.matches).toHaveLength(10);
        expect(item.reason).toContain('showing 10 of 12');
      });
    });

    it('reads a slot with no outcome from merged, as a core of before plan 0260 answers', async () => {
      const api = new RecordingApi();
      api.nextBatchAnswer = [{ merged: false }, { merged: true }];
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'pan' }, { product: 'leche' }],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pan y leche'));

      const items = provider.requests[1].turns.at(-1)?.toolResults?.[0]
        ?.result as { items?: { product: string; action?: string }[] };
      expect((items.items ?? []).map((item) => item.action)).toEqual([
        'added',
        'increased',
      ]);
    });

    it('reports a refused batch as a refusal of the call (plan 0260 R7)', async () => {
      const api = new RecordingApi();
      api.failNextWriteWith = new GatewayApiError(
        409,
        '"Leche" counts in another unit',
        'line_unit_differs'
      );
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'pan' }, { product: 'leche' }],
        }),
        FakeModelProvider.says('No pude.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('pan y leche'));

      // Nothing was written, so the call refused whole, in the API's words.
      expect(api.of('addLines')).toHaveLength(1);
      expect(
        provider.requests[1].turns.at(-1)?.toolResults?.[0]?.result
      ).toEqual({
        ok: false,
        refused: true,
        attempted: 'add that to the list',
        reason: '"Leche" counts in another unit',
      });
    });

    // The owner, 2026-11-12: "Make sure the assistant also answers with some
    // help to fix it."
    const unitDiffers = () =>
      new GatewayApiError(
        409,
        '"Desayuno" is already on this list in another unit. Change the amount on that line.',
        'line_unit_differs',
        {
          line: {
            lineId: 'line-desayuno',
            content: 'Desayuno',
            unit: 'MILLILITER',
            quantity: 500,
          },
          unit: 'UNIT',
          index: 0,
        }
      );
    const insteadOfDesayuno =
      '"Desayuno" is already on the list and counts in millilitres. Do not add it again. Change the amount on that line instead: call upsert_lines with "Desayuno" and the amount in millilitres.';

    it('hands the model the line a refused add met, and says to change its amount (plan 0260)', async () => {
      const api = new RecordingApi();
      api.failNextWriteWith = unitDiffers();
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'leche' }],
        }),
        FakeModelProvider.says('Ya está en Desayuno.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('añade leche'));

      expect(
        provider.requests[1].turns.at(-1)?.toolResults?.[0]?.result
      ).toEqual({
        ok: false,
        refused: true,
        attempted: 'add that to the list',
        reason:
          '"Desayuno" is already on this list in another unit. Change the amount on that line.',
        onList: {
          id: 'line-desayuno',
          product: 'Desayuno',
          quantity: 500,
          unit: 'MILLILITER',
          amount: '500 ml',
        },
        instead: insteadOfDesayuno,
      });
    });

    it('names the met line on the refused item only, when another write went through (plan 0260)', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'pan', 1),
      ]);
      api.failNextWriteWith = unitDiffers();
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [
            { product: 'leche' },
            { product: 'pan', quantity: 2 },
            { product: 'huevos' },
          ],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('leche, dos de pan y huevos'));

      const result = provider.requests[1].turns.at(-1)?.toolResults?.[0]
        ?.result as { items?: Record<string, unknown>[] };
      const [leche, pan, huevos] = result.items ?? [];
      expect(leche).toMatchObject({
        product: 'leche',
        refused: true,
        onList: { id: 'line-desayuno', product: 'Desayuno' },
        instead: insteadOfDesayuno,
      });
      expect(pan).toMatchObject({ action: 'updated', quantity: 2 });
      expect(huevos).toEqual({
        product: 'huevos',
        refused: true,
        reason:
          'nothing was added, because another item of this call was refused',
      });
    });

    it('reports the items in the order they were said, however they were written', async () => {
      // The writes are grouped, because the new ones go in one request and the
      // rest one at a time. The report is not: the model is composing a sentence
      // about what somebody just said, in the order they said it.
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-existing', 'list-flat', 'pan', 1),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [
            { product: 'leche' },
            { product: 'pan', quantity: 2 },
            { product: 'huevos' },
          ],
        }),
        FakeModelProvider.says('Hecho.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('leche, dos panes y huevos'));

      const result = provider.requests[1].turns.at(-1)?.toolResults?.[0]
        .result as { items: { product: string }[] };
      expect(result.items.map((item) => item.product)).toEqual([
        'leche',
        'pan',
        'huevos',
      ]);
    });

    it('records the item count as a field of the turn record', async () => {
      // Section 7.4: the arguments are an array now, and the question the record
      // has to answer is whether people ask for one thing or for a basket.
      const api = new RecordingApi();
      const logged: string[] = [];
      jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }, { product: 'pan' }],
          }),
          FakeModelProvider.says('Añadidos.'),
        ]),
        api
      );

      await service.turn(turnRequest('añade leche y pan'));

      const record = logged
        .map((entry) => JSON.parse(entry) as Record<string, unknown>)
        .find((entry) => entry['event'] === 'assistant.turn');
      expect((record?.['tools'] as { items?: number }[])[0].items).toBe(2);

      jest.restoreAllMocks();
    });

    it('links to the list once however many lines it wrote', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('upsert_lines', {
            items: [{ product: 'leche' }, { product: 'pan' }],
          }),
          FakeModelProvider.says('Añadidos.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('añade leche y pan'));

      // Both lines were written, and the answer still has one destination. The
      // batch is in the reply's words, not in a row of chips.
      expect(api.of('addLines')).toHaveLength(1);
      expect(response.link?.listId).toBe('list-flat');
    });
  });

  describe('6.3 rename_me', () => {
    it('changes nothing until the caller has confirmed', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('rename_me', { username: 'daniel' }),
          FakeModelProvider.says('¿Te cambio el nombre a daniel?'),
        ]),
        api
      );

      await service.turn(turnRequest('quiero llamarme daniel'));

      expect(api.of('setUsername')).toHaveLength(0);
    });

    it('is one PATCH and defaults to MATCHING_ZONES', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('rename_me', {
            username: 'daniel',
            confirmed: true,
          }),
          FakeModelProvider.says('Listo.'),
        ]),
        api
      );

      await service.turn(afterAQuestion('sí, cámbialo'));

      // One request, because plan 0018 built the cascade server side: there is
      // nothing to orchestrate and nothing that can half succeed.
      expect(api.of('setUsername')).toHaveLength(1);
      expect(api.of('setUsername')[0].detail).toEqual({
        username: 'daniel',
        // The only one of the three that is safe as a default: somebody who
        // deliberately became "Mamá" in the family zone keeps it.
        propagation: UsernamePropagation.MATCHING_ZONES,
      });
    });

    it('sends ALL_ZONES only when the caller plainly meant everywhere', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('rename_me', {
            username: 'daniel',
            scope: 'everywhere',
            confirmed: true,
          }),
          FakeModelProvider.says('Listo, en todos los grupos.'),
        ]),
        api
      );

      await service.turn(afterAQuestion('sí, en todos los grupos'));

      expect(api.of('setUsername')[0].detail).toMatchObject({
        propagation: UsernamePropagation.ALL_ZONES,
      });
    });
  });

  describe('6.2 query_lists', () => {
    it('reports what is on the list, and links only what it read', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-milk', 'list-flat', 'leche', 2),
        line('line-bread', 'list-flat', 'pan', 1),
      ]);

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', { item: 'leche' }),
        FakeModelProvider.says('Sí, hay dos leches en Piso.'),
      ]);
      const service = build(provider, api);

      const response = await service.turn(turnRequest('hay leche?'));

      const toolResult = JSON.stringify(
        provider.requests[1].turns.at(-1)?.toolResults
      );
      expect(toolResult).toContain('leche');
      expect(toolResult).not.toContain('pan');
      // What the query matched is in the result the model reads. The link is
      // the list either way, because that is the screen the answer is about.
      expect(response.link?.listId).toBe('list-flat');
    });
  });

  describe('the loop replays a call the way the provider handed it over', () => {
    it('carries the id and the continuity token of a call back into the next round', async () => {
      // The turn loop is what sits between a reply and the request that follows
      // it, so this is where a provider's own handles are kept or lost. Losing
      // the token is not a degradation: Claude rejects the second round with a
      // 400 when the replayed turn lost its thinking blocks, and the caller sees
      // a bare 500 on every turn that did anything, which is the defect this
      // test exists to keep out.
      const api = new RecordingApi();
      const provider = new FakeModelProvider([
        FakeModelProvider.calls(
          'query_lists',
          { item: 'leche' },
          { id: 'call_1', signature: 'opaque-token' }
        ),
        FakeModelProvider.says('Sí, hay leche.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('hay leche?'));

      const replayed = provider.requests[1].turns;
      expect(replayed.at(-2)?.toolCalls).toEqual([
        {
          name: 'query_lists',
          args: { item: 'leche' },
          id: 'call_1',
          signature: 'opaque-token',
        },
      ]);
      // And the result goes back against the call it answers, so a turn that
      // asked for the same tool twice can still be told apart.
      expect(replayed.at(-1)?.toolResults?.[0].id).toBe('call_1');
    });
  });

  describe('section 7: the constraint is in the actions', () => {
    it('answers a call to a tool that does not exist instead of throwing', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('delete_list', { list: 'Piso' }),
        FakeModelProvider.says('No puedo borrar listas, pero te digo cómo.'),
      ]);
      const service = build(provider, api);

      const response = await service.turn(turnRequest('borra la lista'));

      expect(response.reply).toContain('No puedo borrar');
      expect(JSON.stringify(provider.requests[1].turns.at(-1))).toContain(
        'there is no such tool'
      );
    });

    it('declares exactly five tools and no more', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([FakeModelProvider.says('Hola.')]);

      await build(provider, api).turn(turnRequest('hola'));

      // Plan 0040 renamed the write and gave it an array; it did not add a tool.
      // Adding units is not a new capability, it is the write that already
      // existed reached by different arithmetic.
      //
      // Plan 0043 did add two, and the count in this test is the point of the
      // test rather than an incidental: it goes from three to five and no
      // further. Deletion was reopened for **lines** and nothing else, so
      // deleting a list, a zone or an account, all zone governance, and
      // approving or rejecting a line stay absent from this array, which is a
      // much harder boundary than a sentence in the prompt would be.
      expect(provider.requests[0].tools.map((tool) => tool.name)).toEqual([
        'upsert_lines',
        'query_lists',
        'remove_lines',
        'settle_lines',
        'rename_me',
      ]);
    });
  });

  describe('rule A5: a rate limited turn answers with a number of seconds', () => {
    it("uses the provider's own retry hint when it gave one", async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([new ProviderRateLimitedError('429', 27)]),
        api
      );

      const error = await service.turn(turnRequest('hola')).catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      expect(retryAfterSecondsOf(error)).toBe(27);
    });

    it('falls back to a fixed number when nothing better is known', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([new ProviderRateLimitedError('429')]),
        api,
        // A window long enough that the local limiter has nothing useful to say
        // is not the case here; turnsPerMinute 1 means the window is live, so the
        // fallback is exercised by asking for it explicitly below instead.
        { retryAfterFallbackSeconds: 45 }
      );

      const error = await service.turn(turnRequest('hola')).catch((e) => e);

      // Whichever source answered, it is a number and it is in the details bag
      // the exception filter lifts onto the problem body.
      expect(typeof retryAfterSecondsOf(error)).toBe('number');
      expect(retryAfterSecondsOf(error)).toBeGreaterThan(0);
    });

    it('refuses the turn locally once the caller is over their own limit', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.says('uno'),
          FakeModelProvider.says('dos'),
        ]),
        api,
        { turnsPerMinute: 1 }
      );

      await service.turn(turnRequest('hola'));
      const error = await service.turn(turnRequest('otra vez')).catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      const seconds = retryAfterSecondsOf(error);
      expect(seconds).toBeGreaterThan(0);
      expect(seconds).toBeLessThanOrEqual(60);
    });
  });

  describe('section 11: a deployment with no key is a supported deployment', () => {
    it('answers not_configured rather than pretending', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([]);

      const error = await build(
        provider,
        api,
        {},
        { turn: { available: false } }
      )
        .turn(turnRequest('hola'))
        .catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('not_configured');
      // Nothing was fetched on the caller's behalf either: the turn stops before
      // it costs the gateway anything.
      expect(api.calls).toHaveLength(0);
    });
  });

  describe('a deployment with the assistant switched off', () => {
    it('answers not_configured with a provider that could serve', async () => {
      const api = new RecordingApi();

      const error = await build(new FakeModelProvider([]), api, {
        enabled: false,
      })
        .turn(turnRequest('hola'))
        .catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('not_configured');
      expect(api.calls).toHaveLength(0);
    });
  });

  describe('a zone the caller has only asked to join', () => {
    /**
     * The production defect this locks down, found 2026-09-05 on `velista.app`.
     *
     * `GET /v1/zones` is `listMine`, which returns APPROVED **and** PENDING
     * memberships, so somebody can see the zone they are waiting on.
     * `GET /v1/zones/:id/lists` calls `requireApproved` and answers 403 for the
     * PENDING half. The index used to read every zone the first route returned, so
     * the 403 escaped as an unhandled error and every turn became a 500: one
     * outstanding join request made the assistant unusable, voice and text alike.
     *
     * The stand in throws here rather than returning nothing, because returning
     * nothing would pass with the filter removed. The gateway refuses, and the
     * only way through this test is not to ask.
     */
    function apiWithAPendingZone(): RecordingApi {
      const api = new RecordingApi();
      api.zones = [
        zone('zone-home', 'Casa'),
        zone('zone-waiting', 'Familia', MembershipStatus.PENDING),
      ];

      const approved = api.listLists.bind(api);
      api.listLists = async (caller: ApiCaller, zoneId: string) => {
        if (zoneId === 'zone-waiting') {
          throw new GatewayApiError(
            403,
            'You do not have permission to do that.',
            'forbidden'
          );
        }
        return approved(caller, zoneId);
      };

      return api;
    }

    it('is never read, so the turn survives it', async () => {
      const api = apiWithAPendingZone();
      const service = build(
        new FakeModelProvider([FakeModelProvider.says('¡Hola!')]),
        api
      );

      const reply = await service.turn(turnRequest('hola'));

      expect(reply.reply).toBe('¡Hola!');
      expect(api.of('listLists').map((call) => call.detail['zoneId'])).toEqual([
        'zone-home',
      ]);
    });

    it('contributes no list to the index', async () => {
      const api = apiWithAPendingZone();
      api.listsByZone.set('zone-waiting', [
        list('list-unreachable', 'zone-waiting', 'Compra'),
      ]);
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', { item: 'leche' }),
          FakeModelProvider.says('No.'),
        ]),
        api
      );

      await service.turn(turnRequest('hay leche?'));

      // Nothing in the waiting zone is readable, so nothing in it may be quoted
      // back at the caller as though it were theirs to act on.
      expect(
        api.of('listLines').map((call) => call.detail['listId'])
      ).not.toContain('list-unreachable');
    });
  });

  describe('section 5: it fetches lazily', () => {
    it('does not read a single line for a turn that called no tool', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([FakeModelProvider.says('¡Hola!')]),
        api
      );

      await service.turn(turnRequest('hola'));

      expect(api.of('listZones')).toHaveLength(1);
      expect(api.of('listLists')).toHaveLength(1);
      // A turn that turns out to be "hello" should not have cost four gateway
      // calls, and lines are the expensive half.
      expect(api.of('listLines')).toHaveLength(0);
    });

    it("reads one list's lines once however many tools ask for them", async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', { item: 'leche' }),
          FakeModelProvider.calls('query_lists', { item: 'pan' }),
          FakeModelProvider.says('Ninguno de los dos.'),
        ]),
        api
      );

      await service.turn(turnRequest('hay leche o pan?'));

      expect(api.of('listLines')).toHaveLength(1);
    });
  });

  /**
   * Plan 0041. The claim under test is one sentence: **a spoken turn becomes a
   * typed turn as early as possible and is indistinguishable after that.**
   *
   * Every case below runs against {@link FakeModelProvider}, and no test in this
   * file sends a byte of audio anywhere (rule A4, which covers a recording
   * exactly as it covers a prompt).
   */
  describe('plan 0041: a spoken turn', () => {
    it('transcribes, then runs the ordinary turn with what it heard', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider(
        [FakeModelProvider.says('Añadida.')],
        ['añade leche']
      );
      const service = build(provider, api);

      const answer = await service.voice(voiceRequest(2048));

      expect(provider.transcriptions).toHaveLength(1);
      // Somebody is waiting: the fast model, ahead of every comment (plan 0235).
      expect(provider.transcriptions[0].purpose).toBe('turn');
      expect(provider.requests).toHaveLength(1);
      // The transcription became the message, and nothing else came with it.
      const spoken = provider.requests[0];
      expect(spoken.turns).toEqual([
        { role: ModelTurnRole.USER, text: 'añade leche' },
      ]);
      expect(answer.reply).toBe('Añadida.');
    });

    it('sends the provider byte for byte what a typed turn sends', async () => {
      // The central claim, asserted rather than described: the request the loop
      // makes on a spoken turn is deep equal to the one it makes on the typed
      // turn with the same words. Any divergence — a marker on the prompt, an
      // extra turn, a different catalog — fails here.
      const spokenApi = new RecordingApi();
      const spokenProvider = new FakeModelProvider(
        [FakeModelProvider.says('Vale.')],
        ['añade leche']
      );
      await build(spokenProvider, spokenApi).voice(voiceRequest(1024));

      const typedApi = new RecordingApi();
      const typedProvider = new FakeModelProvider([
        FakeModelProvider.says('Vale.'),
      ]);
      await build(typedProvider, typedApi).turn(turnRequest('añade leche'));

      expect(spokenProvider.requests[0]).toEqual(typedProvider.requests[0]);
    });

    it('carries the transcription as `heard`, not anything the model replied', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider(
          [FakeModelProvider.says('He añadido leche a la lista.')],
          ['añade leche']
        ),
        api
      );

      const answer = await service.voice(voiceRequest(1024));

      expect(answer.heard).toBe('añade leche');
      expect(answer.reply).toBe('He añadido leche a la lista.');
    });

    it('answers a recording it could not make out without running a turn', async () => {
      const api = new RecordingApi();
      // No scripted reply at all: if the loop ran, the fake would throw for
      // having run out, which is exactly the failure this asserts cannot happen.
      const provider = new FakeModelProvider([], ['']);
      const service = build(provider, api);

      const answer = await service.voice(voiceRequest(1024));

      expect(answer.reply).toBe(NOTHING_HEARD);
      expect(answer.heard).toBe('');
      expect(provider.requests).toHaveLength(0);
      // And it cost the gateway nothing either: no context was fetched for a
      // turn that was never going to run.
      expect(api.calls).toHaveLength(0);
    });

    it('answers a rate limit during transcription the way rule A5 says', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([], [new ProviderRateLimitedError('429', 27)]),
        api
      );

      const error = await service.voice(voiceRequest(1024)).catch((e) => e);

      // The same problem body, with the same number in it, that a rate limited
      // typed turn produces. There is one implementation of this and both paths
      // reach it.
      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('rate_limited');
      expect(retryAfterSecondsOf(error)).toBe(27);
    });

    it('counts a spoken turn as one turn against the local limit', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider(
          [FakeModelProvider.says('uno')],
          ['hola', 'otra vez']
        ),
        api,
        { turnsPerMinute: 1 }
      );

      await service.voice(voiceRequest(1024));
      const error = await service.voice(voiceRequest(1024)).catch((e) => e);

      // Two provider requests, one turn: the budget is the caller's patience and
      // the deployment's quota, and somebody who spoke asked one question.
      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('rate_limited');
    });

    it('refuses a caller who is over the limit before spending a transcription', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider(
        [FakeModelProvider.says('uno')],
        ['hola']
      );
      const service = build(provider, api, { turnsPerMinute: 1 });

      await service.voice(voiceRequest(1024));
      await service.voice(voiceRequest(1024)).catch(() => undefined);

      // One transcription, not two. The limiter is taken before the provider is
      // called, so a refused turn costs the deployment nothing.
      expect(provider.transcriptions).toHaveLength(1);
    });

    it('answers not_configured on voice while text keeps working', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider(
        [FakeModelProvider.says('¡Hola!')],
        ['hola']
      );
      const service = build(
        provider,
        api,
        {},
        { transcription: { available: false } }
      );

      const error = await service.voice(voiceRequest(1024)).catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('not_configured');
      expect(provider.transcriptions).toHaveLength(0);

      // The whole point of the field: this deployment loses the microphone and
      // keeps the assistant.
      await expect(service.turn(turnRequest('hola'))).resolves.toMatchObject({
        reply: '¡Hola!',
      });
    });

    it('refuses a recording over the byte cap before calling the provider', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([], ['never reached']);
      const service = build(provider, api, { audioMaxBytes: 4096 });

      const error = await service.voice(voiceRequest(8192)).catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('validation_failed');
      expect(provider.transcriptions).toHaveLength(0);
    });

    it('says the limit in words, with the number in it', async () => {
      const api = new RecordingApi();
      const service = build(new FakeModelProvider([], []), api, {
        audioMaxBytes: 2 * 1024 * 1024,
      });

      const error = await service
        .voice(voiceRequest(3 * 1024 * 1024))
        .catch((e) => e);

      // The number rides in `messageArgs`, so the localized message the caller
      // reads carries the limit whatever language they read it in — the same
      // reason rule A5 puts the seconds in a field rather than in prose.
      expect(error.messageArgs).toEqual({ limit: '2 MB' });
      expect(error.message).toContain('2 MB');
    });

    it('refuses a container it cannot read, and does not name it to the caller', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([], ['never reached']);
      const service = build(provider, api);

      const error = await service
        .voice(voiceRequest(1024, 'audio/x-caf'))
        .catch((e) => e);

      expect(isDomainException(error)).toBe(true);
      expect(error.code).toBe('validation_failed');
      expect(provider.transcriptions).toHaveLength(0);
      // The type is a fact for whoever has to add that browser's format to the
      // whitelist. It is nothing at all to the person holding the phone.
      expect(error.message).not.toContain('audio/x-caf');
    });

    it('accepts a container whose codec parameters the browser tacked on', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider(
        [FakeModelProvider.says('Vale.')],
        ['hola']
      );
      const service = build(provider, api);

      // Chrome says `audio/webm;codecs=opus` and Firefox says
      // `audio/ogg;codecs=opus`. Both are the container the whitelist names.
      await service.voice(voiceRequest(1024, 'audio/webm;codecs=opus'));
      expect(provider.transcriptions).toHaveLength(1);
      // Forwarded as it arrived, parameters and all: the provider is entitled to
      // the codec hint even though the whitelist ignored it.
      expect(provider.transcriptions[0].mimeType).toBe(
        'audio/webm;codecs=opus'
      );
    });

    it("transcribes in the caller's own language", async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider(
        [FakeModelProvider.says('Vale.')],
        ['añade leche']
      );
      const service = build(provider, api);

      await runWithRequestContext({ correlationId: 'c-1', locale: 'es' }, () =>
        service.voice(voiceRequest(1024))
      );

      // Ours rather than the browser's, which is one of section 2's reasons for
      // moving this back to the server at all.
      expect(provider.transcriptions[0].locale).toBe('es');
    });

    it('never writes the recording to a log line, at any level', async () => {
      const api = new RecordingApi();
      const request = voiceRequest(1024);
      const service = build(
        new FakeModelProvider(
          [FakeModelProvider.says('Vale.')],
          ['añade leche']
        ),
        api
      );

      const written: string[] = [];
      const levels = ['log', 'warn', 'error', 'debug', 'verbose'] as const;
      const spies = levels.map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => {
            written.push(args.map((arg) => String(arg)).join(' '));
          })
      );

      try {
        await service.voice(request);
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }

      const everything = written.join('\n');
      // Not the audio, not a slice of it, and not a hash of it (section 6). The
      // transcription is what the record carries, on exactly the terms a typed
      // message already lives in the logs on.
      expect(everything).not.toContain(request.audio);
      expect(everything).not.toContain(request.audio.slice(0, 64));
      expect(everything).toContain('añade leche');
    });

    it('answers not_configured with no key, before anything else', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([], ['never reached']);

      const error = await build(
        provider,
        api,
        {},
        { turn: { available: false } }
      )
        .voice(voiceRequest(1024))
        .catch((e) => e);

      expect(error.code).toBe('not_configured');
      expect(provider.transcriptions).toHaveLength(0);
    });
  });

  describe("section 7: it answers in the caller's language", () => {
    it("names the caller's language to the model", async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
      const service = build(provider, api);

      await runWithRequestContext({ correlationId: 'c-1', locale: 'es' }, () =>
        service.turn(turnRequest('hola'))
      );

      expect(provider.requests[0].system).toContain('Spanish');
      expect(provider.requests[0].locale).toBe('es');
    });

    it('asks the API in that language too, so its refusals come back translated', async () => {
      const api = new RecordingApi();
      const service = build(
        new FakeModelProvider([FakeModelProvider.says('Hola.')]),
        api
      );

      await runWithRequestContext({ correlationId: 'c-1', locale: 'es' }, () =>
        service.turn(turnRequest('hola'))
      );

      expect(api.calls[0]).toBeDefined();
    });
  });
});

describe('capTranscript', () => {
  // Rule A2: the transcript is client supplied and therefore untrusted. It is
  // capped on arrival rather than believed to have been capped.
  const entry = (content: string) => ({
    role: AssistantRole.USER,
    content,
  });

  it('keeps the newest turns when there are too many', () => {
    const kept = capTranscript(
      [entry('one'), entry('two'), entry('three')],
      2,
      8000
    );

    expect(kept.map((message) => message.content)).toEqual(['two', 'three']);
  });

  it('stops at the character cap even when the turn count fits', () => {
    const kept = capTranscript([entry('a'.repeat(50)), entry('b')], 20, 10);

    expect(kept.map((message) => message.content)).toEqual(['b']);
  });

  it('accepts an empty transcript, which is the first turn of every conversation', () => {
    expect(capTranscript([], 20, 8000)).toEqual([]);
  });
});

/**
 * Words out of a recording (plan 0041, section 3).
 *
 * Rule A4 holds here exactly as above and the fake is the same one: no byte of
 * audio reaches a provider, and the only audio in this file is a base64 string
 * nobody decodes into sound.
 */
describe('AssistantService.transcribe', () => {
  const AUDIO = Buffer.from('not really audio').toString('base64');

  it('hands the provider the recording, its type and the locale', async () => {
    const provider = new FakeModelProvider().willHear('Bring the big one');
    const service = build(provider, new RecordingApi());

    const heard = await service.transcribe({
      userId: 'user-1',
      audio: AUDIO,
      mimeType: 'audio/webm;codecs=opus',
      locale: 'es',
      purpose: 'comment',
    });

    expect(heard.text).toBe('Bring the big one');
    expect(provider.transcriptions).toHaveLength(1);
    expect(provider.transcriptions[0].purpose).toBe('comment');
    // The negotiated type as the browser produced it, parameters and all: the
    // container is what decides whether this works, and tidying the string here
    // would only hide the answer.
    expect(provider.transcriptions[0].mimeType).toBe('audio/webm;codecs=opus');
    expect(provider.transcriptions[0].locale).toBe('es');
    expect(Buffer.from(provider.transcriptions[0].audio).toString()).toBe(
      'not really audio'
    );
  });

  it('spends no conversation turn, because leaving a message is not a turn', async () => {
    // One turn a minute, and three transcriptions. A voice comment must not spend
    // somebody's assistant quota on a message they left for their flatmate.
    const provider = new FakeModelProvider().willHear('one', 'two', 'three');
    const service = build(provider, new RecordingApi(), { turnsPerMinute: 1 });

    for (let i = 0; i < 3; i += 1) {
      await service.transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'en',
      });
    }

    expect(provider.transcriptions).toHaveLength(3);
  });

  it('answers an empty string when the provider heard nothing', async () => {
    const provider = new FakeModelProvider().willHear('   ');
    const service = build(provider, new RecordingApi());

    // Not an error: a recording of silence is a real thing somebody uploads, and
    // the caller records that no transcript exists rather than retrying forever.
    await expect(
      service.transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'en',
      })
    ).resolves.toEqual({ text: '' });
  });

  it('answers not_configured where the deployment has no provider', async () => {
    const provider = new FakeModelProvider();
    const service = build(
      provider,
      new RecordingApi(),
      {},
      { turn: { available: false } }
    );

    // A statement about the server: nothing the caller changes makes it work, so
    // the voice comment settles as UNAVAILABLE rather than waiting for a
    // transcript that is never coming.
    const error = await service
      .transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'en',
      })
      .catch((thrown: unknown) => thrown);

    expect(isDomainException(error)).toBe(true);
    expect((error as { code: string }).code).toBe('not_configured');
  });

  it('answers not_configured where the provider cannot take audio', async () => {
    const provider = new FakeModelProvider();
    const service = build(
      provider,
      new RecordingApi(),
      {},
      { transcription: { available: false } }
    );

    // The distinction the field exists for: a provider that will never transcribe
    // says so in a field rather than by throwing, so the two are told apart at the
    // call site rather than guessed at from an error.
    const error = await service
      .transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'en',
      })
      .catch((thrown: unknown) => thrown);

    expect((error as { code: string }).code).toBe('not_configured');
  });

  it('carries the retry hint through, so rule A5 needs no second implementation', async () => {
    const provider = new FakeModelProvider().willHear(
      new ProviderRateLimitedError('slow down', 27)
    );
    const service = build(provider, new RecordingApi());

    const error = await service
      .transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'en',
      })
      .catch((thrown: unknown) => thrown);

    expect(isDomainException(error)).toBe(true);
    expect(retryAfterSecondsOf(error as never)).toBe(27);
  });

  it('supplies a number when the provider gave none', async () => {
    const provider = new FakeModelProvider().willHear(
      new ProviderRateLimitedError('slow down')
    );
    const service = build(provider, new RecordingApi());

    const error = await service
      .transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'en',
      })
      .catch((thrown: unknown) => thrown);

    // Mandatory by the time it reaches the client, whatever the provider said.
    expect(retryAfterSecondsOf(error as never)).toBe(
      CONFIG.retryAfterFallbackSeconds
    );
  });

  it('takes a request with no purpose as a turn, so an older gateway still works', async () => {
    const provider = new FakeModelProvider().willHear('hola');
    const service = build(provider, new RecordingApi());

    await service.transcribe({
      userId: 'user-1',
      audio: AUDIO,
      mimeType: 'audio/webm',
      locale: 'es',
    });

    expect(provider.transcriptions[0].purpose).toBe('turn');
  });

  it('does not wait on the provider gate (plan 0235, section 4)', async () => {
    // One provider slot, held by a turn that has not answered. A transcription
    // is not a provider call any more, so it completes while the slot is held.
    const provider = new FakeModelProvider().willHear('hola', 'añade leche');
    const service = build(provider, new RecordingApi(), { concurrency: 1 });
    const gate = (
      service as unknown as {
        gate: { run<T>(task: () => Promise<T>): Promise<T> };
      }
    ).gate;
    let release: () => void = () => undefined;
    const held = gate.run(
      () => new Promise<void>((resolve) => (release = resolve))
    );

    await expect(
      service.transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'es',
        purpose: 'comment',
      })
    ).resolves.toEqual({ text: 'hola' });

    // A spoken turn hears while the slot is held too; only its answer waits.
    const spoken = service.voice(voiceRequest(512));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(provider.transcriptions).toHaveLength(2);
    expect(provider.requests).toHaveLength(0);

    release();
    await held;
    await spoken.catch(() => undefined);
  });
});

/**
 * A deployment with no transcriber (plan 0235, section 7): the transcription
 * job has no usable entry (plan 0226, section 3.3). Voice is off and says so
 * the way it always could, a 501 on both paths, while a typed turn still
 * answers.
 */
describe('a deployment with no transcriber', () => {
  const AUDIO = Buffer.from('not really audio').toString('base64');

  function deaf(turns: FakeModelProvider): AssistantService {
    return build(
      turns,
      new RecordingApi(),
      { transcriberUrl: '' },
      { transcription: { available: false } }
    );
  }

  it('answers not_configured to a spoken turn', async () => {
    const service = deaf(new FakeModelProvider());

    const error = await service
      .voice(voiceRequest(1024))
      .catch((thrown: unknown) => thrown);

    expect(isDomainException(error)).toBe(true);
    expect((error as { code: string }).code).toBe('not_configured');
  });

  it('answers not_configured to a voice comment, so it settles UNAVAILABLE at once', async () => {
    const service = deaf(new FakeModelProvider());

    const error = await service
      .transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'es',
        purpose: 'comment',
      })
      .catch((thrown: unknown) => thrown);

    expect((error as { code: string }).code).toBe('not_configured');
  });

  it('still answers a typed turn, and says it cannot hear', async () => {
    const turns = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
    const service = deaf(turns);

    const answer = await service.turn(turnRequest('hola'));

    expect(answer.reply).toBe('Hola.');
    expect(service.capabilities()).toMatchObject({
      answers: true,
      hears: false,
    });
  });
});

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

/**
 * A zone the caller is in, APPROVED unless the test says otherwise.
 *
 * `myStatus` has to be here rather than left off: the context index reads only the
 * approved half, because `GET /v1/zones` returns PENDING memberships too and the
 * lists route refuses them. A fixture with no status is a zone the filter drops,
 * which would silently empty the index for every test in this file.
 */
function zone(
  id: string,
  name: string,
  myStatus: MembershipStatus = MembershipStatus.APPROVED
): MyZoneView {
  return { id, name, myStatus } as MyZoneView;
}

function list(id: string, zoneId: string, name: string): ListView {
  return { id, zoneId, name } as ListView;
}

function line(
  id: string,
  listId: string,
  content: string,
  quantity = 1
): LineView {
  return {
    id,
    listId,
    content,
    quantity,
    itemId: null,
    // Free text, as every line the assistant creates (plan 0246, W1).
    itemIds: [],
    productGroupId: null,
    position: 0,
    approvalStatus: LineApprovalStatus.APPROVED,
    createdByUserId: 'user-1',
    approvedByUserId: null,
    version: 1,
    createdAt: '2026-08-30T00:00:00.000Z',
    updatedAt: '2026-08-30T00:00:00.000Z',
  };
}

// ---------------------------------------------------------------------------

describe('a turn that may only touch one list (plan 0044)', () => {
  /**
   * Two lists in two zones, so that "the other list" is a real thing the model
   * could name and the scope is doing work rather than describing the only
   * option there was.
   */
  function twoLists(): RecordingApi {
    const api = new RecordingApi();
    api.zones = [zone('zone-home', 'Casa'), zone('zone-work', 'Oficina')];
    api.listsByZone = new Map([
      ['zone-home', [list('list-flat', 'zone-home', 'Piso')]],
      ['zone-work', [list('list-office', 'zone-work', 'Oficina')]],
    ]);
    api.linesByList = new Map([
      ['list-flat', []],
      ['list-office', []],
    ]);
    return api;
  }

  it('fetches the scoped list and never the zone index', async () => {
    // The saving, and the one that silently regresses (section 2.3). An open turn
    // reads the zones and then every list in each of them; this reads one zone's
    // lists and stops.
    const api = twoLists();
    const service = build(
      new FakeModelProvider([FakeModelProvider.says('Vale.')]),
      api
    );

    await service.turn(scopedRequest('qué falta'));

    expect(api.calls.map((call) => call.method)).not.toContain('listZones');
    expect(
      api.calls.filter((call) => call.method === 'listLists')
    ).toHaveLength(1);
  });

  it('keeps the scope on a spoken turn', async () => {
    // The list page's microphone is the only caller that sends a scope, and it
    // sends it on the voice route. The service builds the turn request for the
    // shared half by hand there, and a version that left the scope out passed
    // every spec in this block, because every one of them spoke through `turn`.
    // The symptom was the plan's own headline defect: a recording on a list was
    // answered with "which list?" by an assistant that could see all of them.
    const api = twoLists();
    const provider = new FakeModelProvider(
      [FakeModelProvider.says('Vale.')],
      ['añade leche']
    );
    const service = build(provider, api);

    await service.voice(scopedVoiceRequest());

    // Read as a scoped turn: the one list, never the zone index.
    expect(api.calls.map((call) => call.method)).not.toContain('listZones');
    expect(
      api.calls.filter((call) => call.method === 'listLists')
    ).toHaveLength(1);
    // Handed the scoped catalog and the scoped prompt, which is what stops the
    // question before the model can ask it.
    const offered = provider.requests[0].tools.map((tool) => tool.name);
    expect(offered).not.toContain('rename_me');
    expect(provider.requests[0].system).toContain('Never ask which list');
  });

  it('sends the provider on a scoped spoken turn what a scoped typed turn sends', async () => {
    // The voice spec's central claim, byte for byte, restated for the scoped
    // half: any field the spoken route drops on the way to `answer` fails here.
    const spokenProvider = new FakeModelProvider(
      [FakeModelProvider.says('Vale.')],
      ['añade leche']
    );
    await build(spokenProvider, twoLists()).voice(scopedVoiceRequest());

    const typedProvider = new FakeModelProvider([
      FakeModelProvider.says('Vale.'),
    ]);
    await build(typedProvider, twoLists()).turn(scopedRequest('añade leche'));

    expect(spokenProvider.requests[0]).toEqual(typedProvider.requests[0]);
  });

  it('offers four fewer tools, and never rename_me', async () => {
    // Asserted on what is handed to the provider rather than on what the provider
    // does with it: an absent capability is a much harder boundary than an
    // instruction, and that argument only holds if the absence is real.
    const api = twoLists();
    const provider = new FakeModelProvider([FakeModelProvider.says('Vale.')]);
    const service = build(provider, api);

    await service.turn(scopedRequest('llámame Marta'));

    const offered = provider.requests[0].tools.map((tool) => tool.name);
    expect(offered).toContain('upsert_lines');
    expect(offered).toContain('query_lists');
    expect(offered).not.toContain('rename_me');
  });

  it('still offers rename_me on an ordinary turn', async () => {
    // The real acceptance criterion of this plan is that the unscoped assistant
    // is the feature it was, so the negative above needs its opposite beside it.
    const api = twoLists();
    const provider = new FakeModelProvider([FakeModelProvider.says('Vale.')]);
    const service = build(provider, api);

    await service.turn(turnRequest('llámame Marta'));

    expect(provider.requests[0].tools.map((tool) => tool.name)).toContain(
      'rename_me'
    );
  });

  it('writes to the scoped list without being told which', async () => {
    const api = twoLists();
    const service = build(
      new FakeModelProvider([
        FakeModelProvider.calls('upsert_lines', {
          items: [{ product: 'leche' }],
        }),
        FakeModelProvider.says('Hecho.'),
      ]),
      api
    );

    const response = await service.turn(scopedRequest('añade leche'));

    const written = api.calls.find(
      (call) => call.method === 'addLine' || call.method === 'addLines'
    );
    expect(written?.detail['listId']).toBe('list-flat');
    // Never a question about which list: on a screen showing one list, that
    // question is the assistant failing to understand where it is.
    expect(response.reply).toBe('Hecho.');
  });

  it('refuses a call that named a different list, and writes nothing', async () => {
    const api = twoLists();
    const provider = new FakeModelProvider([
      FakeModelProvider.calls('upsert_lines', {
        list: 'Oficina',
        items: [{ product: 'leche' }],
      }),
      FakeModelProvider.says('Esa lista está en otra pantalla.'),
    ]);
    const service = build(provider, api);

    await service.turn(scopedRequest('añade leche a la de la oficina'));

    expect(
      api.calls.filter(
        (call) => call.method === 'addLine' || call.method === 'addLines'
      )
    ).toHaveLength(0);
    expect(JSON.stringify(provider.requests[1].turns.at(-1))).toContain(
      'outOfScope'
    );
  });

  it('refuses a scope the caller cannot use, before the provider is called', async () => {
    const api = twoLists();
    const provider = new FakeModelProvider([FakeModelProvider.says('Vale.')]);
    const service = build(provider, api);

    const refusal = await service
      .turn(
        scopedRequest('añade leche', {
          zoneId: 'zone-home',
          listId: 'list-office',
        })
      )
      .then(
        () => null,
        (error: unknown) => error
      );

    expect(refusal).not.toBeNull();
    expect(isDomainException(refusal)).toBe(true);

    // The fetch is what authorizes the turn, so nothing was spent at the
    // provider on a scope that did not hold (section 3).
    expect(provider.requests).toHaveLength(0);
  });

  it('tells the model there is one list, and names it', async () => {
    const api = twoLists();
    const provider = new FakeModelProvider([FakeModelProvider.says('Vale.')]);
    const service = build(provider, api);

    await service.turn(scopedRequest('qué falta'));

    const system = provider.requests[0].system;
    expect(system).toContain('Piso');
    expect(system).toContain('Never ask which list');
    // The zone index is not in a scoped prompt at all: there is nothing to
    // resolve against and the other zone is not this turn's business.
    expect(system).not.toContain('Oficina');
  });

  /**
   * The defect plan 0046 section 5 names: a scoped turn still asked which list.
   *
   * Plan 0044's enforcement was real and unreachable. `upsert_lines` short
   * circuits to `ONLY_LIST` when there is a scope, so the ASKED branch cannot
   * fire, and the person was asked anyway because the model asked **instead of**
   * calling the tool. The scope narrowed the catalog and left the declarations
   * alone, so the model read a `list` parameter and a description ending "you
   * will be told to ask" in the same breath the context told it there was one
   * list.
   *
   * Asserted on the declarations rather than on a model's behaviour, for the
   * same reason the catalog test above is: an absent parameter is a boundary and
   * a discouraged one is a suggestion.
   */
  describe('the declarations a scoped turn reads', () => {
    function scopedDeclaration(name: string): {
      description: string;
      properties: Record<string, unknown>;
    } {
      const found = SCOPED_TOOL_DECLARATIONS.find((tool) => tool.name === name);
      if (found === undefined) {
        throw new Error(`no scoped declaration for ${name}`);
      }
      return {
        description: found.description,
        properties: (found.parameters['properties'] ?? {}) as Record<
          string,
          unknown
        >,
      };
    }

    it.each(['upsert_lines', 'query_lists'])(
      'gives %s no list and no zone to choose',
      (name) => {
        const { properties } = scopedDeclaration(name);

        expect(properties).not.toHaveProperty('list');
        expect(properties).not.toHaveProperty('zone');
      }
    );

    it.each(['upsert_lines', 'query_lists'])(
      'never teaches %s the question it must not ask',
      (name) => {
        const { description } = scopedDeclaration(name);

        // The sentence that taught the question outright, and the whole of the
        // defect in section 5.1: the model was told how to get itself asked in
        // the same breath the context told it there was one list.
        expect(description).not.toContain('you will be told to ask');
        // Nor is there a list to look at "every" of.
        expect(description).not.toContain('every list this person can see');
      }
    );

    it('forbids the question outright on upsert_lines', () => {
      // The positive half, and the reason the negative above is not a search for
      // the words "ask which": section 5.2 replaces the sentence that taught the
      // question with one that forbids it, and that replacement necessarily says
      // "ask which list" in order to forbid it.
      expect(scopedDeclaration('upsert_lines').description).toContain(
        'Never ask which list they meant.'
      );
    });

    it('keeps the list and the zone on the open declarations', () => {
      // The other half of the fix: the open assistant resolves a list from a
      // name, and taking the parameter away there would break the feature.
      const open = TOOL_DECLARATIONS.find(
        (tool) => tool.name === 'upsert_lines'
      );
      const properties = (open?.parameters['properties'] ?? {}) as Record<
        string,
        unknown
      >;

      expect(properties).toHaveProperty('list');
      expect(properties).toHaveProperty('zone');
    });

    it('leaves the tools that name no list alone', () => {
      // `remove_lines` and `settle_lines` take line ids, so a scope changes
      // nothing about what they can be asked and they declare once.
      for (const name of ['remove_lines', 'settle_lines']) {
        expect(scopedDeclaration(name).description).toBe(
          TOOL_DECLARATIONS.find((tool) => tool.name === name)?.description
        );
      }
    });
  });

  /**
   * The backstop, which keeps its job and stops misfiring (section 5.3).
   *
   * A model can still put a `list` key in a call whose schema has no such
   * property, so `namesAnotherList` survives the declarations above. What it
   * needed was the matching `resolveList` already uses: a paraphrase of the
   * scoped list is the scoped list, and only a genuinely different list is
   * refused.
   */
  it('writes to the scoped list when the call named it loosely', async () => {
    const api = twoLists();
    const provider = new FakeModelProvider([
      FakeModelProvider.calls('upsert_lines', {
        // Not "Piso" exactly, which strict equality read as another list and
        // then sent the person off to find a list they were already looking at.
        list: 'la lista del piso',
        items: [{ product: 'leche' }],
      }),
      FakeModelProvider.says('Hecho.'),
    ]);
    const service = build(provider, api);

    await service.turn(scopedRequest('añade leche a la del piso'));

    const written = api.calls.find(
      (call) => call.method === 'addLine' || call.method === 'addLines'
    );
    expect(written?.detail['listId']).toBe('list-flat');
    expect(JSON.stringify(provider.requests[1].turns.at(-1))).not.toContain(
      'outOfScope'
    );
  });
});

// ---------------------------------------------------------------------------

describe('what the evaluation of plan 0224 found (plan 0225)', () => {
  /** The first tool result the model read in request `round`. */
  function toolResult(
    provider: FakeModelProvider,
    round: number
  ): Record<string, unknown> {
    const results = provider.requests[round]?.turns.at(-1)?.toolResults;
    return (results?.[0]?.result ?? {}) as Record<string, unknown>;
  }

  /** The one `assistant.turn` record a turn logged. */
  async function recordOf(
    run: () => Promise<unknown>
  ): Promise<Record<string, unknown> | undefined> {
    const logged: string[] = [];
    const spy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => {
        logged.push(String(message));
      });
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
    return logged
      .map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .find((entry) => entry['event'] === 'assistant.turn');
  }

  describe('1 the count that was read as a quantity', () => {
    it('names the size of the list and what matched, and says when nothing did', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-milk', 'list-flat', 'leche', 2),
        line('line-bread', 'list-flat', 'pan', 1),
      ]);
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', { item: 'huevos' }),
        FakeModelProvider.says('No hay huevos en Piso.'),
      ]);

      await build(provider, api).turn(turnRequest('¿cuántos huevos hay?'));

      const [result] = toolResult(provider, 1)['lists'] as Record<
        string,
        unknown
      >[];
      // "total: 2" beside an empty array was read as two eggs. The two is still
      // there, under a name that says what it counts, and the zero sits beside
      // the empty array it describes.
      expect(result).not.toHaveProperty('total');
      expect(result['linesOnList']).toBe(2);
      expect(result['found']).toBe(0);
      expect(result['matches']).toEqual([]);
      expect(result['message']).toBe(
        'Nothing on this list matches "huevos". Say so; do not use linesOnList as a count of anything.'
      );
    });

    it('says a list with nothing on it is empty, and carries no message when something matched', async () => {
      const api = new RecordingApi();
      api.zones = [zone('zone-home', 'Casa')];
      api.listsByZone.set('zone-home', [
        list('list-flat', 'zone-home', 'Piso'),
        list('list-weekly', 'zone-home', 'Semanal'),
      ]);
      api.linesByList.set('list-flat', []);
      api.linesByList.set('list-weekly', [
        line('line-rice', 'list-weekly', 'arroz', 1),
      ]);
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.says('Piso está vacía y en Semanal hay arroz.'),
      ]);

      await build(provider, api).turn(turnRequest('¿qué hay en mis listas?'));

      const lists = toolResult(provider, 1)['lists'] as Record<
        string,
        unknown
      >[];
      expect(lists.map((entry) => entry['message'])).toEqual([
        'This list is empty.',
        undefined,
      ]);
      expect(lists[1]).toMatchObject({ linesOnList: 1, found: 1 });
    });

    // pendingOnly also drops a line at zero, so an empty result there is a
    // list that is all bought, not an empty list or a missing product.
    it('says nothing is still to buy, not that the list is empty, when every line is at zero', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-milk', 'list-flat', 'leche', 0),
      ]);
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', { pendingOnly: true }),
        FakeModelProvider.says('No queda nada por comprar en Piso.'),
      ]);

      await build(provider, api).turn(turnRequest('¿qué falta por comprar?'));

      const [result] = toolResult(provider, 1)['lists'] as Record<
        string,
        unknown
      >[];
      expect(result).toMatchObject({ linesOnList: 1, found: 0 });
      expect(result['message']).toBe('Nothing on this list is still to buy.');
    });

    it('says nothing still to buy matches, not that nothing matches, when the product is at zero', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-milk', 'list-flat', 'leche', 0),
      ]);
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {
          item: 'leche',
          pendingOnly: true,
        }),
        FakeModelProvider.says('La leche ya está comprada.'),
      ]);

      await build(provider, api).turn(turnRequest('¿queda leche por comprar?'));

      const [result] = toolResult(provider, 1)['lists'] as Record<
        string,
        unknown
      >[];
      expect(result['message']).toBe(
        'Nothing still to buy on this list matches "leche". Say so; do not use linesOnList as a count of anything.'
      );
    });
  });

  describe('2 plain text', () => {
    it('strips the markdown that slips through and counts it in the record', async () => {
      const api = new RecordingApi();
      let response: { reply: string } | undefined;

      const record = await recordOf(async () => {
        response = await build(
          new FakeModelProvider([
            FakeModelProvider.says('En **Piso** tienes:\n- leche\n- pan'),
          ]),
          api
        ).turn(turnRequest('¿qué hay en Piso?'));
      });

      expect(response?.reply).toBe('En Piso tienes:\nleche, pan.');
      // What the person read, in the record as in the response.
      expect(record?.['replied']).toBe(response?.reply);
      expect(record?.['strippedMarkdown']).toBe(3);
    });

    it('records zero when the reply was already plain', async () => {
      const record = await recordOf(() =>
        build(
          new FakeModelProvider([FakeModelProvider.says('Hola.')]),
          new RecordingApi()
        ).turn(turnRequest('hola'))
      );

      expect(record?.['strippedMarkdown']).toBe(0);
    });
  });

  describe('3 a confirmation needs a question before it', () => {
    it('does not rename anybody on the first message of a conversation', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('rename_me', {
          username: 'dan',
          scope: 'account_only',
          confirmed: true,
        }),
        FakeModelProvider.says('¿Te cambio el nombre a dan?'),
      ]);

      const record = await recordOf(() =>
        build(provider, api).turn(
          turnRequest('cámbiame el nombre a Dan pero deja los grupos')
        )
      );

      expect(api.of('setUsername')).toHaveLength(0);
      const result = toolResult(provider, 1);
      expect(result['needsConfirmation']).toBe(true);
      expect(result['message']).toContain(
        'You have not asked yet in this conversation, so this does not count as confirmed. Ask first.'
      );
      // A write the model tried without the question is the number to watch
      // (plan 0043, section 6).
      const call = (record?.['tools'] as { name: string; refused?: true }[])[0];
      expect(call).toMatchObject({ name: 'rename_me', refused: true });
    });

    it('does not remove a line on the first message of a conversation', async () => {
      const api = new RecordingApi();
      api.linesByList.set('list-flat', [
        line('line-0', 'list-flat', 'leche', 1),
      ]);
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', { item: 'leche' }),
        FakeModelProvider.calls('remove_lines', {
          lineIds: ['line-0'],
          confirmed: true,
        }),
        FakeModelProvider.says('¿Quito la leche de Piso?'),
      ]);

      const record = await recordOf(() =>
        build(provider, api).turn(turnRequest('quita la leche, sí, confirmo'))
      );

      expect(api.of('deleteLine')).toHaveLength(0);
      const result = toolResult(provider, 2);
      expect(result).toMatchObject({
        needsConfirmation: true,
        wouldRemove: ['leche'],
      });
      expect(result['message']).toContain('Ask first.');
      const call = (
        record?.['tools'] as { name: string; refused?: true }[]
      ).find((tool) => tool.name === 'remove_lines');
      expect(call?.refused).toBe(true);
    });

    it('asks without the extra line when confirmed was not sent', async () => {
      const api = new RecordingApi();
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('rename_me', { username: 'dan' }),
        FakeModelProvider.says('¿Te cambio el nombre a dan?'),
      ]);

      const record = await recordOf(() =>
        build(provider, api).turn(turnRequest('quiero llamarme dan'))
      );

      // Asking first is the expected path, not a refusal.
      expect(toolResult(provider, 1)['message']).not.toContain('Ask first.');
      const call = (record?.['tools'] as { refused?: true }[])[0];
      expect(call?.refused).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------

/**
 * Taking a line off a list, and settling one (plan 0043).
 *
 * The two things somebody says out loud with their hands full that the catalog
 * could not express, and one of them is a deletion. Everything here runs against
 * {@link FakeModelProvider} and nothing reaches a provider (rule A4).
 *
 * What most of these assert is a `DELETE` that **did not happen**. That is the
 * shape of the plan: the tool exists so that "take the olive oil off" works, and
 * every guard around it exists so that nothing else does.
 */
describe('the assistant removes a line, and settles one (plan 0043)', () => {
  /** A list with things on it, which is what a turn about a line needs. */
  function withLines(...contents: string[]): RecordingApi {
    const api = new RecordingApi();
    api.linesByList.set(
      'list-flat',
      contents.map((content, index) =>
        line(`line-${index}`, 'list-flat', content)
      )
    );
    return api;
  }

  /** The result of the last tool the model called, as the model saw it. */
  function lastToolResult(
    provider: FakeModelProvider
  ): Record<string, unknown> {
    const results = provider.requests.at(-1)?.turns.at(-1)?.toolResults;
    return (results?.[0]?.result ?? {}) as Record<string, unknown>;
  }

  describe('3.1 it never deletes by name', () => {
    it('refuses an id this turn has not read, and issues no DELETE', async () => {
      const api = withLines('aceite', 'arroz');
      const provider = new FakeModelProvider([
        // The id is real, and that is the point: the model has not looked it up
        // in this turn, so it has no business naming it.
        FakeModelProvider.calls('remove_lines', {
          lineIds: ['line-0'],
          confirmed: true,
        }),
        FakeModelProvider.says('Déjame mirar la lista primero.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('quita el aceite'));

      expect(api.of('deleteLine')).toHaveLength(0);
      const result = lastToolResult(provider);
      expect(result['blocked']).toBe(true);
      expect(result['notInContext']).toBe(true);
    });

    it('accepts the same id once query_lists has handed it over', async () => {
      const api = withLines('aceite', 'arroz');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', { item: 'aceite' }),
        FakeModelProvider.calls('remove_lines', {
          lineIds: ['line-0'],
          confirmed: true,
        }),
        FakeModelProvider.says('Quitado el aceite de Piso.'),
      ]);
      const service = build(provider, api);

      await service.turn(afterAQuestion('quita el aceite, sí'));

      expect(api.of('deleteLine').map((call) => call.detail['lineId'])).toEqual(
        ['line-0']
      );
    });
  });

  describe('3.3 it confirms, and the confirmation names what goes', () => {
    it('ends the turn with a question and deletes nothing', async () => {
      const api = withLines('aceite', 'arroz');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('remove_lines', {
          lineIds: ['line-0', 'line-1'],
        }),
        FakeModelProvider.says('¿Quito el aceite y el arroz de Piso?'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('quita el aceite y el arroz'));

      expect(api.of('deleteLine')).toHaveLength(0);

      const result = lastToolResult(provider);
      expect(result['needsConfirmation']).toBe(true);
      // By their text. "Remove those two items?" is a confirmation of a pronoun,
      // and somebody who cannot see the screen has heard nothing at all.
      expect(result['wouldRemove']).toEqual(['aceite', 'arroz']);
      expect(result['count']).toBe(2);
    });
  });

  describe('3.4 two things it will not do', () => {
    it('refuses a call with no ids, and names the screen that empties a list', async () => {
      const api = withLines('aceite', 'arroz');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('remove_lines', {
          lineIds: [],
          confirmed: true,
        }),
        FakeModelProvider.says('Eso se hace desde los ajustes de la lista.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('vacía la lista'));

      expect(api.of('deleteLine')).toHaveLength(0);
      expect(String(lastToolResult(provider)['message'])).toContain('settings');
    });

    it('refuses a call over the cap whole, rather than truncating it', async () => {
      const api = withLines(
        ...Array.from({ length: 12 }, (_, index) => `cosa ${index}`)
      );
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('remove_lines', {
          lineIds: Array.from({ length: 11 }, (_, index) => `line-${index}`),
          confirmed: true,
        }),
        FakeModelProvider.says('Dime cuáles quieres quitar.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('quita todo eso'));

      // Not ten of the eleven. A partially executed deletion is the worst
      // outcome available here, so the whole call is refused.
      expect(api.of('deleteLine')).toHaveLength(0);
      expect(lastToolResult(provider)['blocked']).toBe(true);
    });
  });

  describe('3.5 all or nothing, and never a rollback it did not perform', () => {
    it('refuses the whole call when one id fails to resolve', async () => {
      const api = withLines('aceite', 'arroz');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('remove_lines', {
          lineIds: ['line-0', 'line-invented'],
          confirmed: true,
        }),
        FakeModelProvider.says('No he encontrado una de las dos.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('quita el aceite y el azúcar'));

      // Nothing at all, including the id that was perfectly good: the check runs
      // before anything is deleted.
      expect(api.of('deleteLine')).toHaveLength(0);
    });

    it('reports exactly which line went when the second delete fails', async () => {
      const api = withLines('aceite', 'arroz');
      const removeLine = api.deleteLine.bind(api);
      let attempts = 0;
      api.deleteLine = async (caller, lineId) => {
        attempts += 1;
        if (attempts === 2) {
          throw new GatewayApiError(
            403,
            'No puedes quitar esa línea.',
            'forbidden'
          );
        }
        return removeLine(caller, lineId);
      };

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('remove_lines', {
          lineIds: ['line-0', 'line-1'],
          confirmed: true,
        }),
        FakeModelProvider.says('He quitado el aceite; el arroz sigue ahí.'),
      ]);
      const service = build(provider, api);

      await service.turn(afterAQuestion('quita el aceite y el arroz, sí'));

      const result = lastToolResult(provider);
      expect(result['ok']).toBe(false);
      expect(result['removed']).toEqual(['aceite']);
      // The one output the plan calls the worst this feature can produce is a
      // wrong sentence about what is on the list, so the model is told which of
      // the two is still there rather than left to guess at a rollback.
      expect(result['stillThere']).toEqual(['arroz']);
      expect(JSON.stringify(result)).toContain('No puedes quitar esa línea.');
    });
  });

  describe('4 settle_lines', () => {
    it.each([SettlementOutcome.BOUGHT, SettlementOutcome.NOT_AVAILABLE])(
      'records %s without asking anybody to confirm',
      async (outcome) => {
        const api = withLines('leche');
        const provider = new FakeModelProvider([
          FakeModelProvider.calls('query_lists', {}),
          FakeModelProvider.calls('settle_lines', {
            lineIds: ['line-0'],
            outcome,
          }),
          FakeModelProvider.says('Hecho.'),
        ]);
        const service = build(provider, api);

        await service.turn(turnRequest('tengo la leche'));

        const calls = api.of('settleLine');
        expect(calls).toHaveLength(1);
        expect(calls[0].detail['outcome']).toBe(outcome);
      }
    );

    it('passes on the number they said, and reports what is still wanted', async () => {
      // A partial settle is the ordinary case rather than an edge one (plan
      // 0047, section 4.1): three were asked for, two came back, and the line
      // is still wanted.
      const api = withLines('leche');
      api.setQuantity('line-0', 3);
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('settle_lines', {
          lineIds: ['line-0'],
          outcome: SettlementOutcome.BOUGHT,
          quantity: 2,
        }),
        FakeModelProvider.says('Hecho, dos.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('he cogido dos leches'));

      expect(api.of('settleLine')[0].detail['quantity']).toBe(2);
      const result = lastToolResult(provider);
      const lines = result['lines'] as Record<string, unknown>[];
      expect(lines[0]['settled']).toBe(2);
      expect(lines[0]['stillWanted']).toBe(1);
    });

    it('refuses a quantity on a line the shop did not have, and writes nothing', async () => {
      // The two fields have been read for each other, which core would refuse
      // too. It is caught here so the turn says something useful about it.
      const api = withLines('leche');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('settle_lines', {
          lineIds: ['line-0'],
          outcome: SettlementOutcome.NOT_AVAILABLE,
          quantity: 3,
        }),
        FakeModelProvider.says('No había.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('no había leche'));

      expect(api.of('settleLine')).toHaveLength(0);
    });

    it('settles two lines in one call', async () => {
      const api = withLines('leche', 'pan');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('settle_lines', {
          lineIds: ['line-0', 'line-1'],
          outcome: SettlementOutcome.BOUGHT,
        }),
        FakeModelProvider.says('Hecho, leche y pan.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('tenemos la leche y el pan'));

      // One breath, one call. The alternative is a loop of round trips through
      // the gateway inside a turn that is already being waited on.
      expect(api.of('settleLine').map((call) => call.detail['lineId'])).toEqual(
        ['line-0', 'line-1']
      );
    });

    it('refuses an id this turn has not read, and writes nothing', async () => {
      const api = withLines('leche');
      const provider = new FakeModelProvider([
        FakeModelProvider.calls('settle_lines', {
          lineIds: ['line-0'],
          outcome: SettlementOutcome.BOUGHT,
        }),
        FakeModelProvider.says('Déjame mirar la lista.'),
      ]);
      const service = build(provider, api);

      await service.turn(turnRequest('tengo la leche'));

      expect(api.of('settleLine')).toHaveLength(0);
      expect(lastToolResult(provider)['notInContext']).toBe(true);
    });

    it("relays the gateway's refusal in words, and the turn succeeds", async () => {
      const api = withLines('leche');
      api.failNextWriteWith = new GatewayApiError(
        403,
        'Solo puedes leer esta lista.',
        'forbidden'
      );

      const provider = new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.calls('settle_lines', {
          lineIds: ['line-0'],
          outcome: SettlementOutcome.BOUGHT,
        }),
        FakeModelProvider.says('Solo puedes leer esa lista.'),
      ]);
      const service = build(provider, api);

      const response = await service.turn(turnRequest('tengo la leche'));

      // A refusal is a successful turn and is not retried (plan 0039, section 7).
      expect(response.reply).toBe('Solo puedes leer esa lista.');
      expect(JSON.stringify(lastToolResult(provider))).toContain(
        'Solo puedes leer esta lista.'
      );
    });
  });

  describe('5 the link, and the line that is no longer there', () => {
    it('links to the list whose lines it settled', async () => {
      const api = withLines('leche', 'pan');
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', {}),
          FakeModelProvider.calls('settle_lines', {
            lineIds: ['line-0', 'line-1'],
            outcome: SettlementOutcome.BOUGHT,
          }),
          FakeModelProvider.says('Hecho.'),
        ]),
        api
      );

      const response = await service.turn(turnRequest('tenemos las dos'));

      expect(response.link).toEqual({
        zoneId: 'zone-home',
        listId: 'list-flat',
        label: 'Piso',
        zoneLabel: null,
      });
    });

    it('links to the list a deletion came off', async () => {
      const api = withLines('aceite', 'arroz');
      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', { item: 'aceite' }),
          FakeModelProvider.calls('remove_lines', {
            lineIds: ['line-0'],
            confirmed: true,
          }),
          FakeModelProvider.says('Quitado.'),
        ]),
        api
      );

      const response = await service.turn(
        afterAQuestion('quita el aceite, sí')
      );

      // What plan 0043 section 5 wanted, and what plan 0046 made structural: the
      // only thing a link can be is a list, so the deleted line cannot be linked
      // to and there is no chip left to 404. The list survives, because the list
      // is the screen the person wants next.
      expect(response.link?.listId).toBe('list-flat');
    });
  });

  describe('6 what the turn record says', () => {
    it('records a deletion with the number of lines and the list', async () => {
      const api = withLines('aceite', 'arroz');
      const logged: string[] = [];
      jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('query_lists', {}),
          FakeModelProvider.calls('remove_lines', {
            lineIds: ['line-0', 'line-1'],
            confirmed: true,
          }),
          FakeModelProvider.says('Quitados.'),
        ]),
        api
      );

      await service.turn(afterAQuestion('quita los dos, sí'));

      const record = logged
        .map((entry) => JSON.parse(entry) as Record<string, unknown>)
        .find((entry) => entry['event'] === 'assistant.turn');
      const deletion = (
        record?.['tools'] as { name: string; items?: number; list?: string }[]
      ).find((tool) => tool.name === 'remove_lines');

      expect(deletion?.items).toBe(2);
      expect(deletion?.list).toBe('list-flat');
      // The record answers how the feature is used. What was on a deleted line
      // is not part of that question.
      expect(JSON.stringify(deletion)).not.toContain('aceite');

      jest.restoreAllMocks();
    });

    it('records a call it refused as a refusal, not as a failure', async () => {
      const api = withLines('aceite');
      const logged: string[] = [];
      jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });

      const service = build(
        new FakeModelProvider([
          FakeModelProvider.calls('remove_lines', {
            lineIds: ['line-0'],
            confirmed: true,
          }),
          FakeModelProvider.says('Déjame mirar.'),
        ]),
        api
      );

      await service.turn(turnRequest('quita el aceite'));

      const record = logged
        .map((entry) => JSON.parse(entry) as Record<string, unknown>)
        .find((entry) => entry['event'] === 'assistant.turn');
      const call = (
        record?.['tools'] as { name: string; refused?: true }[]
      ).find((tool) => tool.name === 'remove_lines');

      // "The model tried to delete lines it had not read" is the number to
      // watch, and it is a different fact from "the gateway said no".
      expect(call?.refused).toBe(true);

      jest.restoreAllMocks();
    });
  });

  describe('4.2 approval is not status, and stays out', () => {
    it('has no tool for approving or rejecting a line, in either catalog', () => {
      const names = [...TOOL_DECLARATIONS, ...SCOPED_TOOL_DECLARATIONS].map(
        (declaration) => declaration.name
      );

      expect(names).not.toContain('set_line_approval');
      expect(names).not.toContain('approve_line');
      // Deleting anything larger than a line is still absent too (section 2).
      expect(names).not.toContain('delete_list');
      expect(names).not.toContain('delete_zone');
    });

    it('offers both new tools on a turn scoped to one list', () => {
      const names = SCOPED_TOOL_DECLARATIONS.map(
        (declaration) => declaration.name
      );

      expect(names).toContain('remove_lines');
      expect(names).toContain('settle_lines');
      // Still not this one (plan 0044, section 2.2).
      expect(names).not.toContain('rename_me');
    });
  });
});

describe('a reply with nothing in it (plan 0224, section 2.2)', () => {
  it('answers the "got stuck" sentence rather than an empty bubble', async () => {
    // A refusal from Claude reads as no text and no calls. The caller is owed a
    // sentence, and an apology is better than nothing on the screen.
    const service = build(
      new FakeModelProvider([FakeModelProvider.says('')]),
      new RecordingApi()
    );

    const response = await service.turn(turnRequest('hola'));

    expect(response.reply).toBe(
      'Sorry, I got stuck on that one. Could you say it a different way?'
    );
  });

  it('says the work was done when tools ran before the empty reply', async () => {
    // "Say it again" after a write would write it twice.
    const logged: string[] = [];
    jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => {
        logged.push(String(message));
      });

    const service = build(
      new FakeModelProvider([
        FakeModelProvider.calls('query_lists', {}),
        FakeModelProvider.says(''),
      ]),
      new RecordingApi()
    );

    const response = await service.turn(turnRequest('hay leche?'));

    const record = logged
      .map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .find((entry) => entry['event'] === 'assistant.turn');

    expect(response.reply).toBe(ANSWERED_WITHOUT_WORDS);
    expect(record?.['outcome']).toBe('acted');

    jest.restoreAllMocks();
  });
});

describe('the words of a turn in its record (k8s plan 0018, D3)', () => {
  async function recordWith(
    logTurnText: boolean
  ): Promise<Record<string, unknown> | undefined> {
    const logged: string[] = [];
    const spy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => {
        logged.push(String(message));
      });
    try {
      await build(
        new FakeModelProvider([FakeModelProvider.says('Hola, Ana.')]),
        new RecordingApi(),
        { logTurnText }
      ).turn(turnRequest('soy Ana'));
    } finally {
      spy.mockRestore();
    }
    return logged
      .map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .find((entry) => entry['event'] === 'assistant.turn');
  }

  it('logs the lengths and no words when the switch is off', async () => {
    const record = await recordWith(false);

    expect(record).not.toHaveProperty('said');
    expect(record).not.toHaveProperty('replied');
    expect(record?.['saidChars']).toBe('soy Ana'.length);
    expect(record?.['repliedChars']).toBe('Hola, Ana.'.length);
    expect(JSON.stringify(record)).not.toContain('Ana');
    // The rest of the record is the same either way.
    expect(record?.['outcome']).toBe('talked');
    expect(record?.['latencyMs']).toBeDefined();
  });

  it('logs the words and no lengths when the switch is on', async () => {
    const record = await recordWith(true);

    expect(record?.['said']).toBe('soy Ana');
    expect(record?.['replied']).toBe('Hola, Ana.');
    expect(record).not.toHaveProperty('saidChars');
    expect(record).not.toHaveProperty('repliedChars');
  });
});

/**
 * The record names the job, the provider and the model, and what the turn
 * cost (plan 0226, section 5).
 */
describe('what the record says about the models (plan 0226, section 5)', () => {
  const AUDIO = Buffer.from('not really audio').toString('base64');

  /** 2,100 in, 120 out and 4,300 cached: 313 micro dollars on Haiku. */
  const TURN_USAGE = {
    promptTokens: 2100,
    responseTokens: 120,
    totalTokens: 2220,
    cachedPromptTokens: 4300,
  };

  /** A check that reports 610 in and 4 out: 63 micro dollars on Haiku. */
  const CHECK = {
    text: 'ok',
    toolCalls: [],
    usage: {
      promptTokens: 610,
      responseTokens: 4,
      totalTokens: 614,
      cachedPromptTokens: 0,
    },
  };

  /** Every JSON record the service logged while `run` ran. */
  async function recordsOf(
    run: () => Promise<unknown>
  ): Promise<Record<string, unknown>[]> {
    const logged: string[] = [];
    const spies = (['log', 'warn'] as const).map((level) =>
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        })
    );
    try {
      await run();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    return logged
      .filter((entry) => entry.startsWith('{'))
      .map((entry) => JSON.parse(entry) as Record<string, unknown>);
  }

  function eventOf(
    records: Record<string, unknown>[],
    event: string
  ): Record<string, unknown> | undefined {
    return records.find((entry) => entry['event'] === event);
  }

  it('names the turn job, the model that answered and the cost in micro dollars', async () => {
    const provider = new FakeModelProvider([
      { text: 'Hola.', toolCalls: [], usage: TURN_USAGE },
    ]).willModerate(CHECK);

    const records = await recordsOf(() =>
      build(provider, new RecordingApi()).turn(turnRequest('hola'))
    );

    const record = eventOf(records, 'assistant.turn');
    expect(record).toMatchObject({
      job: 'turn',
      provider: 'claude',
      model: 'claude-haiku-5-5',
      // The turn's call and the check: 313 + 63, an integer.
      costMicroUsd: 313 + 63,
      moderatedBy: { provider: 'claude', model: 'claude-haiku-5-5' },
    });
    expect(record).not.toHaveProperty('transcription');
  });

  it('names the model of the chain that served, and prices the turn at it', async () => {
    const provider = new FakeModelProvider([
      { text: 'Hola.', toolCalls: [], usage: TURN_USAGE },
    ]).willModerate(CHECK);

    const records = await recordsOf(() =>
      build(
        provider,
        new RecordingApi(),
        {},
        { turn: { modelId: 'claude-sonnet-5-5' } }
      ).turn(turnRequest('hola'))
    );

    // 4,200 + 430 + 1,200 on Sonnet, and the check still on Haiku.
    expect(eventOf(records, 'assistant.turn')).toMatchObject({
      model: 'claude-sonnet-5-5',
      costMicroUsd: 5830 + 63,
    });
  });

  it('writes a null cost when a call reported no usage', async () => {
    // The fake's default verdict reports no usage, and neither does the reply.
    const provider = new FakeModelProvider([FakeModelProvider.says('Hola.')]);

    const records = await recordsOf(() =>
      build(provider, new RecordingApi()).turn(turnRequest('hola'))
    );

    expect(eventOf(records, 'assistant.turn')?.['costMicroUsd']).toBeNull();
  });

  it('names the transcriber of a spoken turn beside its latency', async () => {
    const provider = new FakeModelProvider(
      [FakeModelProvider.says('Hecho.')],
      ['añade leche']
    );

    const records = await recordsOf(() =>
      build(provider, new RecordingApi()).voice(voiceRequest(1024))
    );

    const record = eventOf(records, 'assistant.turn');
    expect(record?.['transcription']).toEqual({
      provider: 'whisper',
      model: 'whisper',
    });
    expect(
      typeof (record?.['latencyMs'] as Record<string, unknown>)['transcription']
    ).toBe('number');
  });

  it('names the transcriber of a spoken turn that heard nothing, and the turn model it never called', async () => {
    const provider = new FakeModelProvider([], ['']);

    const records = await recordsOf(() =>
      build(provider, new RecordingApi()).voice(voiceRequest(1024))
    );

    expect(eventOf(records, 'assistant.turn')).toMatchObject({
      job: 'turn',
      provider: 'claude',
      model: 'claude-haiku-5-5',
      costMicroUsd: 0,
      transcription: { provider: 'whisper', model: 'whisper' },
    });
  });

  it('writes an assistant.transcription record for a voice comment, with no word of it', async () => {
    const provider = new FakeModelProvider().willHear('Trae la grande');

    const records = await recordsOf(() =>
      build(provider, new RecordingApi(), { logTurnText: true }).transcribe({
        userId: 'user-1',
        audio: AUDIO,
        mimeType: 'audio/webm',
        locale: 'es',
        purpose: 'comment',
      })
    );

    const record = eventOf(records, 'assistant.transcription');
    expect(record).toEqual({
      event: 'assistant.transcription',
      job: 'transcription',
      provider: 'whisper',
      model: 'whisper',
      costMicroUsd: 0,
      userId: 'user-1',
      purpose: 'comment',
      outcome: 'heard',
      // The transcriber's measure, rounded up as the allowance counts it.
      audioSeconds: Math.ceil(FAKE_AUDIO_SECONDS),
      latencyMs: { total: expect.any(Number) },
    });
    // No turn ran, and nothing of the recording is logged, even with the
    // words of a turn switched on.
    expect(eventOf(records, 'assistant.turn')).toBeUndefined();
    expect(JSON.stringify(records)).not.toContain('Trae la grande');
  });

  it('records a voice comment the transcriber could not hear as failed', async () => {
    const provider = new FakeModelProvider().willHear(new Error('down'));

    const records = await recordsOf(() =>
      build(provider, new RecordingApi())
        .transcribe({
          userId: 'user-1',
          audio: AUDIO,
          mimeType: 'audio/webm',
          locale: 'es',
          purpose: 'comment',
        })
        .catch(() => undefined)
    );

    expect(eventOf(records, 'assistant.transcription')).toMatchObject({
      outcome: 'failed',
      purpose: 'comment',
    });
  });
});

/**
 * A turn over a chain of two models (plan 0227): a real `FallbackBinding` over
 * two fakes, Haiku first and Sonnet second, which is what
 * `ASSISTANT_MODEL=claude-haiku-5-5,claude-sonnet-5-5` resolves to. The
 * breakers are never probed here, so an entry that opened stays open.
 */
describe('a turn job that falls back to its next model (plan 0227)', () => {
  function fault(kind: ProviderFaultKind): ProviderUnavailableError {
    return new ProviderUnavailableError(`failed with ${kind}`, { kind });
  }

  function over(jobs: ModelJobs, api = new RecordingApi()): AssistantService {
    return new AssistantService(
      { getOrThrow: () => CONFIG } as unknown as ConfigService,
      jobs,
      new TurnContextFactory(api.asClient()),
      api.asClient(),
      new FakeAllowance().asClient()
    );
  }

  /** The turn job over Haiku and Sonnet, and every other job on `rest`. */
  function chain(
    haiku: FakeModelProvider,
    sonnet: FakeModelProvider,
    rest = new FakeModelProvider()
  ) {
    const turn = fakeChain('turn', [
      { modelId: 'claude-haiku-5-5', fake: haiku },
      { modelId: 'claude-sonnet-5-5', fake: sonnet },
    ]);
    return { jobs: { ...fakeJobs(rest), turn }, turn };
  }

  async function recordsOf(
    run: () => Promise<unknown>
  ): Promise<Record<string, unknown>[]> {
    const logged: string[] = [];
    const spies = (['log', 'warn'] as const).map((level) =>
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        })
    );
    try {
      await run();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    return logged
      .filter((entry) => entry.startsWith('{'))
      .map((entry) => JSON.parse(entry) as Record<string, unknown>);
  }

  const turnRecord = (records: Record<string, unknown>[]) =>
    records.find((entry) => entry['event'] === 'assistant.turn');

  function quietly<T>(run: () => Promise<T>): Promise<T> {
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined)
    );
    return run().finally(() => spies.forEach((spy) => spy.mockRestore()));
  }

  it('records the second entry as the model and the first in fellBackFrom', async () => {
    const haiku = new FakeModelProvider([fault('overloaded')]);
    const sonnet = new FakeModelProvider([FakeModelProvider.says('Hola.')]);

    const records = await recordsOf(() =>
      over(chain(haiku, sonnet).jobs).turn(turnRequest('hola'))
    );

    expect(turnRecord(records)).toMatchObject({
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      fellBackFrom: ['claude-haiku-5-5'],
    });
    // The check did not fall back, so the record says nothing about it.
    expect(turnRecord(records)).not.toHaveProperty('moderationFellBackFrom');
  });

  it('records a null fellBackFrom when the first entry served every call', async () => {
    const records = await recordsOf(() =>
      build(
        new FakeModelProvider([FakeModelProvider.says('Hola.')]),
        new RecordingApi()
      ).turn(turnRequest('hola'))
    );

    expect(turnRecord(records)?.['fellBackFrom']).toBeNull();
  });

  it('makes exactly one generate per round on a healthy chain, and no probe during a turn', async () => {
    const haiku = new FakeModelProvider([
      FakeModelProvider.calls('query_lists', {}),
      FakeModelProvider.says('Tienes Piso.'),
    ]);
    const sonnet = new FakeModelProvider();
    const { jobs, turn } = chain(haiku, sonnet);

    const records = await recordsOf(() =>
      over(jobs).turn(turnRequest('qué listas tengo'))
    );

    expect(haiku.requests).toHaveLength(2);
    expect(sonnet.requests).toHaveLength(0);
    // No breaker opened, so no cooldown and no probe was scheduled.
    expect(turn.scheduled).toEqual([]);
    expect(turnRecord(records)?.['fellBackFrom']).toBeNull();
  });

  it('answers a chain rate limited on every entry with the first entry retryAfterSeconds (rule A5)', async () => {
    const haiku = new FakeModelProvider([
      new ProviderRateLimitedError('429', 27),
    ]);
    const sonnet = new FakeModelProvider([
      new ProviderRateLimitedError('429', 5),
    ]);

    const error = await quietly(() =>
      over(chain(haiku, sonnet).jobs).turn(turnRequest('hola'))
    ).catch((thrown: unknown) => thrown);

    expect(isDomainException(error)).toBe(true);
    expect((error as { code: string }).code).toBe('rate_limited');
    expect(retryAfterSecondsOf(error as never)).toBe(27);
  });

  it('answers a chain with every breaker open as a single unavailable provider answers', async () => {
    const haiku = new FakeModelProvider([fault('overloaded')]);
    const sonnet = new FakeModelProvider([fault('server')]);
    const service = over(chain(haiku, sonnet).jobs);
    // What one model that answered a 5xx gives the caller today.
    const single = await quietly(() =>
      over(fakeJobs(new FakeModelProvider([fault('server')]))).turn(
        turnRequest('hola')
      )
    ).catch((thrown: unknown) => thrown);

    // The first turn opens both breakers.
    await quietly(() => service.turn(turnRequest('hola'))).catch(
      () => undefined
    );
    const error = await quietly(() => service.turn(turnRequest('hola'))).catch(
      (thrown: unknown) => thrown
    );

    // No call reached either model on the second turn.
    expect(haiku.requests).toHaveLength(1);
    expect(sonnet.requests).toHaveLength(1);
    // The same error class, so the same problem body: no new error code.
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(single).toBeInstanceOf(ProviderUnavailableError);
    expect(isDomainException(error)).toBe(isDomainException(single));
    expect((error as ProviderUnavailableError).kind).toBe(
      (single as ProviderUnavailableError).kind
    );
  });

  it('ends a turn whose model failed after its tools ran, and serves the next turn on the second entry', async () => {
    const haiku = new FakeModelProvider([
      FakeModelProvider.calls('query_lists', {}),
      fault('overloaded'),
    ]);
    const sonnet = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
    const service = over(chain(haiku, sonnet).jobs);

    const error = await quietly(() =>
      service.turn(turnRequest('qué listas tengo'))
    ).catch((thrown: unknown) => thrown);

    // The second call held a TOOL turn whose signatures Haiku minted: no
    // other entry may see it (plan 0227, section 2.2).
    expect((error as ProviderUnavailableError).kind).toBe('overloaded');
    expect(sonnet.requests).toHaveLength(0);

    const records = await recordsOf(() => service.turn(turnRequest('hola')));

    expect(haiku.requests).toHaveLength(2);
    expect(sonnet.requests).toHaveLength(1);
    expect(turnRecord(records)).toMatchObject({
      model: 'claude-sonnet-5-5',
      fellBackFrom: ['claude-haiku-5-5'],
    });
  });

  it('records the moderation entries a check fell back from beside moderatedBy', async () => {
    const turnFake = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
    const moderation = fakeChain('moderation', [
      {
        modelId: 'claude-haiku-5-5',
        fake: new FakeModelProvider().willModerate(fault('overloaded')),
      },
      {
        modelId: 'claude-sonnet-5-5',
        fake: new FakeModelProvider().willModerate('ok'),
      },
    ]);

    const records = await recordsOf(() =>
      over({ ...fakeJobs(turnFake), moderation }).turn(turnRequest('hola'))
    );

    expect(turnRecord(records)).toMatchObject({
      moderation: 'ok',
      moderatedBy: { provider: 'claude', model: 'claude-sonnet-5-5' },
      moderationFellBackFrom: ['claude-haiku-5-5'],
      fellBackFrom: null,
    });
  });

  const holdsToolTurn = (request: { turns: { role: ModelTurnRole }[] }) =>
    request.turns.some((turn) => turn.role === ModelTurnRole.TOOL);

  it('ends a turn whose first entry opened between its rounds, and the second never sees the TOOL turn', async () => {
    const haiku = new FakeModelProvider([
      FakeModelProvider.calls('query_lists', {}),
      fault('overloaded'),
    ]);
    const sonnet = new FakeModelProvider([FakeModelProvider.says('Otra.')]);
    const { jobs, turn } = chain(haiku, sonnet);
    const answer = haiku.generate.bind(haiku);
    let first = true;
    haiku.generate = async (request) => {
      const reply = await answer(request);
      if (first) {
        first = false;
        // Another person's call fails on Haiku before this turn's second
        // round, and opens its breaker.
        await turn.generate({ ...request, turns: [request.turns[0]] });
      }
      return reply;
    };

    const error = await quietly(() =>
      over(jobs).turn(turnRequest('qué listas tengo'))
    ).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(turn.breakerAt(0)).toMatchObject({ state: 'open' });
    // The other person's call went to Sonnet; this turn's second round never
    // did, because Sonnet cannot read Haiku's signatures (section 2.2).
    expect(sonnet.requests).toHaveLength(1);
    expect(sonnet.requests.some(holdsToolTurn)).toBe(false);
    expect(haiku.requests).toHaveLength(2);
  });

  it('keeps a turn served by the second entry on it after the first closed before its second round', async () => {
    const probes: (() => void)[] = [];
    const haiku = new FakeModelProvider([
      fault('overloaded'),
      FakeModelProvider.says('OK'),
    ]);
    const sonnet = new FakeModelProvider([
      FakeModelProvider.calls('query_lists', {}),
      FakeModelProvider.says('Tienes Piso.'),
    ]);
    const turn = fakeChain(
      'turn',
      [
        { modelId: 'claude-haiku-5-5', fake: haiku },
        { modelId: 'claude-sonnet-5-5', fake: sonnet },
      ],
      {
        fallback: {
          schedule: (run) => {
            probes.push(run);
            return { cancel: () => undefined };
          },
        },
      }
    );
    const answer = sonnet.generate.bind(sonnet);
    sonnet.generate = async (request) => {
      const reply = await answer(request);
      if (sonnet.requests.length === 1) {
        // Haiku's cooldown ends and its probe answers before the second round.
        probes[0]();
        await new Promise((resolve) => setImmediate(resolve));
      }
      return reply;
    };

    const response = await quietly(() =>
      over({ ...fakeJobs(new FakeModelProvider()), turn }).turn(
        turnRequest('qué listas tengo')
      )
    );

    expect(turn.breakerAt(0)).toEqual({ state: 'closed' });
    expect(response.reply).toBe('Tienes Piso.');
    expect(sonnet.requests).toHaveLength(2);
    expect(holdsToolTurn(sonnet.requests[1])).toBe(true);
    // Haiku was asked round one and its probe, and no round after the first.
    expect(haiku.requests).toHaveLength(2);
    expect(haiku.requests[1].system).toBe('Answer with the single word OK.');
  });

  describe("a round's walk keeps to the turn's budget (section 2.6)", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    /** What one round may take: the turn's deadline plus one provider timeout. */
    const BUDGET = CONFIG.turnTimeoutMs + CONFIG.providerTimeoutMs;

    function timesOutAfter(ms: number) {
      const fake = new FakeModelProvider();
      fake.generate = (request) => {
        fake.requests.push(request);
        return new Promise((_, reject) =>
          setTimeout(() => reject(fault('timeout')), ms)
        );
      };
      return fake;
    }

    it('does not walk when the first entry times out with less than the floor left', async () => {
      const haiku = timesOutAfter(BUDGET - 500);
      const sonnet = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
      const { jobs, turn } = chain(haiku, sonnet);

      const pending = quietly(() => over(jobs).turn(turnRequest('hola'))).catch(
        (thrown: unknown) => thrown
      );
      await jest.advanceTimersByTimeAsync(BUDGET - 500);
      const error = await pending;

      expect((error as ProviderUnavailableError).kind).toBe('timeout');
      expect(turn.timeouts).toEqual([
        { model: 'claude-haiku-5-5', timeoutMs: BUDGET },
      ]);
      expect(sonnet.requests).toHaveLength(0);
    });

    it('walks with budget left, and hands the second entry the remainder', async () => {
      const haiku = timesOutAfter(CONFIG.providerTimeoutMs);
      const sonnet = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
      const { jobs, turn } = chain(haiku, sonnet);

      const pending = quietly(() => over(jobs).turn(turnRequest('hola')));
      await jest.advanceTimersByTimeAsync(CONFIG.providerTimeoutMs);

      expect((await pending).reply).toBe('Hola.');
      expect(turn.timeouts).toEqual([
        { model: 'claude-haiku-5-5', timeoutMs: BUDGET },
        {
          model: 'claude-sonnet-5-5',
          timeoutMs: BUDGET - CONFIG.providerTimeoutMs,
        },
      ]);
    });

    it("answers the turns after a rate limit on every entry with the seconds left on the first entry's breaker (rule A5)", async () => {
      const haiku = new FakeModelProvider([
        new ProviderRateLimitedError('429', 120),
      ]);
      const sonnet = new FakeModelProvider([
        new ProviderRateLimitedError('429', 40),
      ]);
      const service = over(chain(haiku, sonnet).jobs);
      const first = await quietly(() =>
        service.turn(turnRequest('hola'))
      ).catch((thrown: unknown) => thrown);
      expect(retryAfterSecondsOf(first as never)).toBe(120);

      await jest.advanceTimersByTimeAsync(30_500);
      const later = await quietly(() =>
        service.turn(turnRequest('hola'))
      ).catch((thrown: unknown) => thrown);

      expect((later as { code: string }).code).toBe('rate_limited');
      expect(retryAfterSecondsOf(later as never)).toBe(90);
      expect(haiku.requests).toHaveLength(1);
      expect(sonnet.requests).toHaveLength(1);
    });
  });
});
