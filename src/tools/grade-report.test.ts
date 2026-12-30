import { readFileSync } from 'node:fs';

import { buildSchema, parse, validate } from 'graphql';
import { afterEach, describe, expect, it } from 'vitest';

import { PRUNED_SCHEMA_PATH } from '../../scripts/lib/operations.ts';
import {
  FAKE_WEB_URL,
  fakeAgentApprovals,
  fakeGraphQL,
  idempotentWrite,
  LOOKUP_OPERATIONS,
  lookups,
  type OperationHandler,
  operationNameOf,
  withoutLookups,
} from '../../test/helpers/fake-graphql.js';
import { certificate as issued, reportDetail } from '../../test/helpers/report-fixtures.js';
import { SAMPLE_ARGS } from '../../test/helpers/sample-args.js';
import { connectTools, type Harness, textOf } from '../../test/helpers/tool-harness.js';
import { BugSecureError } from '../errors.js';
import {
  type AccessTokenProvider,
  createGraphQLClient,
  type GraphQLClient,
  RequestNotSentError,
} from '../graphql/client.js';
import { mapGraphQLErrors } from '../graphql/errors.js';
import { createLogger } from '../logger.js';
import { GetGradeReviewStateDocument, GradeReportDocument } from '../graphql/generated.js';
import { NOT_SENT_HINT } from './shared/write-retry.js';

const ARGS = SAMPLE_ARGS.grade_report ?? {};
/** A Critical on a node whose published baseline is Critical (priority 1): no deviation to justify. */
const CRITICAL = {
  ...ARGS,
  vrtNodeId: 'server_side_injection.remote_code_execution_rce',
  severity: 'CRITICAL',
  cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  cvssScore: 9.8,
  reasoning: 'Any visitor runs commands on the server through the unauthenticated template preview endpoint.',
};
/** grade:write, plus profile:read for the staff check and triage:read for the report lookup. */
const GRADER = ['grade:write', 'profile:read', 'triage:read'] as const;

const certificate = {
  id: 'cert1',
  reference: 'BSC-2026-0042',
  reportId: 'r1',
  adjudicationId: 'adj1',
  status: 'ISSUED',
  graderSide: 'ORGANIZATION',
  currency: 'XOF',
  grossAmount: 500_000,
  withheldAmount: 25_000,
  netAmount: 475_000,
  issuedAt: '2026-09-23T10:00:00.000Z',
  appealClosesAt: '2026-10-07T10:00:00.000Z',
  dueAt: '2026-10-21T10:00:00.000Z',
};

