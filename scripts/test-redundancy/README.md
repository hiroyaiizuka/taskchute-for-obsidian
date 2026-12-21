# Redundant unit test review

Feature PRs add the tests they need and do not try to prune the suite. Instead, the
suite is reviewed **periodically** with this tool, and tests that add nothing measurable
are removed in a separate PR.

## When

- Once per minor release (when the `release/x.y.0` branch is cut, roughly monthly).
- One feature area per run, in rotation. Start with `src/features/ai-task` (the largest
  suite). The mutation run is incremental, so the next run on the same machine only
  re-tests what changed.

## How

```bash
npm run test:redundancy:coverage -- --target src/features/ai-task   # ~1 min
npm run test:redundancy:mutation -- --target src/features/ai-task   # hours: run overnight on a fast machine
```

To spread the mutation run over machines, give each one a shard; files are split into
parts of about the same size. Then copy each `shard-<i>-of-<n>/mutation.json` into one
machine's area folder (same layout) and merge:

```bash
npm run test:redundancy:mutation -- --shard 1/2   # machine A
npm run test:redundancy:mutation -- --shard 2/2   # machine B
node scripts/test-redundancy/run.mjs report       # after copying both shards to one place
```

Results go to `tmp/test-redundancy/<area>/` (gitignored): `report.md` (summary per test
file) and `tests.csv` (one row per test). The mutation run also reads the coverage
result if it is there, so run coverage first.

Only unit tests that import the target are run (`tests.txt`). Integration tests and
`tests/guardrails/` (static checks over the source) are left out.

## Reading the result

Each test gets a set, in two views:

| view | a test's set | weakness |
| --- | --- | --- |
| coverage | statements of the target it executes | same lines, different checks look identical |
| mutation | Stryker mutants it kills | slow |

For each view the report gives

- **nothing**: the set is empty (executes no target statement / kills no mutant).
- **subsumed**: the set is contained in one other test's set (on equal sets, one of the
  pair is kept).
- **out of cover**: a small set of tests that still covers everything is chosen (set
  cover, greedy approximation); tests outside it are removal candidates *as a group*.

**Mutation is the deciding view.** A test is a removal candidate when, in the mutation
view, it is *nothing* or *subsumed* and covers no timed-out mutant (`mut_timeouts_covered`
is 0 in `tests.csv`) and runs through at least one mutant (`mut_mutants_covered` > 0;
a test that runs through none is unmeasured, not useless): a timed-out mutant names no killing test, so a test that detects a
bug only by hanging would otherwise look useless.

Neither view measures embedded programs: the code under `services/broker-source/` (and
the other `*Source.ts` files) is one big template string, so it is neither instrumented
for coverage nor mutated beyond a handful of mutants. Its tests show *nothing* in both
views while still checking real behaviour; never treat them as candidates.

Before removing, read the candidate and its subsuming test side by side. Keep a test that
documents a spec or a past bug (a regression test) even if it is subsumed. Removing tests
always goes through review: list the candidates and the reason in the PR.

## Notes

- Many timed-out mutants usually mean the machine was overloaded. To retest only them,
  drop the `Timeout` mutants from the shard's `stryker-incremental.json` and run the
  shard again with fewer workers and a longer timeout
  (`--concurrency 4 --timeout-ms 10000`); everything else is reused.

- Code that kills process groups (in ai-task: `services/NodeProcessGateway.ts`,
  `services/TerminalSessionBroker.ts`) can, once mutated, kill Stryker itself; the
  report is written only at the end, so the whole run is lost. Take such files out with
  `--isolate a.ts,b.ts` and run them last with `--isolate a.ts,b.ts --isolated`.

- Run it outside an AI agent's terminal if you can. `run.mjs` strips `CLAUDE*`
  variables, because some dispatcher tests check that those are removed from child
  processes.
- Test files must not set `@jest-environment` in a docblock: Stryker replaces the
  environment to collect per-test coverage, and a docblock bypasses that.
