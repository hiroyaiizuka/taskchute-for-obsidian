# Time a new task

A task created today leaves one execution after Stop.

## Sub-features

- Add, start, stop and check the log.

## How to get to it (user POV)

- Open TaskChute and choose + in Today.

## Driving it with Playwright

Preconditions: No Prepare outline task exists.

- **Run** `TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- specs/today/time-new-task.spec.ts -g 'Saving and stopping'`.
- **Observe** Fill Prepare outline, Save, then use the row play button twice. Check running, done, one dated note and one matching monthly execution in 03-done.json.

## Gotchas

- A completed row can appear before the monthly log is written.
