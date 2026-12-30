/**
 * One resend for a write whose answer was lost.
 *
 * A write can reach the API, commit, and still end here as a failure: the
 * request timed out while the API worked, the connection dropped before the
 * response arrived, a proxy in front of the API answered 5xx after the API had
 * answered, or the API committed and then failed while answering (an internal
 * error). Reported as a plain failure, the model asks the user to approve the
 * same change again, and the new approval carries a NEW idempotency key: the
 * API would then write a second time.
 *
 * So the handler's client resends a mutation ONCE when it fails with
 * UPSTREAM_UNAVAILABLE (timeout, network error, unreadable or failed 5xx, or an
 * internal error the API reported), with the same variables, therefore the
 * same `clientRequestId`. The API reserves the key as the first statement of
 * the write's own transaction, so either it committed and answers the resend
 * with what it wrote (./request-id.ts), or it rolled back with the key and the
 * resend is the first attempt that counts. A key whose first request is still
 * running answers IDEMPOTENCY_KEY_IN_PROGRESS, which means "not done yet, ask
 * again shortly": that one resend waits and asks again (`IN_PROGRESS_DELAYS_MS`),
 * sending nothing new, since the API did not run it.
 *
 * Only a mutation carrying a `clientRequestId` is resent (every mutation this
 * server sends does, see ./define-tool.ts); a query is never resent here. When
 * the resend fails, the outcome is unknown: authentication, authorization,
 * validation and rate limits can refuse it before the key lookup, and even
 * replaying a committed result can fail on its read path. The change may have been
 * made, and must be checked with a read tool before the user is asked to
 * approve it again (a new approval is a new key). A refusal of the resend
 * proves nothing about whether the first request committed.
 *
 * A write sent with `answerBy` (when the MCP call's answer is due) is resent
 * only while at least `MIN_RESEND_MS` are left before then: a resend the client
 * would never hear is not started, and the outcome is reported unknown at once.
 * A write the API client did not send at all (its access token came after the
 * answer was due) wrote nothing, and is reported as such, not as lost; a resend
 * it did not send leaves the first request's outcome unknown, as no resend does.
 */
import { BugSecureError, type BugSecureErrorOptions, type ErrorCode } from '../../errors.js';
import {
  deadlineOf,
  type GraphQLClient,
  type RequestOptions,
  RequestNotSentError,
  type TypedDocument,
} from '../../graphql/client.js';
import type { Logger } from '../../logger.js';
import { CHECK_BEFORE_REAPPROVING } from './request-id.js';

/** How long the resend waits before asking again, each time the API says the first request still runs. */
export const IN_PROGRESS_DELAYS_MS: readonly number[] = [500, 1_500];

/** The least time a resend (or another ask after IN_PROGRESS) needs before the answer is due. */
export const MIN_RESEND_MS = 1_000;

/**
 * How long a write the client did not send at all waits before its one extra try. What stops it
 * (a token endpoint answering an error under load, a name that did not resolve, a server that
 * refused connections while it restarted) often passes within a moment, and a try made at once
 * mostly meets the same failure. Kept short, as the call's time also carries the write and its
 * answer: the wait is made only when the try still has `MIN_RESEND_MS` after it.
 */
export const NOT_SENT_RETRY_WAIT_MS = 500;

/** What is left before the answer is due; unbounded without a deadline (the client's rule, `deadlineOf`). */
const timeLeft = (answerBy: number | undefined): number => {
  const due = deadlineOf(answerBy);
  return due === undefined ? Number.POSITIVE_INFINITY : due - Date.now();
};

/** What to do when a change's outcome is unknown. */
export const OUTCOME_UNKNOWN_HINT =
  'The change may already have been made. Do not retry it, and do not ask the user to approve it again ' +
  `yet: ${CHECK_BEFORE_REAPPROVING}`;

