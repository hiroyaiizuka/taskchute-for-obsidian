# Use AI on a project

The project body reflects the user's decision.

## Sub-features

- Advance and Brainstorm in the tree. Brainstorm from the board.

## How to get to it (user POV)

- Choose Tree → Site → AI, or Projects → Site card → AI.

## Driving it with Playwright

Preconditions: Site links to Publish and contains Original.

- **Run** `TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- specs/goals/receive-proposal.spec.ts -g 'project (advance|brainstorm) from'`.
- **Observe** Start Claude. When a comparison opens, cancel Advance and select content for Brainstorm. Check the unchanged full note on cancel, Draft on save and one Once task even after replay.

## Gotchas

- The card has no mode switch. The main baseline accepts terminal agreement directly. A cancelled body does not cancel tasks.
