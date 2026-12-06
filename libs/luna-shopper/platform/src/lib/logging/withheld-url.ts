/**
 * A request whose address carries a secret that must never reach a log line
 * (backend plan 0288).
 *
 * pino-http writes the URL of every request on its request lines, and
 * `GlobalExceptionFilter` writes the URL and the route parameters of a request
 * that failed with a 500. A route whose path is a secret, such as the token of
 * an invite link, marks its requests with the address as it may be shown, and
 * both writers print that in place of the real one.
 *
 * A mark on the request rather than a list of paths in the platform, because
 * the platform knows no routes. A symbol, so nothing a client sends can set it.
 */
const URL_WITHHELD = Symbol.for('luna.logging.urlWithheld');

/** What the error log prints in place of withheld route parameters. */
export const WITHHELD_PARAMS = '[Withheld]';

/** Mark a request so every log line shows `shown` in place of its URL. */
export function withholdUrlFromLogs(req: object, shown: string): void {
  (req as Record<symbol, unknown>)[URL_WITHHELD] = shown;
}

/** Whether a request's URL was withheld from the logs. */
export function isUrlWithheld(req: unknown): boolean {
  return (
    typeof req === 'object' &&
    req !== null &&
    typeof (req as Record<symbol, unknown>)[URL_WITHHELD] === 'string'
  );
}

/**
 * The URL a log line may print for a request: the shown form when the request
 * is marked, else its own.
 */
export function loggedUrl(req: unknown): string | undefined {
  if (typeof req !== 'object' || req === null) {
    return undefined;
  }
  const shown = (req as Record<symbol, unknown>)[URL_WITHHELD];
  if (typeof shown === 'string') {
    return shown;
  }
  const { originalUrl, url } = req as { originalUrl?: string; url?: string };
  return originalUrl ?? url;
}

/**
 * The pino-http request serializer: the standard serialized request, with the
 * shown URL and no route parameters for a marked one, since the parameters
 * hold the same path in pieces. `raw` is the request it was made from, which
 * pino's standard serializer keeps beside the fields.
 */
export function serializeRequestWithheld<
  T extends { url?: string; params?: unknown },
>(serialized: T): T {
  const raw = (serialized as { raw?: unknown }).raw;
  if (isUrlWithheld(raw)) {
    serialized.url = loggedUrl(raw);
    serialized.params = WITHHELD_PARAMS;
  }
  return serialized;
}