/**
 * What a write is, for the answers it ends in when this attempt did not settle it. The rule, stated
 * once, of what each is said to have done:
 * - `change` (the default): a write the tool makes on BugSecure. Not sent: this attempt did not
 *   write it. Sent, and its outcome unknown: it may have been made, so it is checked with the read
 *   tool before it is retried or approved again (`OUTCOME_UNKNOWN_HINT`).
 * - `registration`: the request for the user’s approval of a change (src/tools/approval.ts). It
 *   changes nothing on BugSecure: only the user’s decision on it lets the change go out. Not sent:
 *   nothing was sent, and the user was not asked (`NOT_ASKED`); sent, refused for its access token
 *   (nothing ran), and not sent again: it says so, and that the user was not asked. Sent, and its
 *   outcome unknown: the request may have been registered, but nothing was changed and this call did
 *   not ask the user, and calling again finds it or registers it, then asks the user once
 *   (`REGISTRATION_UNKNOWN_HINT`).
 */
export type WriteSubject = 'change' | 'registration';

/** How a registration that was not sent is said: nothing of it happened. */
export const NOT_ASKED = 'Nothing was sent, and the user was not asked to approve anything';

/** What to do after a registration that was not sent in time. */
export const ASK_AGAIN_HINT =
  'Call the tool again with the same arguments if the user still wants the change: BugSecure then asks them to approve it.';

/** What to do when a registration's outcome is unknown. */
export const REGISTRATION_UNKNOWN_HINT =
  'Call the tool again with the same arguments if the user still wants the change: it finds the request ' +
  'if BugSecure registered it, or registers it, and asks them once (one they approved meanwhile under ' +
  'BugSecure → Settings → Agent approvals sends the change at once).';

export interface WriteRetryOptions {
  readonly logger: Logger;
  /** Waits between IN_PROGRESS answers (default `IN_PROGRESS_DELAYS_MS`); tests shorten them. */
  readonly inProgressDelaysMs?: readonly number[];
  /**
   * The writes are ones the user approved: one this attempt did not send leaves its approval
   * unused, and its answer says what calling again does (`approvedNotSent`). Not for the
   * registration of an approval.
   */
  readonly approved?: boolean;
  /**
   * Called when this call may have written: the rule, stated once. A request for the write left and
   * BugSecure did not say it ran nothing for it: it answered with the write's result, or its answer
   * was lost (the outcome then stays unknown, whatever comes after). Never for a call from which
   * nothing left, nor for one whose requests BugSecure refused (for their token, or otherwise): it
   * ran nothing for those. The transport keeps the answer of such a call (hosted: never swapped for
   * a 401 that would have it retried under a new approval). One that throws is logged (the error's
   * name and message), and the write's answer stands.
   */
  readonly onMayHaveWritten?: (() => void) | undefined;
  /** What the writes are, for their answers (default `change`): see `WriteSubject`. */
  readonly subject?: WriteSubject | undefined;
}

const isMutation = (query: string): boolean => /^\s*mutation\b/.test(query);

const hasRequestId = (variables: unknown): boolean => {
  return (
    typeof variables === 'object' &&
    variables !== null &&
    typeof (variables as { clientRequestId?: unknown }).clientRequestId === 'string'
  );
};

const isLost = (error: unknown): error is BugSecureError => {
  return error instanceof BugSecureError && error.code === 'UPSTREAM_UNAVAILABLE';
};

const wait = (ms: number, signal: AbortSignal | undefined): Promise<void> => {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

/**
 * The token providers' failures that may pass by themselves (src/auth/stdio/session.ts,
 * src/auth/hosted/token-exchange.ts): the refresh or the exchange failed for a reason other than a
 * refused grant (the token endpoint unreachable, or answering an error), and, locally, another
 * process holding the credentials lock. Not: an expired or revoked session, not being signed in,
 * no usable permission, a token of the wrong kind; the next try would fail the same way.
 */
export const PASSING_TOKEN_FAILURES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'UPSTREAM_UNAVAILABLE',
  'CREDENTIALS_BUSY',
]);

/**
 * Whether a write the client did not send may get out on a second try: its cause may pass (a token
 * provider's passing failure, or no connection: a name that did not resolve, a refused connection).
 * A provider failure that carries instructions of its own (a stale credentials lock: stop every
 * process, then remove it) does not pass by itself, whatever its code: only an ordinarily busy lock,
 * which carries none, is worth a second try.
 */
const mayPass = (error: RequestNotSentError): boolean =>
  error.reason === 'no-connection' ||
  (error.reason === 'no-token' &&
    PASSING_TOKEN_FAILURES.has(error.code) &&
    ownInstructions(error) === undefined);

