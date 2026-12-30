/**
 * A tiny GraphQL-over-HTTP client for the BugSecure API.
 *
 * - Native `fetch`, JSON POST, one request per call (no batching, no cache).
 * - Documents are codegen'd `TypedDocumentString`s: the query text and its
 *   result/variables types travel together, so a tool cannot send variables
 *   of the wrong shape or misread the result.
 * - Every request has a timeout and a response-size cap, and honours the
 *   caller's AbortSignal (MCP cancellation).
 * - Errors become actionable BugSecureErrors (see ./errors.ts); upstream
 *   internals are never relayed.
 * - When the API rejects the access token (HTTP 401, or HTTP 200 with a
 *   GraphQL `UNAUTHENTICATED` error, which is how the BugSecure API reports
 *   it) the token is invalidated and the request retried once with a fresh
 *   one. That covers a token revoked, or signed with a key the API no longer
 *   has, between our expiry check and use. A second rejection is
 *   SESSION_EXPIRED: never a loop.
 */
import * as z from 'zod';

import { BugSecureError } from '../errors.js';
import {
  baseHeaders,
  DEFAULT_MAX_RESPONSE_BYTES,
  type FetchFn,
  mapNetworkError,
  readTextCapped,
  withTimeout,
} from '../http.js';
import { type Logger, silentLogger } from '../logger.js';
import { GraphQLErrorSchema, mapGraphQLErrors } from './errors.js';

/** Structural type of a codegen'd document (see generated.ts `TypedDocumentString`). */
export interface TypedDocument<TResult, TVariables> {
  __apiType?: (variables: TVariables) => TResult;
  toString(): string;
}

export type ResultOf<D> = D extends TypedDocument<infer R, unknown> ? R : never;
export type VariablesOf<D> = D extends TypedDocument<unknown, infer V> ? V : never;

/** Supplies API access tokens (stdio: from the keychain; hosted: via token exchange). */
export interface AccessTokenProvider {
  getAccessToken(signal?: AbortSignal): Promise<string>;
  /**
   * Called when the API rejected `token` (HTTP 401 or GraphQL UNAUTHENTICATED),
   * so the provider stops handing it out: the next `getAccessToken` must mint
   * a new one (refresh / re-exchange) rather than return it again.
   */
  invalidate(token: string): void;
}

export interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
  /**
   * When the answer must have arrived (absolute, ms): each wait for an access
   * token (before the request, and again after a rejected one) ends then; a
   * request is not handed to fetch once it has passed (checked last, after the
   * request is built, with nothing awaited before fetch is called); and the
   * request's timeout is the client's, shortened to what is left. A request
   * not sent for this is a `RequestNotSentError`. One sent and not answered in
   * time is a timeout (`UPSTREAM_UNAVAILABLE`), as the client's own timeout
   * is, never a cancellation: such a write is resent once under its key when
   * time allows (tools/shared/write-retry.ts). A value that is not a finite
   * time (Infinity, -Infinity, NaN) sets no deadline (`deadlineOf`).
   */
  readonly answerBy?: number | undefined;
}

export interface GraphQLClient {
  request<TResult, TVariables>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    options?: RequestOptions,
  ): Promise<TResult>;
}

export interface GraphQLClientOptions {
  readonly url: string;
  readonly tokens: AccessTokenProvider;
  readonly timeoutMs: number;
  /**
   * The fetch to send with (default: the global one). The client takes a refused connection or a
   * name that did not resolve as proof that the API ran nothing for the request, and says so of a
   * write (`NO_CONNECTION_CODES`). Node's own fetch sends a written request again only after a 421
   * (Misdirected Request), which says the request was not processed: a refused connection then
   * ends a request written once, and "not written" still holds. With a fetch that may retry a
   * request it has written for any other reason (an HTTP/2 agent, a retrying interceptor, a
   * dispatcher retrying POST), a refused connection is not that proof: do not use one for writes.
   */
  readonly fetch?: FetchFn;
  readonly logger?: Logger;
  readonly maxResponseBytes?: number;
}

const ResponseSchema = z.object({
  data: z.unknown().optional(),
  errors: z.array(GraphQLErrorSchema).optional(),
});

