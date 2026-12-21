# Import part of an unattended proposal

The user can finish a partial import later.

## Sub-features

- Select one task, then the remaining success line.
- Recover a project proposal after the CLI exits during confirmation (selection or integrated).

## How to get to it (user POV)

- Choose Review in the unattended proposal notice, then reopen from the partial import notice.
- Start Tree → Site → Advance. Leave the comparison open until the synthetic CLI exits, then choose Review.

## Driving it with Playwright

Preconditions: Use selection or integrated. The synthetic CLI is idle and the proposal targets Publish.

- **Run** `TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- specs/goals/receive-proposal.spec.ts -g 'An unattended proposal'`.
- **Observe** Select Once alone. Check the original bytes and task:once record. Reopen, check Once is disabled, save the success line, then check two keys, one task, 60 sales and no pending file.
- **Recover** Repeat the command with `-g 'Ending a project session'`. Check 03-pending.json for the original proposal and task key. Review alone ends here. With selective import inspect 04-recovered.json for one task, two keys and Draft.

## Gotchas

- Allow a 30 second scan. A missing notice on a capable profile fails this case.
