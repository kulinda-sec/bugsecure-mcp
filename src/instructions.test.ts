import { describe, expect, it } from 'vitest';

import { serverInstructions } from './instructions.js';

/** The last reminder, which a client cutting the instructions short would lose first. */
const CHECK_BEFORE_ASKING_AGAIN =
  'If it says a change may already have been made, check with the read tool it names before asking the ' +
  'user to approve anything again.';

describe('serverInstructions', () => {
  it.each([false, true])(
    'promises an appeal and a Critical review on bug bounty programmes only (read-only: %s)',
    (readOnly) => {
      const text = serverInstructions({ readOnly });
      expect(text).toContain(
        'On a bug bounty programme BugSecure, the neutral third party, re-examines appealed grades and ' +
          'reviews Critical ones;',
      );
      expect(text).toContain(
        'on a vulnerability disclosure programme nothing pays and the grade is final: no review, no appeal.',
      );
    },
  );

  // A client may keep only the first 2,048 characters of a server's instructions: every rule, the
  // reminder to check an uncertain write before asking for approval again included, fits in them.
  it.each([false, true])(
    'fits in 2,048 characters, its last reminder included (read-only: %s)',
    (readOnly) => {
      const text = serverInstructions({ readOnly });
      expect(text.length).toBeLessThanOrEqual(2_048);
      expect(text.endsWith(CHECK_BEFORE_ASKING_AGAIN)).toBe(true);
    },
  );
});
