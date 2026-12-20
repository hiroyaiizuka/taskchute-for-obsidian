# Use AI on a goal

An agreed success line appears in the goal note.

## Sub-features

- Advance and Brainstorm in the tree. Brainstorm from Goals.

## How to get to it (user POV)

- Open the drawer. Choose Tree and hover Publish → AI, or choose Goals → Brainstorm.

## Driving it with Playwright

Preconditions: Publish has a success line of 30 sales.

- **Run** `TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- specs/goals/receive-proposal.spec.ts -g 'goal (advance|brainstorm) from'`.
- **Observe** Choose the mode and start Claude. Check the prompt, read 60 sales from disk, then confirm that repeating Once produced one copy and allowed Next.

## Gotchas

- The Goals screen has no mode switch. A session task is separate from Once.
