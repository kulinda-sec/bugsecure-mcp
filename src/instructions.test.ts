import { describe, expect, it } from 'vitest';

import { serverInstructions } from './instructions.js';

describe('serverInstructions', () => {
  it.each([false, true])(
    'promises an appeal and a Critical review on bug bounty programmes only (read-only: %s)',
    (readOnly) => {
      const text = serverInstructions({ readOnly });
      expect(text).toContain(
        'On a bug bounty programme BugSecure is the neutral third party: it re-examines appealed grades ' +
          'and reviews Critical ones.',
      );
      expect(text).toContain(
        'On a vulnerability disclosure programme nothing pays and the organisation’s grade is final: no ' +
          'review, no appeal.',
      );
    },
  );
});