/** A token provider's own instructions for its failure, as it gave them (not the client's default). */
const ownInstructions = (error: RequestNotSentError): string | undefined =>
  error.reason === 'no-token' && error.cause instanceof BugSecureError ? error.cause.hint : undefined;

/**
 * What to do after an approved write this attempt did not send. The approval the user gave is
 * still unused, so a call with the same arguments finds it and sends the change at once, with no
 * second look; and if another call used it meanwhile (the same change asked for twice at once),
 * the change may already be made.
 */
export const NOT_SENT_HINT =
  'Calling this tool again with the same arguments while the user’s approval is still valid sends this ' +
  'change at once, without asking them again: ask the user whether they still want it before calling ' +
  'again. If another call may have used that approval (the same change asked for twice at once), ' +
  CHECK_BEFORE_REAPPROVING;

/**
 * The rule, stated once, for what a not-sent answer says about calling again. Every answer for a
 * write the user approved that this attempt did not send, whatever stopped it (time ran out, no
 * access token could be had, the framework would not start it), carries NOT_SENT_HINT, and it is
 * the answer's one instruction about calling again: a cause whose own guidance is to retry (time,
 * a token provider's failure that may pass) gives way to it, and a cause whose guidance is about
 * something else (sign in again, a permission) keeps it, before NOT_SENT_HINT. No other answer
 * carries it: not the registration of an approval, not a read.
 */
export const approvedNotSent = (
  cause?: RequestNotSentError,
): Pick<BugSecureErrorOptions, 'hint' | 'addendum'> =>
  cause?.reason === 'no-token' && !mayPass(cause) ? { addendum: NOT_SENT_HINT } : { hint: NOT_SENT_HINT };

/** Why a change was not sent, said before the cause's message: first try, and after a refused token. */
const CHANGE_NOT_SENT: Readonly<Record<RequestNotSentError['reason'], readonly [string, string]>> = {
  due: [
    'this call ran out of time before it could be sent to BugSecure with a valid access token.',
    'this call ran out of time before it could be sent to BugSecure with a valid access token.',
  ],
  'no-token': [
    'it could not get an access token for the BugSecure API, so it was not sent. ',
    'the BugSecure API refused its access token, and no fresh one could be had to send it again. ',
  ],
  'no-connection': [
    '',
    'the BugSecure API refused its access token, and it could not be reached again to send it with a fresh one. ',
  ],
};

/** The same of a registration: after `NOT_ASKED` (first try), or after it was refused for its token. */
const REGISTRATION_NOT_SENT: Readonly<Record<RequestNotSentError['reason'], readonly [string, string]>> = {
  due: [
    'this call ran out of time before the request for their approval could be sent to BugSecure with a valid access token.',
    'this call ran out of time before it could be sent again with a fresh one',
  ],
  'no-token': [
    'no access token for the BugSecure API could be had to send the request for their approval. ',
    'no fresh one could be had to send it again',
  ],
  'no-connection': ['', 'the BugSecure API could not be reached again to send it with a fresh one'],
};

/** What a write not sent is said to be, by what it is (`WriteSubject`); the cause's message follows. */
const notSentMessage = (error: RequestNotSentError, subject: WriteSubject, refused: boolean): string => {
  const cause = error.reason === 'due' ? '' : error.message;
  if (subject === 'change')
    return `This attempt did not write this change: ${CHANGE_NOT_SENT[error.reason][refused ? 1 : 0]}${cause}`;
  return refused
    ? `The request for the user’s approval was refused for its access token, and ${REGISTRATION_NOT_SENT[error.reason][1]}: ` +
        `the user was not asked to approve anything.${cause === '' ? '' : ` ${cause}`}`
    : `${NOT_ASKED}: ${REGISTRATION_NOT_SENT[error.reason][0]}${cause}`;
};

/**
 * The failure a write ends in when the API client did not send it: the API ran nothing for this
 * attempt. Said of this attempt and this change only, so it stays true for one part of several,
 * after others were written, and when another call made the same change with the same approval.
 * Time ran out: the message says so, and an approved write's answer adds what calling again does.
 * No access token could be had: the provider's own failure (code, guidance), not a lost answer.
 * No connection could be made: the API could not be reached, and ran nothing for it. After a request
 * refused for its access token (a 401: it went out, and nothing ran), it says so: it could not be
 * sent again, not that it was never sent. `refused`: whether any try of this write was refused so,
 * as a later try that could not be sent does not undo what an earlier one met. A registration says
 * the same of itself (`WriteSubject`).
 */