/** Sentinel: the API refused the access token (see `attempt`). */
const REJECTED: unique symbol = Symbol('rejected');

const operationName = (query: string): string | undefined => {
  return /\b(?:query|mutation)\s+([_A-Za-z][_0-9A-Za-z]*)/.exec(query)?.[1];
};

/**
 * The deadline an `answerBy` sets: a finite time. Anything else (Infinity, -Infinity, NaN) sets
 * none, for every use of it here and in the resend of writes (tools/shared/write-retry.ts).
 */
export const deadlineOf = (answerBy: number | undefined): number | undefined =>
  answerBy !== undefined && Number.isFinite(answerBy) ? answerBy : undefined;

/** One request's timeout: the client's, shortened to what is left before the deadline (never under 1 ms). */
const timeoutFor = (timeoutMs: number, answerBy: number | undefined): number =>
  // Whole milliseconds: AbortSignal.timeout refuses a fraction.
  answerBy === undefined ? timeoutMs : Math.max(1, Math.floor(Math.min(timeoutMs, answerBy - Date.now())));

/**
 * A request the client did not send: its answer was due first (its access token came too late, or
 * the fresh one after the API refused the first), no access token could be had at all (the token
 * provider failed: its own code, message and hint are kept), or no connection to the API could be
 * made (`NO_CONNECTION_CODES`). For a caller that reads only the code, it is the timeout or the
 * failure it always was; a write's caller can tell from it that the API ran nothing for this
 * request (tools/shared/write-retry.ts): a refused token is refused before anything runs.
 */
export class RequestNotSentError extends BugSecureError {
  /** Whether it was sent once, and refused for its access token, before it could not be sent again. */
  readonly tokenRefused: boolean;
  /**
   * `due`: its answer was due before it could be sent; `no-token`: the token provider failed;
   * `no-connection`: no connection to the API could be made.
   */
  readonly reason: 'due' | 'no-token' | 'no-connection';

  constructor(
    tokenRefused: boolean,
    providerFailure?: BugSecureError,
    reason: 'no-token' | 'no-connection' = 'no-token',
  ) {
    super(
      providerFailure?.code ?? 'UPSTREAM_UNAVAILABLE',
      providerFailure?.message ??
        (tokenRefused
          ? 'The BugSecure API timed out: the answer was due before the request, refused for its access token, could be sent again.'
          : 'The BugSecure API timed out: the answer was due before the request could be sent.'),
      providerFailure === undefined
        ? {}
        : {
            requiredScopes: providerFailure.requiredScopes,
            scopeMatch: providerFailure.scopeMatch,
            // The provider's own guidance; for its passing failure, what failed said as it is (signing
            // in, the API itself not reached; or, after the API refused the token, getting a fresh
            // one), not the code's "could not be reached".
            ...(providerFailure.hint !== undefined
              ? { hint: providerFailure.hint }
              : reason === 'no-token' && providerFailure.code === 'UPSTREAM_UNAVAILABLE'
                ? { hint: tokenRefused ? FRESH_TOKEN_FAILED_HINT : SIGN_IN_FAILED_HINT }
                : {}),
            ...(providerFailure.addendum === undefined ? {} : { addendum: providerFailure.addendum }),
            cause: providerFailure,
          },
    );
    this.tokenRefused = tokenRefused;
    this.reason = providerFailure === undefined ? 'due' : reason;
  }
}

/**
 * Network failures that prove the API ran nothing for the request, by the code of the error Node's
 * fetch gives as its cause: the last connection was never made (and a request written before it,
 * which only a 421 makes Node's fetch send again, was not processed: see `GraphQLClientOptions.fetch`). ENOTFOUND and EAI_AGAIN come from resolving the API's name (no address, or none for
 * now): before any connection exists, and a connection already open is reused without a lookup.
 * ECONNREFUSED comes from opening the connection (the peer answered with a reset): an open
 * connection that is reset reports ECONNRESET instead. Left out, as they can come after the request
 * was written: ECONNRESET, EPIPE, ETIMEDOUT, EHOSTUNREACH and ENETUNREACH (which can also end a
 * connection already open), and undici's own codes, whose meaning may change with its version.
 */
