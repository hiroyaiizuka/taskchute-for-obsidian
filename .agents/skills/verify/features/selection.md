# Import part of an unattended proposal

The user can finish a partial import later.

## Sub-features

- Select one task, then the remaining success line.

## How to get to it (user POV)

- Choose Review in the unattended proposal notice, then reopen from the partial import notice.

## Driving it with Playwright

Preconditions: Use selection or integrated. The synthetic CLI is idle and the proposal targets Publish.

- **Run** `TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- specs/goals/receive-proposal.spec.ts -g 'An unattended proposal'`.
- **Observe** Select Once alone. Check the original bytes and task:once record. Reopen, check Once is disabled, save the success line, then check two keys, one task, 60 sales and no pending file.

## Gotchas

- Allow a 30 second scan. A missing notice on a capable profile fails this case.