const notSent = (
  error: RequestNotSentError,
  approved: boolean,
  subject: WriteSubject,
  refused = error.tokenRefused,
): BugSecureError => {
  const message = notSentMessage(error, subject, refused);
  return error.reason === 'due'
    ? new BugSecureError('CALL_DEADLINE', message, {
        cause: error,
        ...(approved ? approvedNotSent(error) : subject === 'registration' ? { hint: ASK_AGAIN_HINT } : {}),
      })
    : new BugSecureError(error.code, message, {
        requiredScopes: error.requiredScopes,
        scopeMatch: error.scopeMatch,
        ...(error.hint === undefined ? {} : { hint: error.hint }),
        cause: error,
        ...(approved ? approvedNotSent(error) : {}),
      });
};

/**
 * What became of the one resend: none was made (no time), none could be sent (no access token could
 * be had, or no connection made: its cause is named), one was answered without confirming the
 * change, or one was refused for its access token (running nothing) and could not be sent again.
 */
type Resend = 'none' | 'not-sent' | 'unconfirmed' | 'token-refused';

const RESEND: Readonly<Record<Resend, string>> = {
  none: 'this call had no time left to resend it with the same idempotency key',
  'not-sent': 'its resend with the same idempotency key could not be sent',
  unconfirmed: 'one resend with the same idempotency key got no confirmation either',
  'token-refused':
    'one resend with the same idempotency key was refused for its access token, and could not be sent again',
};

/**
 * The failure a write ends in when its request did not confirm it, and the resend did not either or
 * could not be made. `unsent`: why the resend, or asking again, could not be sent (no access token,
 * no connection), named however far the resend got, and when it will not pass by itself (the
 * session expired, not signed in) its own guidance comes first, as the read tools that check the
 * outcome need it too; the outcome stays unknown. What it may have done is said by what it is
 * (`WriteSubject`).
 */
const outcomeUnknown = (
  cause: unknown,
  resend: Resend,
  subject: WriteSubject,
  unsent?: RequestNotSentError,
): BugSecureError => {
  // BugSecureError messages are safe to show (upstream text is already fenced).
  // Raw errors may contain secrets. Keep the resend's hint out: advice to retry
  // or approve again is unsafe until the first request's outcome is checked.
  // `cause` is the last answer that came back: the resend's only when it was one.
  const detail =
    cause instanceof BugSecureError
      ? `The ${resend === 'unconfirmed' ? 'resend' : 'request'} failed: ${cause.message}\n\n`
      : '';
  // Why the resend could not settle it: the failure that stopped it, however far it got.
  const why =
    unsent === undefined
      ? ''
      : resend === 'unconfirmed'
        ? `, and asking again could not be sent: ${unsent.message}`
        : `: ${unsent.message}`;
  const registration = subject === 'registration';
  const message =
    detail +
    `BugSecure did not confirm ${registration ? 'the request for the user’s approval' : 'this change'} (the ` +
    'request was sent, then its answer was lost or was an error on BugSecure’s side, and ' +
    `${RESEND[resend]}${why}). ` +
    (registration
      ? 'It may have been registered, but nothing was changed, and this call did not ask the user.'
      : 'The first request may still have been made.');
  const instead = registration ? REGISTRATION_UNKNOWN_HINT : OUTCOME_UNKNOWN_HINT;
  if (unsent !== undefined && !mayPass(unsent))
    return new BugSecureError(unsent.code, message, {
      requiredScopes: unsent.requiredScopes,
      scopeMatch: unsent.scopeMatch,
      ...(unsent.hint === undefined ? {} : { hint: unsent.hint }),
      addendum: instead,
      cause,
    });
  return new BugSecureError('UPSTREAM_UNAVAILABLE', message, { hint: instead, cause });
};