const api = (grade: OperationHandler, overrides: Record<string, OperationHandler> = {}) => {
  const approvals = fakeAgentApprovals('approve');
  return {
    approvals,
    graphql: fakeGraphQL({ ...lookups(), ...approvals.handlers, GradeReport: grade, ...overrides }),
  };
};

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe('grade_report', () => {
  it('registers the exact grade for review, then grades and returns the certificate the organization now owes', async () => {
    const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }));
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', ARGS);

    expect(result.isError).toBeFalsy();
    const input = { ...ARGS, deviationReason: null, overrideAmount: null, amountReason: null };
    expect(approvals.created[0]?.parts).toEqual([{ operation: 'adjudicateReport', arguments: { input } }]);
    expect(withoutLookups(graphql.calls)).toEqual([
      {
        operation: 'GradeReport',
        variables: { clientRequestId: approvals.created[0]?.clientRequestId, input },
      },
    ]);
    expect(result.structuredContent).toEqual({ outcome: 'CERTIFICATE_ISSUED', certificate });
    // The message says what it is; the review page shows the grade, the report and the payout.
    expect(harness.prompts[0]?.url).toBe(`${FAKE_WEB_URL}/agent-approvals/${approvals.created[0]?.id ?? ''}`);
    expect(harness.prompts[0]?.message).toContain(
      'grade a report as your organisation (binding; it may issue a payout certificate)',
    );
    expect(harness.prompts[0]?.message).not.toContain('CVSS:3.1');
  });

  it('sends a deviation and an amount override with its reason', async () => {
    const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }));
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', {
      ...ARGS,
      severity: 'MEDIUM',
      deviationReason: 'Only reachable by authenticated members.',
      overrideAmount: 200_000,
      amountReason: 'Test environment only.',
    });

    expect(result.isError).toBeFalsy();
    const expected = {
      input: {
        severity: 'MEDIUM',
        deviationReason: 'Only reachable by authenticated members.',
        overrideAmount: 200_000,
        amountReason: 'Test environment only.',
      },
    };
    expect(approvals.created[0]?.parts[0]?.arguments).toMatchObject(expected);
    expect(withoutLookups(graphql.calls)[0]?.variables).toMatchObject(expected);
  });

  it('reports an organization’s CRITICAL grade as provisional when the API says it awaits review', async () => {
    const { graphql } = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () => ({
        reportAdjudication: { awaitingCriticalReview: true, criticalReview: null, supersedesId: null },
      }),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', CRITICAL);

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ outcome: 'AWAITING_CRITICAL_REVIEW', certificate: null });
    // The grade is read back once it is recorded, never before.
    expect(withoutLookups(graphql.calls).map((c) => [c.operation, c.variables.reportId])).toEqual([
      ['GradeReport', undefined],
      ['GetGradeReviewState', 'r1'],
    ]);
  });

  // A vulnerability disclosure programme: no reward, no review, no appeal. The API issues no
  // certificate for the Critical, and the grade recorded awaits nothing.
  it('reports a CRITICAL grade that awaits no review as final, with nothing owed', async () => {
    const { graphql } = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () => ({
        reportAdjudication: { awaitingCriticalReview: false, criticalReview: null, supersedesId: null },
      }),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', CRITICAL);

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ outcome: 'NO_REWARD_PAYABLE', certificate: null });
  });

  // A review can end between the write and the read-back: on a bug bounty programme the grade in
  // force is then the reviewed one, and the certificate, if the grid pays, came from the review.
  // Each way it ends is said as it is: nobody reviewed a grade whose review lapsed.
  it.each([
    ['confirmed', 'CONFIRMED', 'BugSecure has already reviewed it and confirmed it'],
    ['changed', 'CHANGED', 'BugSecure has already reviewed it and replaced it with its own grade'],
    [
      'let stand when the review lapsed',
      'LAPSED',
      'its review period has already ended without a review, so it stands',
    ],
  ])('does not say nothing is owed for a Critical BugSecure already %s', async (_how, outcome, said) => {
    // A changed grade is BugSecure's own, which replaced the organisation's.
    const grade = {
      awaitingCriticalReview: false,
      criticalReview: { outcome },
      supersedesId: outcome === 'CHANGED' ? 'adj-org' : null,
    };
    const { graphql } = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () => ({ reportAdjudication: grade }),
    });
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger({
      level: 'info',
      write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1', logger });

    const result = await harness.call('grade_report', CRITICAL);

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain(
      `The grade WAS recorded without a certificate, but ${said}; any certificate owed was issued then.`,
    );
    if (outcome === 'LAPSED') expect(text).not.toContain('reviewed it');
    expect(text).toContain('adjudication.criticalReview says how its review ended');
    expect(text).toContain('get_org_report');
    expect(text).toContain('list_org_certificates (the organisation’s id and this reportId)');
    expect(text).toContain('do not retry');
    expect(text).not.toContain('NO_REWARD_PAYABLE');
    expect(withoutLookups(graphql.calls).map((c) => c.operation)).toEqual([
      'GradeReport',
      'GetGradeReviewState',
    ]);
    // As the tool's other "the grade WAS recorded" answers: CONFLICT means refused, nothing sent.
    expect(lines.find((l) => l.msg === 'tool error')).toMatchObject({ errorCode: 'UPSTREAM_ERROR' });
  });

  // Between the write and the read-back the grade's review ended, then an appeal against it was decided
  // and replaced it: the grade in force carries no review of its own, but it replaced another.
  it('does not say nothing is owed for a Critical another grade has replaced since', async () => {
    const { graphql } = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () => ({
        reportAdjudication: { awaitingCriticalReview: false, criticalReview: null, supersedesId: 'adj-org' },
      }),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', CRITICAL);

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain(
      'The grade WAS recorded without a certificate, but another grade has replaced it since',
    );
    expect(text).toContain('list_org_certificates (the organisation’s id and this reportId)');
    expect(text).toContain('do not retry');
    expect(text).not.toContain('NO_REWARD_PAYABLE');
  });

  // The API answers a resent write with what the first one wrote (no certificate), and a review can
  // end while the answer is lost: the read-back, not the replayed answer, says what happened since.
  it('resends a lost grade under its key once, then says a review that ended meanwhile issued any certificate', async () => {
    const grade = idempotentWrite(() => ({ adjudicateReport: null }), { drop: 1 });
    const { graphql, approvals } = api(grade, {
      GetGradeReviewState: () => ({
        reportAdjudication: {
          awaitingCriticalReview: false,
          criticalReview: { outcome: 'CONFIRMED' },
          supersedesId: null,
        },
      }),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', CRITICAL);

    expect(grade.writes()).toBe(1);
    const sent = withoutLookups(graphql.calls);
    expect(sent.map((c) => c.operation)).toEqual(['GradeReport', 'GradeReport', 'GetGradeReviewState']);
    expect(new Set(sent.slice(0, 2).map((c) => c.variables.clientRequestId))).toEqual(
      new Set([approvals.created[0]?.clientRequestId]),
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      'The grade WAS recorded without a certificate, but BugSecure has already reviewed it and confirmed it',
    );
    expect(textOf(result)).toContain('list_org_certificates (the organisation’s id and this reportId)');
    expect(textOf(result)).not.toContain('NO_REWARD_PAYABLE');
  });

  // The read-back failed, and by the time the caller looks, BugSecure has confirmed the grade and the
  // review issued its certificate: the hint names every field that settles it, then the certificates.
  it('names what settles a grade whose read-back failed, then its certificates, then the website', async () => {
    const reviewed = {
      id: 'adj1',
      severity: 'CRITICAL',
      cvssVersion: '3.1',
      cvssVector: CRITICAL.cvssVector,
      cvssScore: 9.8,
      cweId: null,
      vrtNodeId: CRITICAL.vrtNodeId,
      amount: 5_000_000,
      currency: 'XOF',
      amountBasis: 'GRID_FLOOR',
      amountReason: null,
      reasoning: 'Remote code execution.',
      deviationReason: null,
      decisionVector: null,
      supersedesId: null,
      side: 'ORGANIZATION',
      awaitingCriticalReview: false,
      criticalReviewDueAt: null,
      criticalReview: {
        outcome: 'CONFIRMED',
        createdAt: '2026-09-24T10:00:00.000Z',
        supersedingAdjudicationId: null,
      },
      createdAt: '2026-09-23T10:00:00.000Z',
    };
    const { graphql } = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () => {
        throw new BugSecureError('UPSTREAM_UNAVAILABLE', 'The BugSecure API timed out.');
      },
      GetOrgReport: () => ({
        report: { ...reportDetail('r1'), assignedTriage: null },
        reportComments: [],
        reportTransitions: [],
        reportAdjudication: reviewed,
        reportAppeals: [],
      }),
      ListOrgCertificates: () => ({
        organizationCertificates: [
          {
            ...issued('0042', 'ISSUED', false),
            reportId: 'r1',
            researcherId: 'u1',
            researcherUsername: 'ada',
          },
        ],
      }),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const text = textOf(await harness.call('grade_report', CRITICAL));

    expect(text).toContain('The grade WAS recorded and issued no certificate');
    for (const field of ['awaitingCriticalReview', 'criticalReview', 'supersedesId'])
      expect(text).toContain(field);
    expect(text).toContain('list_org_certificates (the organisation’s id and this reportId)');
    expect(text).toContain('the BugSecure website');
    expect(text).toContain('do not retry the grade');
    // The reads it names answer it: the review that ended, and the certificate that review issued.
    const report = await harness.call('get_org_report', { reportId: 'r1' });
    expect(report.structuredContent).toMatchObject({
      adjudication: {
        awaitingCriticalReview: false,
        criticalReview: { outcome: 'CONFIRMED' },
        supersedesId: null,
      },
    });
    const owed = await harness.call('list_org_certificates', { organizationId: 'o1', reportId: 'r1' });
    expect(owed.structuredContent).toMatchObject({
      certificates: [{ reference: 'BSC-2026-0042', reportId: 'r1' }],
    });
  });

  // The session failed between the write and the read-back: signing in again comes first, as the reads
  // that settle the grade need it too, and the grade is still not to be sent again.
  it.each([
    ['SESSION_EXPIRED', 'The BugSecure session is no longer valid.'],
    ['NOT_LOGGED_IN', 'bugsecure-mcp is not signed in to BugSecure.'],
  ] as const)(
    'keeps “sign in again” after a recorded grade whose read-back failed with %s',
    async (code, said) => {
      const { graphql } = api(() => ({ adjudicateReport: null }), {
        GetGradeReviewState: () => {
          throw new BugSecureError(code, said);
        },
      });
      harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

      const text = textOf(await harness.call('grade_report', CRITICAL));

      expect(text).toContain('The grade WAS recorded and issued no certificate');
      expect(text).toContain(said);
      expect(text).toMatch(
        /Ask the user to run `[^`]+ login`[^\n]*\. Once signed in again, read the report with get_org_report/,
      );
      expect(text).toContain('list_org_certificates');
      expect(text).toContain('do not retry the grade');
    },
  );

  it('says the grade WAS recorded when whether it awaits review cannot be read back', async () => {
    const unreadable: OperationHandler[] = [
      () => {
        throw new BugSecureError('UPSTREAM_UNAVAILABLE', 'The BugSecure API timed out.');
      },
      () => ({ reportAdjudication: null }),
    ];
    for (const read of unreadable) {
      const { graphql } = api(() => ({ adjudicateReport: null }), { GetGradeReviewState: read });
      harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

      const result = await harness.call('grade_report', CRITICAL);

      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain('The grade WAS recorded and issued no certificate');
      expect(text).toContain('get_org_report');
      expect(text).toContain('do not retry');
      expect(withoutLookups(graphql.calls).filter((c) => c.operation === 'GradeReport')).toHaveLength(1);
      await harness.close();
      harness = undefined;
    }
  });

  // All 16 combinations of the three fields (awaiting review or not; no review or one of its three
  // outcomes; replacing another grade or not). Two decide an outcome; every other one ends in an answer
  // that the grade WAS recorded and names list_org_certificates: a review's end or a replacement,
  // read as it is, or, for a grade said to await review that carries a review or replaces another (the
  // organisation's grade never does), unread.
  const UNREAD = 'did not say whether it awaits its review';
  it.each([
    [false, null, null, 'NO_REWARD_PAYABLE'],
    [false, null, 'adj-org', 'another grade has replaced it since'],
    [false, 'CONFIRMED', null, 'reviewed it and confirmed it'],
    [false, 'CONFIRMED', 'adj-org', 'reviewed it and confirmed it'],
    [false, 'CHANGED', null, 'replaced it with its own grade'],
    [false, 'CHANGED', 'adj-org', 'replaced it with its own grade'],
    [false, 'LAPSED', null, 'ended without a review'],
    [false, 'LAPSED', 'adj-org', 'ended without a review'],
    [true, null, null, 'AWAITING_CRITICAL_REVIEW'],
    [true, null, 'adj-org', UNREAD],
    [true, 'CONFIRMED', null, UNREAD],
    [true, 'CONFIRMED', 'adj-org', UNREAD],
    [true, 'CHANGED', null, UNREAD],
    [true, 'CHANGED', 'adj-org', UNREAD],
    [true, 'LAPSED', null, UNREAD],
    [true, 'LAPSED', 'adj-org', UNREAD],
  ])(
    'reads awaiting %s, review %s, replacing %s as %s',
    async (awaitingCriticalReview, outcome, supersedesId, expected) => {
      const { graphql } = api(() => ({ adjudicateReport: null }), {
        GetGradeReviewState: () => ({
          reportAdjudication: {
            awaitingCriticalReview,
            criticalReview: outcome === null ? null : { outcome },
            supersedesId,
          },
        }),
      });
      harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

      const result = await harness.call('grade_report', CRITICAL);

      if (expected === 'NO_REWARD_PAYABLE' || expected === 'AWAITING_CRITICAL_REVIEW')
        expect(result.structuredContent).toEqual({ outcome: expected, certificate: null });
      else {
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('The grade WAS recorded');
        expect(textOf(result)).toContain(expected);
        expect(textOf(result)).toContain('list_org_certificates');
      }
    },
  );

  // The client trusts the API's schema for the shape of an answer; this one decides what is owed.
  it.each([
    ['no grade field at all', {}],
    ['a grade without its fields', { reportAdjudication: {} }],
    [
      'a null flag',
      { reportAdjudication: { awaitingCriticalReview: null, criticalReview: null, supersedesId: null } },
    ],
    [
      'a flag that is a string',
      { reportAdjudication: { awaitingCriticalReview: 'false', criticalReview: null, supersedesId: null } },
    ],
    ['no review field', { reportAdjudication: { awaitingCriticalReview: false, supersedesId: null } }],
    [
      'a review that is a string',
      {
        reportAdjudication: {
          awaitingCriticalReview: false,
          criticalReview: 'CONFIRMED',
          supersedesId: null,
        },
      },
    ],
    [
      'a review outcome it does not know',
      {
        reportAdjudication: {
          awaitingCriticalReview: false,
          criticalReview: { outcome: 'WITHDRAWN' },
          supersedesId: null,
        },
      },
    ],
    [
      'a review recorded on a grade said to await one',
      {
        reportAdjudication: {
          awaitingCriticalReview: true,
          criticalReview: { outcome: 'CONFIRMED' },
          supersedesId: null,
        },
      },
    ],
    [
      'a replaced grade’s id that is not one',
      { reportAdjudication: { awaitingCriticalReview: false, criticalReview: null, supersedesId: 42 } },
    ],
  ])('says the grade WAS recorded, guessing nothing, when the read-back has %s', async (_shape, data) => {
    const { graphql } = api(() => ({ adjudicateReport: null }), { GetGradeReviewState: () => data });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', CRITICAL);

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('The grade WAS recorded and issued no certificate, but BugSecure did not say');
    expect(text).toContain('get_org_report');
    expect(text).toContain('do not retry');
    expect(withoutLookups(graphql.calls).filter((c) => c.operation === 'GradeReport')).toHaveLength(1);
  });

  it('reads the grade back within the call’s deadline, saying it WAS recorded when the read runs out', async () => {
    // The approval's wait leaves time for the write and the answer only: the read after the write
    // shares it. Here the API answers the read after the client would have given up on the call.
    const { graphql } = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () =>
        new Promise((resolve) =>
          setTimeout(() => {
            resolve({
              reportAdjudication: { awaitingCriticalReview: true, criticalReview: null, supersedesId: null },
            });
          }, 2_000),
        ),
    });
    let deadline = 0;
    harness = await connectTools({
      graphql,
      grantedScopes: [...GRADER],
      viewerId: 'triager-1',
      timing: {
        deadlineAt: () => (deadline = Date.now() + 1_500),
        writeTimeoutMs: 500,
        answerMarginMs: 500,
        minWriteAttemptMs: 200,
      },
    });

    const result = await harness.call('grade_report', CRITICAL);

    expect(Date.now()).toBeLessThan(deadline);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('The grade WAS recorded and issued no certificate');
    expect(withoutLookups(graphql.calls).map((c) => c.operation)).toEqual([
      'GradeReport',
      'GetGradeReviewState',
    ]);
  });

  it('says the grade WAS recorded before the deadline when the read-back waits on a slow token refresh', async () => {
    // The API client itself, over a fake transport: the write is answered, the read is refused with a
    // 401 (the token was revoked in between), and the fresh token takes longer than the call has left.
    const backend = api(() => ({ adjudicateReport: null }), {
      GetGradeReviewState: () => ({
        reportAdjudication: { awaitingCriticalReview: true, criticalReview: null, supersedesId: null },
      }),
    });
    const sent: string[] = [];
    const fetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { query, variables } = JSON.parse(init?.body as string) as {
        query: string;
        variables: Record<string, unknown>;
      };
      const operation = operationNameOf({ toString: () => query });
      sent.push(operation);
      if (operation === 'GetGradeReviewState' && sent.filter((o) => o === operation).length === 1)
        return new Response('', { status: 401 });
      const data = await backend.graphql.request({ toString: () => query }, variables);
      return new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
    };
    let refreshing = false;
    const tokens: AccessTokenProvider = {
      getAccessToken: () =>
        refreshing
          ? new Promise((resolve) =>
              setTimeout(() => {
                resolve('t2');
              }, 2_500),
            )
          : Promise.resolve('t1'),
      invalidate: () => {
        refreshing = true;
      },
    };
    let deadline = 0;
    harness = await connectTools({
      graphql: createGraphQLClient({ url: 'https://api.test/graphql', tokens, timeoutMs: 20_000, fetch }),
      grantedScopes: [...GRADER],
      viewerId: 'triager-1',
      gate: { pollBudgetMs: 400 },
      timing: {
        deadlineAt: () => (deadline = Date.now() + 1_500),
        writeTimeoutMs: 500,
        answerMarginMs: 500,
        minWriteAttemptMs: 200,
      },
    });

    const result = await harness.call('grade_report', CRITICAL);

    expect(Date.now()).toBeLessThan(deadline);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('The grade WAS recorded and issued no certificate');
    expect(textOf(result)).toContain('do not retry');
    // One write, and no read sent once the fresh token came too late.
    expect(sent.filter((o) => !LOOKUP_OPERATIONS.has(o))).toEqual(['GradeReport', 'GetGradeReviewState']);
  });

  // The user approved this grade; the first attempt could not send it (its access token came too
  // late), so the approval is still unused, and an identical call finds it and writes at once.
  it('says an identical call sends a grade that was not sent in time at once, without asking again', async () => {
    let attempts = 0;
    const { graphql, approvals } = api(() => {
      attempts += 1;
      if (attempts === 1) throw new RequestNotSentError(false);
      return { adjudicateReport: certificate };
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const first = await harness.call('grade_report', ARGS);

    expect(first.isError).toBe(true);
    const text = textOf(first);
    expect(text).toContain('This attempt did not write this change');
    expect(text).toContain('sends this change at once, without asking them again');
    expect(text).toContain('ask the user whether they still want it before calling again');
    expect(text).toContain('If another call may have used that approval');
    expect(text).not.toContain('approved anew');
    expect(harness.prompts).toHaveLength(1);

    const second = await harness.call('grade_report', ARGS);

    expect(second.structuredContent).toEqual({ outcome: 'CERTIFICATE_ISSUED', certificate });
    // No second look: one approval, one prompt, and the grade written under that approval's key.
    expect(harness.prompts).toHaveLength(1);
    expect(approvals.created).toHaveLength(1);
    const key = approvals.created[0]?.clientRequestId;
    expect(
      graphql.calls.filter((c) => c.operation === 'GradeReport').map((c) => c.variables.clientRequestId),
    ).toEqual([key, key]);
  });

  // The token provider cannot get a token for one operation, `times` times, before any request leaves:
  // what the API client then raises (the provider's code and message, marked as not sent).
  const noToken = (inner: GraphQLClient, operation: string, times = 1): GraphQLClient => {
    let failed = 0;
    return {
      request: (document, variables, options) => {
        if (failed < times && operationNameOf(document) === operation) {
          failed += 1;
          return Promise.reject(
            new RequestNotSentError(
              false,
              new BugSecureError(
                'UPSTREAM_UNAVAILABLE',
                'Could not obtain BugSecure API access for this connection.',
              ),
            ),
          );
        }
        return inner.request(document, variables, options);
      },
    };
  };

  describe('when no access token could be had', () => {
    // As for a write that ran out of time: the approval is unused, and the same call sends it at once.
    // A failure that may pass is tried once more at once: nothing was sent, so it costs nothing.
    it('sends an approved grade whose first token failed on a second try, with one prompt', async () => {
      const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }));
      harness = await connectTools({
        graphql: noToken(graphql, 'GradeReport'),
        grantedScopes: [...GRADER],
        viewerId: 'triager-1',
      });

      const result = await harness.call('grade_report', ARGS);

      expect(result.structuredContent).toEqual({ outcome: 'CERTIFICATE_ISSUED', certificate });
      expect(harness.prompts).toHaveLength(1);
      expect(approvals.created).toHaveLength(1);
      expect(graphql.calls.filter((c) => c.operation === 'GradeReport')).toHaveLength(1);
    });

    it('says what calling again does after an approved grade, as for one that ran out of time', async () => {
      const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }));
      harness = await connectTools({
        graphql: noToken(graphql, 'GradeReport', 2),
        grantedScopes: [...GRADER],
        viewerId: 'triager-1',
      });

      const first = await harness.call('grade_report', ARGS);

      expect(first.isError).toBe(true);
      const text = textOf(first);
      // What failed, said as it is (signing in, not the API), and one instruction about calling again.
      expect(text).toContain(
        'This attempt did not write this change: it could not get an access token for the BugSecure API, so ' +
          'it was not sent. Could not obtain BugSecure API access for this connection.',
      );
      expect(text).not.toContain('could not be reached');
      expect(text.split(NOT_SENT_HINT)).toHaveLength(2);
      expect(text.replace(NOT_SENT_HINT, '')).not.toMatch(/retry|try again/i);
      expect(graphql.calls.filter((c) => c.operation === 'GradeReport')).toHaveLength(0);

      const second = await harness.call('grade_report', ARGS);

      expect(second.structuredContent).toEqual({ outcome: 'CERTIFICATE_ISSUED', certificate });
      expect(harness.prompts).toHaveLength(1);
      expect(approvals.created).toHaveLength(1);
      expect(
        graphql.calls.filter((c) => c.operation === 'GradeReport').map((c) => c.variables.clientRequestId),
      ).toEqual([approvals.created[0]?.clientRequestId]);
    });

    it('gives the registration of an approval the provider’s guidance alone', async () => {
      const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }));
      harness = await connectTools({
        graphql: noToken(graphql, 'CreateAgentApproval', 2),
        grantedScopes: [...GRADER],
        viewerId: 'triager-1',
      });

      const result = await harness.call('grade_report', ARGS);

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Could not obtain BugSecure API access');
      expect(textOf(result)).toContain('Signing in to the BugSecure API failed for now');
      expect(textOf(result)).not.toContain('could not be reached');
      expect(textOf(result)).not.toContain(NOT_SENT_HINT);
      expect(approvals.created).toHaveLength(0);
      expect(harness.prompts).toHaveLength(0);
    });

    it('gives a read the provider’s guidance alone', async () => {
      const { graphql } = api(() => ({ adjudicateReport: certificate }));
      harness = await connectTools({
        graphql: noToken(graphql, 'GetOrgReport'),
        grantedScopes: [...GRADER],
        viewerId: 'triager-1',
      });

      const result = await harness.call('get_org_report', { reportId: 'r1' });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Could not obtain BugSecure API access');
      expect(textOf(result)).toContain('Signing in to the BugSecure API failed for now');
      expect(textOf(result)).not.toContain('could not be reached');
      expect(textOf(result)).not.toContain(NOT_SENT_HINT);
    });
  });

  // An amount of 0 is a grade that pays nothing, whether the grid pays nothing for the severity or
  // the amount was set to 0 on a band that pays: what is said holds in both.
  it('says a grade that pays nothing issues no certificate, not that its severity pays nothing', async () => {
    harness = await connectTools({ graphql: fakeGraphQL({}), grantedScopes: [...GRADER] });
    const tool = (await harness.client.listTools()).tools.find((t) => t.name === 'grade_report');
    const outcome = (tool?.outputSchema?.properties as Record<string, { description?: string }>).outcome;
    expect(outcome?.description).toContain(
      'this grade pays nothing (an amount of 0), so no certificate is issued',
    );
    expect(outcome?.description).not.toContain('for this severity');
    expect(tool?.description).toContain('when the grade pays (an amount above 0');
    expect(tool?.description).not.toContain('pays for the severity');
  });

  it('reports a grade the grid does not pay, without reading it back', async () => {
    const { graphql } = api(() => ({ adjudicateReport: null }));
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', { ...ARGS, severity: 'INFORMATIVE' });

    expect(result.structuredContent).toEqual({ outcome: 'NO_REWARD_PAYABLE', certificate: null });
    expect(withoutLookups(graphql.calls).map((c) => c.operation)).toEqual(['GradeReport']);
  });

  it('sends documents that validate against the vendored schema', () => {
    // The grade and its read-back, as sent, are valid against schema/bugsecure.graphql. Whether the
    // API serves every field they select is the maintainers' schema:check against its full schema.
    const schema = buildSchema(readFileSync(PRUNED_SCHEMA_PATH, 'utf8'));
    for (const document of [GradeReportDocument, GetGradeReviewStateDocument]) {
      expect(validate(schema, parse(document.toString()))).toEqual([]);
    }
  });

  it('rejects invalid arguments before registering anything or calling the API', async () => {
    const graphql = fakeGraphQL({});
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const invalid: Record<string, unknown>[] = [
      { ...ARGS, reasoning: 'Too short.' },
      { ...ARGS, reasoning: 'x'.repeat(10_001) },
      { ...ARGS, severity: 'SEVERE' },
      { ...ARGS, cvssVector: 'AV:N/AC:L/PR:N/UI:R/S:U/C:H/I:H/A:N' },
      { ...ARGS, cvssVector: 'CVSS:2.0/AV:N/AC:L/Au:N/C:P/I:P/A:P' },
      { ...ARGS, cvssScore: 10.5 },
      { ...ARGS, vrtNodeId: 'Stored XSS' },
      { ...ARGS, reportId: '../r1' },
      { ...ARGS, overrideAmount: 100 }, // without amountReason
      { ...ARGS, amountReason: 'Because.' }, // without overrideAmount
      { ...ARGS, overrideAmount: -1, amountReason: 'Negative.' },
    ];
    for (const args of invalid) {
      expect((await harness.call('grade_report', args)).isError, JSON.stringify(args)).toBe(true);
    }
    expect(graphql.calls).toHaveLength(0);
    expect(harness.prompts).toHaveLength(0);
  });

  it('explains how to enable AI grading when the organization has not opted in', async () => {
    const { graphql } = api(() => {
      throw mapGraphQLErrors([
        {
          message: 'This organization has not enabled AI grading for connected apps',
          extensions: { code: 'ORG_AI_GRADING_DISABLED' },
        },
      ]);
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    const result = await harness.call('grade_report', ARGS);

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('has not enabled AI grading');
    expect(text).toContain('"AI grading" consent');
    expect(text).toContain('Only an Administrator of that organisation can enable it');
    expect(text).toContain('Do not retry');
  });

  it('relays a refusal of an already-graded report, and a missing scope', async () => {
    const { graphql } = api((vars) => {
      const input = vars.input as { reportId: string };
      if (input.reportId === 'r1')
        throw new BugSecureError(
          'FORBIDDEN',
          'BugSecure denied access: This report has already been adjudicated; raise an appeal to revisit it',
        );
      throw new BugSecureError('INSUFFICIENT_SCOPE', 'missing', { requiredScopes: ['grade:write'] });
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });

    expect(textOf(await harness.call('grade_report', ARGS))).toContain('already been adjudicated');
    expect(textOf(await harness.call('grade_report', { ...ARGS, reportId: 'r2' }))).toContain(
      'login --scopes "profile:read triage:read grade:write"',
    );
  });

  it('is not usable with triage scopes alone', async () => {
    const graphql = fakeGraphQL({});
    harness = await connectTools({ graphql, grantedScopes: ['triage:read', 'triage:write'] });

    const result = await harness.call('grade_report', ARGS);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('login --scopes "profile:read triage:read triage:write grade:write"');
    expect(textOf(result)).toContain('grade:write only where the Administrator also enabled "AI grading"');
    expect(graphql.calls).toHaveLength(0);
  });

  it('is announced as a destructive write, and hidden in read-only mode', async () => {
    harness = await connectTools({ graphql: fakeGraphQL({}), grantedScopes: [...GRADER] });
    const tool = (await harness.client.listTools()).tools.find((t) => t.name === 'grade_report');
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(tool?.description).toContain('recent sign-in');
    await harness.close();

    harness = await connectTools({
      graphql: fakeGraphQL({}),
      grantedScopes: [...GRADER],
      readOnly: true,
    });
    expect(await harness.listToolNames()).not.toContain('grade_report');
  });

  it('promises an appeal and a Critical review on bug bounty programmes only', async () => {
    harness = await connectTools({ graphql: fakeGraphQL({}), grantedScopes: [...GRADER] });
    const tool = (await harness.client.listTools()).tools.find((t) => t.name === 'grade_report');
    expect(tool?.description).toMatch(
      /On a bug bounty programme [^.]*either side may appeal it [^.]*a CRITICAL grade is provisional/,
    );
    expect(tool?.description).toContain(
      'On a vulnerability disclosure programme nothing pays and the grade is final at once.',
    );
    const severity = (tool?.inputSchema.properties as Record<string, { description?: string }>).severity;
    expect(severity?.description).toBe(
      'Assessed severity. On a bug bounty programme, CRITICAL waits on BugSecure’s review.',
    );
  });

  it('refuses a BugSecure staff account before registering anything, and before writing', async () => {
    for (const roles of [['PLATFORM_ROLE_A'], ['PLATFORM_ROLE_B', 'COMPANY_ADMIN'], ['SOME_FUTURE_ROLE']]) {
      const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }), lookups({ roles }));
      harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });
      const result = await harness.call('grade_report', ARGS);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('BugSecure staff use the admin tools, not this server');
      expect(harness.prompts).toHaveLength(0);
      expect(approvals.created).toEqual([]);
      expect(withoutLookups(graphql.calls)).toEqual([]);
      await harness.close();
      harness = undefined;
    }
  });

  it('checks the roles once per session', async () => {
    const { graphql } = api(() => ({ adjudicateReport: certificate }));
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });
    expect((await harness.call('grade_report', ARGS)).isError).toBeFalsy();
    // The asking round and the approved retry are separate requests on the harness (one server per
    // request), so this counts per request; within one server the memo answers the second check.
    expect(graphql.calls.filter((c) => c.operation === 'GetViewerRoles').length).toBeLessThanOrEqual(2);
  });

  it('treats a grade recorded as BugSecure’s (PLATFORM) as an error, saying it WAS recorded', async () => {
    const { graphql } = api(() => ({ adjudicateReport: { ...certificate, graderSide: 'PLATFORM' } }));
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });
    const result = await harness.call('grade_report', ARGS);
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('as BugSecure’s own (grader side PLATFORM)');
    expect(text).toContain('BSC-2026-0042');
    expect(text).toContain('The grade WAS recorded: do not retry.');
  });

  it('refuses to grade the user’s own report', async () => {
    const { graphql, approvals } = api(
      () => ({ adjudicateReport: null }),
      lookups({ reporterId: 'triager-1' }),
    );
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });
    const result = await harness.call('grade_report', ARGS);
    expect(result.isError).toBe(true);
    expect(approvals.created).toEqual([]);
    expect(withoutLookups(graphql.calls)).toEqual([]);
  });

  // Report e6629484: a grade is never registered, asked for, or sent, when the report cannot be read to check whose it is.
  it('refuses, registering nothing, when the report is not visible to the account', async () => {
    const { graphql, approvals } = api(() => ({ adjudicateReport: certificate }), {
      GetReportRef: () => ({ report: null }),
    });
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });
    const result = await harness.call('grade_report', ARGS);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Nothing was sent: the report could not be read');
    expect(harness.prompts).toHaveLength(0);
    expect(approvals.created).toEqual([]);
    expect(withoutLookups(graphql.calls)).toEqual([]);
  });

  it('checks the report again when the approved grade is sent', async () => {
    const { graphql } = api(() => ({ adjudicateReport: certificate }));
    harness = await connectTools({ graphql, grantedScopes: [...GRADER], viewerId: 'triager-1' });
    await harness.call('grade_report', ARGS);
    const ops = graphql.calls.map((c) => c.operation);
    expect(ops.lastIndexOf('GetReportRef')).toBeLessThan(ops.indexOf('GradeReport'));
    expect(ops.filter((o) => o === 'GetReportRef').length).toBeGreaterThanOrEqual(2);
  });
});
