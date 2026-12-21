# Import part of an unattended proposal

The user can finish a partial import later.

## Sub-features

- Select one task, then the remaining success line.
- Recover a project proposal after the CLI exits during confirmation.

## How to get to it (user POV)

- Choose Review in the unattended proposal notice, then reopen from the partial import notice.
- Start Tree → Site → Advance. Leave the comparison open until the synthetic CLI exits. Choose Review when selective import is available. On the review profile, resume from session history and resubmit the proposal for approval.

## Driving it with Playwright

Preconditions: For unattended import use selection or integrated. The synthetic CLI is idle and the proposal targets Publish. Recovery also runs on review.

- **Run** `TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- specs/goals/receive-proposal.spec.ts -g 'An unattended proposal'`.
- **Observe** Select Once alone. Check the original bytes and task:once record. Reopen, check Once is disabled, save the success line, then check two keys, one task, 60 sales and no pending file.
- **Recover** Repeat the command with `-g 'Ending a project session'`. Check 03-pending.json for the original proposal and task key. On review check 03-resumed.json for the intact proposal before resubmission. On all recovery paths inspect 04-recovered.json for one task, two keys and Draft.

## Gotchas

- Allow a 30 second scan. A missing notice on a capable profile fails this case.
