/**
 * The hearing seam (plan 0235, section 7; plan 0226, section 2.2).
 *
 * A recording becomes words behind this interface and nothing above it knows
 * which engine did it. Today that is the deployment's own Whisper server
 * (`WhisperTranscriber`). The engine may change, and a change is one class
 * that implements {@link Transcriber} and one row in `registry.ts`.
 */

/**
 * A recording, on its way to being words (plan 0041, section 3.2).
 *
 * Separate from `ModelRequest` rather than an audio part on a turn, because it
 * is a different job: no tools, no history, and no reply to parse. What comes
 * back is the sentence and nothing else, and there is nothing to carry about
 * who spoke or what list they were looking at. That absence is the contract
 * rather than an omission.
 *
 * **Two callers, one seam.** A spoken assistant turn transcribes before running
 * the turn loop (plan 0041); a voice comment transcribes after the message is
 * already stored (plan 0045, section 4.1). Neither knows about the other.
 * `purpose` is the one thing that tells them apart, and only the transcriber
 * reads it: it picks the model and the lane (plan 0235, section 4).
 */
export interface TranscriptionRequest {
  audio: Uint8Array;
  /** What the browser recorded, checked against the service's whitelist first. */
  mimeType: string;
  /** BCP 47, the same locale the reply will be written in (section 2). */
  locale: string;
  /**
   * `turn` when somebody is waiting for an answer, `comment` when nobody is.
   * A turn runs on the fast model and ahead of every comment (plan 0235).
   */
  purpose: TranscriptionPurpose;
}

export type TranscriptionPurpose = 'turn' | 'comment';

/**
 * What a recording said, and how long it was (plan 0235, section 7).
 *
 * `audioSeconds` is measured by the transcriber after decoding, so it is the
 * length of the speech and not a guess from the byte count. Plan 0234 counts it
 * against a person's allowance.
 */
export interface Transcription {
  text: string;
  audioSeconds: number;
}

/**
 * What a transcriber instance is built from (plan 0226, section 2.2). The
 * timeout is per purpose because the two callers wait differently: a person
 * waits for a spoken turn, nobody waits for a voice comment (plan 0235,
 * section 6.2).
 */
export interface TranscriberInstanceOptions {
  /** The transcriber's base url, never empty: no instance is built without one. */
  baseUrl: string;
  turnTimeoutMs: number;
  commentTimeoutMs: number;
}

export interface Transcriber {
  /**
   * The recording, as the words in it, or an empty `text` when nothing was
   * heard.
   *
   * Empty is a real answer and not an error: it means the recording had nothing
   * recognisable in it, which is a thing people genuinely upload. A spoken turn
   * says so and runs no turn; a voice comment records that it has no transcript
   * and stays playable.
   *
   * Throws `ProviderRateLimitedError` and `ProviderUnavailableError` exactly as
   * a text provider does, so rule A5's answer needs no second implementation:
   * a spoken turn rate limited during transcription produces the same problem
   * body a rate limited typed turn produces.
   */
  transcribe(request: TranscriptionRequest): Promise<Transcription>;
}
