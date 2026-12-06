import type { ModelReply, ModelRequest, TextProvider } from './model-provider';
import type {
  Transcriber,
  Transcription,
  TranscriptionRequest,
} from './transcriber';

/** The length every scripted recording reports (plan 0235, section 7). */
export const FAKE_AUDIO_SECONDS = 2.5;

/**
 * The provider the suite runs against (rule A4).
 *
 * It exists so that everything above the provider seam (the turn loop, the
 * tools, list resolution, the link, the limiters, the error mapping) is tested
 * exhaustively and offline, while the one thing that genuinely needs a network
 * is a single class with no logic in it.
 *
 * **One fake, three jobs.** `fakeJobs(fake)` in `fake-jobs.ts` binds the turn
 * job to {@link generate}, the moderation job to {@link moderate} and the
 * transcription job to {@link transcribe} (plan 0226, section 4). A request no
 * longer says what it is for, so which method was called is what tells a turn
 * from a check. The bindings call these methods when the service calls them,
 * not when `fakeJobs` runs, so a spec may replace `fake.generate` or
 * `fake.moderate` after building the service.
 *
 * Scripted rather than clever: hand it the replies you want in order, and it
 * hands them back one per call, recording what it was asked. A test that runs out
 * of scripted replies fails loudly, because silently repeating the last one turns
 * a loop bug into a passing test.
 */
export class FakeModelProvider implements TextProvider, Transcriber {
  readonly requests: ModelRequest[] = [];
  /**
   * The transcriptions asked for, in order (plan 0041).
   *
   * Kept in its own list rather than mixed into {@link requests}, so a test can
   * say "the second provider call is byte for byte what a typed turn sends"
   * without first having to skip past the transcription. That assertion is the
   * one that holds the plan's central claim: from the message onward there is no
   * such thing as a spoken turn.
   */
  readonly transcriptions: TranscriptionRequest[] = [];
  /**
   * The moderation checks asked for, in order (plan 0236, section 4).
   *
   * In their own list, for the reason {@link transcriptions} is: every turn
   * that ends in model written words is checked, and a test about the turn
   * should not have to skip past the check to find the request it means.
   */
  readonly moderations: ModelRequest[] = [];

  private readonly replies: (ModelReply | Error)[];
  private readonly heard: (string | Error)[];
  private readonly verdicts: (string | ModelReply | Error | Promise<never>)[] =
    [];

  constructor(
    replies: (ModelReply | Error)[] = [],
    heard: (string | Error)[] = []
  ) {
    this.replies = [...replies];
    this.heard = [...heard];
  }

  /**
   * Script what the next transcription answers, or throws.
   *
   * A separate queue from the reply script rather than sharing one, because the
   * two calls happen at different moments for different reasons and a test that
   * had to interleave them would be asserting the order of the implementation
   * rather than of the feature.
   */
  willHear(...results: (string | Error)[]): this {
    this.heard.push(...results);
    return this;
  }

  /**
   * Script what the next moderation checks answer: a word the classifier
   * would write, a whole reply (to give the check a usage that is priced), an
   * error to throw, or a promise that never settles (a hung call).
   *
   * **Unlike the other two scripts, running out answers `ok`.** The check runs
   * after every turn that ends in model written words, so a default that threw
   * would make every test of the turn script a verdict it is not about. A test
   * about moderation scripts what it means.
   */
  willModerate(
    ...verdicts: (string | ModelReply | Error | Promise<never>)[]
  ): this {
    this.verdicts.push(...verdicts);
    return this;
  }

  /** A reply that is only text: what an off topic redirect or an answer looks like. */
  static says(text: string): ModelReply {
    return { text, toolCalls: [], usage: null };
  }

  /**
   * A reply that asks for one tool and says nothing yet.
   *
   * `handles` is what a real provider attaches to the call and expects back on
   * the next request: an id, and an opaque continuity token. They are optional
   * here because most tests do not care, and they exist because one test very
   * much does — the loop has to replay them unread, and a fake that could not
   * carry them could not prove it.
   */
  static calls(
    name: string,
    args: Record<string, unknown>,
    handles: { id?: string; signature?: string } = {}
  ): ModelReply {
    return { text: '', toolCalls: [{ name, args, ...handles }], usage: null };
  }

  /** A turn's call: the next scripted reply, recorded in {@link requests}. */
  async generate(request: ModelRequest): Promise<ModelReply> {
    this.requests.push(request);
    const next = this.replies.shift();
    if (next === undefined) {
      throw new Error(
        `FakeModelProvider ran out of scripted replies (call ${this.requests.length})`
      );
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  }

  /**
   * A moderation check's call: the next scripted verdict, `ok` when none is
   * left, recorded in {@link moderations}.
   */
  async moderate(request: ModelRequest): Promise<ModelReply> {
    this.moderations.push(request);
    const verdict = this.verdicts.shift() ?? 'ok';
    if (verdict instanceof Error) {
      throw verdict;
    }
    const answer = await verdict;
    return typeof answer === 'string' ? FakeModelProvider.says(answer) : answer;
  }

  /**
   * Scripted the same way, and for the same reason (plan 0041).
   *
   * **No audio is ever inspected here and none is ever sent anywhere.** Rule A4
   * covers a recording exactly as it covers a prompt, and this class is what
   * makes the whole voice path testable without a byte leaving the process.
   *
   * Running out throws rather than answering silence, which is the same rule
   * {@link generate} follows: a provider that heard nothing is a state both
   * callers handle (a spoken turn says so and runs no turn; a voice comment
   * records that it has no transcript), so a test that means it scripts `''`
   * and a test that scripted nothing has a bug worth failing on.
   */
  async transcribe(request: TranscriptionRequest): Promise<Transcription> {
    this.transcriptions.push(request);
    const next = this.heard.shift();
    if (next === undefined) {
      throw new Error(
        `FakeModelProvider ran out of scripted transcriptions (call ${this.transcriptions.length})`
      );
    }
    if (next instanceof Error) {
      throw next;
    }
    return { text: next, audioSeconds: FAKE_AUDIO_SECONDS };
  }
}