/** `graphql`, with each write resent once, under the same key, when its answer was lost. */
export const resendingLostWrites = (graphql: GraphQLClient, options: WriteRetryOptions): GraphQLClient => {
  const delays = options.inProgressDelaysMs ?? IN_PROGRESS_DELAYS_MS;
  const subject = options.subject ?? 'change';
  return {
    async request<TResult, TVariables>(
      document: TypedDocument<TResult, TVariables>,
      variables: TVariables,
      requestOptions: RequestOptions = {},
    ): Promise<TResult> {
      if (!isMutation(document.toString()) || !hasRequestId(variables)) {
        return graphql.request(document, variables, requestOptions);
      }
      const { signal } = requestOptions;
      // An observer that throws never changes what the write answers: logged, and the answer stands.
      // The observer is the embedder's own code, given nothing of the call, so its error's message is
      // the embedder's own text: logged with its name (capped as every field is) for the embedder to
      // find its bug. No stack: no error this logger writes carries one.
      const mayHaveWritten = (): void => {
        try {
          options.onMayHaveWritten?.();
        } catch (error) {
          options.logger.error('the observer of a write that may have been made failed', {
            errorName: error instanceof Error ? error.name : typeof error,
            errorMessage:
              error instanceof Error ? error.message : typeof error === 'string' ? error : undefined,
          });
        }
      };
      // The first send. One the client did not send at all is tried once more, under the same key,
      // after a moment (`NOT_SENT_RETRY_WAIT_MS`), when its cause may pass and time allows for the
      // wait and the try: the API ran nothing for it, so a second try costs nothing, and only if that is not
      // sent either does the write end as not written by this attempt.
      let first: unknown;
      // Whether a try went out and was refused for its access token: known for the whole write.
      let refused = false;
      for (let tries = 0; ; tries += 1) {
        try {
          const result = await graphql.request(document, variables, requestOptions);
          mayHaveWritten();
          return result;
        } catch (error) {
          if (signal?.aborted) throw error;
          if (error instanceof RequestNotSentError) {
            refused ||= error.tokenRefused;
            if (
              tries === 0 &&
              mayPass(error) &&
              timeLeft(requestOptions.answerBy) >= NOT_SENT_RETRY_WAIT_MS + MIN_RESEND_MS
            ) {
              options.logger.info('write not sent; trying once more after a moment, nothing ran');
              await wait(NOT_SENT_RETRY_WAIT_MS, signal);
              continue;
            }
            throw notSent(error, options.approved === true, subject, refused);
          }
          if (!isLost(error)) throw error;
          // The answer was lost: the write may have been made, whatever the resend finds.
          mayHaveWritten();
          first = error;
          break;
        }
      }
      // A request left: from here on, a failure leaves the outcome unknown.
      if (timeLeft(requestOptions.answerBy) < MIN_RESEND_MS) {
        options.logger.info('write answer lost; no time left in this call for the resend');
        throw outcomeUnknown(first, 'none', subject);
      }
      options.logger.info('write answer lost; resending once with the same idempotency key');
      // The one resend. IN_PROGRESS means the API holds the key for a request still
      // running and ran nothing for this one, so asking again after a pause stays
      // within that single resend.
      // The last answer that came back: the first request's, then each "still running".
      let answered = first;
      for (let attempt = 0; ; attempt += 1) {
        try {
          const result = await graphql.request(document, variables, requestOptions);
          mayHaveWritten();
          return result;
        } catch (error) {
          if (signal?.aborted) throw error;
          // Not sent in time: the outcome is the one of what was sent before (a resend counts if it
          // was answered "still running", or went out and was refused for its access token).
          if (error instanceof RequestNotSentError) {
            const resend: Resend =
              attempt > 0
                ? 'unconfirmed'
                : error.tokenRefused
                  ? 'token-refused'
                  : error.reason === 'due'
                    ? 'none'
                    : 'not-sent';
            // A failure of the token provider or of the connection is named, whatever the label.
            throw outcomeUnknown(answered, resend, subject, error.reason === 'due' ? undefined : error);
          }
          const code = error instanceof BugSecureError ? error.code : undefined;
          const inProgress = code === 'REQUEST_IN_PROGRESS';
          const delay = delays[attempt];
          if (
            inProgress &&
            delay !== undefined &&
            timeLeft(requestOptions.answerBy) - delay >= MIN_RESEND_MS
          ) {
            answered = error;
            await wait(delay, signal);
            continue;
          }
          // A refusal may precede the key lookup, or come from reading a committed
          // result. Neither establishes that the first request did not commit.
          throw outcomeUnknown(error, 'unconfirmed', subject);
        }
      }
    },
  };
};
