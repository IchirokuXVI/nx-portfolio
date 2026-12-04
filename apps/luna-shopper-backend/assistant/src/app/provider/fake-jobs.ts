import { FakeModelProvider } from './fake-model.provider';
import { FallbackBinding, type FallbackOptions } from './fallback';
import {
  jobSpec,
  parseChain,
  textBinding,
  transcriptionBinding,
  type JobName,
  type ModelJobs,
  type ResolvedEntry,
} from './jobs';
import type { TextProvider } from './model-provider';
import { findModel, findProvider, type ProviderName } from './registry';
import type { Transcriber } from './transcriber';

/**
 * The jobs the suite builds the service with (rule A4; plan 0226, section 4).
 *
 * ```ts
 * fakeJobs(fake)                                   // all three jobs on one fake
 * fakeJobs(fake, { turn: { available: false } })   // no key: the turn answers 501
 * fakeJobs(fake, { transcription: { available: false } }) // no transcriber
 * fakeJobs(fake, { turn: { modelId: 'claude-sonnet-5-5' } }) // priced at Sonnet
 * fakeJobs({ turn, moderation, transcription })    // a fake per job
 * fakeJobs({ turn }, { moderation: { fake: other } }) // or one job's own fake
 * ```
 *
 * The turn job calls `fake.generate`, the moderation job `fake.moderate` and
 * the transcription job `fake.transcribe`, each at call time, so a spec that
 * replaces one of those methods after building the service is still heard.
 * Script a turn with the constructor or `generate`'s queue, a check with
 * `willModerate`, a recording with `willHear`; each records into
 * `requests`, `moderations` and `transcriptions` as before.
 *
 * Every job is available by default and serves the first entry of its default
 * chain (`claude-haiku-5-5` for the two text jobs, `whisper` for
 * transcription), so a reply is priced exactly as on a deployment with the
 * shipped defaults. The bindings are the ones `resolveJobs` builds, so every
 * reply carries `servedBy` and an unavailable job throws as it does at boot.
 */

/** One entry of a {@link fakeChain}: a model row and the fake that answers it. */
export interface FakeChainEntry {
  modelId: string;
  fake: FakeModelProvider;
  /** The provider, the model row's otherwise. */
  provider?: ProviderName;
}

/**
 * A text job with two or more entries, built as `resolveJobs` builds it: a
 * real {@link FallbackBinding} (plan 0227) over fakes. The turn job calls each
 * entry's `fake.generate`, the moderation job its `fake.moderate`.
 *
 * Nothing is probed unless the spec asks: there is no boot probe, and the
 * default timer records each cooldown in `scheduled` and never runs it, so a
 * probe can never eat a reply a spec scripted for a person's call.
 *
 * `timeouts` records the per call timeout each entry was handed, in call
 * order, so a spec can read the budget a walk gave each attempt (plan 0227,
 * section 2.6).
 */
export function fakeChain(
  job: 'turn' | 'moderation',
  entries: readonly FakeChainEntry[],
  options: { log?: (line: string) => void; fallback?: FallbackOptions } = {}
): FallbackBinding & {
  scheduled: number[];
  timeouts: { model: string; timeoutMs: number | undefined }[];
} {
  const scheduled: number[] = [];
  const timeouts: { model: string; timeoutMs: number | undefined }[] = [];
  const usable = entries.map((entry): ResolvedEntry<TextProvider> => {
    const model = findModel(entry.modelId);
    const provider = (entry.provider ?? model?.provider) as ProviderName;
    return {
      modelId: entry.modelId,
      model,
      provider,
      legalName: findProvider(provider)?.legalName ?? null,
      settings: null,
      instance: {
        generate: (request, call) => {
          timeouts.push({ model: entry.modelId, timeoutMs: call?.timeoutMs });
          return job === 'turn'
            ? entry.fake.generate(request)
            : entry.fake.moderate(request);
        },
      },
    };
  });
  const binding = new FallbackBinding(
    job,
    usable,
    { log: options.log ?? (() => undefined) },
    {
      schedule: (_run, ms) => {
        scheduled.push(ms);
        return { cancel: () => undefined };
      },
      ...options.fallback,
    }
  );
  return Object.assign(binding, { scheduled, timeouts });
}

export interface FakeJobOptions {
  /** False makes the job unavailable, as an empty key or url does. */
  available?: boolean;
  /** The model the job serves, the first of its default chain otherwise. */
  modelId?: string;
  /** The provider, the model row's otherwise. */
  provider?: ProviderName;
  /** A fake for this job alone. */
  fake?: FakeModelProvider;
}

export type FakeJobsOptions = Partial<Record<JobName, FakeJobOptions>>;

export type FakePerJob = Partial<Record<JobName, FakeModelProvider>>;

export function fakeJobs(
  fakes: FakeModelProvider | FakePerJob,
  options: FakeJobsOptions = {}
): ModelJobs {
  const fakeFor = (job: JobName): FakeModelProvider =>
    options[job]?.fake ??
    (fakes instanceof FakeModelProvider ? fakes : fakes[job]) ??
    new FakeModelProvider();

  const entryFor = <I>(job: JobName, instance: I): ResolvedEntry<I>[] => {
    const own = options[job] ?? {};
    if (own.available === false) {
      return [];
    }
    const spec = jobSpec(job);
    const modelId = own.modelId ?? parseChain('', spec.defaultChain)[0].modelId;
    const model = findModel(modelId);
    const provider = (own.provider ?? model?.provider) as ProviderName;
    return [
      {
        modelId,
        model,
        provider,
        legalName: findProvider(provider)?.legalName ?? null,
        settings: null,
        instance,
      },
    ];
  };

  const turn = fakeFor('turn');
  const moderation = fakeFor('moderation');
  const transcription = fakeFor('transcription');

  return {
    turn: textBinding(
      'turn',
      entryFor<TextProvider>('turn', {
        generate: (request) => turn.generate(request),
      })
    ),
    moderation: textBinding(
      'moderation',
      entryFor<TextProvider>('moderation', {
        generate: (request) => moderation.moderate(request),
      })
    ),
    transcription: transcriptionBinding(
      'transcription',
      entryFor<Transcriber>('transcription', {
        transcribe: (request) => transcription.transcribe(request),
      })
    ),
  };
}