const NO_CONNECTION_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

const codeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

/** Whether a failed fetch made no connection at all: its cause, or every address it tried, says so. */
const noConnectionMade = (error: unknown): boolean => {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof AggregateError)
    return cause.errors.length > 0 && cause.errors.every((e) => NO_CONNECTION_CODES.has(String(codeOf(e))));
  return NO_CONNECTION_CODES.has(String(codeOf(cause)));
};

/** A token provider that could not get a token for now: signing in failed, the API was not reached. */
export const SIGN_IN_FAILED_HINT =
  'Signing in to the BugSecure API failed for now (the API itself was not reached); try again shortly.';

/** The same, once the API had refused the access token: it was reached, getting a fresh token failed. */
const FRESH_TOKEN_FAILED_HINT =
  'The BugSecure API refused the access token, and getting a fresh one failed for now; try again shortly.';

/** The longest a timer can wait: Node fires a longer one at once (TimeoutOverflowWarning). */
const MAX_TIMER_MS = 2 ** 31 - 1;

export const createGraphQLClient = (options: GraphQLClientOptions): GraphQLClient => {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const logger = options.logger ?? silentLogger;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  /**
   * An access token, waited for until `answerBy` at most. A refresh can be
   * shared (one per process in local mode, one per inbound token when hosted)
   * and must finish to keep the rotated refresh token, so it is never cancelled
   * here, only no longer waited for; how it ends after that is not this
   * request's concern. Running out is a timeout, never a cancellation; the
   * caller's own cancellation is the provider's to honour, as without `answerBy`.
   */
  const accessToken = async (requestOptions: RequestOptions, tokenRefused: boolean): Promise<string> => {
    const { signal, answerBy } = requestOptions;
    // A provider that cannot get a token fails before any request: said as a request not sent,
    // whether its promise rejects or it throws at once.
    let asked: Promise<string>;
    try {
      asked = options.tokens.getAccessToken(signal);
    } catch (error) {
      asked = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const token = asked.catch((error: unknown) => {
      if (error instanceof BugSecureError && !signal?.aborted)
        throw new RequestNotSentError(tokenRefused, error);
      throw error;
    });
    // No deadline, or one further off than a timer can wait for: nothing to bound.
    if (answerBy === undefined || answerBy - Date.now() > MAX_TIMER_MS) return token;
    token.catch(() => undefined); // a rejection after this request stopped waiting is not reported
    let timer: ReturnType<typeof setTimeout> | undefined;
    const due = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => {
          reject(new RequestNotSentError(tokenRefused));
        },
        Math.max(0, answerBy - Date.now()),
      );
    });
    try {
      const ready = await Promise.race([token, due]);
      // Ready, but only once the answer was due: the request is not sent.
      if (Date.now() >= answerBy) throw new RequestNotSentError(tokenRefused);
      return ready;
    } finally {
      clearTimeout(timer);
    }
  };

  const send = async (
    query: string,
    variables: unknown,
    token: string,
    requestOptions: RequestOptions,
    tokenRefused: boolean,
  ): Promise<Response> => {
    const { answerBy } = requestOptions;
    const init: RequestInit = {
      method: 'POST',
      headers: baseHeaders({
        'content-type': 'application/json',
        accept: 'application/graphql-response+json, application/json;q=0.9',
        authorization: `Bearer ${token}`,
      }),
      body: JSON.stringify({ query, variables, operationName: operationName(query) }),
      signal: withTimeout(requestOptions.signal, timeoutFor(options.timeoutMs, answerBy)),
      redirect: 'error', // never replay a bearer token to another location
    };
    // Built: the answer may have fallen due meanwhile. Checked last, with nothing awaited between
    // this check and the request, and outside the mapping of network errors below.
    if (answerBy !== undefined && Date.now() >= answerBy) throw new RequestNotSentError(tokenRefused);
    try {
      return await fetchFn(options.url, init);
    } catch (error) {
      if (!requestOptions.signal?.aborted && noConnectionMade(error))
        throw new RequestNotSentError(
          tokenRefused,
          new BugSecureError(
            'UPSTREAM_UNAVAILABLE',
            // True of the last connection, also after a 421 replay (see GraphQLClientOptions.fetch).
            'The BugSecure API could not be reached: its name did not resolve, or it refused the connection.',
            { cause: error },
          ),
          'no-connection',
        );
      return mapNetworkError(error, requestOptions.signal, 'The BugSecure API');
    }
  };

  /**
   * One round trip. Resolves to the response `data`, or to REJECTED when the
   * API refused the access token itself — as HTTP 401, or the way the GraphQL
   * API reports it: HTTP 200 with an `UNAUTHENTICATED` error. Anything else
   * becomes a BugSecureError.
   */
  const attempt = async (
    query: string,
    variables: unknown,
    token: string,
    op: string,
    requestOptions: RequestOptions,
    tokenRefused: boolean,
  ): Promise<unknown> => {
    const started = performance.now();
    const response = await send(query, variables, token, requestOptions, tokenRefused);
    if (response.status === 401) {
      await response.body?.cancel();
      logger.debug('graphql', { op, status: 401, ms: Math.round(performance.now() - started) });
      return REJECTED;
    }

    let text: string;
    try {
      text = await readTextCapped(response, maxBytes);
    } catch (error) {
      return mapNetworkError(error, requestOptions.signal, 'The BugSecure API');
    }
    logger.debug('graphql', { op, status: response.status, ms: Math.round(performance.now() - started) });

    if (response.status === 429) {
      throw new BugSecureError('RATE_LIMITED', 'The BugSecure API is rate limiting these requests.');
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new BugSecureError(
        response.status >= 500 ? 'UPSTREAM_UNAVAILABLE' : 'UPSTREAM_ERROR',
        `The BugSecure API returned an unreadable response (HTTP ${response.status}).`,
      );
    }
    const parsed = ResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new BugSecureError(
        'UPSTREAM_ERROR',
        `The BugSecure API returned an unexpected response (HTTP ${response.status}).`,
      );
    }
    const { data, errors } = parsed.data;
    if (errors && errors.length > 0) {
      if (errors.some((e) => e.extensions?.code === 'UNAUTHENTICATED')) return REJECTED;
      const mapped = mapGraphQLErrors(errors);
      logger.info('graphql error', { op, errorCode: mapped.code });
      throw mapped;
    }
    if (!response.ok || data === null || data === undefined) {
      throw new BugSecureError(
        response.status >= 500 ? 'UPSTREAM_UNAVAILABLE' : 'UPSTREAM_ERROR',
        `The BugSecure API request failed (HTTP ${response.status}).`,
      );
    }
    return data;
  };

  return {
    async request<TResult, TVariables>(
      document: TypedDocument<TResult, TVariables>,
      variables: TVariables,
      requestOptions: RequestOptions = {},
    ): Promise<TResult> {
      const query = document.toString();
      const op = operationName(query) ?? 'anonymous';
      // The deadline, read once by one rule for the token waits, the last check and the timeout.
      const bounded: RequestOptions = {
        signal: requestOptions.signal,
        answerBy: deadlineOf(requestOptions.answerBy),
      };

      // A rejected token is invalidated and the request retried ONCE with a
      // fresh one (stdio: refreshed; hosted: re-exchanged). The API refuses a
      // token in its auth guard, before the resolver runs, so retrying one of
      // the single-operation documents the tools send does not repeat a write.
      let token = await accessToken(bounded, false);
      let data = await attempt(query, variables, token, op, bounded, false);
      if (data === REJECTED) {
        options.tokens.invalidate(token);
        logger.info('access token rejected; retrying once with a fresh one', { op });
        token = await accessToken(bounded, true);
        data = await attempt(query, variables, token, op, bounded, true);
      }
      if (data === REJECTED) {
        options.tokens.invalidate(token);
        logger.info('graphql error', { op, errorCode: 'SESSION_EXPIRED' });
        throw new BugSecureError('SESSION_EXPIRED', 'The BugSecure session is no longer valid.');
      }
      // Shape is guaranteed by the operation + schema codegen; tools validate
      // their own output against their outputSchema before returning it.
      return data as TResult;
    },
  };
};
